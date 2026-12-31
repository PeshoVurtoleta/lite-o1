/**
 * @zakkster/lite-o1 -- what a caller can do with a timer wheel after a stack overflow (node:test).
 *
 * A cut that may leave the lists incomplete stops the wheel: drainDue() and advance() are
 * REFUSED (a RangeError that starts "[lite-o1] <Class> is stopped") until clear(). The cuts and
 * the first refusal are in test/WheelStackOverflow.test.js (A1). Here:
 *
 *   A2  any cancel / schedule calls between the cut and the next drain change nothing about the
 *       refusal; no call is silent or endless.
 *   A3  clear() recovers, also 1000 times in a row, also when its own bitmap fill is cut.
 *   A4  a HierarchicalTimerWheel cascade cut anywhere keeps all six timers and is refused.
 *   A5  a callback that swallows the error of a nested drain does not hide the stop.
 *   A6  forEach, clear and schedule again brings every held timer back; peekNext() on a stopped
 *       CoarseTimerWheel.
 *   A7  with no overflow nothing is ever refused. These are regression pins: they pass on the
 *       build before the stop too, apart from the read of _torn.
 *
 * Cuts are injected at a method entry or on a loop turn, so counts are exact on any engine.
 * The controls are text mutants of the live O1.js. Every wheel and build runs in its own
 * detached child process (this file, re-run with an env var); its process group is killed at the
 * limit. A call that reads _next more than 1e4 times counts as endless.
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const CHILD_ENV = 'LITE_O1_WHEEL_RECOVERY_CHILD';
const LIVE = fileURLToPath(new URL('../O1.js', import.meta.url));
const KEYS = ['TW', 'HTW', 'CTW'];
const CLASSES = { TW: 'TimerWheel', HTW: 'HierarchicalTimerWheel', CTW: 'CoarseTimerWheel' };
const TIMERS = 6;
const CYCLES = 1000;
const READS = 10000;
const LIMIT = 60000;
const SHORT = 4000;       // the case that must hang, counted from ARMED
const NOW = 5;            // A6 starts here, so that "ticks left" differs from the stored tick
const WRAPS = [256, 16384, 1048576];

// ==== child side ==============================================================================

// TW gets 512 slots only where a long delay is needed (A7).
function make(M, key, slots = 16) {
    return key === 'TW' ? new M.TimerWheel(16, slots) : new M[CLASSES[key]](16);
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

// Count every read of _next (also next[undefined]).
function guard(w) {
    const real = w._next;
    let reads = 0;
    w._next = new Proxy(real, {
        get(t, p) {
            if (++reads > READS) throw new Error('endless');
            return t[p];
        },
        set(t, p, v) { t[p] = v; return true; },
    });
    return { reset: () => { reads = 0; }, off: () => { w._next = real; } };
}

// 'ok', 'stopped' (REFUSED), 'endless', or what else came out.
function act(key, g, f) {
    g.reset();
    try { f(); } catch (e) {
        const m = String(e && e.message);
        if (e instanceof RangeError && m.startsWith('[lite-o1] ' + CLASSES[key] + ' is stopped')) return 'stopped';
        return m === 'endless' ? 'endless' : 'error ' + m;
    }
    return 'ok';
}

function held(w) {
    const out = [];
    for (let id = 0; id < 16; id++) if (w.has(id)) out.push(id);
    return out.join(',');
}

// One injected cut on a wheel whose due list is ids 0..5. Returns whether the cut landed.
function cut(w, lane, k) {
    let fired = 0;
    if (lane === 'entry' || lane === 'restore') {
        const removeNode = w._removeNode;
        let removes = 0;
        w._removeNode = function (i) { removes++; removeNode.call(this, i); };
        let undo = lane === 'entry' ? trapNext(w, k) : null;
        try {
            w.drainDue(() => {
                fired++;
                if (lane === 'restore' && fired === 1) { undo = trapNext(w, k); boom(); }
            });
        } catch (e) { /* the cut */ }
        delete w._removeNode;
        return undo !== null && undo() && removes === fired;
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
        w.drainDue(() => {
            fired++;
            if (lane === 'fn' && fired === k) { hit = true; boom(); }
        });
    } catch (e) { /* the cut */ }
    delete w._restoreDrain;
    delete w._removeNode;
    return hit;
}

