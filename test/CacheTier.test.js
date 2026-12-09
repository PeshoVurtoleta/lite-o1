/**
 * @zakkster/lite-o1 -- benchmark/CacheTier.mjs gates (node:test).
 *
 * Written FROM the B2-cachetier SPEC (ASSERTIONS A1-A5 + the EXPORT CONTRACT), independent of
 * the coder of benchmark/CacheTier.mjs. What this file gates:
 *   A1  the key stream (nextKey is a full-period permutation, no equal consecutive deltas,
 *       near pairs bounded and pinned) and that the kernels really step with nextKey / +1.
 *   A2  tierOf / nearOf / parseSysctl / parseSysfs, pure, from inline fixtures.
 *   A3  allocation of the 12 kernel lanes (5 members x rand/seq + KEYGEN rand/seq) -- measured
 *       two ways. A3a sees RETAINED bytes only (measureAllocs). A3b counts minor / major GCs in
 *       two 2^20-op windows under a 1 MiB semi-space: it resolves about 0.5 B/op and does NOT see
 *       one transient object per CALL (q = 256 ops). Neither is a literal proof of 0 B/op. Measured
 *       in a self-spawned `--expose-gc` child of THIS file (env LITE_O1_CACHETIER_CHILD=alloc).
 *   A4  retention: 20 cycles x 5 members leave the lite-leak tracker empty (child, same run).
 *   A5  the STRUCTURAL row fields do not depend on the clock, roster accounting, package.json
 *       script pins, and a bare import of the benchmark prints nothing.
 * The cache-tier curve itself is REPORTED tier and gates NOTHING. This file contains NO timing
 * assertion: no elapsed-time comparison and no ns threshold is ever applied to a measurement.
 * (The only ns constant below belongs to a test-local CONTROL runner that must diverge.)
 * The A5 clock tests compare values of an INJECTED clock, never real time.
 * Every must-fail control applies the same predicate to a mutant input and expects rejection.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as CT from '../benchmark/CacheTier.mjs';

const SELF = fileURLToPath(import.meta.url);
const CT_URL = new URL('../benchmark/CacheTier.mjs', import.meta.url).href;
const PKG_URL = new URL('../package.json', import.meta.url);

const { MEMBERS, EXCLUDED, LADDER_BYTES, KERNELS, KEYGEN, nextKey, tierOf, nearOf } = CT;

// ---- shared constants -----------------------------------------------------
const ALLOC_N = 1 << 12;       // A3 / A4 subject size
const ALLOC_Q = 256;           // A3 ops per call
const ALLOC_LANES = 12;
const A4_CYCLES = 20;
const WINDOW_CALLS = 4096;     // A3b: 4096 calls x q 256 = 2^20 ops per window, two windows per lane
const CHILD_FLAGS = ['--expose-gc', '--min-semi-space-size=1', '--max-semi-space-size=1'];

// Pinned exact near-pair count of nextKey at k = 16, start state NEAR_SEED (outputs x_1..x_n).
// null until the orchestrator fills it from the first run (the test below FAILS and prints
// the computed value while it is null).
const NEAR_PAIRS_K16_PINNED = 64;
const NEAR_SEED = 12345;
// Same for the KEY stream keyOf(state_i, 2^16 - 1) over 2^16 steps from state NEAR_SEED (A7).
const KEY_NEAR_PAIRS_K16_PINNED = 60;

// ---- A3 / A4 pure verdict functions (used by parent AND by the forged-input controls) ------
function expectedLaneNames() {
    const names = [];
    for (const m of MEMBERS) { names.push(m + '.rand'); names.push(m + '.seq'); }
    names.push('KEYGEN.rand');
    names.push('KEYGEN.seq');
    return names;
}

/** Problems with an alloc report { lanes: [{name, bytesPerCall}], control: { bytesPerCall } }. */
function allocVerdict(rep) {
    const bad = [];
    if (!rep || !Array.isArray(rep.lanes)) return ['no lanes'];
    if (rep.lanes.length !== ALLOC_LANES) bad.push('lane count ' + rep.lanes.length + ' != ' + ALLOC_LANES);
    for (const l of rep.lanes) {
        const b = l.bytesPerCall;
        if (b === null || b === undefined) bad.push(l.name + ': bytesPerCall null');
        else if (typeof b !== 'number' || !Number.isFinite(b)) bad.push(l.name + ': bytesPerCall not finite');
        else if (!(Math.round(b) <= 0)) bad.push(l.name + ': ' + b + ' B/call > 0');
    }
    const c = rep.control && rep.control.bytesPerCall;
    if (typeof c !== 'number' || !Number.isFinite(c) || !(c >= 16)) bad.push('control kernel read ' + c + ' (< 16 B/call)');
    return bad;
}

/**
 * A3b problems with { scav: { lanes: [{name, windows: [{minor, major}, {minor, major}]}],
 * control: {windows: [...]} } }. Reading of a lane = MAX over its two windows; gate: 0 / 0.
 */
function scavVerdict(rep) {
    const bad = [];
    const sc = rep && rep.scav;
    if (!sc || !Array.isArray(sc.lanes)) return ['no scav block'];
    if (sc.lanes.length !== ALLOC_LANES) bad.push('scav lane count ' + sc.lanes.length + ' != ' + ALLOC_LANES);
    const maxOf = (l, f) => {
        let m = 0;
        for (const w of l.windows) {
            if (!w || !Number.isInteger(w[f]) || w[f] < 0) return null;
            if (w[f] > m) m = w[f];
        }
        return m;
    };
    const okWin = (l) => l && Array.isArray(l.windows) && l.windows.length === 2;
    for (const l of sc.lanes) {
        if (!okWin(l)) { bad.push((l && l.name) + ': missing window'); continue; }
        const mi = maxOf(l, 'minor'), ma = maxOf(l, 'major');
        if (mi === null || ma === null) bad.push(l.name + ': non-integer count');
        else if (mi !== 0) bad.push(l.name + ': ' + mi + ' scavenges in a window');
        else if (ma !== 0) bad.push(l.name + ': ' + ma + ' major GCs in a window');
    }
    const c = sc.control;
    if (!okWin(c)) bad.push('control: missing window');
    else {
        const cm = maxOf(c, 'minor');
        if (cm === null || !(cm >= 1)) bad.push('control read ' + cm + ' scavenges (< 1): the counter is blind');
    }
    return bad;
}

/** Problems with { retention: { before, after, controlAfter } }. */
function retentionVerdict(rep) {
    const bad = [];
    const r = rep && rep.retention;
    if (!r) return ['no retention block'];
    if (r.before !== A4_CYCLES * MEMBERS.length) bad.push('tracker held ' + r.before + ' before the drain (non-vacuous: want 100)');
    if (r.after !== 0) bad.push('tracker still holds ' + r.after + ' after GC');
    if (r.controlAfter !== A4_CYCLES * MEMBERS.length) bad.push('retaining control holds ' + r.controlAfter + ', want 100');
    return bad;
}

