/**
 * @zakkster/lite-o1 -- WindowFold.push() parity vs the pre-A7 body (node:test).
 *
 * A7 rewrote ONLY WindowFold.push(): the kept accumulator is combined with the value read back from
 * the typed slot (this._val[i]) so the MIN/MAX select stays Float64 (no box of the kept accumulator).
 * This suite pins that the rewrite is behaviour-identical:
 *   1. refPush = the HEAD (before-A7, O1.js sha256/8 1379e8f8) push body VERBATIM, re-expressed over
 *      the instance's private fields + _advance / _bad / _full / _seqOverflow (the combine is this
 *      file's own `cmb`, keyed by the public op), and applied
 *      to a TWIN instance of the SAME build (the only difference under test is the push body). On
 *      4 ops x 64 seeded traces x 3000 steps (push / evict / clear / query / forEach; fractions,
 *      +/-0, subnormals, +/-Infinity, ints, bad values NaN '1' Symbol 1n null) the live push and refPush must
 *      agree on: return value (Object.is) or the throw (constructor + message), the 12 mutable
 *      fields _F _E _s _bsum _job _e0 _aggMid _c _revAcc _m _p _aggS2, the _val / _agg bytes,
 *      query(), and the forEach sequence. A rejected push leaves state byte-identical.
 *   2. Per-op sha256 digests of the observed stream equal the pins cut on before-A7.
 *   3. Position ceiling: from _E = _F = _s = 2^53 - 3, three pushes succeed and the 4th is a
 *      RangeError on both; a FULL ring AT the ceiling reports _seqOverflow (not _full) on both.
 *   4. Must-fail controls (each must disagree with the live push >= 1 time): M1 cmb(v, _bsum)
 *      swapped (under MIN: +0 vs -0), M2 store to (E + 1) & mask, M3 full-check before the
 *      ceiling-check.
 *
 * LITE_O1_WFP_SRC=<path>  test another O1 build (resolved against cwd; a missing file FAILS).
 * LITE_O1_WFP_PRINT=1     print digests + counts (the pin cut).
 *
 * Runtime: 768,000 steps x (live + ref + 3 mutant twins), measured ~1-2 s.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SRC_ENV = process.env.LITE_O1_WFP_SRC;
const PRINT = process.env.LITE_O1_WFP_PRINT === '1';
const SRC = SRC_ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), SRC_ENV);
if (!existsSync(SRC)) throw new Error('[WindowFoldPushParity] LITE_O1_WFP_SRC file not found: ' + SRC); // fail closed
const { WindowFold } = await import(pathToFileURL(SRC).href);
if (typeof WindowFold !== 'function') throw new Error('[WindowFoldPushParity] no WindowFold export in ' + SRC);

const OPS = ['SUM', 'MIN', 'MAX', 'PRODUCT'];
const TRACES = 64;
const STEPS = 3000;
const CAPS = [1, 2, 4, 8, 16, 64, 256];
// subnormals (qa A7): 5e-324 / -5e-324 / -3e-310 -- a flush-to-zero store or reload is invisible without them
const POOL = [0, -0, 1, -1, 0.5, 2 ** 31, -(2 ** 53), 1e-300, 3e300, -3e300, Infinity, -Infinity, 5e-324, -5e-324, -3e-310];
const BAD = [NaN, '1', Symbol('x'), 1n, null, undefined, {}, true];
const MAX_SEQ = 2 ** 53; // the documented position ceiling
const FIELDS = ['_F', '_E', '_s', '_bsum', '_job', '_e0', '_aggMid', '_c', '_revAcc', '_m', '_p', '_aggS2'];

// FIELDS guard: a renamed private field reads undefined on BOTH twins and Object.is would pass silently.
test('FIELDS guard: every compared field is a number on a fresh WindowFold', () => {
    const wf = new WindowFold(1, 'SUM');
    for (const f of FIELDS) assert.equal(typeof wf[f], 'number', 'field ' + f + ' is not a number (renamed?)');
});

// Pins cut on .handoff/before-A7/O1.js (sha256/8 1379e8f8 == git show HEAD:O1.js, 3f2411c), 2026-11-26;
// re-cut by qa A7 the same day after the 3 subnormals joined POOL (counts unchanged, digests new).
const PINS = {
    SUM: { sha: 'da41756404f937137f6965f39d5a205f6ab07632f4409c469d42eaa9722959a3', pushes: 95784, rejBad: 5748, rejFull: 5080, ok: 84956 },
    MIN: { sha: '8d2c98678d2de39bba49f66e2e2d32f741c2134c82b67010256bdf6d3d4006d4', pushes: 95932, rejBad: 5843, rejFull: 5172, ok: 84917 },
    MAX: { sha: '2ec88b939b6db5b8910ecf6a0a157266a371fccf030203829a2a1d8fb170b718', pushes: 96155, rejBad: 5729, rejFull: 5203, ok: 85223 },
    PRODUCT: { sha: '62e5423543f4e840cebb6537d0b491c61a5d188491a298d76810f1de20fd98af', pushes: 96241, rejBad: 5789, rejFull: 5124, ok: 85328 },
};

// Reference combine: the arms of the 1.14.1 WindowFold._cmb, keyed by the public `op`, so no private
// combine method is needed. Left (older) OP right (newer).
function cmb(op, x, y) {
    if (op === 'SUM') return x + y;
    if (op === 'MIN') return x < y ? x : y;
    if (op === 'MAX') return x > y ? x : y;
    if (op === 'PRODUCT') return x * y;
    throw new Error('[WindowFoldPushParity] no reference combine for op ' + String(op));
}

// ---- the HEAD (before-A7) push body, verbatim (this -> wf, _cmb -> cmb) ----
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
// M1: combine operands swapped.
function mutM1(wf, v) {
    if (typeof v !== 'number' || v !== v) return wf._bad(v);
    if (wf._E >= MAX_SEQ) return wf._seqOverflow();
    if (wf._E - wf._F === wf._cap) return wf._full();
    wf._val[wf._E & wf._mask] = v;
    wf._bsum = cmb(wf.op, v, wf._bsum);
    wf._E++;
    wf._advance();
    return wf;
}
// M2: value stored to the wrong slot (E + 1).
function mutM2(wf, v) {
    if (typeof v !== 'number' || v !== v) return wf._bad(v);
    if (wf._E >= MAX_SEQ) return wf._seqOverflow();
    if (wf._E - wf._F === wf._cap) return wf._full();
    wf._val[(wf._E + 1) & wf._mask] = v;
    wf._bsum = cmb(wf.op, wf._bsum, v);
    wf._E++;
    wf._advance();
    return wf;
}
// M3: full-check before the ceiling-check.
function mutM3(wf, v) {
    if (typeof v !== 'number' || v !== v) return wf._bad(v);
    if (wf._E - wf._F === wf._cap) return wf._full();
    if (wf._E >= MAX_SEQ) return wf._seqOverflow();
    wf._val[wf._E & wf._mask] = v;
    wf._bsum = cmb(wf.op, wf._bsum, v);
    wf._E++;
    wf._advance();
    return wf;
}

// mulberry32 -- deterministic, 32-bit exact; independent streams per (op, trace, stream).
function rng(seed) {
    let a = seed | 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Outcome of a push call: { ret: wf|null, err: 'Ctor: message' | null }.
function attempt(fn, wf, v) {
    try { const r = fn(wf, v); return { ret: r, err: null }; }
    catch (e) { return { ret: null, err: (e && e.constructor && e.constructor.name) + ': ' + (e && e.message) }; }
}
function livePush(wf, v) { return wf.push(v); }

function bytesOf(ta) { return Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength); }
// Full state snapshot (fields as bit-exact doubles + array bytes).
function snap(wf) {
    const f = new Float64Array(FIELDS.length);
    for (let i = 0; i < FIELDS.length; i++) f[i] = wf[FIELDS[i]];
    return { f: Buffer.from(f.buffer), val: Buffer.from(bytesOf(wf._val)), agg: Buffer.from(bytesOf(wf._agg)) };
}
function snapEq(a, b) {
    return a.f.equals(b.f) && a.val.equals(b.val) && a.agg.equals(b.agg);
}
// Cheap live-vs-other state compare, bit-exact on fields (Object.is distinguishes +/-0, NaN == NaN).
function sameState(a, b) {
    for (let i = 0; i < FIELDS.length; i++) if (!Object.is(a[FIELDS[i]], b[FIELDS[i]])) return false;
    return bytesOf(a._val).equals(bytesOf(b._val)) && bytesOf(a._agg).equals(bytesOf(b._agg));
}
function sameOutcome(x, y, wx, wy) {
    if ((x.err === null) !== (y.err === null)) return false;
    if (x.err !== null) return x.err === y.err;
    return (x.ret === wx) === (y.ret === wy);
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

function runOp(op, opIdx) {
    const out = new Float64Array(TRACES * STEPS * 3);
    const mis = { ref: 0, m1: 0, m2: 0, m3: 0 };
    const cnt = { pushes: 0, rejBad: 0, rejFull: 0, ok: 0 };
    let firstRef = '';
    let q = 0;
    let feHash = 0;
    for (let t = 0; t < TRACES; t++) {
        const seed = 0x9E3779B1 ^ (opIdx * 1000003 + t * 7919);
        const rOp = rng(seed);               // op-kind stream
        const rVal = rng(seed ^ 0x5bd1e995); // value stream
        const rBad = rng(seed ^ 0x1b873593); // bad-value / full-policy stream
        const cap = CAPS[t % CAPS.length];
        const live = new WindowFold(cap, op);
        const ref = new WindowFold(cap, op);
        const m1 = new WindowFold(cap, op);
        const m2 = new WindowFold(cap, op);
        const m3 = new WindowFold(cap, op);
        if (typeof live._advance !== 'function' || live.op !== op) {
            throw new Error('[WindowFoldPushParity] private _advance missing or op getter wrong (refPush needs both)');
        }
        for (let s = 0; s < STEPS; s++) {
            const a = rOp();
            let code = 0;
            if (a < 0.02) { live.clear(); ref.clear(); m1.clear(); m2.clear(); m3.clear(); code = 4; }
            else if (a < 0.40) { live.evict(); ref.evict(); m1.evict(); m2.evict(); m3.evict(); code = 5; }
            else if (a < 0.50) { code = 6; /* query-only step */ }
            else {
                let v;
                const b = rBad();
                if (b < 0.06) v = BAD[(rBad() * BAD.length) | 0];
                else v = rVal() < 0.25 ? POOL[(rVal() * POOL.length) | 0] : (rVal() * 2000 - 1000);
                // 70%: evict first when full (so pushes mostly succeed); 30%: let _full fire.
                if (live.size === live.capacity && rBad() < 0.7) { live.evict(); ref.evict(); m1.evict(); m2.evict(); m3.evict(); }
                const before = snap(live);
                const lo = attempt(livePush, live, v);
                const ro = attempt(refPush, ref, v);
                const o1 = attempt(mutM1, m1, v);
                const o2 = attempt(mutM2, m2, v);
                const o3 = attempt(mutM3, m3, v);
                cnt.pushes++;
                if (lo.err !== null) {
                    code = lo.err.startsWith('TypeError') ? 1 : 2;
                    if (code === 1) cnt.rejBad++; else cnt.rejFull++;
                    if (!snapEq(before, snap(live))) { // rejected push must be a byte-identical no-op
                        if (mis.ref === 0) firstRef = op + ' trace ' + t + ' step ' + s + ': rejected push mutated state';
                        mis.ref++;
                    }
                } else { code = 3; cnt.ok++; }
                if (!sameOutcome(lo, ro, live, ref)) {
                    if (mis.ref === 0) firstRef = op + ' trace ' + t + ' step ' + s + ': outcome live ' + (lo.err || 'ok') + ' ref ' + (ro.err || 'ok');
                    mis.ref++;
                }
                if (!sameOutcome(lo, o1, live, m1) || !sameState(live, m1)) mis.m1++;
                if (!sameOutcome(lo, o2, live, m2) || !sameState(live, m2)) mis.m2++;
                if (!sameOutcome(lo, o3, live, m3) || !sameState(live, m3)) mis.m3++;
            }
            const ql = live.query();
            const qr = ref.query();
            if (!Object.is(ql, qr)) {
                if (mis.ref === 0) firstRef = op + ' trace ' + t + ' step ' + s + ': query live ' + ql + ' ref ' + qr;
                mis.ref++;
            }
            if (!sameState(live, ref)) {
                if (mis.ref === 0) firstRef = op + ' trace ' + t + ' step ' + s + ': state diverged';
                mis.ref++;
            }
            // forEach sequence every 5th step (live vs ref), folded into an order-sensitive int32 hash.
            if (s % 5 === 0) {
                let hl = 0, hr = 0, nl = 0, nr = 0;
                live.forEach((x, i) => { f64[0] = x; hl = (Math.imul(hl, 31) ^ u32[0] ^ Math.imul(u32[1], 7) ^ i) | 0; nl++; });
                ref.forEach((x, i) => { f64[0] = x; hr = (Math.imul(hr, 31) ^ u32[0] ^ Math.imul(u32[1], 7) ^ i) | 0; nr++; });
                if (hl !== hr || nl !== nr) {
                    if (mis.ref === 0) firstRef = op + ' trace ' + t + ' step ' + s + ': forEach sequence differs';
                    mis.ref++;
                }
                feHash = (Math.imul(feHash, 1000003) ^ hl) | 0;
            }
            out[q++] = ql !== ql ? NaN : ql; // canonical NaN; +/-0 and every other bit kept
            out[q++] = code;
            out[q++] = live._E - live._F;
        }
    }
    const h = createHash('sha256').update(new Uint8Array(out.buffer));
    h.update('fe' + feHash);
    return { sha: h.digest('hex'), cnt, mis, firstRef };
}

