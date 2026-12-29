/**
 * @zakkster/lite-o1 -- WindowFold.push() boundary matrix (A7 qa, node:test).
 *
 * Complements WindowFoldPushParity.test.js (random traces from position 0, monomorphic call site):
 *   1. Position WRAP matrix: twins started just below 2^30, 2^31, 2^32 and 2^53 - 2^13 cross the wrap
 *      for real (a trace from 0 never does). Live push vs the HEAD push body (refPush, verbatim) on a
 *      twin of the same build: Object.is on every field + _val/_agg bytes + query; MIN / MAX also vs a
 *      brute-force fold of the TRUE window (shadow array), not the design's geometry.
 *   2. Integer / special VALUE matrix (-1, 2^30, 2^31-1, 2^31, 2^32-1, 2^32, 2^53-1, 2^53, +/-0,
 *      subnormals, +/-Inf, NaN, null, undefined) x 4 ops.
 *   3. Capacity N-1 / N / N+1 (full reject = byte-identical no-op, then push after evict).
 *   4. Kept-accumulator lanes through ONE shared call site (MIN asc / MAX desc / SUM frac / MAX desc
 *      SUBNORMAL), values PRE-BOXED in a generic array, 200k steps so push runs optimized: query ==
 *      the closed-form true-window answer every step (a value oracle -- no GC / timing read).
 *   5. Re-entrant write during forEach (push / evict / clear inside the callback), duplicate clear.
 *   6. Adversarial: Number objects, valueOf / toString traps, a Proxy -> TypeError, state untouched,
 *      the coercion side effects identical live vs refPush.
 *
 * LITE_O1_WFB_SRC=<path>  test another O1 build (resolved against cwd; a missing file FAILS).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SRC_ENV = process.env.LITE_O1_WFB_SRC;
const SRC = SRC_ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), SRC_ENV);
if (!existsSync(SRC)) throw new Error('[WindowFoldPushBoundary] LITE_O1_WFB_SRC file not found: ' + SRC); // fail closed
const { WindowFold } = await import(pathToFileURL(SRC).href);
if (typeof WindowFold !== 'function') throw new Error('[WindowFoldPushBoundary] no WindowFold export in ' + SRC);

const OPS = ['SUM', 'MIN', 'MAX', 'PRODUCT'];
const MAX_SEQ = 2 ** 53;
const FIELDS = ['_F', '_E', '_s', '_bsum', '_job', '_e0', '_aggMid', '_c', '_revAcc', '_m', '_p', '_aggS2'];

// FIELDS guard: a renamed private field reads undefined on BOTH twins and Object.is would pass silently.
test('FIELDS guard: every compared field is a number on a fresh WindowFold', () => {
    const wf = new WindowFold(1, 'SUM');
    for (const f of FIELDS) assert.equal(typeof wf[f], 'number', 'field ' + f + ' is not a number (renamed?)');
});
const CEIL_ERR = 'RangeError: [lite-o1] WindowFold position ceiling 2^53 reached; call clear() to reuse';

// Reference combine: the arms of the 1.14.1 WindowFold._cmb, keyed by the public `op`, so no private
// combine method is needed. Left (older) OP right (newer).
function cmb(op, x, y) {
    if (op === 'SUM') return x + y;
    if (op === 'MIN') return x < y ? x : y;
    if (op === 'MAX') return x > y ? x : y;
    if (op === 'PRODUCT') return x * y;
    throw new Error('[WindowFoldPushBoundary] no reference combine for op ' + String(op));
}

// ---- the HEAD (before-A7, 3f2411c) push body, verbatim (this -> wf, _cmb -> cmb) ----
function refPush(wf, v) {
    if (typeof v !== 'number' || v !== v) return wf._bad(v); // v !== v -> NaN
    if (wf._E >= MAX_SEQ) return wf._seqOverflow();
    if (wf._E - wf._F === wf._cap) return wf._full();
    wf._val[wf._E & wf._mask] = v;
    wf._bsum = cmb(wf.op, wf._bsum, v);
    wf._E++;
    wf._advance();
    return wf;
}
function livePush(wf, v) { return wf.push(v); }

function attempt(fn, wf, v) {
    try { const r = fn(wf, v); return { ok: r === wf, err: null }; }
    catch (e) { return { ok: false, err: e.constructor.name + ': ' + e.message }; }
}
function bytesOf(ta) { return Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength); }
function sameState(a, b) {
    for (let i = 0; i < FIELDS.length; i++) if (!Object.is(a[FIELDS[i]], b[FIELDS[i]])) return FIELDS[i];
    if (!bytesOf(a._val).equals(bytesOf(b._val))) return '_val';
    if (!bytesOf(a._agg).equals(bytesOf(b._agg))) return '_agg';
    return null;
}
function snap(wf) {
    const f = new Float64Array(FIELDS.length);
    for (let i = 0; i < FIELDS.length; i++) f[i] = wf[FIELDS[i]];
    return Buffer.concat([Buffer.from(f.buffer), bytesOf(wf._val), bytesOf(wf._agg)]);
}
// An EMPTY, idle window whose monotone positions all sit at `base` (as if base pushes + evicts ran).
function atBase(wf, base) {
    wf._F = base; wf._E = base; wf._s = base; wf._e0 = base; wf._c = base; wf._m = base; wf._p = base;
    wf._job = 0;
    wf._bsum = wf._ident; wf._aggMid = wf._ident; wf._revAcc = wf._ident; wf._aggS2 = wf._ident;
    return wf;
}
// TRUE window fold (MIN / MAX only: exact, association-free up to +/-0 ties -> compared with ===).
function trueFold(op, arr) {
    let x = op === 'MIN' ? Infinity : -Infinity;
    for (let i = 0; i < arr.length; i++) x = op === 'MIN' ? Math.min(x, arr[i]) : Math.max(x, arr[i]);
    return x;
}
function rng(seed) {
    let a = seed | 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const INT_MATRIX = [0, 1, -1, 2 ** 30, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 1, 2 ** 53, -(2 ** 31), -(2 ** 53)];
const SPECIAL = [-0, 0, 5e-324, -5e-324, -3e-310, 2.2250738585072014e-308, Number.MAX_VALUE, -Number.MAX_VALUE, Infinity, -Infinity, 0.5, -1.5];
const BAD = [NaN, null, undefined, '1', 1n, Symbol('s'), true, {}];

test('wrap matrix: positions started below 2^30 / 2^31 / 2^32 / 2^53-2^13 cross the wrap; live == refPush twin == true window', () => {
    const BASES = [
        [2 ** 30 - 40, 2 ** 30],
        [2 ** 31 - 40, 2 ** 31],
        [2 ** 32 - 40, 2 ** 32],
        [MAX_SEQ - 2 ** 13, MAX_SEQ - 2 ** 13 + 1],
    ];
    const CAPS = [1, 2, 8, 64];
    const POOL = INT_MATRIX.concat(SPECIAL);
    let checks = 0;
    for (let bi = 0; bi < BASES.length; bi++) {
        const [base, wrap] = BASES[bi];
        for (let oi = 0; oi < OPS.length; oi++) {
            const op = OPS[oi];
            for (const cap of CAPS) {
                const r = rng(0x51ED ^ (bi * 7919 + oi * 104729 + cap));
                const live = atBase(new WindowFold(cap, op), base);
                const ref = atBase(new WindowFold(cap, op), base);
                const shadow = [];
                let maxE = base;
                for (let s = 0; s < 3000; s++) {
                    const a = r();
                    if (a < 0.35) { live.evict(); ref.evict(); if (shadow.length) shadow.shift(); }
                    else {
                        const v = r() < 0.4 ? POOL[(r() * POOL.length) | 0] : (r() * 2000 - 1000);
                        if (live.size === live.capacity && r() < 0.8) { live.evict(); ref.evict(); shadow.shift(); }
                        const lo = attempt(livePush, live, v);
                        const ro = attempt(refPush, ref, v);
                        assert.deepEqual(lo, ro, op + ' cap ' + cap + ' base ' + base + ' step ' + s + ' outcome');
                        if (lo.ok) shadow.push(v);
                    }
                    const d = sameState(live, ref);
                    assert.equal(d, null, op + ' cap ' + cap + ' base ' + base + ' step ' + s + ' field ' + d);
                    const q = live.query();
                    assert.ok(Object.is(q, ref.query()), op + ' query live vs ref, step ' + s);
                    assert.equal(live.size, shadow.length, 'size vs shadow');
                    if (op === 'MIN' || op === 'MAX') {
                        assert.ok(q === (shadow.length ? trueFold(op, shadow) : live._ident), op + ' cap ' + cap + ' base ' + base + ' step ' + s + ' true window (=== : a +/-0 tie is order-defined)');
                    }
                    if (live._E > maxE) maxE = live._E;
                    checks++;
                }
                // the run must cross the wrap point for real (the point of starting just below it)
                assert.ok(maxE > wrap, op + ' cap ' + cap + ' never crossed ' + wrap + ' (maxE ' + maxE + ')');
                let seq = '';
                live.forEach((x) => { seq += Object.is(x, -0) ? '-0,' : x + ','; });
                assert.equal(seq, shadow.map((x) => (Object.is(x, -0) ? '-0' : String(x))).join(',') + (shadow.length ? ',' : ''), 'forEach vs shadow');
            }
        }
    }
    assert.ok(checks >= 4 * 4 * 4 * 3000);
});

test('ceiling crossing at 2^53 from 2^53-5 with evicts in between: exactly 5 pushes ok, then RangeError (live == ref)', () => {
    for (const op of OPS) {
        const live = atBase(new WindowFold(2, op), MAX_SEQ - 5);
        const ref = atBase(new WindowFold(2, op), MAX_SEQ - 5);
        const outs = [];
        for (let k = 0; k < 7; k++) {
            const lo = attempt(livePush, live, 0.5 + k);
            const ro = attempt(refPush, ref, 0.5 + k);
            assert.deepEqual(lo, ro, op + ' push ' + k);
            outs.push(lo.ok ? 'ok' : lo.err);
            live.evict(); ref.evict();
            assert.equal(sameState(live, ref), null, op + ' state after push ' + k);
        }
        assert.deepEqual(outs, ['ok', 'ok', 'ok', 'ok', 'ok', CEIL_ERR, CEIL_ERR], op);
        assert.equal(live._E, MAX_SEQ, op + ' _E parked at 2^53');
        live.clear();
        assert.equal(live.push(1.5).query(), 1.5, op + ' clear() makes it reusable');
    }
});

test('value matrix: ints -1 / 2^30 / 2^31-1 / 2^31 / 2^32-1 / 2^32 / 2^53-1 / 2^53, +/-0, subnormals, +/-Inf, bad values x 4 ops', () => {
    const VALS = INT_MATRIX.concat(SPECIAL, BAD);
    for (const op of OPS) {
        for (const cap of [1, 4, 32]) {
            const live = new WindowFold(cap, op);
            const ref = new WindowFold(cap, op);
            const shadow = [];
            for (let k = 0; k < VALS.length * 3; k++) {
                const v = VALS[(k * 7) % VALS.length];
                if (live.size === live.capacity) { live.evict(); ref.evict(); shadow.shift(); }
                const before = snap(live);
                const lo = attempt(livePush, live, v);
                const ro = attempt(refPush, ref, v);
                assert.deepEqual(lo, ro, op + ' cap ' + cap + ' value ' + String(v));
                if (lo.ok) shadow.push(v);
                else {
                    assert.match(lo.err, /^TypeError: \[lite-o1\] WindowFold value must be a number and not NaN/, String(v));
                    assert.ok(snap(live).equals(before), 'rejected ' + String(v) + ' mutated state');
                }
                assert.equal(sameState(live, ref), null, op + ' cap ' + cap + ' after ' + String(v));
                assert.ok(Object.is(live.query(), ref.query()), op + ' query after ' + String(v));
                if (op === 'MIN' || op === 'MAX') assert.ok(live.query() === (shadow.length ? trueFold(op, shadow) : live._ident), op + ' true window after ' + String(v));
                // the stored slot is the exact value (subnormals / -0 / 2^53 bit-exact)
                if (lo.ok) assert.ok(Object.is(live._val[(live._E - 1) & live._mask], v), 'slot != ' + String(v));
            }
        }
    }
});

test('capacity N-1 / N / N+1: N pushes ok, the N+1th is a byte-identical RangeError, push after evict ok (live == ref)', () => {
    for (const op of OPS) {
        for (const N of [1, 2, 8, 256]) {
            const live = new WindowFold(N, op);
            const ref = new WindowFold(N, op);
            for (let k = 0; k < N; k++) {
                assert.deepEqual(attempt(livePush, live, k + 0.25), attempt(refPush, ref, k + 0.25));
                assert.equal(live.size, k + 1);
            }
            const before = snap(live);
            const lo = attempt(livePush, live, 7.5);
            assert.deepEqual(lo, attempt(refPush, ref, 7.5));
            assert.equal(lo.err, 'RangeError: [lite-o1] WindowFold full (capacity ' + N + ')');
            assert.ok(snap(live).equals(before), op + ' N+1 push mutated state');
            live.evict(); ref.evict();
            assert.deepEqual(attempt(livePush, live, -0.75), attempt(refPush, ref, -0.75));
            assert.equal(sameState(live, ref), null, op + ' N ' + N);
            if (op === 'MIN') assert.equal(live.query(), -0.75);
        }
    }
});

test('kept-accumulator lanes (MIN asc, MAX desc, SUM frac, MAX desc subnormal) through ONE shared call site, pre-boxed, 200k steps: query == true window', () => {
    const W = 16, CAP = 32, STEPS = 200000;
    const N = STEPS + W + 1;
    // generic arrays of pre-boxed doubles (each slot an existing HeapNumber)
    const asc = [{}]; const desc = [{}]; const sub = [{}];
    for (let k = 0; k < N; k++) { asc[k] = k + 0.5; desc[k] = (N - k) + 0.25; sub[k] = (N - k) * 5e-324; }
    const lanes = [
        { wf: new WindowFold(CAP, 'MIN'), vals: asc, want: (k) => asc[k - W + 1] },        // oldest = min
        { wf: new WindowFold(CAP, 'MAX'), vals: desc, want: (k) => desc[k - W + 1] },      // oldest = max
        { wf: new WindowFold(CAP, 'SUM'), vals: asc, want: (k) => W * (k - W + 1) + (W * (W - 1)) / 2 + W * 0.5 },
        { wf: new WindowFold(CAP, 'MAX'), vals: sub, want: (k) => sub[k - W + 1] },        // subnormal ints
    ];
    // ONE call site for every lane (shared push / evict / query feedback, like the A/B bench)
    const step = (wf, v) => { wf.push(v); wf.evict(); return wf.query(); };
    for (const L of lanes) for (let k = 0; k < W; k++) L.wf.push(L.vals[k]);
    let bad = 0, first = '';
    for (let k = W; k < STEPS; k++) {
        for (let li = 0; li < lanes.length; li++) {
            const L = lanes[li];
            const q = step(L.wf, L.vals[k]);
            const w = L.want(k);
            if (!Object.is(q, w)) { if (bad === 0) first = 'lane ' + li + ' k ' + k + ' got ' + q + ' want ' + w; bad++; }
        }
    }
    assert.equal(bad, 0, first);
});

test('re-entrant write during forEach (push / evict / clear in the callback) + duplicate clear: live == refPush twin', () => {
    for (const op of OPS) {
        for (const cap of [2, 8]) {
            const live = new WindowFold(cap, op);
            const ref = new WindowFold(cap, op);
            for (let k = 0; k < cap - 1; k++) { live.push(k + 0.5); refPush(ref, k + 0.5); }
            const run = (wf, push) => {
                const log = [];
                wf.forEach((x, i) => {
                    log.push(i + ':' + x);
                    if (i === 0) log.push(attempt(push, wf, -x).err || 'ok');      // fills the ring
                    if (i === 1) log.push(attempt(push, wf, 99.5).err || 'ok');    // full -> RangeError
                    if (i === 1) { wf.evict(); log.push(attempt(push, wf, 1e-310).err || 'ok'); }
                    if (i === 2) { wf.clear(); wf.clear(); log.push(attempt(push, wf, -0).err || 'ok'); }
                });
                return log.join('|');
            };
            assert.equal(run(live, livePush), run(ref, refPush), op + ' cap ' + cap + ' callback log');
            assert.equal(sameState(live, ref), null, op + ' cap ' + cap + ' state');
            assert.ok(Object.is(live.query(), ref.query()));
            live.clear(); live.clear(); ref.clear(); ref.clear();
            assert.equal(sameState(live, ref), null, 'duplicate clear');
            const fresh = new WindowFold(cap, op);
            assert.equal(sameState(live, fresh), '_val', 'duplicate clear == fresh positions (stale _val retained by design)');
            live._val.fill(0); live._agg.fill(0); fresh._agg.fill(0);
            assert.equal(sameState(live, fresh), null, 'duplicate clear resets every field');
        }
    }
});

test('adversarial: Number objects / valueOf + toString traps / Proxy -> TypeError, no state change, same side effects as refPush', () => {
    const mk = () => {
        const calls = [];
        const vals = [
            new Number(0.5),
            { valueOf() { calls.push('valueOf'); return 0.5; } },
            { toString() { calls.push('toString'); return '0.5'; }, valueOf() { calls.push('valueOf2'); return 0.5; } },
            new Proxy({}, { get(t, k) { calls.push('get:' + String(k)); return undefined; } }),
            Object(1n),
        ];
        return { calls, vals };
    };
    for (const op of OPS) {
        const L = mk(), R = mk();
        const live = new WindowFold(4, op).push(1.5);
        const ref = new WindowFold(4, op).push(1.5);
        for (let i = 0; i < L.vals.length; i++) {
            const before = snap(live);
            const lo = attempt(livePush, live, L.vals[i]);
            const ro = attempt(refPush, ref, R.vals[i]);
            assert.deepEqual(lo, ro, op + ' adversarial #' + i);
            assert.match(lo.err, /^TypeError: /, op + ' #' + i);
            assert.ok(snap(live).equals(before), op + ' #' + i + ' mutated state');
        }
        assert.deepEqual(L.calls, R.calls, op + ' coercion side effects');
        assert.ok(!L.calls.includes('valueOf') && !L.calls.includes('valueOf2'), 'push coerced a value via valueOf: ' + L.calls);
        assert.equal(live.query(), 1.5);
    }
});
