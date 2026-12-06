/**
 * @zakkster/lite-o1 -- BitSet B6a suite (node:test): relations (intersects / isSubsetOf /
 * equals), counts (intersectionSize / unionSize / differenceSize / symmetricDifferenceSize) and
 * the reverse cursor (lastSet / prevSet). SPEC-B6a ASSERTIONS 1-4, batch H1.
 *
 * Independent oracle: every expectation is derived from a naive Uint8Array reference (one byte
 * per bit) built from the SAME index list that was fed to the public set() API. The reference
 * never reads BitSet state. Contract (from the SPEC, not from the implementation):
 *   a.intersects(b)              some i with a[i] && b[i]
 *   a.isSubsetOf(b)              every i with a[i] has b[i]          (THIS subset-of OTHER)
 *   a.equals(b)                  a[i] === b[i] for every i
 *   a.intersectionSize(b)        #{i : a[i] && b[i]}
 *   a.unionSize(b)               #{i : a[i] || b[i]}
 *   a.differenceSize(b)          #{i : a[i] && !b[i]}                (a & ~b)
 *   a.symmetricDifferenceSize(b) #{i : a[i] !== b[i]}
 *   a.lastSet()                  max set index, -1 if empty
 *   a.prevSet(from)              max set index <= from (INCLUSIVE), -1 if none; a bad from
 *                                (non-number, non-uint32, >= capacity) returns -1, never throws
 * The 7 two-set methods throw RangeError [lite-o1] on a non-BitSet or a capacity mismatch.
 *
 * Checkers RETURN a report {checks, mis, first[]} and never assert; the test cases assert on
 * reports. Controls M1-M3 are subclass mutants written here from the contract (O1.js is never
 * touched) and must be CAUGHT (> 0 mismatches) by the very same checkers.
 * Deterministic: seeded 32-bit mulberry32, one independent stream per (size, kind, copy).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { BitSet } from '../O1.js';

// ---- seeded PRNG (mulberry32, 32-bit exact) ------------------------------------

function mulberry32(seed) {
    let a = seed | 0;
    return function next() {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
    };
}

// ---- configuration ---------------------------------------------------------------

const N20 = 1048577;              // 2^20 + 1: first size with two _s3 words
const N25 = 33554432;             // 2^25: BITSET_MAX_BITS, 32 _s3 words
const SIZES = [1, 31, 32, 33, 1023, 1024, 1025, 32769, N20];
const KINDS = ['empty', 'full', 'first', 'last', 'mid', 'r1', 'r50', 'r99'];
const DENSITY = { r1: 0.01, r50: 0.5, r99: 0.99 };
const TWO = ['intersects', 'isSubsetOf', 'equals', 'intersectionSize', 'unionSize',
    'differenceSize', 'symmetricDifferenceSize'];
const ONE_BIT = [0, 31, 32, 33, 1023, 1024, 1025, 32767, 32768];   // plus n-1 per size

// ---- operands: a BitSet built through the public API + its Uint8Array reference ----

function kindIndices(kind, n, copy) {
    if (kind === 'empty') return [];
    if (kind === 'first') return [0];
    if (kind === 'last') return [n - 1];
    if (kind === 'mid') return [n >>> 1];
    if (kind === 'full') return null; // setAll
    // r-kinds: the SAME seed for both copies (identical content, distinct objects).
    void copy;
    const rnd = mulberry32(0xB6A1 ^ Math.imul(n, 0x9E3779B1) ^ Math.imul(KINDS.indexOf(kind) + 1, 0x85EBCA6B));
    const p = DENSITY[kind], thr = Math.floor(p * 4294967296), out = [];
    for (let i = 0; i < n; i++) if (rnd() < thr) out.push(i);
    return out;
}

function makeOperand(BS, n, idx) {
    const bs = new BS(n);
    const ref = new Uint8Array(n);
    if (idx === null) { bs.setAll(); ref.fill(1); }
    else for (let k = 0; k < idx.length; k++) { bs.set(idx[k]); ref[idx[k]] = 1; }
    return { bs, ref };
}

// Recompute every summary level from the data words; '' iff coherent (and no bit >= nbits).
function incoherent(bs) {
    const n = bs._nbits, w = bs._w;
    const W = (n + 31) >>> 5, L1 = (W + 31) >>> 5, L2 = (L1 + 31) >>> 5, L3 = (L2 + 31) >>> 5;
    if (w.length !== W || bs._s1.length !== L1 || bs._s2.length !== L2 || bs._s3.length !== L3) return 'shape';
    if ((n & 31) !== 0 && (w[W - 1] >>> (n & 31)) !== 0) return 'bits past capacity';
    const lv = [w, new Uint32Array(L1), new Uint32Array(L2), new Uint32Array(L3)];
    for (let l = 1; l <= 3; l++) {
        const lo = lv[l - 1], hi = lv[l];
        for (let j = 0; j < lo.length; j++) if (lo[j] !== 0) hi[j >>> 5] |= (1 << (j & 31));
    }
    const got = [w, bs._s1, bs._s2, bs._s3];
    for (let l = 1; l <= 3; l++) {
        for (let j = 0; j < lv[l].length; j++) if ((lv[l][j] >>> 0) !== (got[l][j] >>> 0)) return 's' + l + '[' + j + ']';
    }
    return '';
}

// Reference agrees with the data words bit-for-bit (checks the operand build itself).
function refMatches(bs, ref) {
    const w = bs._w;
    for (let i = 0; i < ref.length; i++) if (((w[i >>> 5] >>> (i & 31)) & 1) !== ref[i]) return false;
    return true;
}

function snap(bs) { return [bs._w.slice(), bs._s1.slice(), bs._s2.slice(), bs._s3.slice()]; }
function sameSnap(bs, s) {
    const cur = [bs._w, bs._s1, bs._s2, bs._s3];
    for (let l = 0; l < 4; l++) {
        const a = cur[l], b = s[l];
        if (a.length !== b.length) return false;
        for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return false;
    }
    return true;
}

// Naive reference for all 7 two-set answers in one pass over the bytes.
function refTwo(ra, rb) {
    let inter = 0, uni = 0, diff = 0, sym = 0;
    for (let i = 0; i < ra.length; i++) {
        const x = ra[i], y = rb[i];
        inter += x & y; uni += x | y; diff += x & (y ^ 1); sym += x ^ y;
    }
    return {
        intersects: inter > 0, isSubsetOf: diff === 0, equals: sym === 0,
        intersectionSize: inter, unionSize: uni, differenceSize: diff, symmetricDifferenceSize: sym,
    };
}

function newReport() { return { checks: 0, mis: 0, first: [], bad: [] }; }
function note(rep, msg) { rep.mis++; if (rep.first.length < 8) rep.first.push(msg); }

function buildKinds(BS, n, copy) {
    const out = [];
    for (const k of KINDS) {
        const o = makeOperand(BS, n, kindIndices(k, n, copy));
        o.kind = k;
        out.push(o);
    }
    return out;
}

// ---- checker A1: 8 x 8 pairs x 7 methods + 8 x 7 self-alias -----------------------

function checkTwo(BS, n) {
    const rep = newReport();
    const A = buildKinds(BS, n, 0), B = buildKinds(BS, n, 1);
    for (const o of A.concat(B)) {
        const why = incoherent(o.bs);
        if (why !== '' || !refMatches(o.bs, o.ref)) rep.bad.push(o.kind + ':' + (why || 'ref'));
    }
    const call = (a, b, ra, rb, tag) => {
        const exp = refTwo(ra, rb);
        const sa = snap(a.bs), sb = a === b ? null : snap(b.bs);
        for (const m of TWO) {
            rep.checks++;
            let got;
            try { got = a.bs[m](b.bs); } catch (e) { got = 'threw ' + (e && e.message); }
            if (got !== exp[m]) note(rep, 'n=' + n + ' ' + tag + ' ' + m + ' got ' + String(got) + ' want ' + exp[m]);
            if (!sameSnap(a.bs, sa) || (sb !== null && !sameSnap(b.bs, sb))) {
                note(rep, 'n=' + n + ' ' + tag + ' ' + m + ' mutated an operand');
            }
        }
    };
    for (const a of A) for (const b of B) call(a, b, a.ref, b.ref, a.kind + '/' + b.kind);
    for (const a of A) call(a, a, a.ref, a.ref, a.kind + '/self');
    return rep;
}

// ---- checker A2: reverse cursor ---------------------------------------------------

// prev[i] = max set index <= i, -1 if none (a forward pass, independent of the BitSet).
function refPrev(ref) {
    const prev = new Int32Array(ref.length);
    let last = -1;
    for (let i = 0; i < ref.length; i++) { if (ref[i] === 1) last = i; prev[i] = last; }
    return prev;
}

function reverseOperands(BS, n) {
    const ops = buildKinds(BS, n, 0);
    const bits = ONE_BIT.filter((b) => b < n);
    if (bits.indexOf(n - 1) < 0) bits.push(n - 1);
    for (const b of bits) { const o = makeOperand(BS, n, [b]); o.kind = 'bit' + b; ops.push(o); }
    return ops;
}

// fromsFn(n) -> iterable of from values, or null for exhaustive [0, n).
function checkReverse(BS, n, fromsFn) {
    const rep = newReport();
    for (const o of reverseOperands(BS, n)) {
        const why = incoherent(o.bs);
        if (why !== '' || !refMatches(o.bs, o.ref)) rep.bad.push(o.kind + ':' + (why || 'ref'));
        const prev = refPrev(o.ref);
        const s0 = snap(o.bs);
        rep.checks++;
        let ls;
        try { ls = o.bs.lastSet(); } catch (e) { ls = 'threw ' + (e && e.message); }
        if (ls !== prev[n - 1]) note(rep, 'n=' + n + ' ' + o.kind + ' lastSet got ' + String(ls) + ' want ' + prev[n - 1]);
        const one = (f) => {
            rep.checks++;
            let got;
            try { got = o.bs.prevSet(f); } catch (e) { got = 'threw ' + (e && e.message); }
            if (got !== prev[f]) note(rep, 'n=' + n + ' ' + o.kind + ' prevSet(' + f + ') got ' + String(got) + ' want ' + prev[f]);
        };
        if (fromsFn === null) for (let f = 0; f < n; f++) one(f);
        else for (const f of fromsFn(n)) one(f);
        if (!sameSnap(o.bs, s0)) note(rep, 'n=' + n + ' ' + o.kind + ' reverse cursor mutated the operand');
    }
    return rep;
}

// Every word / s1 / s2 / s3 boundary b (all multiples of 32; the coarser boundaries are a
// subset) with from in {b-1, b, b+1}, clipped to [0, n).
function boundaryFroms(n) {
    const out = [0];
    for (let b = 32; b < n + 1; b += 32) {
        if (b - 1 < n) out.push(b - 1);
        if (b < n) out.push(b);
        if (b + 1 < n) out.push(b + 1);
    }
    if (out[out.length - 1] !== n - 1) out.push(n - 1);
    return out;
}

const BAD_FROM = (n) => [-1, 1.5, NaN, '3', null, undefined, Symbol('x'), 3n, n, 2 ** 32, 2 ** 53,
    Infinity, -0.5, {}];

// ---- mutants (subclasses only; O1.js is never touched) -----------------------------

function popcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (Math.imul((x + (x >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24);
}
function ctz32(x) { return 31 - Math.clz32(x & -x); }

// M1: prevSet with a STRICT upper bound (`<` for `<=`): max set index < from.
class M1 extends BitSet {
    prevSet(from) {
        if (typeof from !== 'number' || (from >>> 0) !== from || from >= this._nbits) return -1;
        return from === 0 ? -1 : super.prevSet(from - 1);
    }
}

// M2: summary-guided equals written here from the summary definition, with the _s2 compare
// skipped (descends this's _s2 bits only). Clean while there is ONE _s1 word (n <= 1024: a
// single _s2 bit, implied by the _s3 compare); from n = 1025 a second _s1 word exists and an
// extra non-empty _s1 word in other goes unseen, e.g. last={1024} vs full at n = 1025.
class M2 extends BitSet {
    equals(other) {
        this._matchOrThrow(other);
        const a3 = this._s3, b3 = other._s3, a2 = this._s2, a1 = this._s1, b1 = other._s1;
        const aw = this._w, bw = other._w;
        for (let t = 0; t < a3.length; t++) {
            let m3 = a3[t];
            if (m3 !== b3[t]) return false;
            while (m3 !== 0) {
                const j2 = (t << 5) + ctz32(m3); m3 &= m3 - 1;
                let m2 = a2[j2];                       // MUTANT: no `m2 !== b2[j2]` check
                while (m2 !== 0) {
                    const j1 = (j2 << 5) + ctz32(m2); m2 &= m2 - 1;
                    let m1 = a1[j1];
                    if (m1 !== b1[j1]) return false;
                    while (m1 !== 0) {
                        const jw = (j1 << 5) + ctz32(m1); m1 &= m1 - 1;
                        if (aw[jw] !== bw[jw]) return false;
                    }
                }
            }
        }
        return true;
    }
}

// M3: unionSize whose loop stops at length-1 (the last data word is never counted).
class M3 extends BitSet {
    unionSize(other) {
        this._matchOrThrow(other);
        const x = this._w, y = other._w;
        let c = 0;
        for (let i = 0; i < x.length - 1; i++) c += popcount32(x[i] | y[i]);
        return c;
    }
}

// ---- read-count Proxies (assertion 3) --------------------------------------------------

function isIndexKey(p) {
    if (typeof p !== 'string' || p.length === 0) return false;
    const c = p.charCodeAt(0);
    return c >= 48 && c <= 57;
}

function instrument(bs, box) {
    const orig = [bs._w, bs._s1, bs._s2, bs._s3];
    const wrap = (arr) => new Proxy(arr, {
        get(t, p) {
            if (isIndexKey(p)) box.n++;
            const v = t[p];
            return typeof v === 'function' ? v.bind(t) : v;
        },
    });
    bs._w = wrap(orig[0]); bs._s1 = wrap(orig[1]); bs._s2 = wrap(orig[2]); bs._s3 = wrap(orig[3]);
    return () => { bs._w = orig[0]; bs._s1 = orig[1]; bs._s2 = orig[2]; bs._s3 = orig[3]; };
}

// Adversarial grid: a single bit (or none) at word / summary boundaries, from at boundaries.
function gridBits(n) {
    const c = [0, 1, 31, 32, 33, 1023, 1024, 1025, 32767, 32768, 32769, 1048575, 1048576, 1048577,
        31 * 1048576 - 1, 31 * 1048576, n >>> 1, n - 33, n - 2, n - 1];
    return [...new Set(c.filter((b) => b >= 0 && b < n))].sort((x, y) => x - y);
}
function gridFroms(n, bit) {
    const out = [0, 1, 31, n - 1, n - 2, n - 33, n - 32, n - 31];
    for (const b of [32, 64, 992, 1024, 1056, 2048, 31744, 32768, 33792, 65536, 1015808, 1048576,
        1049600, 1081344, 2097152, 30 * 1048576, 31 * 1048576, 32 * 1048576]) out.push(b - 1, b, b + 1);
    if (bit >= 0) out.push(bit - 1, bit, bit + 1, bit + 32, bit + 1024, bit + 32768);
    return [...new Set(out.filter((f) => f >= 0 && f < n))];
}

function measureReverseReads(n) {
    const bs = new BitSet(n);
    const r = { prev: 0, last: 0, prevAt: '', lastAt: '', calls: 0, wrong: [] };
    for (const bit of [-1].concat(gridBits(n))) {
        if (bit >= 0) bs.set(bit);
        const why = incoherent(bs);
        if (why !== '') r.wrong.push('incoherent ' + bit + ' ' + why);
        const box = { n: 0 };
        const restore = instrument(bs, box);
        try {
            box.n = 0;
            const ls = bs.lastSet();
            if (ls !== bit) r.wrong.push('lastSet bit=' + bit + ' got ' + ls);
            if (box.n > r.last) { r.last = box.n; r.lastAt = 'bit=' + bit; }
            for (const f of gridFroms(n, bit)) {
                box.n = 0;
                const got = bs.prevSet(f);
                r.calls++;
                const want = bit >= 0 && bit <= f ? bit : -1;
                if (got !== want && r.wrong.length < 8) r.wrong.push('prevSet(' + f + ') bit=' + bit + ' got ' + got + ' want ' + want);
                if (box.n > r.prev) { r.prev = box.n; r.prevAt = 'bit=' + bit + ' from=' + f; }
            }
        } catch (e) {
            r.wrong.push('threw ' + (e && e.message));
        } finally {
            restore();
        }
        if (bit >= 0) bs.unset(bit);
    }
    return r;
}

// ---- A1: differential, 0 mismatches ----------------------------------------------------

for (const n of SIZES) {
    test('A1 differential n=' + n + ': 64 pairs x 7 + 8 self-alias x 7, operands unchanged', () => {
        const rep = checkTwo(BitSet, n);
        assert.deepEqual(rep.bad, [], 'operand build incoherent');
        assert.equal(rep.checks, 64 * 7 + 8 * 7);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    });
}

test('A1 coverage floor: r-kinds at n >= 1023 are neither empty nor full and differ', () => {
    for (const n of [1023, 1024, 1025, 32769, N20]) {
        const c = {};
        for (const k of ['r1', 'r50', 'r99']) c[k] = kindIndices(k, n, 0).length;
        assert.ok(c.r1 > 0 && c.r1 < c.r50 && c.r50 < c.r99 && c.r99 < n, 'n=' + n + ' ' + JSON.stringify(c));
    }
});

test('A1 contract: non-BitSet / capacity mismatch throw RangeError [lite-o1] for all 7, no write', () => {
    for (const n of SIZES) {
        const a = makeOperand(BitSet, n, kindIndices('r50', n, 0)).bs;
        const s0 = snap(a);
        const W = (n + 31) >>> 5;
        const args = [null, undefined, {}, new Uint32Array(W), 1024, new BitSet(n + 1)];
        for (const m of TWO) {
            for (const x of args) {
                assert.throws(() => a[m](x), (e) => e instanceof RangeError && /^\[lite-o1\]/.test(e.message),
                    'n=' + n + ' ' + m + '(' + (x instanceof BitSet ? 'BitSet(' + x._nbits + ')' : String(x)) + ')');
            }
        }
        assert.ok(sameSnap(a, s0), 'n=' + n + ' operand changed by a throwing call');
    }
});

// ---- A2: reverse cursor ------------------------------------------------------------------

for (const n of SIZES.filter((s) => s <= 32769)) {
    test('A2 prevSet exhaustive n=' + n + ' over 8 kinds + one-bit sets, lastSet == ref max', () => {
        const rep = checkReverse(BitSet, n, null);
        assert.deepEqual(rep.bad, []);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
        const sets = 8 + ONE_BIT.filter((b) => b < n && b !== n - 1).length + 1;
        assert.equal(rep.checks, sets * (n + 1));
    });
}

test('A2 prevSet n=2^20+1 at {b-1, b, b+1} for every word / s1 / s2 / s3 boundary', () => {
    const rep = checkReverse(BitSet, N20, boundaryFroms);
    assert.deepEqual(rep.bad, []);
    assert.equal(rep.mis, 0, rep.first.join('\n'));
    assert.ok(rep.checks > 18 * 3 * 32768, 'coverage floor: ' + rep.checks);
});

test('A2 bad from (14 values) returns -1, never throws, operand unchanged', () => {
    for (const n of SIZES) {
        for (const kind of ['full', 'last', 'r50']) {
            const bs = makeOperand(BitSet, n, kindIndices(kind, n, 0)).bs;
            const s0 = snap(bs);
            const bad = BAD_FROM(n);
            assert.equal(bad.length, 14);
            for (const f of bad) {
                let got;
                assert.doesNotThrow(() => { got = bs.prevSet(f); }, 'n=' + n + ' prevSet(' + String(f) + ')');
                assert.equal(got, -1, 'n=' + n + ' ' + kind + ' prevSet(' + String(f) + ')');
            }
            assert.ok(sameSnap(bs, s0));
        }
    }
});

// ---- A3: read bounds ------------------------------------------------------------------------

// Bounds from SPEC ASSERTION 3 (total numeric-index reads over _w / _s1 / _s2 / _s3 per call).
const READ_BOUNDS = [
    { n: 1025, prev: 3, last: 4 },
    { n: 32769, prev: 5, last: 5 },
    { n: N20, prev: 7, last: 5 },
    { n: N25, prev: 38, last: 37 },
];
const MEASURED = {};

for (const b of READ_BOUNDS) {
    test('A3 read bounds n=' + b.n + ': prevSet <= ' + b.prev + ', lastSet <= ' + b.last, () => {
        const r = measureReverseReads(b.n);
        MEASURED[b.n] = r;
        assert.deepEqual(r.wrong, []);
        assert.ok(r.calls > 100, 'grid coverage floor: ' + r.calls);
        assert.ok(r.prev <= b.prev, 'prevSet worst ' + r.prev + ' at ' + r.prevAt);
        assert.ok(r.last <= b.last, 'lastSet worst ' + r.last + ' at ' + r.lastAt);
    });
}

test('A3 relations at n=2^20+1 read <= 16 elements (a flat body reads 65,538)', () => {
    const n = N20;
    const cases = [
        ['intersects', [n - 1], [n - 2], false],
        ['isSubsetOf', [n - 1], null, true],
        ['equals', [n - 1], [n - 1], true],
    ];
    const seen = {};
    for (const [m, ai, bi, want] of cases) {
        const a = makeOperand(BitSet, n, ai).bs, b = makeOperand(BitSet, n, bi).bs;
        assert.equal(incoherent(a), ''); assert.equal(incoherent(b), '');
        const box = { n: 0 };
        const ra = instrument(a, box), rb = instrument(b, box);
        let got;
        try { got = a[m](b); } finally { ra(); rb(); }
        seen[m] = box.n;
        assert.equal(got, want, m);
        assert.ok(box.n <= 16, m + ' read ' + box.n + ' elements');
    }
    MEASURED.relations = seen;
});

// ---- A4: controls (caught by the checkers of A1 / A2) -----------------------------------------

test('A4 M1 prevSet strict bound is CAUGHT by the A2 checker', () => {
    for (const n of [33, 1025]) {
        const rep = checkReverse(M1, n, null);
        assert.ok(rep.mis > 0, 'M1 n=' + n + ' mis=' + rep.mis);
    }
});

test('A4 M2 equals without the _s2 compare: clean at n=1024, CAUGHT at n=1025', () => {
    const r1024 = checkTwo(M2, 1024), r1025 = checkTwo(M2, 1025);
    assert.equal(r1024.mis, 0, r1024.first.join('\n'));
    assert.ok(r1025.mis > 0, 'M2 n=1025 mis=' + r1025.mis);
});

test('A4 M3 unionSize stopping at length-1 is CAUGHT by the A1 checker', () => {
    for (const n of [32, 1025]) {
        const rep = checkTwo(M3, n);
        assert.ok(rep.mis > 0, 'M3 n=' + n + ' mis=' + rep.mis);
    }
});

test('A3/A4 report (diagnostic): measured worst reads + mutant counts', () => {
    const lines = [];
    for (const b of READ_BOUNDS) {
        const r = MEASURED[b.n];
        if (r) lines.push('n=' + b.n + ' prevSet ' + r.prev + '/' + b.prev + ' (' + r.prevAt + ') lastSet ' + r.last + '/' + b.last + ' (' + r.lastAt + ')');
    }
    if (MEASURED.relations) lines.push('relations ' + JSON.stringify(MEASURED.relations));
    lines.push('M1 n=1025 mis=' + checkReverse(M1, 1025, null).mis);
    lines.push('M2 n=1024 mis=' + checkTwo(M2, 1024).mis + ' n=1025 mis=' + checkTwo(M2, 1025).mis);
    lines.push('M3 n=1025 mis=' + checkTwo(M3, 1025).mis);
    process.stdout.write('# B6a ' + lines.join('\n# B6a ') + '\n');
});