// ---- child: the --expose-gc measurement ----------------------------------------
if (process.env.LITE_O1_CACHETIER_CHILD === 'alloc') {
    let rep;
    try {
        rep = await childMeasure();
    } catch (e) {
        process.stderr.write('child failed: ' + (e && e.stack || e) + '\n');
        process.exit(3);
    }
    await new Promise((resolve) => {
        process.stdout.write(JSON.stringify(rep) + '\n', () => process.exit(0));
    });
}

async function childMeasure() {
    if (typeof globalThis.gc !== 'function') throw new Error('gc() missing: child needs --expose-gc');
    for (const fl of CHILD_FLAGS) {
        if (!process.execArgv.includes(fl)) throw new Error('child lacks node flag ' + fl);
    }
    const { measureAllocs } = await import('@zakkster/lite-gc-profiler');
    const { createLeakTracker } = await import('@zakkster/lite-leak');
    const mask = ALLOC_N - 1;
    const out = new Int32Array(2);
    const lanes = [];
    const ITER = 2000;

    const laneFns = [];
    function lane(name, fn) {
        laneFns.push({ name, fn });
        out[1] = 1;
        for (let i = 0; i < 3000; i++) fn();           // warm: keep tier-up out of the window
        const r = measureAllocs(fn, { iterations: ITER, batches: 8 });
        lanes.push({ name, bytesPerCall: r.bytesPerCall });
    }
    for (const m of MEMBERS) {
        const obj = CT.buildSubject(m, ALLOC_N);       // subject built OUTSIDE the callback
        const k = KERNELS[m];
        lane(m + '.rand', () => k.rand(obj, mask, ALLOC_Q, out));
        lane(m + '.seq', () => k.seq(obj, mask, ALLOC_Q, out));
    }
    lane('KEYGEN.rand', () => KEYGEN.rand(null, mask, ALLOC_Q, out));
    lane('KEYGEN.seq', () => KEYGEN.seq(null, mask, ALLOC_Q, out));

    // Control: a deliberately allocating kernel (fresh array per call, parked in a slot).
    // measureAllocs reads RETAINED bytes (transient garbage is invisible to it), so the
    // control must retain what it allocates: it pushes a fresh object per call into `slot`.
    const slot = [];
    const allocating = () => { slot.push({ a: out[0], b: out[1] }); };
    for (let i = 0; i < 3000; i++) allocating();
    const cr = measureAllocs(allocating, { iterations: ITER, batches: 8 });
    const control = { bytesPerCall: cr.bytesPerCall, slotUsed: slot.length > 0 };

    // A3b: transient allocation. measureAllocs is blind to garbage that dies young, so count
    // minor / major GCs per window (PerformanceObserver 'gc', the torture.mjs scav idiom:
    // entries are read AFTER a settle, never inside a window). Two back-to-back windows per
    // lane of WINDOW_CALLS x ALLOC_Q = 2^20 ops, settle once before the first window.
    const { PerformanceObserver, performance } = await import('node:perf_hooks');
    const gcAt = [];       // [startTime, kind] pairs appended by the observer task, outside windows
    const obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
            const kind = e.detail ? e.detail.kind : e.kind;
            gcAt.push(e.startTime, kind);
        }
    });
    obs.observe({ entryTypes: ['gc'] });
    const settle = () => new Promise((r) => setTimeout(() => setImmediate(r), 40));
    const T = new Float64Array(4);               // window bounds in typed slots (no boxed locals)
    const drive = (fn, n) => { for (let i = 0; i < n; i++) fn(); };
    const countIn = (a, b) => {
        let minor = 0, major = 0;
        for (let j = 0; j < gcAt.length; j += 2) {
            if (gcAt[j] >= T[a] && gcAt[j] <= T[b]) {
                const k = gcAt[j + 1];
                if (k === 1 || k === 2) minor++; else if (k === 4 || k === 8) major++;
            }
        }
        return { minor, major };
    };
    async function twoWindows(fn) {
        drive(fn, 1000);
        globalThis.gc();
        await settle();
        T[0] = performance.now();
        drive(fn, WINDOW_CALLS);
        T[1] = performance.now();
        T[2] = performance.now();
        drive(fn, WINDOW_CALLS);
        T[3] = performance.now();
        await settle();
        return [countIn(0, 1), countIn(2, 3)];
    }
    const scavLanes = [];
    for (const l of laneFns) scavLanes.push({ name: l.name, windows: await twoWindows(l.fn) });
    // Control: one TRANSIENT heap number per op (a double stored into a generic slot, dropped).
    const BOX = [{}];
    const boxy = () => { for (let i = 0; i < ALLOC_Q; i++) BOX[0] = i + 0.5 + out[1]; };
    const scavControl = { windows: await twoWindows(boxy) };
    obs.disconnect();

    // A4 retention.
    const noop = () => {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    function cycles(tracker, keep) {
        for (let c = 0; c < A4_CYCLES; c++) {
            for (const m of MEMBERS) {
                const obj = CT.buildSubject(m, ALLOC_N);
                const o = new Int32Array(2);
                o[1] = 1;
                KERNELS[m].rand(obj, mask, 64, o);
                tracker.track(obj, noop, m);
                if (keep !== null) keep.push(obj);
            }
        }
    }
    async function drain(tracker) {
        let live = tracker.size();
        for (let g = 0; g < 20 && live > 0; g++) { globalThis.gc(); await sleep(25); live = tracker.size(); }
        return live;
    }
    const t1 = createLeakTracker({ name: 'cachetier-a4' });
    cycles(t1, null);
    const before = t1.size();
    const after = await drain(t1);
    const t2 = createLeakTracker({ name: 'cachetier-a4-control' });
    const keep = [];
    cycles(t2, keep);
    const controlAfter = await drain(t2);
    if (keep.length !== A4_CYCLES * MEMBERS.length) throw new Error('control did not retain');
    return { lanes, control, scav: { lanes: scavLanes, control: scavControl }, retention: { before, after, controlAfter } };
}

// ---- A1 predicates --------------------------------------------------------------
/** step visits every key of [0, 2^k) exactly once in 2^k steps and returns to start on the last. */
function isPermutationCycle(step, k, seed) {
    const n = 1 << k;
    const start = seed & (n - 1);
    const seen = new Uint8Array(n);
    let x = start;
    for (let i = 0; i < n; i++) {
        x = step(x);
        if (x < 0 || x >= n || seen[x] === 1) return false;
        seen[x] = 1;
        if (x === start && i !== n - 1) return false;
    }
    return x === start;
}
/** Outputs x_1..x_count of `step` from `start`. */
function outputs(step, start, count) {
    const a = new Int32Array(count);
    let x = start;
    for (let i = 0; i < count; i++) { x = step(x); a[i] = x; }
    return a;
}
/** Count of i with delta_i === delta_{i+1}, deltas taken mod n over [start, x_1..x_n]. */
function equalConsecutiveDeltas(step, k, seed) {
    const n = 1 << k;
    const start = seed & (n - 1);
    const o = outputs(step, start, n);
    let prevDelta = (o[0] - start) & (n - 1);
    let eq = 0;
    for (let i = 1; i < n; i++) {
        const d = (o[i] - o[i - 1]) & (n - 1);
        if (d === prevDelta) eq++;
        prevDelta = d;
    }
    return eq;
}
/** Count of consecutive output pairs (x_1..x_n) with circular |delta| < 32. */
function nearPairs(step, k, seed) {
    const n = 1 << k;
    const o = outputs(step, seed & (n - 1), n);
    let c = 0;
    for (let i = 1; i < n; i++) {
        const d = Math.abs(o[i] - o[i - 1]);
        if (Math.min(d, n - d) < 32) c++;
    }
    return c;
}
const nk = (mask) => (x) => nextKey(x, mask);

