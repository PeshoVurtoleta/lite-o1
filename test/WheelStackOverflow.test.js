/**
 * @zakkster/lite-o1 -- a timer wheel drain that runs out of stack (node:test).
 *
 * drainDue() moves the due list to a DRAINING list and fires from it. A stack overflow can cut
 * that work at a method entry or on a loop turn. Today's contract: a cut that may leave the
 * lists incomplete stops the wheel. The next drainDue() and advance() are REFUSED (a RangeError
 * that starts "[lite-o1] <Class> is stopped"), nothing fires, and every timer still held stays
 * held. clear() is the way out (test/WheelOverflowRecovery.test.js). A timer whose callback
 * could not be entered counts as fired.
 *
 *   ENTRY    cut in the relabel walk, before anything fired.
 *   RESTORE  one timer fired and threw; cut in the walk that puts the rest back.
 *   STRANDED _restoreDrain cut at entry, after fn threw at timer 1..6 or _removeNode was cut
 *            at call 1..6.
 *   REAL     the real stack is overflowed at 400 start depths. Each depth ends in full
 *            recovery or a refusal.
 *
 * The first three lanes inject the cut, so their counts are exact on any engine. The controls
 * are text mutants of the live O1.js. Every wheel and build runs in its own detached child
 * process (this file, re-run with an env var); its process group is killed at the limit. A call
 * that reads _next more than 1e4 times counts as endless.
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const CHILD_ENV = 'LITE_O1_WHEEL_OVERFLOW_CHILD';
const LIVE = fileURLToPath(new URL('../O1.js', import.meta.url));
const KEYS = ['TW', 'HTW', 'CTW'];
const CLASSES = { TW: 'TimerWheel', HTW: 'HierarchicalTimerWheel', CTW: 'CoarseTimerWheel' };
const NIL = 0xFFFFFFFF;
const TIMERS = 6;          // all due now, so all in slot 0
const DEPTHS = 400;
const FLOOR = 10;          // REAL only shows that a real overflow reaches the state
const READS = 10000;
const LIMIT = 60000;

// ==== child side ==============================================================================

function make(M, key) {
    const w = key === 'TW' ? new M.TimerWheel(16, 16) : new M[CLASSES[key]](16);
    for (let i = 0; i < TIMERS; i++) w.schedule(i, 0);
    return w;
}

const boom = () => { throw new Error('injected'); };

// Make read k of w._next[...] throw. Returns a function that says whether it did, and undoes it.
function trapNext(w, k) {
    const real = w._next;
    let reads = 0;
    let hit = false;
    w._next = new Proxy(real, {
        get(t, p) {
            if (++reads === k) { hit = true; boom(); }
            return t[p];
        },
        set(t, p, v) { t[p] = v; return true; },
    });
    return () => { w._next = real; return hit; };
}

// Count every read of _next (also next[undefined]). Returns the per-call reset.
function guard(w) {
    let reads = 0;
    w._next = new Proxy(w._next, {
        get(t, p) {
            if (++reads > READS) throw new Error('endless');
            return t[p];
        },
        set(t, p, v) { t[p] = v; return true; },
    });
    return () => { reads = 0; };
}

// 'ok', 'stopped' (REFUSED), or what else came out.
function act(key, reset, f) {
    reset();
    try { f(); } catch (e) {
        const m = String(e && e.message);
        if (e instanceof RangeError && m.startsWith('[lite-o1] ' + CLASSES[key] + ' is stopped')) return 'stopped';
        return 'error ' + m;
    }
    return 'ok';
}

function held(w) {
    const out = [];
    for (let id = 0; id < TIMERS; id++) if (w.has(id)) out.push(id);
    return out.join(',');
}

// One injected cut on a wheel with six due timers. Returns whether the cut landed, and the ids
// fired on the way.
function cut(w, lane, k) {
    const fired = [];
    if (lane === 'entry' || lane === 'restore') {
        // Only a cut inside a walk counts: a trap that first hits in _removeNode is no cut point.
        const removeNode = w._removeNode;
        let removes = 0;
        w._removeNode = function (i) { removes++; removeNode.call(this, i); };
        let undo = lane === 'entry' ? trapNext(w, k) : null;
        try {
            w.drainDue((id) => {
                fired.push(id);
                if (lane === 'restore' && fired.length === 1) { undo = trapNext(w, k); boom(); }
            });
        } catch (e) { /* the cut */ }
        delete w._removeNode;
        const hit = undo !== null && undo() && removes === fired.length;
        return { hit, fired };
    }
    let calls = 0;
    let hit = false;
    w._restoreDrain = boom;
    if (lane === 'remove') {
        const real = w._removeNode;
        w._removeNode = function (i) {
            if (++calls === k) { hit = true; boom(); }
            real.call(this, i);
        };
    }
    try {
        w.drainDue((id) => {
            fired.push(id);
            if (lane === 'fn' && fired.length === k) { hit = true; boom(); }
        });
    } catch (e) { /* the cut */ }
    delete w._restoreDrain;
    delete w._removeNode;
    return { hit, fired };
}