// The heavy run happens once, inside the first test that needs it.
let RES = null;
function results() {
    if (RES !== null) return RES;
    RES = {};
    for (let i = 0; i < OPS.length; i++) RES[OPS[i]] = runOp(OPS[i], i);
    if (PRINT) printResults();
    return RES;
}
function printResults() {
    const srcSha = createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 8);
    console.log('WFP src ' + SRC + ' sha256/8 ' + srcSha);
    for (const op of OPS) {
        const r = RES[op];
        console.log('WFP ' + op + ' sha=' + r.sha + ' pushes=' + r.cnt.pushes + ' rejBad=' + r.cnt.rejBad +
            ' rejFull=' + r.cnt.rejFull + ' ok=' + r.cnt.ok + ' mismatch ref=' + r.mis.ref +
            ' M1=' + r.mis.m1 + ' M2=' + r.mis.m2 + ' M3=' + r.mis.m3);
    }
}

// ---- ceiling scenario: a fresh set of twins forced to _E = _F = _s = 2^53 - 3 ----
function ceilingRun(op, fn, fill) {
    const wf = new WindowFold(4, op);
    const base = MAX_SEQ - 3;
    wf._E = base; wf._F = base; wf._s = base; wf._p = base; wf._m = base; wf._e0 = base; wf._c = base - 1;
    if (fill) { wf._E = MAX_SEQ; wf._F = MAX_SEQ - wf._cap; wf._s = wf._F; } // full AND at the ceiling
    const res = [];
    const n = fill ? 1 : 4;
    for (let i = 0; i < n; i++) res.push(attempt(fn, wf, 0.5 + i).err);
    return res;
}
const CEIL_ERR = '[lite-o1] WindowFold position ceiling 2^53 reached; call clear() to reuse';