// ---- A1 -------------------------------------------------------------------------
for (const k of [3, 10, 16]) {
    test('A1: nextKey is a full-period permutation of [0, 2^' + k + ') from several seeds', () => {
        const mask = (1 << k) - 1;
        for (const seed of [0, 1, 5, 12345, mask, 0x7fffffff]) {
            assert.equal(isPermutationCycle(nk(mask), k, seed), true, 'seed ' + seed);
        }
    });
    test('A1: nextKey has zero equal consecutive deltas at k = ' + k, () => {
        const mask = (1 << k) - 1;
        for (const seed of [0, 7, 12345]) assert.equal(equalConsecutiveDeltas(nk(mask), k, seed), 0, 'seed ' + seed);
    });
}

test('A1: nextKey near pairs at k = 16 are <= 655', () => {
    assert.ok(nearPairs(nk(65535), 16, NEAR_SEED) <= 655);
});

test('A1: nextKey near pairs at k = 16 equal the pinned exact count', () => {
    const got = nearPairs(nk(65535), 16, NEAR_SEED);
    if (NEAR_PAIRS_K16_PINNED === null) {
        assert.fail('NEAR_PAIRS_K16_PINNED not set; computed near pairs (k=16, seed ' + NEAR_SEED + ') = ' + got);
    }
    assert.equal(got, NEAR_PAIRS_K16_PINNED);
});

test('A1 (i): LCG_A % 4 === 1 and LCG_C is odd', () => {
    assert.equal(CT.LCG_A % 4, 1);
    assert.equal(CT.LCG_C % 2, 1);
});

/** Key stream keyOf(state_i, mask) for `steps` steps from `start` state. */
function keyStream(k, steps, start) {
    const mask = (1 << k) - 1;
    const a = new Int32Array(steps);
    let s = start | 0;
    for (let i = 0; i < steps; i++) { s = CT.nextState(s); a[i] = CT.keyOf(s, mask); }
    return a;
}
/** Every key of [0, 2^k) visited and every count in [lo, hi]. */
function coversEvenly(keys, k, lo, hi) {
    const cnt = new Int32Array(1 << k);
    for (let i = 0; i < keys.length; i++) cnt[keys[i]]++;
    for (let j = 0; j < cnt.length; j++) if (cnt[j] === 0 || cnt[j] < lo || cnt[j] > hi) return false;
    return true;
}
function nearPairsOf(keys, n) {
    let c = 0;
    for (let i = 1; i < keys.length; i++) {
        const d = Math.abs(keys[i] - keys[i - 1]);
        if (Math.min(d, n - d) < 32) c++;
    }
    return c;
}

test('A1 (iv): the key stream at k = 10 over 2^16 steps covers every key, counts in [32, 128]', () => {
    assert.equal(coversEvenly(keyStream(10, 1 << 16, NEAR_SEED), 10, 32, 128), true);
});

test('A1 (iv): the key stream near pairs at k = 16 are <= 655', () => {
    assert.ok(nearPairsOf(keyStream(16, 1 << 16, NEAR_SEED), 1 << 16) <= 655);
});

test('A1 (iv): the key stream near pairs at k = 16 equal the second pinned exact count', () => {
    const got = nearPairsOf(keyStream(16, 1 << 16, NEAR_SEED), 1 << 16);
    if (KEY_NEAR_PAIRS_K16_PINNED === null) {
        assert.fail('KEY_NEAR_PAIRS_K16_PINNED not set; computed = ' + got);
    }
    assert.equal(got, KEY_NEAR_PAIRS_K16_PINNED);
});

test('A1 control: the +1 stream fails the key near-pair bound; a stuck stream fails coverage', () => {
    const plus1 = new Int32Array(1 << 16);
    for (let i = 0; i < plus1.length; i++) plus1[i] = (NEAR_SEED + 1 + i) & 65535;
    assert.ok(!(nearPairsOf(plus1, 1 << 16) <= 655));
    const stuck = new Int32Array(1 << 16).fill(5);
    assert.equal(coversEvenly(stuck, 10, 32, 128), false);
    assert.equal(coversEvenly(keyStream(10, 1 << 16, NEAR_SEED), 10, 32, 128), true);
});

test('A1 control: the +1 stream has 65535 near pairs (and so fails the <= 655 bound)', () => {
    const c = nearPairs((x) => (x + 1) & 65535, 16, NEAR_SEED);
    assert.equal(c, 65535);
    assert.ok(!(c <= 655));
});

test('A1 control: a stride-12345 stream has 65535 equal consecutive deltas (fails the zero check)', () => {
    const c = equalConsecutiveDeltas((x) => (x + 12345) & 65535, 16, NEAR_SEED);
    assert.equal(c, 65535);
    assert.notEqual(c, 0);
});

test('A1 control: a stream with one repeated key fails the permutation check', () => {
    const mask = 1023;
    // +1 stream except key 7 jumps to 3 (a repeat): not a permutation.
    const bad = (x) => (x === 7 ? 3 : (x + 1) & mask);
    assert.equal(isPermutationCycle(bad, 10, 0), false);
    // sanity: the unmutated +1 stream passes the same predicate.
    assert.equal(isPermutationCycle((x) => (x + 1) & mask, 10, 0), true);
});

test('A1: KERNELS[m].rand ends at q applications of nextState, .seq at (start + q) & mask', () => {
    const n = 256, mask = n - 1, q = 1000, start = 77;
    for (const m of MEMBERS) {
        const obj = CT.buildSubject(m, n);
        const out = new Int32Array(2);
        out[1] = start;
        KERNELS[m].rand(obj, mask, q, out);
        let x = start;
        for (let i = 0; i < q; i++) x = CT.nextState(x);
        assert.equal(out[1], x, m + ' rand final state');
        out[1] = start;
        KERNELS[m].seq(obj, mask, q, out);
        assert.equal(out[1], (start + q) & mask, m + ' seq final state');
    }
});

test('A1: KEYGEN.rand / .seq step identically (obj ignored)', () => {
    const mask = 1023, q = 500, start = 9;
    const out = new Int32Array(2);
    out[1] = start;
    assert.equal(KEYGEN.rand(null, mask, q, out), undefined);
    let x = start;
    for (let i = 0; i < q; i++) x = CT.nextState(x);
    assert.equal(out[1], x);
    out[1] = start;
    KEYGEN.seq(null, mask, q, out);
    assert.equal(out[1], (start + q) & mask);
});

test('A1: the kernel state carries across calls (two halves equal one whole)', () => {
    const mask = 255;
    const a = new Int32Array(2), b = new Int32Array(2);
    a[1] = b[1] = 3;
    KEYGEN.rand(null, mask, 200, a);
    KEYGEN.rand(null, mask, 100, b);
    KEYGEN.rand(null, mask, 100, b);
    assert.equal(a[1], b[1]);
});