// The cut points of one wheel: five or six next-reads per walk, six callbacks, six removals.
function states(key) {
    const out = [];
    const htw = key === 'HTW';
    for (let k = 1; k <= (htw ? 6 : 5); k++) out.push(['entry', k]);
    for (let k = 1; k <= (htw ? 5 : 4); k++) out.push(['restore', k]);
    for (const lane of ['fn', 'remove']) for (let k = 1; k <= TIMERS; k++) out.push([lane, k]);
    return out;
}

function inject(M, key) {
    const rows = [];
    for (const [lane, k] of states(key)) {
        const w = make(M, key);
        const { hit } = cut(w, lane, k);
        const before = held(w);
        const reset = guard(w);
        const late = [];
        const g = (id) => { late.push(id); };
        let message = '';
        const drain = act(key, reset, () => {
            try { w.drainDue(g); } catch (e) { message = String(e && e.message); throw e; }
        });
        const adv0 = act(key, reset, () => w.advance(0));
        const adv1 = act(key, reset, () => w.advance(1));
        rows.push({ id: lane + ' ' + k, hit, held: before, drain, adv0, adv1, after: held(w), late: late.join(','), message });
    }
    return rows;
}

// Overflow the real stack. From the deepest frames upward, drainDue is tried until it either
// returns or leaves a changed state. Only inline reads there: a helper call would overflow too.
function climb(M, key, pad) {
    const w = make(M, key);
    const head = key === 'TW' ? w._sHead : w._head;
    const lab = key === 'TW' ? w._slotOf : key === 'HTW' ? w._listOf : w._bucketOf;
    const D = head.length - 1;
    const fired = new Int32Array(64);
    let n = 0;
    const fn = (id) => { fired[n] = id; n++; };
    let stop = false;
    const down = (a, b, c) => {
        try {
            down(a, b, c);
        } catch (e) {
            if (!stop) {
                try {
                    w.drainDue(fn);
                    stop = true;
                } catch (e2) {
                    if (n !== 0 || w._size !== TIMERS || w._torn === true || lab[0] !== 0 || head[D] !== NIL) stop = true;
                }
            }
            throw e;
        }
    };
    const shim = (p) => (p === 0 ? down(1, 2, 3) : shim(p - 1));
    try { shim(pad); } catch (e) { /* the overflow itself */ }
    return { w, fired: [...fired.subarray(0, n)] };
}

function real(M, key) {
    const count = { recovered: 0, refused: 0, other: 0 };
    let first = null;
    for (let pad = 0; pad < DEPTHS; pad++) {
        const { w, fired } = climb(M, key, pad);
        const before = held(w);
        const size = w.size;
        const reset = guard(w);
        const log = [];
        const g = (id) => { log.push(id); };
        const drain = act(key, reset, () => w.drainDue(g));
        let verdict = 'other';
        let why = 'drain ' + drain;
        if (drain === 'stopped') {
            const a0 = act(key, reset, () => w.advance(0));
            const a1 = act(key, reset, () => w.advance(1));
            if (a0 === 'stopped' && a1 === 'stopped' && log.length === 0 && held(w) === before) verdict = 'refused';
            else why = 'refusal not whole: ' + a0 + ' / ' + a1 + ' fired ' + log;
        } else if (drain === 'ok') {
            const got = [...log].sort((a, b) => a - b).join(',');
            const a1 = act(key, reset, () => w.advance(1));
            const lost = TIMERS - size - fired.length;   // at most one timer counts as fired unseen
            if (got === before && w.size === 0 && a1 === 'ok' && lost <= 1) verdict = 'recovered';
            else why = 'held ' + before + ' fired ' + got + ' size ' + w.size + ' unseen ' + lost + ' advance ' + a1;
        }
        count[verdict]++;
        if (verdict === 'other' && first === null) first = why;
    }
    return { count, first };
}