// The same cut points as A1.
function states(key) {
    const out = [];
    const htw = key === 'HTW';
    for (let k = 1; k <= (htw ? 6 : 5); k++) out.push(['entry', k]);
    for (let k = 1; k <= (htw ? 5 : 4); k++) out.push(['restore', k]);
    for (const lane of ['fn', 'remove']) for (let k = 1; k <= TIMERS; k++) out.push([lane, k]);
    return out;
}

function six(w) {
    for (let i = 0; i < TIMERS; i++) w.schedule(i, 0);
}

// ---- A2 --------------------------------------------------------------------------------------

const OPS = [];
for (let id = 0; id < TIMERS; id++) OPS.push(['cancel', id]);
OPS.push(['schedule', 10], ['schedule', 11]);

const SEQS = [[]];
for (let from = 0, len = 0; len < 3; len++) {
    const to = SEQS.length;
    for (let i = from; i < to; i++) for (const op of OPS) SEQS.push([...SEQS[i], op]);
    from = to;
}

function a2(M, key) {
    let runs = 0;
    let missed = 0;
    let silent = 0;
    let endless = 0;
    let first = null;
    for (const [lane, k] of states(key)) {
        for (const seq of SEQS) {
            const w = make(M, key);
            six(w);
            if (!cut(w, lane, k)) missed++;
            const g = guard(w);
            const seen = [];
            const late = [];
            const fn = (id) => { late.push(id); };
            for (const [name, id] of seq) {
                const r = act(key, g, () => { if (name === 'cancel') w.cancel(id); else w.schedule(id, 0); });
                if (r !== 'ok') seen.push(name + ' ' + r);
            }
            for (let i = 0; i < 2; i++) {
                const d = act(key, g, () => w.drainDue(fn));
                const a = act(key, g, () => w.advance(1));
                if (d !== 'stopped') seen.push('drainDue ' + d);
                if (a !== 'stopped') seen.push('advance ' + a);
            }
            if (late.length !== 0) seen.push('fired ' + late);
            runs++;
            if (seen.some((s) => s.endsWith(' endless'))) endless++;
            else if (seen.length !== 0) silent++;
            if (seen.length !== 0 && first === null) {
                first = lane + ' ' + k + ' [' + seq.map((o) => o.join(' ')).join(', ') + '] ' + seen.join('; ');
            }
        }
    }
    return { runs, missed, silent, endless, first };
}

// The one case that really loops on a wheel without the drain CHECK. No read counter here.
function hang(M, say) {
    const w = new M.TimerWheel(16, 16);
    six(w);
    const undo = trapNext(w, 3);
    try { w.drainDue(() => {}); } catch (e) { /* the cut */ }
    const hit = undo();
    w.schedule(10, 0);
    w.cancel(1);
    w.cancel(2);
    say('ARMED');
    return { hit, drain: act('TW', { reset() {} }, () => w.drainDue(() => {})) };
}

// ---- A3 --------------------------------------------------------------------------------------

const FRESH = [8, 9, 10, 11, 12, 13];

// After the cut: clear(), refill, drain. null = all as it should be.
function refill(key, w) {
    const g = guard(w);
    const log = [];
    let r = act(key, g, () => w.clear());
    if (r === 'ok') r = act(key, g, () => { for (const id of FRESH) w.schedule(id, 0); });
    if (r === 'ok') r = act(key, g, () => w.drainDue((id) => { log.push(id); }));
    g.off();
    if (r === 'ok' && log.join() === FRESH.join() && w.size === 0) return null;
    return r + ' fired ' + log + ' size ' + w.size;
}

function a3(M, key) {
    const rows = [];
    const all = states(key);
    for (const [lane, k] of all) {
        const w = make(M, key);
        six(w);
        const hit = cut(w, lane, k);
        rows.push({ id: lane + ' ' + k, hit, bad: refill(key, w) });
    }
    const w = make(M, key);
    const cycles = { n: 0, bad: 0, first: null };
    for (let i = 0; i < CYCLES; i++) {
        const [lane, k] = all[i % all.length];
        six(w);
        const hit = cut(w, lane, k);
        const bad = hit ? refill(key, w) : 'no cut';
        cycles.n++;
        if (bad !== null) {
            cycles.bad++;
            if (cycles.first === null) cycles.first = 'cycle ' + i + ' ' + lane + ' ' + k + ': ' + bad;
            w.clear();
        }
    }
    return { rows, cycles, fill: key === 'CTW' ? cutFill(M) : null };
}