// ---- A2 -------------------------------------------------------------------------
const P = { l1d: 131072, l2: 16777216, l3: 'none' };
const E = { l1d: 65536, l2: 4194304, l3: 'none' };
const X86 = { l1d: 32768, l2: 1048576, l3: 33554432 };

test('A2: tierOf boundaries on the P-class sizes (<= at each boundary)', () => {
    assert.equal(tierOf(131072, P), 'L1');
    assert.equal(tierOf(131073, P), 'L2');
    assert.equal(tierOf(16777216, P), 'L2');
    assert.equal(tierOf(16777217, P), 'DRAM');
});

test('A2: tierOf with an L3 present', () => {
    assert.equal(tierOf(32768, X86), 'L1');
    assert.equal(tierOf(1048576, X86), 'L2');
    assert.equal(tierOf(1048577, X86), 'L3');
    assert.equal(tierOf(33554432, X86), 'L3');
    assert.equal(tierOf(33554433, X86), 'DRAM');
});

test('A2: tierOf fails closed on a bad l1d', () => {
    for (const bad of [0, null, NaN, 'unknown', undefined, -1, Infinity]) {
        assert.equal(tierOf(1000, { l1d: bad, l2: 16777216, l3: 'none' }), 'unknown', String(bad));
    }
});

test('A2: tierOf fails closed on bad l2 / l3, inverted sizes, bad bytes', () => {
    assert.equal(tierOf(1000, { l1d: 1024, l2: 'unknown', l3: 'none' }), 'unknown');
    assert.equal(tierOf(1000, { l1d: 1024, l2: 4096 }), 'unknown');            // l3 missing
    for (const bad of ['unknown', 0, NaN, -5, null, Infinity, 'None']) {
        assert.equal(tierOf(1000, { l1d: 1024, l2: 4096, l3: bad }), 'unknown', 'l3 ' + String(bad));
    }
    assert.equal(tierOf(1000, { l1d: 8192, l2: 4096, l3: 'none' }), 'unknown');   // l1d > l2
    assert.equal(tierOf(1000, { l1d: 1024, l2: 8192, l3: 4096 }), 'unknown');     // l2 > l3
    for (const badBytes of [NaN, -1, Infinity, undefined, 'x']) {
        assert.equal(tierOf(badBytes, P), 'unknown', String(badBytes));
    }
});

test('A2 control: the E-class sizes flip 131072 -> L2 and 16777216 -> DRAM (labels follow sizes)', () => {
    assert.equal(tierOf(131072, E), 'L2');
    assert.equal(tierOf(16777216, E), 'DRAM');
    assert.notEqual(tierOf(131072, E), tierOf(131072, P));
    assert.notEqual(tierOf(16777216, E), tierOf(16777216, P));
});

test('A2: nearOf class-split / edge / clear', () => {
    assert.equal(nearOf(131072, P, E), 'class-split');          // L1 vs L2
    assert.equal(nearOf(100000, P, null), 'edge');              // 65536 < 100000 < 262144
    assert.equal(nearOf(16384, P, null), 'clear');              // far from 131072
    assert.equal(nearOf(16384, P, E), 'clear');
    // A6: fail closed -- invalid label class or bytes -> 'unknown'; an invalid alt alone = null.
    assert.equal(nearOf(1000, { l1d: 0, l2: 4096, l3: 'none' }, E), 'unknown');
    assert.equal(nearOf(NaN, P, E), 'unknown');
    assert.equal(nearOf(16384, P, { l1d: 'unknown', l2: 'unknown', l3: 'unknown' }), nearOf(16384, P, null));
    assert.equal(nearOf(100000, P, { l1d: 'unknown', l2: 'unknown', l3: 'unknown' }), 'edge');                 // L1 on both classes, far from every edge
});

const FIX_PE = [
    'hw.ncpu: 10',
    'hw.memsize: 25769803776',
    'hw.pagesize: 16384',
    'hw.cachelinesize: 128',
    'hw.l1dcachesize: 65536',
    'hw.l2cachesize: 4194304',
    'hw.perflevel0.name: Performance',
    'hw.perflevel0.l1dcachesize: 131072',
    'hw.perflevel0.l2cachesize: 16777216',
    'hw.perflevel1.name: Efficiency',
    'hw.perflevel1.l1dcachesize: 65536',
    'hw.perflevel1.l2cachesize: 4194304',
    ''
].join('\n');

test('A2: parseSysctl on the P/E fixture gives label P, alt E, line 128, page 16384, mem', () => {
    const h = CT.parseSysctl(FIX_PE);
    assert.equal(h.source, 'sysctl');
    assert.equal(h.label.name, 'Performance');
    assert.equal(h.label.l1d, 131072);
    assert.equal(h.label.l2, 16777216);
    assert.equal(h.label.l3, 'none');
    assert.notEqual(h.alt, null);
    assert.equal(h.alt.name, 'Efficiency');
    assert.equal(h.alt.l1d, 65536);
    assert.equal(h.alt.l2, 4194304);
    assert.equal(h.alt.l3, 'none');
    assert.equal(h.cacheLine, 128);
    assert.equal(h.pageSize, 16384);
    assert.equal(h.memBytes, 25769803776);
    assert.equal(tierOf(131072, h.label), 'L1');
    assert.equal(tierOf(131072, h.alt), 'L2');
});

test('A2: parseSysctl without perflevel keys uses the un-prefixed keys, alt null', () => {
    const h = CT.parseSysctl(['hw.l1dcachesize: 65536', 'hw.l2cachesize: 4194304',
        'hw.cachelinesize: 64', 'hw.pagesize: 4096', ''].join('\n'));
    assert.equal(h.label.l1d, 65536);
    assert.equal(h.label.l2, 4194304);
    assert.equal(h.label.l3, 'none');
    assert.equal(h.alt, null);
    assert.equal(h.cacheLine, 64);
    assert.equal(h.pageSize, 4096);
    assert.equal(h.memBytes, 'unknown');
});

test('A2: parseSysctl with hw.l3cachesize gives a numeric l3', () => {
    const h = CT.parseSysctl(['hw.l1dcachesize: 32768', 'hw.l2cachesize: 1048576',
        'hw.l3cachesize: 33554432', ''].join('\n'));
    assert.equal(h.label.l3, 33554432);
    assert.equal(tierOf(1048577, h.label), 'L3');
});

test('A2: parseSysctl on empty text -> every field the STRING unknown, tierOf unknown', () => {
    const h = CT.parseSysctl('');
    assert.equal(h.label.l1d, 'unknown');
    assert.equal(h.label.l2, 'unknown');
    assert.equal(h.label.l3, 'unknown');
    assert.equal(h.alt, null);
    assert.equal(h.cacheLine, 'unknown');
    assert.equal(h.pageSize, 'unknown');
    assert.equal(h.memBytes, 'unknown');
    assert.equal(tierOf(1000, h.label), 'unknown');
});

