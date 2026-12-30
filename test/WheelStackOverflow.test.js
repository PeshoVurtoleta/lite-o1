/**
 * @zakkster/lite-o1 -- a timer wheel drain that runs out of stack (node:test).
 *
 * drainDue() moves the due list to a DRAINING list and fires from it. A stack overflow can cut
 * that work anywhere there is a call or a loop. The state left behind is read afterwards, at
 * normal stack depth:
 *
 *   INTACT   every held node is on the live slot chain, DRAINING not live. Every held timer
 *            fires once; at most one timer was removed without firing.
 *   STRANDED timers are left live in the DRAINING list. With a timer due, the next drain must
 *            refuse and advance refuses too; clear() must recover. With nothing due, drainDue
 *            is a no-op and only TimerWheel.advance refuses: advance on the other two wheels
 *            moves on without an error (existing behavior, not a promise).
 *   ENTRY    cut in the relabel walk before anything fired. CoarseTimerWheel heals itself.
 *            TimerWheel and HierarchicalTimerWheel can lose timers without an error.
 *   RESTORE  cut in the walk that puts the due list back after a throw. All three wheels lose
 *            timers without an error when cut there. How often a real overflow lands in this
 *            walk depends on the caller's frame sizes; so far only seen on
 *            HierarchicalTimerWheel.
 *   OTHER    anything else: a failure.
 *
 * The silent losses in ENTRY and RESTORE are a known defect, not a promise. A fix must turn the
 * pinned INJ rows for them into refusals or full recovery.
 *
 * Lane INJ throws at chosen points (exact counts on any engine). Lane REAL overflows the real
 * stack at 400 start depths. The must-fail controls are text mutants of the live O1.js whose
 * entry guard trusts a flag (or nothing) instead of reading the DRAINING list. Every wheel
 * runs in a child process (this file, re-run with an env var) under a time limit.
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHILD_ENV = 'LITE_O1_WHEEL_OVERFLOW_CHILD';
const LIVE = fileURLToPath(new URL('../O1.js', import.meta.url));
const KEYS = ['TW', 'HTW', 'CTW'];
const CLASSES = { TW: 'TimerWheel', HTW: 'HierarchicalTimerWheel', CTW: 'CoarseTimerWheel' };
const NIL = 0xFFFFFFFF;
const TIMERS = 6;          // all due now, so all in slot 0
const DEPTHS = 400;
const FLOOR = 10;          // REAL only shows that a real overflow reaches the state
const LIMIT = 60000;

// ==== child side ==============================================================================

function make(M, key) {
    const w = key === 'TW' ? new M.TimerWheel(16, 16) : new M[CLASSES[key]](16);
    for (let i = 0; i < TIMERS; i++) w.schedule(i, 0);
    return w;
}

// The head array, label array and DRAINING list id of one wheel.
function parts(w, key) {
    if (key === 'TW') return { head: w._sHead, lab: w._slotOf, D: w._slots };
    return { head: w._head, lab: key === 'HTW' ? w._listOf : w._bucketOf, D: w._head.length - 1 };
}

// The labels along the chain that starts at node `from`, at most size + 1 of them.
function chain(w, lab, from) {
    const out = [];
    for (let i = from; i !== NIL && i < w.size && out.length <= w.size; i = w._next[i]) out.push(lab[i]);
    return out;
}

function classify(w, key, fired) {
    const { head, lab, D } = parts(w, key);
    const d = head[D];
    if (d < w.size && lab[d] === D) return 'STRANDED';
    if (d < w.size && lab[d] === 0 && head[0] === NIL) return 'RESTORE';
    if (w.size === 0) return 'INTACT';
    const labels = chain(w, lab, head[0]);
    const bit = key !== 'CTW' || (w._bits[0] & 1) === 1;
    if (bit && labels.length === w.size && labels.every((x) => x === 0)) return 'INTACT';
    if (fired === 0 && w.size === TIMERS && d === NIL && head[0] === 0 && labels.length === TIMERS) {
        let k = 0;
        while (k < TIMERS && labels[k] === D) k++;
        const max = key === 'HTW' ? TIMERS : TIMERS - 1;
        if (k >= 1 && k <= max && labels.slice(k).every((x) => x === 0)) return 'ENTRY';
    }
    return 'OTHER';
}

function thrown(f) {
    try { f(); } catch (e) { return String(e && e.message); }
    return null;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Read the state, then use the wheel as a caller would. firedIn = ids fired during the fault.
function recover(w, key, firedIn) {
    const state = classify(w, key, firedIn.length);
    const held = [];
    for (let id = 0; id < TIMERS; id++) if (w.has(id)) held.push(id);
    const log = [];
    const g = (id) => { log.push(id); };
    const bad = [];
    let silent = false;
    if (state === 'INTACT') {
        if (TIMERS - held.length - firedIn.length > 1) bad.push('more than one timer removed without firing');
        const e = thrown(() => w.drainDue(g));
        if (e !== null) bad.push('drain threw ' + e);
        if (!same([...log].sort((a, b) => a - b), held)) bad.push('held ' + held + ' fired ' + log);
        if (w.size !== 0) bad.push('size ' + w.size);
    } else if (state === 'STRANDED') {
        if (key === 'TW' && !/in-flight drainDue/.test(String(thrown(() => w.advance(1))))) bad.push('advance passed stranded timers');
        w.schedule(10, 0);
        const e = thrown(() => w.drainDue(g));
        silent = e === null && held.some((id) => w.has(id));
        if (e === null || !/^\[lite-o1\] .*drainDue\(\) while an earlier drain is unfinished/.test(e)) {
            bad.push('drain did not refuse: ' + e);
        }
        if (log.length !== 0) bad.push('fired ' + log);
        if (!held.every((id) => w.has(id))) bad.push('a held timer is gone');
        const a = thrown(() => w.advance(1));
        if (a === null || !a.startsWith('[lite-o1]')) bad.push('advance did not refuse: ' + a);
        w.clear();
        const fresh = [8, 9, 10, 11, 12, 13];
        log.length = 0;
        const c = thrown(() => {
            for (const id of fresh) w.schedule(id, 0);
            w.drainDue(g);
        });
        if (c !== null || !same(log, fresh) || w.size !== 0) bad.push('after clear(): ' + c + ' fired ' + log);
    } else if (state === 'ENTRY' || state === 'RESTORE') {
        w.schedule(10, 0);
        const e = thrown(() => w.drainDue(g));
        if (e !== null) bad.push('drain threw ' + e);
        silent = held.some((id) => w.has(id));
        if (state === 'ENTRY' && key === 'CTW' && (!same(log, [...held, 10]) || w.size !== 0)) {
            bad.push('CoarseTimerWheel did not heal: fired ' + log + ' size ' + w.size);
        }
    } else {
        bad.push('unknown state');
    }
    return { state, bad, silent, log, stay: w.size };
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
    });
    return () => { w._next = real; return hit; };
}

function inject(M, key) {
    const stranded = { hits: 0, bad: 0, first: null };
    const entry = [];
    const restore = [];
    const stray = [];

    // STRANDED: fn throws at timer k, or _removeNode throws at call k; _restoreDrain throws too.
    for (const where of ['fn', 'remove']) {
        for (let k = 1; k <= TIMERS + 1; k++) {
            const w = make(M, key);
            const fired = [];
            let calls = 0;
            let hit = false;
            w._restoreDrain = boom;
            if (where === 'remove') {
                const real = w._removeNode;
                w._removeNode = function (i) {
                    if (++calls === k) { hit = true; boom(); }
                    real.call(this, i);
                };
            }
            thrown(() => w.drainDue((id) => {
                fired.push(id);
                if (where === 'fn' && fired.length === k) { hit = true; boom(); }
            }));
            delete w._restoreDrain;
            delete w._removeNode;
            if (!hit) continue;
            const r = recover(w, key, fired);
            if (r.state === 'STRANDED') {
                stranded.hits++;
                if (r.bad.length !== 0) {
                    stranded.bad++;
                    if (stranded.first === null) stranded.first = r.bad.join('; ');
                }
            } else if (r.bad.length !== 0) {
                stray.push(where + ' ' + k + ' ' + r.state + ': ' + r.bad.join('; '));
            }
        }
    }

    // ENTRY: the relabel walk before anything fires. RESTORE: the walk after fn threw.
    // Only a cut inside a walk counts. A trap that first hits in _removeNode is skipped: that
    // method has no call and no loop, so a stack overflow cannot cut it in the middle.
    for (const lane of ['entry', 'restore']) {
        for (let k = 1; k <= TIMERS + 2; k++) {
            const w = make(M, key);
            const fired = [];
            const removeNode = w._removeNode;
            let removes = 0;
            w._removeNode = function (i) { removes++; removeNode.call(this, i); };
            let undo = lane === 'entry' ? trapNext(w, k) : null;
            thrown(() => w.drainDue((id) => {
                fired.push(id);
                if (lane === 'restore' && fired.length === 1) { undo = trapNext(w, k); boom(); }
            }));
            delete w._removeNode;
            if (undo === null || !undo() || removes !== fired.length) continue;
            const r = recover(w, key, fired);
            (lane === 'entry' ? entry : restore).push({ k, state: r.state, fired: r.log.join(','), stay: r.stay });
            if (r.bad.length !== 0) stray.push(lane + ' ' + k + ' ' + r.state + ': ' + r.bad.join('; '));
        }
    }
    return { stranded, entry, restore, stray };
}

// Overflow the real stack. From the deepest frames upward, drainDue is tried until it either
// returns or leaves a changed state. Only inline reads there: a helper call would overflow too.
function climb(M, key, pad) {
    const w = make(M, key);
    const { head, lab, D } = parts(w, key);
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
                    if (n !== 0 || w._size !== TIMERS || lab[0] !== 0 || head[D] !== NIL) stop = true;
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
    const count = { INTACT: 0, STRANDED: 0, ENTRY: 0, RESTORE: 0, OTHER: 0 };
    let silent = 0;          // every wheel left with a held timer that no refusal reports
    let silentOutside = 0;   // the same, in states other than ENTRY and RESTORE
    const bad = {};
    for (let pad = 0; pad < DEPTHS; pad++) {
        const { w, fired } = climb(M, key, pad);
        const r = recover(w, key, fired);
        count[r.state]++;
        if (r.silent) {
            silent++;
            if (r.state !== 'ENTRY' && r.state !== 'RESTORE') silentOutside++;
        }
        if (r.bad.length !== 0) {
            const k = r.state + ': ' + r.bad.join('; ');
            bad[k] = (bad[k] || 0) + 1;
        }
    }
    return { count, silent, silentOutside, bad };
}

async function child({ build, key }) {
    const say = (s) => writeSync(1, s + '\n');
    const M = await import(pathToFileURL(build).href);
    say('ARMED ' + key);
    const t0 = Date.now();
    let out;
    try {
        out = { inj: inject(M, key), real: real(M, key) };
    } catch (e) {
        out = { error: String(e && e.stack) };
    }
    out.ms = Date.now() - t0;
    say('RESULT ' + JSON.stringify(out));
}

// ==== parent side =============================================================================

// Each edit: [exact code text, its replacement]. Every text must occur once inside the class.
const GUARD = 'head[draining] < this._size && this._drainLive()';
const EDITS = {
    // TimerWheel has no _busy flag: its mutant drops the entry guard.
    TW: [['\n        if (sHead[draining] < this._size && this._drainLive()) return this._drainBusy();', '\n']],
    HTW: [[GUARD, 'this._busy && this._drainLive()']],
    CTW: [
        ['this._drainBucket(n * COARSEWHEEL_BUCKETS + bucket, fn);',
            'this._drainBucket(n * COARSEWHEEL_BUCKETS + bucket, fn, wasBusy);'],
        ['\n    _drainBucket(flat, fn) {', '\n    _drainBucket(flat, fn, wasBusy) {'],
        [GUARD, 'wasBusy && this._drainLive()'],
    ],
};

let tmp = null;

function mutantPath(key) {
    const src = readFileSync(LIVE, 'utf8');
    const header = '\nexport class ' + CLASSES[key] + ' {\n';
    assert.equal(src.split(header).length - 1, 1, 'expected exactly one class ' + CLASSES[key]);
    const from = src.indexOf(header);
    const to = src.indexOf('\n}\n', from);
    assert.ok(to > from, 'no class end for ' + CLASSES[key]);
    let body = src.slice(from, to);
    for (const [find, put] of EDITS[key]) {
        assert.equal(body.split(find).length - 1, 1, CLASSES[key] + ': expected exactly one ' + JSON.stringify(find.trim()));
        body = body.replace(find, put);
    }
    if (tmp === null) tmp = mkdtempSync(join(tmpdir(), 'lite-o1-wheel-overflow-'));
    const path = join(tmp, key + '.mjs');
    writeFileSync(path, src.slice(0, from) + body + src.slice(to));
    return path;
}

function spawnChild(build, key) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env, [CHILD_ENV]: JSON.stringify({ build, key }) };
        delete env.NODE_TEST_CONTEXT;
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        let timedOut = false;
        const kill = () => { timedOut = true; p.kill('SIGKILL'); };
        // The limit runs from ARMED, so a slow process start never counts against the case.
        let timer = setTimeout(kill, LIMIT);
        let armed = false;
        p.stderr.on('data', (d) => { err += d; });
        p.stdout.on('data', (d) => {
            out += d;
            if (!armed && out.includes('ARMED ' + key + '\n')) {
                armed = true;
                clearTimeout(timer);
                timer = setTimeout(kill, LIMIT);
            }
        });
        p.on('error', reject);
        p.on('close', (code) => {
            clearTimeout(timer);
            const line = out.split('\n').find((l) => l.startsWith('RESULT '));
            resolve({ armed, timedOut, code, err, result: line === undefined ? null : JSON.parse(line.slice(7)) });
        });
    });
}

const runs = new Map();

// One child per (wheel, build); every test of that pair reads the same result.
async function result(key, mutant) {
    const id = key + (mutant ? ' mutant' : '');
    if (!runs.has(id)) runs.set(id, spawnChild(mutant ? mutantPath(key) : LIVE, key));
    const r = await runs.get(id);
    assert.equal(r.timedOut, false, id + ' timed out (armed ' + r.armed + ')');
    assert.ok(r.armed && r.result !== null, id + ' gave no result, exit ' + r.code + ': ' + r.err);
    assert.equal(r.result.error, undefined, id + ': ' + r.result.error);
    return r.result;
}

const row = (k, state, fired, stay) => ({ k, state, fired, stay });

// Hand-derived from the list walks. schedule(10, 0) follows the fault.
const ENTRY = {
    // TimerWheel: the head label is DRAINING, so the slot reads empty and 10 replaces it.
    TW: [1, 2, 3, 4, 5].map((k) => row(k, 'ENTRY', '10', 6)),
    // Hierarchical: 10 is appended behind a relabelled head until the tail is relabelled too.
    HTW: [...[1, 2, 3, 4, 5].map((k) => row(k, 'ENTRY', '', 7)), row(6, 'ENTRY', '10', 6)],
    // Coarse: the bitmap keeps the bucket live, so the whole list is walked again.
    CTW: [1, 2, 3, 4, 5].map((k) => row(k, 'ENTRY', '0,1,2,3,4,5,10', 0)),
};
// After one timer fired, five remain: 4 next-reads in a walk that stops at the tail, 5 in one
// that stops at NIL.
const RESTORE = {
    TW: [1, 2, 3, 4].map((k) => row(k, 'RESTORE', '10', 5)),
    HTW: [1, 2, 3, 4, 5].map((k) => row(k, 'RESTORE', '10', 5)),
    CTW: [1, 2, 3, 4].map((k) => row(k, 'RESTORE', '10', 5)),
};

function suite() {
    after(() => { if (tmp !== null) rmSync(tmp, { recursive: true, force: true }); });

    describe('timer wheel drain cut by a stack overflow', { concurrency: true }, () => {
        for (const key of KEYS) {
            test(key + ' INJ: STRANDED is refused by name and clear() recovers', async () => {
                const { inj } = await result(key, false);
                // fn throws at timers 1..5 and _removeNode at calls 1..6: 11 cuts.
                assert.deepEqual(inj.stranded, { hits: 11, bad: 0, first: null });
                assert.deepEqual(inj.stray, []);
            });
            test(key + ' INJ: ENTRY outcomes (relabel walk cut; known defect where timers are lost)', async () => {
                const { inj } = await result(key, false);
                assert.deepEqual(inj.entry, ENTRY[key]);
            });
            test(key + ' INJ: RESTORE outcomes (put-back walk cut; known defect, timers lost)', async () => {
                const { inj } = await result(key, false);
                assert.deepEqual(inj.restore, RESTORE[key]);
            });
            test(key + ' REAL: no wrong outcome; silent loss only in ENTRY and RESTORE (known defect)', async (t) => {
                const r = await result(key, false);
                t.diagnostic(key + ' REAL ' + JSON.stringify(r.real.count) + ' silent ' + r.real.silent +
                    ' of ' + DEPTHS + ', child ' + r.ms + ' ms');
                t.diagnostic(key + ' known silent loss: ENTRY ' + r.real.count.ENTRY + ', RESTORE ' +
                    r.real.count.RESTORE + ' of ' + DEPTHS);
                assert.equal(r.real.count.OTHER, 0);
                assert.deepEqual(r.real.bad, {});
                assert.equal(r.real.silentOutside, 0);
                // RESTORE always loses here; CoarseTimerWheel must heal every ENTRY.
                if (key === 'CTW') assert.equal(r.real.silent - r.real.count.RESTORE, 0);
                assert.ok(r.real.count.STRANDED >= FLOOR, 'STRANDED ' + r.real.count.STRANDED + ' of ' + DEPTHS);
            });
            test(key + ' control: a guard that does not read the list fails INJ 11 of 11', async () => {
                const { inj } = await result(key, true);
                assert.equal(inj.stranded.hits, 11);
                assert.equal(inj.stranded.bad, 11);
            });
            test(key + ' control: a guard that does not read the list loses timers in REAL', async (t) => {
                const r = await result(key, true);
                t.diagnostic(key + ' mutant REAL ' + JSON.stringify(r.real.count) + ' silent ' + r.real.silent +
                    ', child ' + r.ms + ' ms');
                const lost = r.real.silentOutside;
                assert.ok(lost >= FLOOR, 'silent losses ' + lost + ' of ' + DEPTHS);
            });
        }
    });
}

if (process.env[CHILD_ENV] !== undefined) await child(JSON.parse(process.env[CHILD_ENV]));
else suite();