// clear() cut at its bitmap fill: the wheel is as it was before the call.
function cutFill(M) {
    const w = make(M, 'CTW');
    w.schedule(0, 3);
    w.schedule(1, 0);
    w._bits.fill = function () { delete this.fill; boom(); };
    const g = guard(w);
    const threw = act('CTW', g, () => w.clear());
    const size = w.size;
    const log = [];
    const calls = [];
    const fn = (id) => { log.push(id + '@' + w.now); };
    for (let t = 0; t <= 3; t++) {
        calls.push(act('CTW', g, () => w.drainDue(fn)));
        if (t < 3) calls.push(act('CTW', g, () => w.advance(1)));
    }
    const first = log.join();
    const left = w.size;
    log.length = 0;
    calls.push(act('CTW', g, () => w.clear()));
    calls.push(act('CTW', g, () => { w.schedule(8, 0); w.drainDue(fn); }));
    return { threw, size, calls: [...new Set(calls)], first, left, second: log.join(), end: w.size };
}

// ---- A4 --------------------------------------------------------------------------------------

// Throw at entry k of method `name`.
function trapEntry(w, name, k) {
    const real = w[name];
    let calls = 0;
    let hit = false;
    w[name] = function (...a) {
        if (++calls === k) { hit = true; boom(); }
        return real.apply(this, a);
    };
    return () => { delete w[name]; return hit; };
}

// Cascades entered at tick W: level 1; then also level 2; then also level 3.
function cascadePoints(levels) {
    const out = [];
    for (let k = 1; k <= levels; k++) out.push(['_cascade', 'cascade', k]);
    for (let k = 1; k <= TIMERS; k++) out.push(['_fileByDelta', 'file', k]);
    for (let k = 1; k <= TIMERS; k++) out.push(['_linkTail', 'link', k]);
    for (let k = 1; k <= TIMERS; k++) out.push([null, 'turn', k]); // the _next read of each loop turn
    return out;
}

function a4(M) {
    const rows = [];
    WRAPS.forEach((W, n) => {
        for (const [name, label, k] of cascadePoints(n + 1)) {
            const w = make(M, 'HTW');
            for (let i = 0; i < TIMERS; i++) w.schedule(i, W + 3 * i);
            w.advance(W - 1);
            const undo = name === null ? trapNext(w, k) : trapEntry(w, name, k);
            try { w.advance(1); } catch (e) { /* the cut */ }
            const hit = undo();
            const g = guard(w);
            const now = w.now;
            const before = held(w);
            const expiry = [];
            w.forEach((id, e) => { expiry[id] = e; });
            const late = [];
            const drain = act('HTW', g, () => w.drainDue((id) => { late.push(id); }));
            const adv0 = act('HTW', g, () => w.advance(0));
            const adv1 = act('HTW', g, () => w.advance(1));
            rows.push({ id: W + ' ' + label + ' ' + k, hit, now, held: before, expiry: expiry.join(),
                drain, adv0, adv1, after: held(w), late: late.join() });
        }
    });
    return rows;
}

// ---- A5 --------------------------------------------------------------------------------------

function a5(M, key) {
    const out = {};
    for (const variant of ['returns', 'throws', 'clears', 'goesOn']) {
        const w = make(M, key);
        w.schedule(0, 0);
        if (variant === 'goesOn') w.schedule(4, 3); // not due: must not fire early
        const g = { reset() {} };
        const fired = [];
        let undo = null;
        let hit = false;
        let swallowed = null;
        const outer = act(key, g, () => w.drainDue((id) => {
            fired.push(id);
            if (id !== 0) return;
            w.schedule(1, 0);
            w.schedule(2, 0);
            w.schedule(3, 0);
            try {
                // The nested callback throws; the walk that puts the rest back is cut at read 1.
                // goesOn: _restoreDrain is cut at entry instead, so the list stays as it was.
                w.drainDue((y) => { fired.push(y); if (variant === 'goesOn') w._restoreDrain = () => { hit = true; boom(); }; else undo = trapNext(w, 1); boom(); });
            } catch (e) {
                swallowed = e.message;
            }
            if (variant === 'goesOn') delete w._restoreDrain; else hit = undo !== null && undo();
            if (variant === 'throws') throw new Error('own');
            if (variant === 'clears') { w.clear(); w.schedule(9, 0); }
        }));
        const counter = guard(w);
        const before = held(w);
        const late = [];
        const next = act(key, counter, () => w.drainDue((id) => { late.push(id); }));
        out[variant] = { hit, swallowed, outer, fired: fired.join(), held: before, next, late: late.join(), after: held(w) };
    }
    return out;
}