test('A2: parseSysfs maps Data/Unified by level and ignores Instruction', () => {
    const entries = [
        { level: '1', type: 'Data', size: '32K' },
        { level: '1', type: 'Instruction', size: '32K' },
        { level: '2', type: 'Unified', size: '1024K' },
        { level: '3', type: 'Unified', size: '32M' }
    ];
    const h = CT.parseSysfs(entries);
    assert.equal(h.source, 'sysfs');
    assert.equal(h.label.l1d, 32768);
    assert.equal(h.label.l2, 1048576);
    assert.equal(h.label.l3, 33554432);
    assert.equal(h.alt, null);
    // An Instruction entry with a DIFFERENT size listed first must not win.
    const h2 = CT.parseSysfs([{ level: '1', type: 'Instruction', size: '16K' }, entries[0], entries[2], entries[3]]);
    assert.equal(h2.label.l1d, 32768);
    // L1 and L2 listed, no L3 -> 'none'.
    const h3 = CT.parseSysfs([entries[0], entries[2]]);
    assert.equal(h3.label.l3, 'none');
});

// ---- A3 / A4 (self-spawned --expose-gc child) -----------------------------------
let childResult = null;
function runChild() {
    if (childResult !== null) return childResult;
    const env = Object.assign({}, process.env, { LITE_O1_CACHETIER_CHILD: 'alloc' });
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [...CHILD_FLAGS, SELF],
        { env, encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
    let rep = null, parseErr = null;
    const lines = (r.stdout || '').split('\n').filter((l) => l.trim() !== '');
    try { rep = JSON.parse(lines[lines.length - 1]); } catch (e) { parseErr = e; }
    childResult = { r, rep, parseErr };
    return childResult;
}
function childReport() {
    const c = runChild();
    assert.equal(c.r.error, undefined, 'child did not run: ' + (c.r.error && c.r.error.message));
    assert.equal(c.r.status, 0, 'child exit ' + c.r.status + '\n' + c.r.stderr);
    assert.equal(c.parseErr, null, 'child stdout is not one JSON line:\n' + c.r.stdout);
    return c.rep;
}

test('A3: the child measures exactly the 12 expected lanes', () => {
    const rep = childReport();
    assert.deepEqual(rep.lanes.map((l) => l.name), expectedLaneNames());
});

test('A3a: every kernel lane retains 0 B (rounded) per call and the allocating control reads >= 16 B/call', () => {
    const rep = childReport();
    assert.deepEqual(allocVerdict(rep), []);
});

test('A3 control: the verdict rejects a forged null bytesPerCall', () => {
    const rep = JSON.parse(JSON.stringify(childReport()));
    rep.lanes[3].bytesPerCall = null;
    assert.notDeepEqual(allocVerdict(rep), []);
});

test('A3 control: the verdict rejects a forged lane count of 11', () => {
    const rep = JSON.parse(JSON.stringify(childReport()));
    rep.lanes.pop();
    assert.equal(rep.lanes.length, 11);
    assert.notDeepEqual(allocVerdict(rep), []);
});

test('A3 control: the verdict rejects a lane > 0 and a control that reads 0', () => {
    const rep = JSON.parse(JSON.stringify(childReport()));
    const a = JSON.parse(JSON.stringify(rep));
    a.lanes[0].bytesPerCall = 16;
    assert.notDeepEqual(allocVerdict(a), []);
    const b = JSON.parse(JSON.stringify(rep));
    b.control.bytesPerCall = 0;
    assert.notDeepEqual(allocVerdict(b), []);
    const c = JSON.parse(JSON.stringify(rep));
    c.control.bytesPerCall = null;
    assert.notDeepEqual(allocVerdict(c), []);
});

test('A3b: the child reports the 12 lanes, two windows each', () => {
    const rep = childReport();
    assert.deepEqual(rep.scav.lanes.map((l) => l.name), expectedLaneNames());
    for (const l of rep.scav.lanes) assert.equal(l.windows.length, 2, l.name);
});

test('A3b: no lane scavenges or runs a major GC in either 2^20-op window; the transient control does', () => {
    const rep = childReport();
    assert.deepEqual(scavVerdict(rep), []);
    const cm = Math.max(rep.scav.control.windows[0].minor, rep.scav.control.windows[1].minor);
    assert.ok(cm >= 1, 'control scavenges ' + cm);
});

test('A3b control: the verdict rejects a lane at 1 scavenge, a missing window, and a control at 0', () => {
    const rep = childReport();
    const copy = () => JSON.parse(JSON.stringify(rep));
    const a = copy(); a.scav.lanes[2].windows[1].minor = 1;
    assert.notDeepEqual(scavVerdict(a), []);
    const b = copy(); b.scav.lanes[5].windows.pop();
    assert.notDeepEqual(scavVerdict(b), []);
    const c = copy(); c.scav.control.windows = [{ minor: 0, major: 0 }, { minor: 0, major: 0 }];
    assert.notDeepEqual(scavVerdict(c), []);
    const d = copy(); d.scav.lanes[0].windows[0].major = 1;
    assert.notDeepEqual(scavVerdict(d), []);
    const e = copy(); e.scav.lanes.pop();
    assert.notDeepEqual(scavVerdict(e), []);
});

test('A4: 20 cycles x 5 members (build, run, drop) leave the lite-leak tracker empty after GC', () => {
    const rep = childReport();
    assert.deepEqual(retentionVerdict(rep), []);
    assert.equal(rep.retention.before, 100);
    assert.equal(rep.retention.after, 0);
});

test('A4 control: keeping the subjects alive leaves 100 tracked; the verdict rejects forged leaks', () => {
    const rep = JSON.parse(JSON.stringify(childReport()));
    assert.equal(rep.retention.controlAfter, 100);
    const a = JSON.parse(JSON.stringify(rep));
    a.retention.after = 3;
    assert.notDeepEqual(retentionVerdict(a), []);
    const b = JSON.parse(JSON.stringify(rep));
    b.retention.controlAfter = 0;
    assert.notDeepEqual(retentionVerdict(b), []);
});

// ---- A5 -------------------------------------------------------------------------
const HOST = {
    source: 'sysctl',
    label: { name: 'Performance', l1d: 131072, l2: 16777216, l3: 'none' },
    alt: { name: 'Efficiency', l1d: 65536, l2: 4194304, l3: 'none' },
    cacheLine: 128,
    pageSize: 16384,
    memBytes: 25769803776
};
const STRUCT = ['member', 'op', 'rung', 'n', 'bytes', 'pages', 'tier', 'tierAlt', 'near', 'reason'];
const TIMING = ['rand', 'seq', 'keygenRand', 'keygenSeq'];

function clock(step) { let t = 0; return () => (t += step); }
function runWith(now) {
    return CT.runCurve({ host: HOST, now, K: 3, Q: 1 << 10, rungs: [1 << 14, 1 << 16], maxAlloc: 1 << 29, seed: 1, members: MEMBERS });
}
function structural(rows) { return rows.map((r) => { const o = {}; for (const f of STRUCT) o[f] = r[f]; return o; }); }
/** Test-local CONTROL runner: drops rows whose rand.median exceeds a constant (ns/op). */
function thresholdRunner(now) {
    return runWith(now).rows.filter((r) => !(typeof r.rand === 'object' && r.rand !== null && r.rand.median > 1000));
}

test('A5: STRUCTURAL row fields are identical under +1us, +10s and constant clocks', () => {
    const r1 = runWith(clock(1000)).rows;
    const r2 = runWith(clock(1e10)).rows;
    const r3 = runWith(() => 5000).rows;
    assert.equal(r1.length, MEMBERS.length * 2);
    assert.deepEqual(structural(r2), structural(r1));
    assert.deepEqual(structural(r3), structural(r1));
    for (const r of r1) {
        assert.equal(typeof r.n, 'number', r.member);
        assert.ok(r.bytes <= r.rung, r.member + ' touched bytes fit the rung');
        assert.equal(r.pages, Math.ceil(r.bytes / HOST.pageSize));
        assert.equal(r.tier, tierOf(r.bytes, HOST.label));
        assert.equal(r.tierAlt, tierOf(r.bytes, HOST.alt));
        assert.equal(r.near, nearOf(r.bytes, HOST.label, HOST.alt));
    }
});

test('A5: under a constant clock every timing field is the string n/a', () => {
    for (const r of runWith(() => 5000).rows) {
        for (const f of TIMING) assert.equal(r[f], 'n/a', r.member + '.' + f);
    }
});

test('A5: under a stepping clock the timing fields are measurements, not n/a', () => {
    for (const r of runWith(clock(1000)).rows) {
        for (const f of TIMING) {
            assert.equal(typeof r[f], 'object', r.member + '.' + f);
            for (const s of ['median', 'min', 'max', 'first']) assert.ok(Number.isFinite(r[f][s]), f + '.' + s);
        }
    }
});

test('A5: tierAlt is the string n/a when host.alt is null', () => {
    const h = Object.assign({}, HOST, { alt: null });
    const res = CT.runCurve({ host: h, now: clock(1000), K: 3, Q: 1 << 10, rungs: [1 << 14], maxAlloc: 1 << 29, seed: 1, members: ['SparseSet'] });
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].tierAlt, 'n/a');
    assert.notEqual(res.rows[0].near, 'class-split');
});