async function child({ build, key, withReal }) {
    new Worker('setTimeout(() => process.kill(process.pid, "SIGKILL"), ' + 2 * LIMIT + ');', { eval: true }).unref();
    const say = (s) => writeSync(1, s + '\n');
    const M = await import(pathToFileURL(build).href);
    say('ARMED');
    let out;
    try {
        out = { rows: inject(M, key), real: withReal ? real(M, key) : null };
    } catch (e) {
        out = { error: String(e && e.stack) };
    }
    say('RESULT ' + JSON.stringify(out));
}

// ==== parent side =============================================================================

// Statement texts, frozen by the spec.
const CHECK = 'if (this._torn) return this._tornState();';
const SET = 'this._torn = true;';
const catchText = (arg) => 'if (!this._torn) { this._torn = true; this._restoreDrain(' + arg + '); }';
const argOf = (key) => (key === 'CTW' ? 'flat' : 'slot');
const DRAIN = (key) => (key === 'CTW' ? '_drainBucket(flat, fn) {' : 'drainDue(fn) {');
const BIT_TEST = 'if ((this._bits[wi] & mask) === 0) return;';

// An edit: [method header, exact text, replacement, text to leave alone]. Each text must occur
// once inside that method of that class.
const EDITS = {
    noDrainCheck: (key) => [[DRAIN(key), CHECK, '']],
    noAdvanceCheck: () => [['advance(ticks = 1) {', CHECK, '']],
    noSetBeforeWalk: (key) => [[DRAIN(key), SET, '', catchText(argOf(key))]],
    noSetInCatch: (key) => [[DRAIN(key), catchText(argOf(key)),
        'if (!this._torn) { this._restoreDrain(' + argOf(key) + '); }']],
    checkAfterBitTest: (key) => [
        [DRAIN(key), CHECK, ''],
        [DRAIN(key), BIT_TEST, BIT_TEST + '\n        ' + CHECK],
    ],
};

let tmp = null;

function once(text, find, what) {
    assert.equal(text.split(find).length - 1, 1, what + ': expected exactly one ' + JSON.stringify(find));
}

function mutantPath(key, name) {
    let src = readFileSync(LIVE, 'utf8');
    for (const [header, find, put, keep] of EDITS[name](key)) {
        const cls = '\nexport class ' + CLASSES[key] + ' {\n';
        once(src, cls, 'class');
        const open = '\n    ' + header + '\n';
        const from = src.indexOf(open, src.indexOf(cls));
        assert.ok(from >= 0 && from < src.indexOf('\n}\n', src.indexOf(cls)), 'no method ' + header);
        const to = src.indexOf('\n    }\n', from);
        let body = src.slice(from, to);
        if (keep !== undefined) {
            once(body, keep, header);
            body = body.replace(keep, '\u0000');
        }
        once(body, find, CLASSES[key] + ' ' + header);
        body = body.replace(find, put);
        if (keep !== undefined) body = body.replace('\u0000', keep);
        src = src.slice(0, from) + body + src.slice(to);
    }
    if (tmp === null) tmp = mkdtempSync(join(tmpdir(), 'lite-o1-wheel-overflow-'));
    const path = join(tmp, key + '-' + name + '.mjs');
    writeFileSync(path, src);
    return path;
}

const groups = new Set();
const killGroup = (pid) => { try { process.kill(-pid, 'SIGKILL'); } catch (e) { /* gone */ } };

function spawnChild(job) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env, [CHILD_ENV]: JSON.stringify(job) };
        delete env.NODE_TEST_CONTEXT;
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url)],
            { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        groups.add(p.pid);
        let out = '';
        let err = '';
        let timedOut = false;
        const kill = () => { timedOut = true; killGroup(p.pid); };
        // The limit runs from ARMED, so a slow process start never counts against the case.
        let timer = setTimeout(kill, LIMIT);
        let armed = false;
        p.stderr.on('data', (d) => { err += d; });
        p.stdout.on('data', (d) => {
            out += d;
            if (!armed && out.includes('ARMED\n')) {
                armed = true;
                clearTimeout(timer);
                timer = setTimeout(kill, LIMIT);
            }
        });
        p.on('error', reject);
        p.on('close', (code) => {
            clearTimeout(timer);
            groups.delete(p.pid);
            const line = out.split('\n').find((l) => l.startsWith('RESULT '));
            resolve({ armed, timedOut, code, err, result: line === undefined ? null : JSON.parse(line.slice(7)) });
        });
    });
}

const runs = new Map();