test('WindowFold.push == HEAD refPush (twin, Object.is / state bytes) on 4 ops x 64 traces x 3000 steps', () => {
    const R = results();
    let total = 0;
    for (const op of OPS) {
        assert.equal(R[op].mis.ref, 0, R[op].firstRef);
        total += R[op].cnt.pushes;
        // coverage floor: success, bad-value rejects and full rejects are all exercised
        assert.ok(R[op].cnt.ok >= 20000, op + ' ok pushes ' + R[op].cnt.ok);
        assert.ok(R[op].cnt.rejBad >= 1000, op + ' bad rejects ' + R[op].cnt.rejBad);
        assert.ok(R[op].cnt.rejFull >= 500, op + ' full rejects ' + R[op].cnt.rejFull);
    }
    assert.ok(total >= OPS.length * TRACES * STEPS * 0.45, 'push count ' + total);
});

test('WindowFold.push digests + counts == the before-A7 pins', () => {
    const R = results();
    for (const op of OPS) {
        assert.equal(R[op].sha, PINS[op].sha, op + ' digest');
        assert.deepEqual(R[op].cnt, { pushes: PINS[op].pushes, rejBad: PINS[op].rejBad, rejFull: PINS[op].rejFull, ok: PINS[op].ok }, op + ' counts');
    }
});