// ---- A6 --------------------------------------------------------------------------------------

// Timers that are not due: [id, delay].
const LATER = { TW: [[6, 3], [7, 15]], HTW: [[6, 3], [7, 300], [8, 20000]], CTW: [[6, 3], [7, 7], [8, 100]] };

function stopped(M, key, lane, k) {
    const w = make(M, key);
    w.advance(NOW);
    six(w);
    for (const [id, delay] of LATER[key]) w.schedule(id, delay);
    const hit = cut(w, lane, k);
    return { w, hit };
}

function a6(M, key) {
    const rows = [];
    for (const [lane, k] of states(key)) {
        const { w, hit } = stopped(M, key, lane, k);
        const g = guard(w);
        const refused = act(key, g, () => w.drainDue(() => {}));
        const before = held(w);
        const taken = [];
        w.forEach((id, at) => {
            // TimerWheel gives the slot; slot === slots is the DRAINING list, which was due.
            const left = key !== 'TW' ? at - w.now : at === w.slots ? 0 : (at - w.now) & (w.slots - 1);
            taken.push([id, left]);
        });
        const fires = [];
        const fn = (id) => { fires.push([id, w.now]); };
        let r = act(key, g, () => {
            w.clear();
            for (const [id, left] of taken) w.schedule(id, left);
        });
        for (let t = 0; r === 'ok' && t <= 21000 && w.size !== 0; t++) {
            r = act(key, g, () => { w.drainDue(fn); w.advance(1); });
        }
        rows.push({ id: lane + ' ' + k, hit, refused, held: before, end: r, size: w.size, fires });
    }
    return { rows, peek: key === 'CTW' ? peek(M) : null, far: key === 'CTW' ? far(M) : null };
}

function peek(M) {
    const read = (w) => { try { return w.peekNext(); } catch (e) { return 'threw ' + e.message; } };
    return states('CTW').map(([lane, k]) => {
        const { w, hit } = stopped(M, 'CTW', lane, k);
        const g = guard(w);
        const torn = read(w);
        for (let id = 0; id < 16; id++) { g.reset(); w.cancel(id); }
        return { id: lane + ' ' + k, hit, torn, size: w.size, empty: read(w) };
    });
}

// A delay of maxDelay rounds up, so fireAt - now is past maxDelay. The README recipe takes the
// smaller of the two.
function far(M) {
    const w = make(M, 'CTW');
    w.advance(NOW);
    w.schedule(0, 0);
    w.schedule(1, w.maxDelay);
    const deadline = NOW + w.maxDelay;
    const hit = cut(w, 'fn', 1);
    const g = guard(w);
    const refused = act('CTW', g, () => w.drainDue(() => {}));
    const now = w.now;
    const taken = [];
    w.forEach((id, fireAt) => { taken.push([id, fireAt - now]); });
    w.clear();
    let plain = 'ok';
    try { w.schedule(taken[0][0], taken[0][1]); } catch (e) { plain = String(e.message).slice(0, 9); }
    const afterPlain = w.size;
    const recipe = act('CTW', g, () => { for (const [id, left] of taken) w.schedule(id, Math.min(left, w.maxDelay)); });
    return { hit, refused, maxDelay: w.maxDelay, taken: taken.map(([id]) => id).join(),
        over: taken[0][1] > w.maxDelay, plain, afterPlain, recipe, size: w.size,
        notEarly: w.fireTimeOf(1) >= deadline - now };
}

// ---- A7 --------------------------------------------------------------------------------------

const PLAIN = ['plain', 'throwMid', 'throwLast', 'past256'];