// One child per (wheel, build); every test of that pair reads the same result.
async function result(key, mutant) {
    const id = key + ' ' + (mutant || 'live');
    if (!runs.has(id)) {
        runs.set(id, spawnChild({ build: mutant ? mutantPath(key, mutant) : LIVE, key, withReal: !mutant }));
    }
    const r = await runs.get(id);
    assert.equal(r.timedOut, false, id + ' timed out (armed ' + r.armed + ')');
    assert.ok(r.armed && r.result !== null, id + ' gave no result, exit ' + r.code + ': ' + r.err);
    assert.equal(r.result.error, undefined, id + ': ' + r.result.error);
    return r.result;
}

const ids = (from) => [0, 1, 2, 3, 4, 5].slice(from).join(',');

// Hand-derived. ENTRY keeps all six. RESTORE: timer 0 fired. fn k: timers 0..k-1 fired.
// remove k: the k-th removal never happened, so timers 0..k-2 fired.
function wantRows(key) {
    return states(key).map(([lane, k]) => {
        const h = ids(lane === 'entry' ? 0 : lane === 'restore' ? 1 : lane === 'fn' ? k : k - 1);
        return { id: lane + ' ' + k, hit: true, held: h, drain: 'stopped', adv0: 'stopped', adv1: 'stopped', after: h, late: '' };
    });
}

const laneIds = (key, lanes) => states(key).filter(([l]) => lanes.includes(l)).map(([l, k]) => l + ' ' + k);

// The rows in which one call was not refused.
const notRefused = (rows, field) => rows.filter((r) => r[field] !== 'stopped').map((r) => r.id);

async function control(key, mutant, field, lanes) {
    const { rows } = await result(key, mutant);
    assert.deepEqual(rows.map((r) => [r.id, r.hit]), states(key).map(([l, k]) => [l + ' ' + k, true]));
    assert.deepEqual(notRefused(rows, field), laneIds(key, lanes));
}

const ALL = ['entry', 'restore', 'fn', 'remove'];

function suite() {
    after(() => {
        for (const pid of groups) killGroup(pid);
        if (tmp !== null) rmSync(tmp, { recursive: true, force: true });
    });

    describe('timer wheel drain cut by a stack overflow', { concurrency: true }, () => {
        for (const key of KEYS) {
            test(key + ' A1 INJ: the first call after every cut is refused, held timers stay', async () => {
                const { rows } = await result(key, null);
                assert.deepEqual(rows.map(({ message, ...r }) => r), wantRows(key));
            });
            test(key + ' A1 INJ: the refusal message', async () => {
                const { rows } = await result(key, null);
                const who = key === 'HTW' ? 'drainDue() or advance()' : 'drainDue()';
                const want = '[lite-o1] ' + CLASSES[key] + ' is stopped: an earlier ' + who + ' ran out of stack ' +
                    'and its timer lists may be incomplete; read the timers with forEach() if needed, then call clear()';
                assert.deepEqual([...new Set(rows.map((r) => r.message))], [want]);
            });
            test(key + ' A1 REAL: full recovery or refused at every depth', async (t) => {
                const r = (await result(key, null)).real;
                t.diagnostic(key + ' REAL ' + JSON.stringify(r.count) + ' of ' + DEPTHS);
                assert.equal(r.count.other, 0, 'first: ' + r.first);
                assert.equal(r.count.recovered + r.count.refused, DEPTHS);
                assert.ok(r.count.refused >= FLOOR, 'refused ' + r.count.refused + ' of ' + DEPTHS);
            });
            // Controls. Each one fails exactly the rows named.
            test(key + ' A1 control: drain CHECK removed', () => control(key, 'noDrainCheck', 'drain', ALL));
            test(key + ' A1 control: advance CHECK removed', () => control(key, 'noAdvanceCheck', 'adv0', ALL));
            test(key + ' A1 control: SET before the walk removed', () => control(key, 'noSetBeforeWalk', 'drain', ['entry']));
            test(key + ' A1 control: SET in CATCH removed',
                () => control(key, 'noSetInCatch', 'drain', ['restore', 'fn', 'remove']));
        }
        // The bit of the due bucket is clear after RESTORE and STRANDED cuts, set after ENTRY.
        test('CTW A1 control: CHECK moved after the bit test',
            () => control('CTW', 'checkAfterBitTest', 'drain', ['restore', 'fn', 'remove']));
    });
}

if (process.env[CHILD_ENV] !== undefined) await child(JSON.parse(process.env[CHILD_ENV]));
else suite();