test('A5 control: a threshold-dropping runner diverges under the +1us and +10s clocks', () => {
    const a = thresholdRunner(clock(1000));
    const b = thresholdRunner(clock(1e10));
    assert.notDeepEqual(structural(a), structural(b));
});

test('A5: MEMBERS (5) + EXCLUDED (16) equal Matrix SUBJECTS (21), no overlap', async () => {
    const { SUBJECTS } = await import('../benchmark/Matrix.mjs');
    assert.equal(MEMBERS.length, 5);
    assert.equal(Object.keys(EXCLUDED).length, 16);
    assert.ok(Object.isFrozen(MEMBERS) && Object.isFrozen(EXCLUDED) && Object.isFrozen(LADDER_BYTES));
    const ex = Object.keys(EXCLUDED);
    for (const m of MEMBERS) assert.ok(!ex.includes(m), 'overlap ' + m);
    assert.deepEqual([...MEMBERS, ...ex].sort(), [...SUBJECTS].sort());
    const reasons = ['structure-fixed', 'same-substrate', 'own-prng', 'second-dimension'];
    for (const [m, why] of Object.entries(EXCLUDED)) assert.ok(reasons.includes(why), m + ' -> ' + why);
    const count = (w) => ex.filter((m) => EXCLUDED[m] === w).length;
    assert.equal(count('structure-fixed'), 10);
    assert.equal(count('same-substrate'), 2);
    assert.equal(count('own-prng'), 2);
    assert.equal(count('second-dimension'), 2);
    assert.deepEqual([...MEMBERS], ['SparseSet', 'UnionFind', 'CuckooMap', 'BitSet', 'RankSelect']);
    assert.deepEqual([...LADDER_BYTES], [2 ** 14, 2 ** 16, 2 ** 18, 2 ** 20, 2 ** 22, 2 ** 24, 2 ** 26, 2 ** 28]);
});

test('A5: touchedBytes is bounded by Dimensions.memberBytes (equal for SparseSet)', async () => {
    const { memberBytes } = await import('../benchmark/Dimensions.mjs');
    for (const m of MEMBERS) {
        const obj = CT.buildSubject(m, 1 << 10);
        const t = CT.touchedBytes(m, obj);
        assert.ok(Number.isFinite(t) && t > 0, m);
        const full = memberBytes(m, obj);
        if (m === 'SparseSet') assert.equal(t, full);
        else if (typeof full === 'number' && Number.isFinite(full)) assert.ok(t <= full, m + ' ' + t + ' <= ' + full);
    }
});

test('A5: sizeFor picks the largest power-of-two n whose touched bytes fit; allocBytes >= touched', () => {
    for (const m of MEMBERS) {
        for (const target of [1 << 16, 1 << 18]) {
            const { n, reason } = CT.sizeFor(m, target, 2 ** 29);
            assert.equal(reason, 'ok', m);
            assert.equal(n & (n - 1), 0, m + ' n power of two');
            const t = CT.touchedBytes(m, CT.buildSubject(m, n));
            assert.ok(t <= target, m + ' fits');
            assert.ok(CT.touchedBytes(m, CT.buildSubject(m, n * 2)) > target, m + ' next power does not fit');
            assert.ok(CT.allocBytes(m, n) >= t, m + ' alloc >= touched');
        }
    }
    const big = CT.sizeFor('BitSet', 2 ** 28, 2 ** 29);
    assert.equal(big.n, 'n/a');
    assert.equal(big.reason, 'ctor-cap');
});

test('A5/A8: buildSubject sets every key / EVERY bit; unknown member throws [bench]', () => {
    const n = 64;
    const s = CT.buildSubject('SparseSet', n), c = CT.buildSubject('CuckooMap', n), b = CT.buildSubject('BitSet', n);
    for (let i = 0; i < n; i++) {
        assert.equal(s.has(i), true, 'SparseSet ' + i);
        assert.equal(c.has(i), true, 'CuckooMap ' + i);
        assert.equal(b.test(i), true, 'BitSet ' + i);
    }
    assert.throws(() => CT.buildSubject('NoSuchMember', 16), /\[bench\]/);
});

test('A5: capped rows carry n/a in every field; op is the bare method name', () => {
    const res = CT.runCurve({ host: HOST, now: clock(1000), K: 3, Q: 1 << 10, rungs: [2 ** 28], maxAlloc: 1 << 29, seed: 1, members: ['BitSet'] });
    assert.equal(res.rows.length, 1);
    const r = res.rows[0];
    assert.ok(r.reason === 'ctor-cap' || r.reason === 'alloc-cap', String(r.reason));
    for (const f of ['n', 'bytes', 'pages', 'tier', 'tierAlt', 'near', ...TIMING]) assert.equal(r[f], 'n/a', f);
    assert.equal(r.op, 'test');
    assert.ok(res.provenance.warm, 'provenance.warm');
    const ops = {};
    for (const x of runWith(clock(1000)).rows) ops[x.member] = x.op;
    assert.deepEqual(ops, { SparseSet: 'has', UnionFind: 'find', CuckooMap: 'has', BitSet: 'test', RankSelect: 'rank1' });
});

