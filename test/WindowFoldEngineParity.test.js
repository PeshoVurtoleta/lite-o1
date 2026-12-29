/**
 * @zakkster/lite-o1 -- WindowFold / WindowFoldUint32 engine parity vs the 1.14.0 bodies (node:test).
 *
 * The reference is a PLAIN-OBJECT twin driven by the 1.14.0 (O1.js sha256/8 7fd5aa10; the fold
 * classes are byte-equal in 1.14.1, 6ea4a1c4) bodies of push / evict / clear / query / _advance /
 * _finishReverse, copied here (this -> t). It shares no code with the build under test, so a change
 * in the live flip or combine cannot move both sides. After EVERY step:
 *   - the 12 mutable fields and every slot of _val / _agg are equal under Object.is. The four
 *     WindowFoldUint32 accumulators go through `>>> 0` first: int32 or uint32 storage is private;
 *   - query() is Object.is-equal with NO normalization, so a U32 answer must be a uint32;
 *   - a push throws exactly when the reference refuses it, and changes nothing then.
 *
 * Inputs: +/-0, +/-Infinity, fractions (rounding makes SUM / PRODUCT order visible, +/-0 makes
 * MIN / MAX order visible); words on both sides of 2^31 and 0xFFFFFFFF. Every trace starts at
 * position 0, 2^31 - 40 or 2^32 - 40, and the last two must cross the boundary.
 * The exact reverse / merge step counts and the two rare query branches are pinned per op, so a
 * trace change that stops reaching a branch is red.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { WindowFold, WindowFoldUint32 } from '../O1.js';

const MAX_SEQ = 2 ** 53;
const CAPS = [1, 2, 8, 64];
const STARTS = [0, 2 ** 31 - 40, 2 ** 32 - 40];
const STEPS = 3000;
const POSITIONS = ['_F', '_E', '_s', '_job', '_e0', '_c', '_m', '_p'];
const ACCS = ['_bsum', '_aggMid', '_revAcc', '_aggS2'];

// ---- the 1.14.0 bodies, on a plain object ----
const IDENT = { SUM: 0, MIN: Infinity, MAX: -Infinity, PRODUCT: 1, OR: 0, AND: 0xFFFFFFFF, XOR: 0 };
const CMB = {
    SUM: (x, y) => x + y,
    MIN: (x, y) => (x < y ? x : y),
    MAX: (x, y) => (x > y ? x : y),
    PRODUCT: (x, y) => x * y,
    OR: (x, y) => (x | y) >>> 0,
    AND: (x, y) => (x & y) >>> 0,
    XOR: (x, y) => (x ^ y) >>> 0,
};
function twin(cap, op, u32) {
    const id = IDENT[op];
    return {
        _val: u32 ? new Uint32Array(cap) : new Float64Array(cap),
        _agg: u32 ? new Uint32Array(cap) : new Float64Array(cap),
        _cap: cap, _mask: cap - 1, _ident: id, cmb: CMB[op], u32,
        _F: 0, _E: 0, _s: 0, _bsum: id, _job: 0,
        _e0: 0, _aggMid: id, _c: 0, _revAcc: id,
        _m: 0, _p: 0, _aggS2: id,
        hits: { rev: 0, merge: 0, qRev: 0, qMerge: 0 },
    };
}
function refFinishReverse(t) {
    t._m = t._s;
    t._s = t._e0;
    t._aggS2 = t._aggMid;
    if (t._F < t._m) { t._job = 2; t._p = t._F; }
    else t._job = 0;
}
// Identical in both classes.
function refAdvance(t) {
    const mask = t._mask;
    if (t._job === 0) {
        const front = t._s - t._F;
        const back = t._E - t._s;
        if (back > 0 && back >= front) {
            t._e0 = t._E;
            t._aggMid = t._bsum;
            t._bsum = t._ident;
            t._c = t._e0 - 1;
            t._revAcc = t._ident;
            t._job = 1;
        }
    }
    if (t._job === 1) {
        t.hits.rev++;
        const c = t._c;
        t._revAcc = t.cmb(t._val[c & mask], t._revAcc);
        t._agg[c & mask] = t._revAcc;
        t._c = c - 1;
        if (t._c < t._s) refFinishReverse(t);
    } else if (t._job === 2) {
        t.hits.merge++;
        const p = t._p;
        t._agg[p & mask] = t.cmb(t._agg[p & mask], t._aggS2);
        t._p = p + 1;
        if (t._p >= t._m) t._job = 0;
    }
    if (t._job === 2 && t._F >= t._m) t._job = 0;
}
// Returns false where the class throws (same guards, same order: value, ceiling, full).
function refPush(t, v) {
    if (typeof v !== 'number' || (t.u32 ? (v >>> 0) !== v : v !== v)) return false;
    if (t._E >= MAX_SEQ) return false;
    if (t._E - t._F === t._cap) return false;
    const i = t._E & t._mask;
    t._val[i] = v;
    t._bsum = t.cmb(t._bsum, t.u32 ? v : t._val[i]);
    t._E++;
    refAdvance(t);
    return true;
}
function refEvict(t) {
    if (t._F === t._E) return;
    t._F++;
    refAdvance(t);
}
function refClear(t) {
    t._F = 0; t._E = 0; t._s = 0;
    t._bsum = t._ident;
    t._job = 0;
    t._e0 = 0; t._aggMid = t._ident; t._c = 0; t._revAcc = t._ident;
    t._m = 0; t._p = 0; t._aggS2 = t._ident;
}
// The WindowFoldUint32 form. WindowFold's 1.14.0 query has the same three branches and operand order.
function refQuery(t) {
    if (t._F === t._E) return t._ident;
    const F = t._F;
    if (t._job === 1) {
        t.hits.qRev++;
        const f = F < t._s ? t._agg[F & t._mask] : t._ident;
        return t.cmb(t.cmb(f, t._aggMid), t._bsum);
    }
    if (t._job === 2 && F === t._p) {
        t.hits.qMerge++;
        const f = F < t._m ? t._agg[F & t._mask] : t._ident;
        return t.cmb(t.cmb(f, t._aggS2), t._bsum);
    }
    const f = F < t._s ? t._agg[F & t._mask] : t._ident;
    return t.cmb(f, t._bsum);
}

// First field or slot that differs, or null.
function diff(live, t) {
    for (const f of POSITIONS) if (!Object.is(live[f], t[f])) return f;
    for (const f of ACCS) if (!Object.is(t.u32 ? live[f] >>> 0 : live[f], t[f])) return f;
    for (const f of ['_val', '_agg']) {
        const a = live[f], b = t[f];
        if (a.length !== b.length) return f + '.length';
        for (let i = 0; i < b.length; i++) if (!Object.is(a[i], b[i])) return f + '[' + i + ']';
    }
    return null;
}
// An EMPTY, idle window whose positions all sit at `base` (as if base pushes + evicts ran).
function atBase(o, base) {
    o._F = base; o._E = base; o._s = base; o._e0 = base; o._c = base; o._m = base; o._p = base;
}

// mulberry32 -- deterministic; one stream per (op, cap, start).
function rng(seed) {
    let a = seed | 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const F64_POOL = [0, -0, 0, -0, 1, -1, 1 / 3, -0.1, 2 ** 31, 5e-324, Infinity, -Infinity];
const U32_POOL = [0, 1, 0x7FFFFFFF, 0x80000000, 0x80000001, 0xFFFFFFFF];
const F64_BAD = [NaN, '1', null];
const U32_BAD = [-1, 1.5, 2 ** 32];
// The pool runs in every other block of 256 steps: one Infinity hides every fraction in its window.
function f64Value(r, s) {
    return (s & 256) === 0 && r() < 0.4 ? F64_POOL[(r() * F64_POOL.length) | 0] : r() * 4 - 2;
}
// A quarter each: pool, one bit set, one bit clear, any word (a random word alone drives AND to 0, OR to all ones).
function u32Value(r) {
    const k = r();
    if (k < 0.25) return U32_POOL[(r() * U32_POOL.length) | 0];
    if (k < 0.5) return (1 << (r() * 32)) >>> 0;
    if (k < 0.75) return ~(1 << (r() * 32)) >>> 0;
    return (r() * 4294967296) >>> 0;
}

function runOp(Cls, op, seed, u32) {
    const hits = { rev: 0, merge: 0, qRev: 0, qMerge: 0 };
    let refused = 0;
    for (const cap of CAPS) for (let si = 0; si < STARTS.length; si++) {
        const start = STARTS[si];
        const at = Cls.name + '.' + op + ' cap ' + cap + ' start ' + start + ' step ';
        const r = rng(0x3A61EF ^ (seed * 1000003 + cap * 7919 + si * 104729));
        const live = new Cls(cap, op);
        const t = twin(cap, op, u32);
        atBase(live, start); atBase(t, start);
        let maxE = start;
        for (let s = 0; s < STEPS; s++) {
            const a = r();
            if (a < 0.005) {
                live.clear(); refClear(t);
                assert.equal(diff(live, t), null, at + s + ' after clear');
                atBase(live, start); atBase(t, start);
            } else if (a < 0.42) {
                live.evict(); refEvict(t);
            } else {
                const bad = r() < 0.02;
                const v = bad ? (u32 ? U32_BAD : F64_BAD)[(r() * 3) | 0] : u32 ? u32Value(r) : f64Value(r, s);
                if (t._E - t._F === cap && r() < 0.8) { live.evict(); refEvict(t); }
                if (refPush(t, v)) assert.equal(live.push(v), live, at + s + ' push returns this');
                else { assert.throws(() => live.push(v), /^(Type|Range)Error: \[lite-o1\]/, at + s); refused++; }
            }
            if (t._E > maxE) maxE = t._E;
            const d = diff(live, t);
            if (d !== null) assert.fail(at + s + ': ' + d + ' differs');
            const q = live.query(), w = refQuery(t);
            if (!Object.is(q, w)) assert.fail(at + s + ': query ' + q + ', reference ' + w);
        }
        assert.ok(start === 0 || maxE > start + 40, at + 'end: never crossed ' + (start + 40));
        for (const k of Object.keys(hits)) hits[k] += t.hits[k];
    }
    assert.ok(refused >= 100, op + ' refused pushes ' + refused);
    return hits;
}

// Pins cut on 1.14.1 (3195012, O1.js sha256/8 6ea4a1c4).
const PINS = {
    SUM: { rev: 18598, merge: 9110, qRev: 6281, qMerge: 6968 },
    MIN: { rev: 18680, merge: 9114, qRev: 6268, qMerge: 7047 },
    MAX: { rev: 18593, merge: 9083, qRev: 6190, qMerge: 7108 },
    PRODUCT: { rev: 18746, merge: 9133, qRev: 6314, qMerge: 6986 },
    OR: { rev: 18584, merge: 9007, qRev: 6444, qMerge: 6724 },
    AND: { rev: 18505, merge: 9033, qRev: 6243, qMerge: 7036 },
    XOR: { rev: 18621, merge: 9018, qRev: 6250, qMerge: 6897 },
};

for (const [Cls, ops, u32] of [[WindowFold, ['SUM', 'MIN', 'MAX', 'PRODUCT'], false], [WindowFoldUint32, ['OR', 'AND', 'XOR'], true]]) {
    for (const op of ops) {
        test(Cls.name + ' ' + op + ' == the 1.14.0 bodies on every step (fields, columns, query); reverse / merge hits pinned', () => {
            assert.deepEqual(runOp(Cls, op, Object.keys(PINS).indexOf(op), u32), PINS[op], op + ' hits');
        });
    }

    test('must-fail control: ' + Cls.name + ' compare sees one changed value in every field and column', () => {
        const mk = () => { const w = new Cls(4, ops[0]); for (let i = 1; i < 4; i++) w.push(i); return w; };
        const t = twin(4, ops[0], u32);
        for (let i = 1; i < 4; i++) refPush(t, i);
        assert.equal(diff(mk(), t), null, 'an untouched instance must be equal');
        for (const f of POSITIONS.concat(ACCS)) { const w = mk(); w[f] += 1; assert.equal(diff(w, t), f); }
        for (const f of ['_val', '_agg']) { const w = mk(); w[f][3] += 1; assert.equal(diff(w, t), f + '[3]'); }
    });
}