test('ceiling: from _E=_F=_s=2^53-3, 3 pushes ok then RangeError on the 4th (live and refPush)', () => {
    for (const op of OPS) {
        for (const fn of [livePush, refPush]) {
            const r = ceilingRun(op, fn, false);
            assert.deepEqual(r.slice(0, 3), [null, null, null], op + ' first 3 pushes');
            assert.equal(r[3], 'RangeError: ' + CEIL_ERR, op + ' 4th push');
        }
    }
});

test('ceiling: a FULL ring AT the ceiling reports _seqOverflow (not _full), live and refPush', () => {
    for (const op of OPS) {
        for (const fn of [livePush, refPush]) {
            const r = ceilingRun(op, fn, true);
            assert.equal(r[0], 'RangeError: ' + CEIL_ERR, op);
        }
        // M3 control: full-check first yields _full instead
        assert.equal(ceilingRun(op, mutM3, true)[0], 'RangeError: [lite-o1] WindowFold full (capacity 4)', op + ' M3');
    }
});

test('must-fail controls: M1 / M2 / M3 each disagree with the live push >= 1 time', () => {
    const R = results();
    let m1 = 0, m2 = 0;
    for (const op of OPS) { m1 += R[op].mis.m1; m2 += R[op].mis.m2; }
    assert.ok(m1 >= 1, 'M1 (combine operands swapped) never disagreed');
    assert.ok(R.MIN.mis.m1 >= 1, 'M1 must disagree under MIN (+0 vs -0)');
    assert.ok(m2 >= 1, 'M2 (store to (E+1)&mask) never disagreed');
    // M3 is invisible below the ceiling (full + ceiling are exclusive on a 2^53 counter); it is the
    // ceiling scenario above that separates it:
    let m3 = 0;
    for (const op of OPS) if (ceilingRun(op, mutM3, true)[0] !== ceilingRun(op, livePush, true)[0]) m3++;
    assert.ok(m3 >= 1, 'M3 (full-check before ceiling-check) never disagreed');
    if (PRINT) console.log('WFP controls M1=' + m1 + ' (MIN ' + R.MIN.mis.m1 + ') M2=' + m2 + ' M3(ceiling ops)=' + m3);
});
