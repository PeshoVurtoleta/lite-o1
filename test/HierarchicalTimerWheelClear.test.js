/**
 * @zakkster/lite-o1 -- HierarchicalTimerWheel clear() then cascade (node:test).
 *
 * clear() is O(1) and leaves the list heads / tails stale. _linkTail used to write the node's
 * label (_listOf[j] = list) BEFORE it tested whether the stored tail was live, so a stale tail
 * equal to j passed the test once a later cascade re-filed node j: the node was linked to
 * itself, and drainDue() hung or a timer was lost. The label write now ends the method.
 *
 * The contract held here: schedule(id, delay) fires id exactly once at tick now + delay when
 * drainDue runs at that tick; cancel removes it; clear() removes every timer and sets now to 0.
 * Expected values are hand-computed from that contract or come from a plain Map model. A hang
 * must read as a FAIL, so every case runs in a child process (this file, re-run with an env
 * var) under a time limit. The must-fail controls run on a mutant made from the live O1.js by
 * moving the label write back; a control counts as a hang only if the child printed ARMED.
 * The pinned totals of the randomized case were read from one run of the fixed build.
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHILD_ENV = 'LITE_O1_HTW_CLEAR_CHILD';
const LIVE = fileURLToPath(new URL('../O1.js', import.meta.url));

// ==== child side ==============================================================================

// Tick-by-tick drive for n ticks, draining at every tick.
function stepFor(w, f, n) {
    for (let i = 0; i < n; i++) { w.drainDue(f); w.advance(1); }
    w.drainDue(f);
}

// Tick-by-tick drive until the wheel is empty. Bounded: a lost timer ends as an error.
function runOut(w, f, limit, onDrained) {
    for (let n = 0; ; n++) {
        w.drainDue(f);
        if (onDrained !== undefined) onDrained();
        if (w.size === 0) return;
        if (n >= limit) throw new Error('not empty after ' + limit + ' ticks, size ' + w.size);
        w.advance(1);
    }
}

// Count _linkTail calls that meet the bug state (stored tail === the node being filed, and that
// node index is live), by target level. Schedule never counts: there j === size.
function countStaleHits(W) {
    const hits = [0, 0, 0, 0];
    const inner = W.prototype._linkTail;
    W.prototype._linkTail = function (j, list) {
        if (j < this._size && this._tail[list] === j) {
            hits[list < 256 ? 0 : list < 320 ? 1 : list < 384 ? 2 : 3]++;
        }
        inner.call(this, j, list);
    };
    return hits;
}

// R1 / R2 / R3 / OK: the schedules of the original repro.
const REPRO = {
    R1: (w, f) => { w.schedule(0, 44); w.clear(); w.schedule(0, 300); stepFor(w, f, 400); },
    R2: (w, f) => {
        w.schedule(0, 44); w.schedule(1, 44); w.clear();
        w.schedule(0, 5000); w.schedule(1, 300); stepFor(w, f, 5200);
    },
    R3: (w, f) => {
        w.schedule(0, 44); w.clear();
        w.schedule(0, 300); w.schedule(1, 300); w.schedule(2, 5000); w.schedule(3, 6000); w.schedule(4, 6000);
        w.cancel(2); stepFor(w, f, 256); w.cancel(0); w.schedule(5, 7000); w.cancel(1); stepFor(w, f, 8000);
    },
    OK: (w, f) => { w.schedule(0, 300); stepFor(w, f, 400); },
};

// One per cascade path: [delay left stale before clear(), delay scheduled after it]. The first
// files into the exact list the second is cascaded into; both take dense index 0.
const PATHS = {
    // e = 700: L1; at tick 512 delta 188 -> L0 slot 188.
    'L1->L0': [188, 700],
    // e = 16384 + 5*256 + 7: L2; at tick 16384 delta 1287 -> L1 slot 5.
    'L2->L1': [1280, 17671],
    // e = 16384 + 100: L2; at tick 16384 delta 100 -> L0 slot 100.
    'L2->L0': [100, 16484],
    // e = 2^20 + 3*16384 + 9: L3; at tick 2^20 delta 49161 -> L2 slot 3.
    'L3->L2': [49152, 1097737],
    // e = 2^20 + 5*256 + 7: L3; at tick 2^20 delta 1287 -> L1 slot 5.
    'L3->L1': [1280, 1049863],
    // e = 2^20 + 100: L3; at tick 2^20 delta 100 -> L0 slot 100.
    'L3->L0': [100, 1048676],
};

// clear() inside a drain callback. At tick 44 id 0 fires with id 3 pending in the same due slot
// and ids 1 (L0 slot 188) and 2 (L1 slot 5) pending elsewhere. The swap-remove of node 0 leaves
// the L1 tail at index 0 and the L0 slot 188 tail at index 2, which the later schedules take.
function callbackClear(W, fired, self) {
    const w = new W(8);
    let cleared = false;
    let again = false;
    const later = () => {
        w.schedule(self ? 0 : 4, 17671);        // index 0: L2 -> L1 slot 5 at tick 16384
        w.schedule(self ? 3 : 1, 3000);         // index 1: a bystander
        w.schedule(self ? 1 : 5, 700);          // index 2: L1 -> L0 slot 188 at tick 512
    };
    const f = (id) => {
        fired.push(id + '@' + w.now);
        if (cleared) return;
        cleared = true;
        w.clear();
        if (self) later(); else again = true;
    };
    w.schedule(0, 44).schedule(3, 44).schedule(1, 188).schedule(2, 1280);
    runOut(w, f, 20000, () => { if (again) { again = false; later(); } });
    return w;
}

// int32 xorshift32.
function rng(seed) {
    let s = seed | 0;
    return (n) => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return (s >>> 0) % n;
    };
}

// Randomized differential run against a Map of id -> expiry tick. Delays come from a small pool
// held for many operations, so the lists used before a clear() are cascaded into after it.
function fuzz(W) {
    const U = 12;
    const OPS = 72000;
    const op = rng(0x1B873593);
    const arg = rng(0x2545F491);
    const w = new W(U);
    const model = new Map();
    let now = 0;
    let due = new Set();       // ids the current drain still owes
    let clears = 0;            // clear() calls that had timers pending
    let callbackClears = 0;
    let fires = 0;
    let pool = [];

    const fail = (msg) => { throw new Error(msg + ' (now ' + now + ')'); };
    const newPool = () => {
        const s = 1 + arg(255);             // L0 slot
        const m = (1 + arg(63)) * 256;      // L1 slot
        const q = (1 + arg(3)) * 16384;     // L2 slot
        pool = [0, s, m, m + s, q, q + s, q + m + s];
    };
    const delay = () => pool[arg(pool.length)];
    const schedule = (id, d) => {
        w.schedule(id, d);
        if (!model.has(id)) model.set(id, now + d);
    };
    const cancel = (id) => {
        if (w.cancel(id) !== model.delete(id)) fail('cancel(' + id + ') result differs');
        due.delete(id);
    };
    const clear = () => {
        if (model.size > 0) clears++;
        w.clear();
        model.clear();
        due.clear();
        now = 0;
    };
    const check = () => {
        if (w.now !== now) fail('now ' + w.now);
        if (w.size !== model.size) fail('size ' + w.size + ' model ' + model.size);
        for (let id = 0; id < U; id++) if (w.has(id) !== model.has(id)) fail('has(' + id + ')');
    };
    const onFire = (id) => {
        if (!due.delete(id) || model.get(id) !== now) fail('unexpected fire of ' + id);
        model.delete(id);
        fires++;
        const r = op(100);
        if (r < 4) {
            if (model.size > 0) callbackClears++;
            clear();
            for (let k = arg(4); k > 0; k--) schedule(arg(U), delay());
        } else if (r < 12) {
            cancel(arg(U));
        } else if (r < 30) {
            schedule(arg(U), delay());
        }
    };
    // Drain until nothing is due now (a callback may add a delay-0 timer: it waits one drain).
    const drain = () => {
        for (let round = 0; ; round++) {
            due = new Set();
            for (const [id, e] of model) if (e === now) due.add(id);
            const owed = due.size;
            const before = fires;
            w.drainDue((id) => {
                if (fires - before >= U) fail('more than ' + U + ' fires in one drain');
                onFire(id);
            });
            if (due.size !== 0) fail('not fired: ' + [...due].join(','));
            check();
            if (owed === 0) return;
            if (round >= 50) fail('due slot never empties');
        }
    };
    // Jump at most `step` ticks, never past the next expiry, and drain on arrival.
    const run = (step) => {
        drain();
        let k = step;
        for (const e of model.values()) if (e - now < k) k = e - now;
        w.advance(k);
        now += k;
        drain();
    };

    newPool();
    for (let n = 0; n < OPS; n++) {
        if (n % 400 === 399) newPool();
        if (n % 2000 === 1999) {
            // L3 round (few: about 2^20 ticks each): leave stale L2 tails, then cascade from L3.
            // Random picks, so the first node moved into an L2 slot is sometimes its stale tail.
            clear();
            for (let k = 1 + arg(3); k > 0; k--) schedule(k, pool[4 + arg(3)]);
            clear();
            for (let k = 0; k < 6; k++) schedule(k, 1048576 + pool[1 + arg(6)]);
            for (let g = 0; model.size > 0; g++) {
                if (g >= 200) fail('L3 round never ends');
                run(2097152);
            }
        }
        const r = op(100);
        if (r < 45) schedule(arg(U), delay());
        else if (r < 52) cancel(arg(U));
        else if (r < 60) clear();
        else {
            const kind = arg(3);
            run(kind === 0 ? 1 + arg(300) : kind === 1 ? 1 + arg(20000) : 65536);
        }
        check();
    }
    return { clears, callbackClears, fires };
}

async function child({ build, name }) {
    const say = (s) => writeSync(1, s + '\n');
    const X = await import(pathToFileURL(build).href);
    const W = X.HierarchicalTimerWheel;
    const hits = countStaleHits(W);
    const fired = [];
    say('ARMED ' + name);
    let out;
    try {
        if (name in REPRO) {
            const w = new W(8);
            REPRO[name](w, (id) => { fired.push(id + '@' + w.now); });
            out = { fired: fired.join(','), size: w.size };
        } else if (name in PATHS) {
            const [stale, delay] = PATHS[name];
            const w = new W(8);
            w.schedule(0, stale);
            w.clear();
            w.schedule(1, delay);
            runOut(w, (id) => { fired.push(id + '@' + w.now); }, delay + 8);
            out = { fired: fired.join(','), size: w.size, hits };
        } else if (name === 'CB' || name === 'CBSELF') {
            const w = callbackClear(W, fired, name === 'CBSELF');
            out = { fired: fired.join(','), size: w.size, hits };
        } else {
            const totals = fuzz(W);
            out = { ...totals, hits };
        }
    } catch (e) {
        out = { error: String(e && e.message) };
    }
    say('RESULT ' + JSON.stringify(out));
}

// ==== parent side =============================================================================

const LABEL = '\n        this._listOf[j] = list;\n';
const TAIL_READ = '\n        const t = this._tail[list];\n';
const APPEND = '\n            this._tail[list] = j;\n        }\n';

// The text of HierarchicalTimerWheel._linkTail in the live source, with its offsets.
function linkTail() {
    const src = readFileSync(LIVE, 'utf8');
    const cls = src.indexOf('export class HierarchicalTimerWheel {');
    assert.ok(cls >= 0, 'HierarchicalTimerWheel not found in ' + LIVE);
    const from = src.indexOf('\n    _linkTail(j, list) {\n', cls);
    assert.ok(from >= 0, '_linkTail not found');
    const to = src.indexOf('\n    }\n', from) + '\n    }\n'.length;
    const body = src.slice(from, to);
    for (const part of [LABEL, TAIL_READ, APPEND]) {
        assert.equal(body.split(part).length - 1, 1, '_linkTail: expected exactly one ' + JSON.stringify(part.trim()));
    }
    return { src, from, to, body, oldOrder: body.indexOf(LABEL) < body.indexOf(APPEND) };
}

let tmp = null;
let oldBuild = null;

function oldPath() {
    if (oldBuild !== null) return oldBuild;
    const { src, from, to, body, oldOrder } = linkTail();
    assert.ok(!oldOrder, 'the LIVE O1.js still writes _listOf[j] before the stale-tail test: ' +
        'the fix is missing, so no control mutant can be made');
    const mutant = body.replace(LABEL, '\n').replace(TAIL_READ, TAIL_READ + LABEL.slice(1));
    tmp = mkdtempSync(join(tmpdir(), 'lite-o1-htw-clear-'));
    const path = join(tmp, 'O1.mjs');
    writeFileSync(path, src.slice(0, from) + mutant + src.slice(to));
    oldBuild = path;
    return path;
}

function spawnCase(build, name, limit) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env, [CHILD_ENV]: JSON.stringify({ build, name }) };
        delete env.NODE_TEST_CONTEXT;
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        let timedOut = false;
        p.stderr.on('data', (d) => { err += d; });
        const kill = () => { timedOut = true; p.kill('SIGKILL'); };
        // `limit` runs from ARMED, so a slow process start never counts against the case.
        let timer = setTimeout(kill, LONG);
        let armed = false;
        p.stdout.on('data', (d) => {
            out += d;
            if (!armed && out.includes('ARMED ' + name + '\n')) {
                armed = true;
                clearTimeout(timer);
                timer = setTimeout(kill, limit);
            }
        });
        p.on('error', reject);
        p.on('close', (code) => {
            clearTimeout(timer);
            const line = out.split('\n').find((l) => l.startsWith('RESULT '));
            resolve({
                armed, timedOut, code, err,
                result: line === undefined ? null : JSON.parse(line.slice(7)),
            });
        });
    });
}

const LONG = 60000;
const SHORT = 4000;

// The case on the live build. If the live source has the old order, hangs are cut off early.
async function live(name) {
    const r = await spawnCase(LIVE, name, linkTail().oldOrder ? SHORT : LONG);
    assert.equal(r.timedOut, false, name + ' HUNG (armed ' + r.armed + ')');
    assert.ok(r.result !== null, name + ' gave no result, exit ' + r.code + ': ' + r.err);
    assert.equal(r.result.error, undefined, name + ': ' + r.result.error);
    return r.result;
}

async function assertHangs(name) {
    const r = await spawnCase(oldPath(), name, SHORT);
    assert.deepEqual({ armed: r.armed, timedOut: r.timedOut, result: r.result },
        { armed: true, timedOut: true, result: null }, name + ' must hang on the old order: ' + r.err);
}

async function onOld(name) {
    const r = await spawnCase(oldPath(), name, LONG);
    assert.equal(r.timedOut, false, name + ' timed out on the old order');
    assert.ok(r.result !== null, name + ' gave no result: ' + r.err);
    return r.result;
}

const WANT = { R1: '0@300', R2: '1@300,0@5000', R3: '3@6000,4@6000,5@7256', OK: '0@300' };

function suite() {
    after(() => { if (tmp !== null) rmSync(tmp, { recursive: true, force: true }); });

    describe('HierarchicalTimerWheel clear() then cascade', { concurrency: true }, () => {
        for (const name of Object.keys(WANT)) {
            test('repro ' + name + ' fires exactly', async () => {
                assert.deepEqual(await live(name), { fired: WANT[name], size: 0 });
            });
        }

        test('control: old order hangs on R1', () => assertHangs('R1'));
        test('control: old order hangs on R2', () => assertHangs('R2'));
        test('control: old order gives a wrong result on R3', async () => {
            const r = await onOld('R3');
            assert.notDeepEqual(r, { fired: WANT.R3, size: 0 });
        });
        test('control: old order is correct without clear() (OK)', async () => {
            assert.deepEqual(await onOld('OK'), { fired: WANT.OK, size: 0 });
        });

        test('clear() in a drain callback, schedules after the drain', async () => {
            assert.deepEqual(await live('CB'),
                { fired: '0@44,5@700,1@3000,4@17671', size: 0, hits: [1, 1, 0, 0] });
        });
        test('clear() and re-schedule of itself inside the drain callback', async () => {
            assert.deepEqual(await live('CBSELF'),
                { fired: '0@44,1@700,3@3000,0@17671', size: 0, hits: [1, 1, 0, 0] });
        });
        test('control: old order hangs after clear() in a callback', () => assertHangs('CB'));
        test('control: old order hangs after clear() + self re-schedule in a callback',
            () => assertHangs('CBSELF'));

        for (const [name, [, delay]] of Object.entries(PATHS)) {
            const to = Number(name.slice(-1));
            test('stale tail on cascade ' + name, async () => {
                const hits = [0, 0, 0, 0];
                hits[to] = 1;
                assert.deepEqual(await live(name), { fired: '1@' + delay, size: 0, hits });
            });
        }

        test('randomized differential against a Map model (fixed seed)', async () => {
            const r = await live('FUZZ');
            const got = { clears: r.clears, callbackClears: r.callbackClears, fires: r.fires, hits: r.hits };
            assert.deepEqual(got, PINNED);
            assert.ok(r.hits[0] >= 100 && r.hits[1] > 0 && r.hits[2] > 0, 'coverage floor');
        });
        test('control: old order fails the randomized run', async () => {
            const r = await onOld('FUZZ'); // a lost timer, not a hang: a slow host cannot pass this
            assert.match(String(r.error), /^not fired: /);
        });
    });
}

const PINNED = { clears: 4941, callbackClears: 514, fires: 17129, hits: [239, 257, 10, 0] };

if (process.env[CHILD_ENV] !== undefined) await child(JSON.parse(process.env[CHILD_ENV]));
else suite();