test('A5: runCurve throws [bench] on an unknown opt key; sizeFor floors at n = 2', () => {
    assert.throws(() => CT.runCurve({ host: HOST, now: clock(1), bogusKey: 1 }), /\[bench\]/);
    const f = CT.sizeFor('SparseSet', 16, 2 ** 29);   // 16 B = the smallest (n = 2) SparseSet subject
    assert.equal(f.n, 2);
    assert.throws(() => CT.sizeFor('SparseSet', 1, 2 ** 29), /\[bench\]/);   // below the smallest subject
    for (const bad of [0, -1, NaN, Infinity]) assert.throws(() => CT.sizeFor('SparseSet', bad, 2 ** 29), /\[bench\]/);
});

// P1: the KEY each kernel hands to the member op. The final state alone cannot see it.
const SPY_OP = { SparseSet: 'has', UnionFind: 'find', CuckooMap: 'has', BitSet: 'test', RankSelect: 'rank1' };
test('A1/A7: every rand kernel passes the top k bits of each new state to the op; every seq kernel passes (start + i) & mask', () => {
    const k = 10, mask = (1 << k) - 1, q = 4096, start = 77;
    for (const m of MEMBERS) {
        const seen = new Int32Array(q);
        let at = 0;
        const spy = { [SPY_OP[m]](x) { seen[at++] = x; return 1; } };
        const out = new Int32Array(2);
        out[1] = start;
        KERNELS[m].rand(spy, mask, q, out);
        assert.equal(at, q, m + ' rand op count');
        let s = start;
        for (let i = 0; i < q; i++) {
            s = (Math.imul(s, 1664525) + 1013904223) | 0;
            assert.equal(seen[i], s >>> (32 - k), m + ' rand key ' + i);
        }
        assert.equal(out[0], q, m + ' rand accumulator');
        out[1] = start;
        at = 0;
        KERNELS[m].seq(spy, mask, q, out);
        assert.equal(at, q, m + ' seq op count');
        for (let i = 0; i < q; i++) assert.equal(seen[i], (start + 1 + i) & mask, m + ' seq key ' + i);
        assert.equal(out[0], q, m + ' seq accumulator');
    }
});

test('A1/A7: KEYGEN.rand / .seq fold exactly those keys into out[0]', () => {
    const k = 10, mask = (1 << k) - 1, q = 4096, start = 77;
    const out = new Int32Array(2);
    out[1] = start;
    KEYGEN.rand(null, mask, q, out);
    let s = start, a = 0;
    for (let i = 0; i < q; i++) { s = (Math.imul(s, 1664525) + 1013904223) | 0; a = (a + (s >>> (32 - k))) | 0; }
    assert.equal(out[0], a);
    out[1] = start;
    KEYGEN.seq(null, mask, q, out);
    let b = 0;
    for (let i = 0; i < q; i++) b = (b + ((start + 1 + i) & mask)) | 0;
    assert.equal(out[0], b);
});

// P3: the only guard on a measured time is dt <= 0. Any other guard, trim or scale breaks exactness.
test('A5: every row survives and every timing stat equals step / Q exactly under 1 ns, 1 us and 10 s clocks', () => {
    const base = structural(runWith(clock(1000)).rows);
    assert.equal(base.length, MEMBERS.length * 2);
    for (const step of [1, 1000, 1e10]) {
        const rows = runWith(clock(step)).rows;
        assert.deepEqual(structural(rows), base, 'structural at step ' + step);
        for (const r of rows) {
            for (const f of TIMING) {
                assert.equal(typeof r[f], 'object', r.member + '.' + f + ' at step ' + step);
                for (const s of ['median', 'min', 'max', 'first']) {
                    assert.equal(r[f][s], step / 1024, r.member + '.' + f + '.' + s + ' at step ' + step);
                }
            }
        }
    }
});

// P4: lane-vs-lane rules. A uniform clock gives every lane the same dt, so it cannot see them.
function skewClock(seed) {
    let t = 0, x = seed | 0;
    return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; t += 1 + ((x >>> 0) % 1000) ** 3; return t; };
}
test('A5: STRUCTURAL fields are identical when the lanes of a row read very different times', () => {
    const base = structural(runWith(clock(1000)).rows);
    let randOver = 0, seqOver = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
        const rows = runWith(skewClock(seed)).rows;
        assert.deepEqual(structural(rows), base, 'seed ' + seed);
        for (const r of rows) {
            if (r.rand.median > 8 * r.seq.median) randOver++;
            if (r.seq.median > 8 * r.rand.median) seqOver++;
        }
    }
    // coverage of the injected clock (not a timing verdict): both orders must really occur
    assert.ok(randOver >= 4 && seqOver >= 4, 'coverage: rand >> seq in ' + randOver + ' rows, seq >> rand in ' + seqOver);
});

// P5: Decision 6. [needs F1 for the last assertion]
test('D6: preliminary defaults TRUE; only LITE_O1_HOST_QUIET=1 or preliminary:false clears it; a missing flag renders PRELIMINARY', () => {
    const saved = process.env.LITE_O1_HOST_QUIET;
    const o = { host: HOST, now: clock(1000), K: 1, Q: 64, rungs: [1 << 14], maxAlloc: 1 << 29, seed: 1, members: ['SparseSet'] };
    try {
        delete process.env.LITE_O1_HOST_QUIET;
        const d = CT.runCurve(o);
        assert.equal(d.provenance.preliminary, true);
        assert.match(CT.renderMarkdown(d), /^- status: PRELIMINARY/m);
        process.env.LITE_O1_HOST_QUIET = '1';
        assert.equal(CT.runCurve(o).provenance.preliminary, false);
        process.env.LITE_O1_HOST_QUIET = 'true';
        assert.equal(CT.runCurve(o).provenance.preliminary, true);
        delete process.env.LITE_O1_HOST_QUIET;
        const q = CT.runCurve(Object.assign({ preliminary: false }, o));
        assert.match(CT.renderMarkdown(q), /^- status: QUIET-flagged/m);
        const forged = JSON.parse(JSON.stringify(q));
        delete forged.provenance.preliminary;
        assert.match(CT.renderMarkdown(forged), /^- status: PRELIMINARY/m);
    } finally {
        if (saved === undefined) delete process.env.LITE_O1_HOST_QUIET; else process.env.LITE_O1_HOST_QUIET = saved;
    }
});

// P6: [needs F2]
test('render: "the host reports one class" is printed only for a sysctl host', () => {
    const o = { now: clock(1000), K: 1, Q: 64, rungs: [1 << 14], maxAlloc: 1 << 29, seed: 1, members: ['SparseSet'] };
    const one = CT.renderMarkdown(CT.runCurve(Object.assign({ host: Object.assign({}, HOST, { alt: null }) }, o)));
    assert.match(one, /^- alt core class: n\/a \(the host reports one class\)$/m);
    const sysfs = CT.parseSysfs([{ level: '1', type: 'Data', size: '32K' }, { level: '2', type: 'Unified', size: '1024K' }]);
    for (const host of [CT.parseSysctl(''), sysfs]) {
        const md = CT.renderMarkdown(CT.runCurve(Object.assign({ host }, o)));
        assert.doesNotMatch(md, /the host reports one class/, host.source);
        assert.match(md, /^- alt core class: unknown/m, host.source);
    }
});