function a7(M, key) {
    const out = {};
    for (const name of PLAIN) {
        const w = make(M, key, 512);
        const g = guard(w);
        const log = [];
        const calls = [];
        let torn = 0;          // times _torn was not false
        const look = () => { if (w._torn !== false) torn++; };
        const call = (f) => { calls.push(act(key, g, f)); look(); };
        let throwAt = 0;
        let count = 0;
        const fn = (id) => {
            look();
            log.push(id + '@' + w.now);
            if (++count === throwAt) throw new Error('user');
        };
        look();
        if (name === 'past256') {
            const at = key === 'CTW' ? 304 : 300;     // CTW rounds 300 up to a multiple of 8
            call(() => w.schedule(0, 300));
            call(() => w.advance(at));
            call(() => w.drainDue(fn));
            call(() => w.advance(1));
        } else {
            call(() => six(w));
            throwAt = name === 'throwMid' ? 3 : name === 'throwLast' ? TIMERS : 0;
            call(() => w.drainDue(fn));
            throwAt = 0;
        }
        call(() => w.schedule(10, 0));
        call(() => w.drainDue(fn));
        call(() => w.advance(1));
        out[name] = { calls: calls.join('|'), log: log.join(), size: w.size, torn };
    }
    return out;
}

// ---- child entry -----------------------------------------------------------------------------

async function child({ build, key, jobs }) {
    new Worker('setTimeout(() => process.kill(process.pid, "SIGKILL"), ' + 2 * LIMIT + ');', { eval: true }).unref();
    const say = (s) => writeSync(1, s + '\n');
    const M = await import(pathToFileURL(build).href);
    if (jobs[0] !== 'hang') say('ARMED');
    const run = { a2, a3, a4, a5, a6, a7 };
    const out = {};
    for (const job of jobs) {
        try {
            out[job] = job === 'hang' ? hang(M, say) : run[job](M, key);
        } catch (e) {
            out[job] = { error: String(e && e.stack) };
        }
    }
    say('RESULT ' + JSON.stringify(out));
}

// ==== parent side =============================================================================

// Statement texts, frozen by the spec.
const SET = 'this._torn = true;';
const UNSET = 'this._torn = false;';
const EARLY = '{ this._torn = false; return; }';
const catchText = (arg) => 'if (!this._torn) { this._torn = true; this._restoreDrain(' + arg + '); }';
const argOf = (key) => (key === 'CTW' ? 'flat' : 'slot');
const DRAIN = (key) => (key === 'CTW' ? '_drainBucket(flat, fn) {' : 'drainDue(fn) {');
const CHECK = 'if (this._torn) return this._tornState();';
const RESTORE_DRAIN = (key) => '_restoreDrain(' + argOf(key) + ') {';
const ADVANCE = 'advance(ticks = 1) {';

// An edit: [method header, exact text, replacement, text to leave alone]. Each text must occur
// once inside that method of that class.
const EDITS = {
    noDrainCheck: (key) => [[DRAIN(key), CHECK, '']],
    clearNoUnset: () => [['clear() {', UNSET, '']],
    clearOldOrder: () => [
        ['clear() {', 'this._bits.fill(0);', ''],
        ['clear() {', 'this._now = 0;', 'this._now = 0;\n        this._bits.fill(0);'],
    ],
    noWrapSet: () => [[ADVANCE, SET, '']],
    setInCascade: () => [[ADVANCE, SET, ''], ['_cascade(srcList) {', '{', '{\n        ' + SET]],
    catchNoTest: (key) => [[DRAIN(key), catchText(argOf(key)),
        '{ this._torn = true; this._restoreDrain(' + argOf(key) + '); }']],
    noPeekTorn: () => [['peekNext() {', 'if (this._torn) return this._peekTorn();', '']],
    noDrainUnset: (key) => [[DRAIN(key), UNSET, '']],
    noEarlyUnset: (key) => [[RESTORE_DRAIN(key), EARLY, '{ return; }']],
    noRestoreUnset: (key) => [[RESTORE_DRAIN(key), UNSET, '', EARLY]],
    noWrapUnset: () => [[ADVANCE, UNSET, '']],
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
        // '{' alone is the method's opening brace: the first one.
        if (find !== '{') once(body, find, CLASSES[key] + ' ' + header);
        body = body.replace(find, put);
        if (keep !== undefined) body = body.replace('\u0000', keep);
        src = src.slice(0, from) + body + src.slice(to);
    }
    if (tmp === null) tmp = mkdtempSync(join(tmpdir(), 'lite-o1-wheel-recovery-'));
    const path = join(tmp, key + '-' + name + '.mjs');
    writeFileSync(path, src);
    return path;
}