// P7
test('A5: touchedBytes pinned per member at n = 2^10 -- the bytes that pick the tier label', () => {
    const want = { SparseSet: 8192, UnionFind: 4096, CuckooMap: 20480, BitSet: 128, RankSelect: 152 };
    for (const m of MEMBERS) assert.equal(CT.touchedBytes(m, CT.buildSubject(m, 1 << 10)), want[m], m);
});

// Parity pin (holds before and after the Uint16 stamp): 10 x 2n <= 2^t iff n <= 2^(t-5), same as 12 x 2n.
test('A5: sizeFor CuckooMap picks n = 2^(t-5) on every LADDER_BYTES rung and on 2^30', () => {
    for (const target of [...LADDER_BYTES, 2 ** 30]) {
        const t = Math.log2(target);
        assert.equal(CT.sizeFor('CuckooMap', target, 2 ** 31).n, 2 ** (t - 5), 'target 2^' + t);
    }
});

test('A8: RankSelect has EVERY bit set; UnionFind is one component of depth <= 1', () => {
    const n = 4096;
    const r = CT.buildSubject('RankSelect', n);
    for (let i = 0; i <= n; i += 37) assert.equal(r.rank1(i), i, 'rank1(' + i + ')');
    assert.equal(r.rank1(n), n);
    const u = CT.buildSubject('UnionFind', n);
    const root = u.find(0);
    for (let i = 0; i < n; i++) assert.equal(u._parent[i], root, 'parent of ' + i);
});

// P8
test('A5: no script other than bench:tiers runs the curve (lifecycle hooks included)', () => {
    const pkg = JSON.parse(readFileSync(PKG_URL, 'utf8'));
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
        if (name === 'bench:tiers') continue;
        assert.ok(!cmd.includes('bench:tiers') && !cmd.includes('CacheTier.mjs'), name + ' runs the curve: ' + cmd);
    }
});

// P9
test('A5: allocBytes equals the typed-array bytes of the built subject (+ the RankSelect word source)', () => {
    for (const m of MEMBERS) {
        for (const n of [1 << 6, 1 << 12, 1 << 16]) {
            const o = CT.buildSubject(m, n);
            let sum = m === 'RankSelect' ? 4 * Math.ceil(n / 32) : 0;
            for (const key of Object.keys(o)) if (ArrayBuffer.isView(o[key])) sum += o[key].byteLength;
            assert.equal(CT.allocBytes(m, n), sum, m + ' n=' + n);
        }
    }
});

// P10
test('A2: a present-but-unusable cache size is the string unknown, never none and never 0', () => {
    for (const v of ['0', '-1', '32K', '', 'abc', '1e6']) {
        const h = CT.parseSysctl('hw.l1dcachesize: 32768\nhw.l2cachesize: 262144\nhw.l3cachesize: ' + v + '\n');
        assert.equal(h.label.l3, 'unknown', 'l3 "' + v + '"');
        assert.equal(tierOf(1000, h.label), 'unknown', 'l3 "' + v + '"');
    }
    const f = (size) => CT.parseSysfs([{ level: '1', type: 'Data', size: '48K\n' }, { level: '2', type: 'Unified', size: '2048K' },
        { level: '3', type: 'Unified', size }]).label;
    assert.deepEqual([f('260M').l1d, f('260M').l2, f('260M').l3], [49152, 2097152, 272629760]);
    for (const bad of ['garbage', '0K', '', '12Q', '-4K']) assert.equal(f(bad).l3, 'unknown', '"' + bad + '"');
});

// P11
test('D2: the default maxAlloc is min(2^29, RAM / 8) when the host reports RAM, 2^29 when it does not', () => {
    const o = { now: clock(1000), K: 1, Q: 64, rungs: [1 << 14], seed: 1, members: ['SparseSet'] };
    const withMem = (memBytes) => CT.runCurve(Object.assign({ host: Object.assign({}, HOST, { memBytes }) }, o)).provenance.maxAlloc;
    assert.equal(withMem(2 ** 30), 2 ** 27);
    assert.equal(withMem(25769803776), 2 ** 29);
    assert.equal(withMem('unknown'), 2 ** 29);
});

// P12
test('render: the header carries the provenance and the footer carries the RISK disclosures', () => {
    const md = CT.renderMarkdown(runWith(clock(1000)));
    for (const s of ['- date: ', '- host: ', '- label core class: Performance', '- alt core class: Efficiency', '- node: ',
        '- load (1 / 5 / 15 min): before ', ', after ', '- other node processes >= 10% CPU at start: ',
        '- K 3 timed reps, Q 1024 ops per rep, seed 0x1', 'THROUGHPUT', 'It is not a miss-latency measurement',
        'may migrate between core classes', 'down a column, not across lanes', '100% hits', 'reported, never subtracted']) {
        assert.ok(md.includes(s), 'missing: ' + s);
    }
});

test('A5: package.json pins -- bench:tiers script, no wiring into test / verify, no deps, no bench files shipped', () => {
    const pkg = JSON.parse(readFileSync(PKG_URL, 'utf8'));
    assert.equal(pkg.scripts['bench:tiers'], 'node benchmark/CacheTier.mjs');
    for (const s of ['test', 'verify']) {
        assert.ok(typeof pkg.scripts[s] === 'string', s);
        assert.ok(!pkg.scripts[s].includes('bench:tiers'), s + ' mentions bench:tiers');
        assert.ok(!pkg.scripts[s].includes('benchmark/'), s + ' mentions benchmark/');
    }
    assert.equal(pkg.dependencies, undefined);
    for (const f of pkg.files) {
        assert.ok(!f.startsWith('benchmark') && !f.startsWith('test'), 'files[] ships ' + f);
    }
});

test('A5: a bare import of benchmark/CacheTier.mjs prints nothing and exits 0', () => {
    const env = Object.assign({}, process.env);
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath,
        ['--input-type=module', '-e', 'await import(' + JSON.stringify(CT_URL) + ');'],
        { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.error, undefined);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
    assert.equal(r.status, 0);
});

test('file is ASCII-only (U+00D7 and U+00B5 excepted)', () => {
    const src = readFileSync(SELF, 'utf8');
    for (let i = 0; i < src.length; i++) {
        const c = src.charCodeAt(i);
        assert.ok((c >= 32 && c <= 126) || c === 10 || c === 0xD7 || c === 0xB5, 'non-ASCII at offset ' + i);
    }
});

// Input validation (reviewer-supplied): buildSubject floors at n = 2; runCurve refuses a run that would pass the key generator's 2^32 period.
test('buildSubject rejects n < 2; runCurve rejects (K + 2) * Q >= 2^32', () => {
    for (const m of MEMBERS) assert.throws(() => CT.buildSubject(m, 1), /\[bench\]/, m);
    assert.throws(() => CT.runCurve({ host: HOST, now: clock(1), K: 4094, Q: 2 ** 20 }), /\[bench\].*2\^32/);
});