const groups = new Set();
const killGroup = (pid) => { try { process.kill(-pid, 'SIGKILL'); } catch (e) { /* gone */ } };

// `limit` runs from ARMED, so a slow process start never counts against the case.
function spawnChild(job, limit) {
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
        let timer = setTimeout(kill, LIMIT);
        let armed = false;
        p.stderr.on('data', (d) => { err += d; });
        p.stdout.on('data', (d) => {
            out += d;
            if (!armed && out.includes('ARMED\n')) {
                armed = true;
                clearTimeout(timer);
                timer = setTimeout(kill, limit);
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

const LIVE_JOBS = { TW: ['a2', 'a3', 'a5', 'a6', 'a7'], HTW: ['a2', 'a3', 'a4', 'a5', 'a6', 'a7'], CTW: ['a2', 'a3', 'a5', 'a6', 'a7'] };

// One child per wheel for the live build, one per mutant.
async function result(key, job, mutant) {
    const id = key + ' ' + (mutant ? mutant + ' ' + job : 'live');
    if (!runs.has(id)) {
        const spec = { build: mutant ? mutantPath(key, mutant) : LIVE, key, jobs: mutant ? [job] : LIVE_JOBS[key] };
        runs.set(id, spawnChild(spec, LIMIT));
    }
    const r = await runs.get(id);
    assert.equal(r.timedOut, false, id + ' timed out (armed ' + r.armed + ')');
    assert.ok(r.armed && r.result !== null, id + ' gave no result, exit ' + r.code + ': ' + r.err);
    const out = r.result[job];
    assert.equal(out.error, undefined, id + ': ' + out.error);
    return out;
}

const rowIds = (key, lanes) => states(key).filter(([l]) => lanes.includes(l)).map(([l, k]) => l + ' ' + k);
const ALL = ['entry', 'restore', 'fn', 'remove'];

// Due ids still held after the cut, by lane (see A1), then the ids that were not due.
function wantHeld(key, lane, k) {
    const from = lane === 'entry' ? 0 : lane === 'restore' ? 1 : lane === 'fn' ? k : k - 1;
    return [0, 1, 2, 3, 4, 5].slice(from);
}

// Ticks left for the ids that were not due, from tick NOW. CoarseTimerWheel: delay 100 at tick 5
// is due at ceil(105 / 8) * 8 = 112, so 107 ticks are left.
const LEFT = { TW: { 6: 3, 7: 15 }, HTW: { 6: 3, 7: 300, 8: 20000 }, CTW: { 6: 3, 7: 7, 8: 107 } };

function checkRecipe(key, row, lane, k) {
    const left = new Map(wantHeld(key, lane, k).map((id) => [id, 0]));
    for (const [id, t] of Object.entries(LEFT[key])) left.set(Number(id), t);
    assert.equal(row.hit, true, row.id);
    assert.equal(row.refused, 'stopped', row.id);
    assert.equal(row.held, [...left.keys()].join(), row.id);
    assert.equal(row.end, 'ok', row.id);
    assert.equal(row.size, 0, row.id);
    assert.deepEqual(row.fires.map(([id]) => id).sort((a, b) => a - b), [...left.keys()], row.id);
    for (const [id, t] of row.fires) {
        // CoarseTimerWheel may round a new delay over 63 up to the next multiple of 8.
        if (key === 'CTW' && left.get(id) > 63) assert.ok(t >= left.get(id) && t < left.get(id) + 8, row.id + ' id ' + id + ' @' + t);
        else assert.equal(t, left.get(id), row.id + ' id ' + id);
    }
}

function wantA4() {
    const out = [];
    WRAPS.forEach((W, n) => {
        const ids = '0,1,2,3,4,5';
        const expiry = [0, 1, 2, 3, 4, 5].map((i) => W + 3 * i).join();
        for (const [, label, k] of cascadePoints(n + 1)) {
            out.push({ id: W + ' ' + label + ' ' + k, hit: true, now: W, held: ids, expiry,
                drain: 'stopped', adv0: 'stopped', adv1: 'stopped', after: ids, late: '' });
        }
    });
    return out;
}

const a4NotRefused = (rows) => rows.filter((r) => r.drain !== 'stopped').map((r) => r.id);

// The nested drain fires timer 1 before it throws, so timers 2 and 3 are the ones left.
const SWALLOW = { hit: true, swallowed: 'injected', fired: '0,1' };
function wantA5(key) {
    return {
        // CoarseTimerWheel goes on to its coarser levels, where the drain check refuses.
        returns: { ...SWALLOW, outer: key === 'CTW' ? 'stopped' : 'ok', held: '2,3', next: 'stopped', late: '', after: '2,3' },
        throws: { ...SWALLOW, outer: 'error own', held: '2,3', next: 'stopped', late: '', after: '2,3' },
        clears: { ...SWALLOW, outer: 'ok', held: '9', next: 'ok', late: '9', after: '' },
        // An outer drain that is already running may fire the due timers it holds, once each,
        // never early; the next call refuses.
        goesOn: { hit: true, swallowed: 'injected', outer: key === 'CTW' ? 'stopped' : 'ok', fired: '0,1,2,3', held: '4', next: 'stopped', late: '', after: '4' },
    };
}

function wantA7(key) {
    const at = key === 'CTW' ? 304 : 300;
    const six = (now) => [0, 1, 2, 3, 4, 5].map((i) => i + '@' + now);
    const thrown = 'ok|error user|ok|ok|ok';
    return {
        plain: { calls: 'ok|ok|ok|ok|ok', log: [...six(0), '10@0'].join(), size: 0, torn: 0 },
        // The rest of a thrown drain is at the front of the slot, ahead of timer 10.
        throwMid: { calls: thrown, log: [...six(0), '10@0'].join(), size: 0, torn: 0 },
        throwLast: { calls: thrown, log: [...six(0), '10@0'].join(), size: 0, torn: 0 },
        past256: { calls: 'ok|ok|ok|ok|ok|ok|ok', log: ['0@' + at, '10@' + (at + 1)].join(), size: 0, torn: 0 },
    };
}

async function a7Control(key, mutant, failing) {
    const got = await result(key, 'a7', mutant);
    const want = wantA7(key);
    const bad = PLAIN.filter((n) => JSON.stringify(got[n]) !== JSON.stringify(want[n]));
    assert.deepEqual(bad, failing);
}

function suite() {
    after(() => {
        for (const pid of groups) killGroup(pid);
        if (tmp !== null) rmSync(tmp, { recursive: true, force: true });
    });

    describe('timer wheel after a stack overflow', { concurrency: true }, () => {
        for (const key of KEYS) {
            // 1 + 8 + 64 + 512 = 585 sequences per cut.
            test(key + ' A2: calls after a cut change nothing about the refusal', async () => {
                const r = await result(key, 'a2');
                assert.deepEqual(r, { runs: states(key).length * 585, missed: 0, silent: 0, endless: 0, first: null });
            });

            // Regression pin: clear() also recovered before the stop.
            test(key + ' A3: clear() recovers from every cut', async () => {
                const r = await result(key, 'a3');
                assert.deepEqual(r.rows, rowIds(key, ALL).map((id) => ({ id, hit: true, bad: null })));
            });
            // Regression pin: clear() also recovered before the stop.
            test(key + ' A3: 1000 cut / clear / refill cycles on one wheel', async () => {
                const r = await result(key, 'a3');
                assert.deepEqual(r.cycles, { n: CYCLES, bad: 0, first: null });
            });
            test(key + ' A3 control: UNSET removed from clear()', async () => {
                const r = await result(key, 'a3', 'clearNoUnset');
                assert.deepEqual(r.rows.filter((x) => x.bad !== null).map((x) => x.id), rowIds(key, ALL));
                assert.equal(r.cycles.bad, CYCLES);
            });

            test(key + ' A5: a swallowed nested cut still stops the wheel', async () => {
                assert.deepEqual(await result(key, 'a5'), wantA5(key));
            });
            test(key + ' A5 control: CATCH without its _torn test', async () => {
                const r = await result(key, 'a5', 'catchNoTest');
                assert.equal(r.throws.hit, true);
                assert.equal(r.throws.next, 'ok');
            });

            test(key + ' A6: forEach, clear, schedule again', async () => {
                const { rows } = await result(key, 'a6');
                assert.equal(rows.length, states(key).length);
                states(key).forEach(([lane, k], i) => checkRecipe(key, rows[i], lane, k));
            });

            // Regression pin (apart from the read of _torn).
            test(key + ' A7: no overflow, nothing is refused', async () => {
                assert.deepEqual(await result(key, 'a7'), wantA7(key));
            });
            test(key + ' A7 control: drain UNSET removed', () => a7Control(key, 'noDrainUnset', PLAIN));
            test(key + ' A7 control: _restoreDrain early-exit UNSET removed',
                () => a7Control(key, 'noEarlyUnset', ['throwLast']));
            test(key + ' A7 control: _restoreDrain last UNSET removed',
                () => a7Control(key, 'noRestoreUnset', ['throwMid']));
        }
        test('HTW A7 control: wrap UNSET removed', () => a7Control('HTW', 'noWrapUnset', ['past256']));

        test('CTW A3: clear() cut at its bitmap fill changes nothing', async () => {
            const r = await result('CTW', 'a3');
            assert.deepEqual(r.fill, { threw: 'error injected', size: 2, calls: ['ok'], first: '1@0,0@3', left: 0, second: '8@0', end: 0 });
        });
        test('CTW A3 control: the old statement order in clear()', async () => {
            const r = await result('CTW', 'a3', 'clearOldOrder');
            assert.equal(r.fill.threw, 'error injected');
            assert.equal(r.fill.size, 0);
        });

        test('HTW A4: a cut cascade keeps all six timers and is refused', async () => {
            assert.deepEqual(await result('HTW', 'a4'), wantA4());
        });
        test('HTW A4 control: SET removed from the wrap block', async () => {
            const rows = await result('HTW', 'a4', 'noWrapSet');
            assert.deepEqual(a4NotRefused(rows), wantA4().map((r) => r.id));
        });
        // Only a cut at the first _cascade entry comes before the moved SET.
        test('HTW A4 control: SET moved to the start of _cascade', async () => {
            const rows = await result('HTW', 'a4', 'setInCascade');
            assert.deepEqual(a4NotRefused(rows), WRAPS.map((W) => W + ' cascade 1'));
        });

        test('CTW A6: peekNext() on a stopped wheel is now, and -1 once empty', async () => {
            const { peek: rows } = await result('CTW', 'a6');
            assert.deepEqual(rows, rowIds('CTW', ALL).map((id) => ({ id, hit: true, torn: NOW, size: 0, empty: -1 })));
        });
        test('CTW A6 control: the _peekTorn line removed', async () => {
            const { peek: rows } = await result('CTW', 'a6', 'noPeekTorn');
            const wrong = rows.filter((r) => r.torn !== NOW).map((r) => r.id);
            assert.deepEqual(wrong, rowIds('CTW', ['restore', 'fn', 'remove']));
        });

        test('CTW A6: the recipe near the largest delay', async () => {
            const { far: r } = await result('CTW', 'a6');
            // maxDelay is 62 x 2^24 - 1. 'plain' is fireAt - now with no Math.min: the control.
            assert.deepEqual(r, { hit: true, refused: 'stopped', maxDelay: 62 * 2 ** 24 - 1, taken: '1', over: true,
                plain: '[lite-o1]', afterPlain: 0, recipe: 'ok', size: 1, notEarly: true });
        });

        const hangCase = (mutant) => spawnChild(
            { build: mutant ? mutantPath('TW', mutant) : LIVE, key: 'TW', jobs: ['hang'] }, mutant ? SHORT : LIMIT);
        test('TW A2: the real-hang case is refused', async () => {
            const r = await hangCase(null);
            assert.equal(r.timedOut, false, 'HUNG (armed ' + r.armed + ')');
            assert.ok(r.result !== null, 'no result: ' + r.err);
            assert.deepEqual(r.result.hang, { hit: true, drain: 'stopped' });
        });
        test('TW A2 control: without the drain CHECK the same case hangs', async () => {
            const r = await hangCase('noDrainCheck');
            assert.deepEqual({ armed: r.armed, timedOut: r.timedOut, result: r.result },
                { armed: true, timedOut: true, result: null }, r.err);
            assert.ok((await result('TW', 'a2', 'noDrainCheck')).endless > 0);
        });
    });
}

if (process.env[CHILD_ENV] !== undefined) await child(JSON.parse(process.env[CHILD_ENV]));
else suite();
