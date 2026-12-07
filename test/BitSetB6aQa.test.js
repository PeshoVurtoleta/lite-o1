/**
 * @zakkster/lite-o1 -- BitSet B6a QA boundary suite (node:test). Closes the gaps the QA pass
 * found around test/BitSetB6a.test.js (SPEC-B6a ASSERTIONS 1-2 and the contract); it never
 * repeats that file's 8 x 8 differential.
 *
 * Oracles are independent of the implementation: a naive Uint8Array reference (one byte per
 * bit), a sorted index list, the FORWARD cursor (forEach / test, golden-pinned before B6a) and
 * the count identities of set algebra. Checkers RETURN a report {checks, mis, first[]} and never
 * assert, so the SAME checker runs the real class and the subclass mutants (O1.js is never
 * touched). Every group names the mutant that must be CAUGHT:
 *
 *   G1 near-equal pairs (EQUAL summaries, exactly ONE differing data word; plus disjoint twins
 *      in one data word), both directions, all 7 two-set methods, at word / _s1 / _s2 / _s3
 *      boundary positions:
 *        QmEqSummaryOnly, QmSubSummaryOnly, QmIntSummaryOnly (the data-word test dropped) --
 *        caught at EVERY size class >= 31; QmEqFirstWord (only the lowest non-empty word of an
 *        _s1 word compared) -- clean at one word, caught from 1023.
 *   G2 reverse cursor: full sets to 2^25, the bit-0 / -0 / only-bit cases, structured multi-bit
 *      sets peeled from the top and from the bottom (lowest AND highest position at every
 *      level), the reverse-iteration idiom against reversed forEach, an extended bad-`from`
 *      matrix with hostile objects:
 *        QmStrict (`<` for `<=`), QmFalsy0 (index 0 treated as "none"), QmAsc (the _s3 top scan
 *        ascending: clean with <= 2 _s3 words, caught only at 2^25), QmS2Low (lowest instead of
 *        highest _s2 bit), QmCoerce (coerces `from` before rejecting it: runs user code).
 *   G3 count identities + a forEach/test anchor over random and derived pairs:
 *        QmSubRev, QmDiffRev (operands reversed), QmXorAsOr.
 *   G4 capacity / type contract on BOTH operands, smaller capacities included:
 *        QmLe (a SMALLER capacity accepted).
 *   G5 the 9 methods called from inside forEach / the iterator: QmPop (prevSet removes its hit).
 *   G6 the capacity maximum 2^25: QmLastWord (the last data word never counted).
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

function randIndices(n, p, seed) {
    const rnd = mulberry32(seed), thr = Math.floor(p * 4294967296), out = [];
    for (let i = 0; i < n; i++) if (rnd() < thr) out.push(i);
    return out;
}

// ---- configuration ---------------------------------------------------------------

const N20 = 1048577;              // 2^20 + 1: first size with two _s3 words
const N21 = 2097152;              // 2^21: two FULL-width _s3 words
const N25 = 33554432;             // 2^25: BITSET_MAX_BITS, 32 _s3 words
const SIZES = [1, 31, 32, 33, 1023, 1024, 1025, 32769, N20];
const TWO = ['intersects', 'isSubsetOf', 'equals', 'intersectionSize', 'unionSize',
    'differenceSize', 'symmetricDifferenceSize'];

// ---- shared helpers ----------------------------------------------------------------

function newReport() { return { checks: 0, mis: 0, first: [], pre: [] }; }
function note(rep, msg) { rep.mis++; if (rep.first.length < 8) rep.first.push(msg); }

// A count / index is an int32 that is not -0 and not a fraction.
function isInt32(v) { return typeof v === 'number' && Object.is(v, v | 0); }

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

function sameSummaries(a, b) {
    for (const k of ['_s1', '_s2', '_s3']) {
        const x = a[k], y = b[k];
        if (x.length !== y.length) return false;
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    }
    return true;
}
function diffWords(a, b) {
    const x = a._w, y = b._w;
    let c = 0;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) c++;
    return c;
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

function callTwo(rep, a, b, ra, rb, tag) {
    const exp = refTwo(ra, rb);
    const sa = snap(a), sb = a === b ? null : snap(b);
    for (const m of TWO) {
        rep.checks++;
        let got;
        try { got = a[m](b); } catch (e) { got = 'threw ' + (e && e.message); }
        if (got !== exp[m]) note(rep, tag + ' ' + m + ' got ' + String(got) + ' want ' + exp[m]);
    }
    if (!sameSnap(a, sa) || (sb !== null && !sameSnap(b, sb))) note(rep, tag + ' mutated an operand');
}

function popcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (Math.imul((x + (x >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24);
}
function ctz32(x) { return 31 - Math.clz32(x & -x); }
function msb32(x) { return 31 - Math.clz32(x); }

// ---- G1: near-equal pairs ------------------------------------------------------------

function nearPositions(n) {
    const c = [0, 1, 30, 31, 32, 33, 1023, 1024, 1025, 32767, 32768, 32769, 1048575, 1048576,
        n >>> 1, n - 2, n - 1];
    return [...new Set(c.filter((p) => p >= 0 && p < n))].sort((x, y) => x - y);
}
// Another valid bit of the SAME data word, or -1 (a word holding one valid bit has none): with
// the partner set on both sides, toggling p never empties the word, so the summaries stay equal.
function partner(p, n) {
    const q = p ^ 1;
    if (q < n) return q;
    return (p & 31) !== 0 ? p - 1 : -1;
}

function checkNear(BS, n) {
    const rep = newReport();
    rep.pairs = 0;
    const pos = nearPositions(n).filter((p) => partner(p, n) >= 0);
    rep.positions = pos.length;
    const A = new BS(n), B = new BS(n), ra = new Uint8Array(n);
    for (const i of randIndices(n, 0.99, 0x51A0 ^ Math.imul(n, 0x9E3779B1))) { A.set(i); ra[i] = 1; }
    for (const p of pos) {
        const q = partner(p, n);
        A.set(p); A.set(q); ra[p] = 1; ra[q] = 1;
    }
    B.or(A);
    const rb = ra.slice();
    callTwo(rep, A, B, ra, rb, 'n=' + n + ' copy');              // positive control: equal
    for (const p of pos) {
        B.unset(p); rb[p] = 0;                                   // A = B + {p}: one bit, one word
        if (!sameSummaries(A, B) || diffWords(A, B) !== 1) rep.pre.push('near p=' + p);
        callTwo(rep, A, B, ra, rb, 'n=' + n + ' near p=' + p + ' A/B');
        callTwo(rep, B, A, rb, ra, 'n=' + n + ' near p=' + p + ' B/A');
        B.set(p); rb[p] = 1;
        rep.pairs++;
    }
    callTwo(rep, B, A, rb, ra, 'n=' + n + ' restored');          // positive control: equal again
    // Disjoint twins inside ONE data word: equal summaries at every level, no common bit.
    const rc = new Uint8Array(n), rd = new Uint8Array(n);
    for (const p of pos) {
        const q = partner(p, n);
        const C = new BS(n), D = new BS(n);
        C.set(p); D.set(q); rc[p] = 1; rd[q] = 1;
        if (!sameSummaries(C, D) || diffWords(C, D) !== 1) rep.pre.push('twins p=' + p);
        callTwo(rep, C, D, rc, rd, 'n=' + n + ' twins p=' + p + ' C/D');
        callTwo(rep, D, C, rd, rc, 'n=' + n + ' twins p=' + p + ' D/C');
        rc[p] = 0; rd[q] = 0;
        rep.pairs++;
    }
    return rep;
}

// equals / isSubsetOf decided by the three summary levels alone (data-word test dropped).
class QmEqSummaryOnly extends BitSet {
    equals(other) {
        this._matchOrThrow(other);
        for (const k of ['_s3', '_s2', '_s1']) {
            const a = this[k], b = other[k];
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        }
        return true;
    }
}
class QmSubSummaryOnly extends BitSet {
    isSubsetOf(other) {
        this._matchOrThrow(other);
        for (const k of ['_s3', '_s2', '_s1']) {
            const a = this[k], b = other[k];
            for (let i = 0; i < a.length; i++) if ((a[i] & ~b[i]) !== 0) return false;
        }
        return true;
    }
}
// intersects answered at the _s1 level (two non-empty words at one index "intersect").
class QmIntSummaryOnly extends BitSet {
    intersects(other) {
        this._matchOrThrow(other);
        const a = this._s1, b = other._s1;
        for (let i = 0; i < a.length; i++) if ((a[i] & b[i]) !== 0) return true;
        return false;
    }
}
// equals comparing only the LOWEST non-empty data word under each _s1 word.
class QmEqFirstWord extends BitSet {
    equals(other) {
        this._matchOrThrow(other);
        const a1 = this._s1, b1 = other._s1, x = this._w, y = other._w;
        for (let j = 0; j < a1.length; j++) {
            if (a1[j] !== b1[j]) return false;
            if (a1[j] !== 0) {
                const iw = (j << 5) + ctz32(a1[j]);
                if (x[iw] !== y[iw]) return false;
            }
        }
        return true;
    }
}

for (const n of SIZES.slice(1)) {
    test('G1 near-equal pairs n=' + n + ': equal summaries, one differing data word, 7 methods both ways', () => {
        const rep = checkNear(BitSet, n);
        assert.deepEqual(rep.pre, [], 'pair precondition (equal summaries, exactly one differing word)');
        assert.ok(rep.positions >= 3, 'positions ' + rep.positions);
        assert.equal(rep.pairs, 2 * rep.positions);
        assert.equal(rep.checks, 7 * (2 + 4 * rep.positions));
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    });
}

test('G1 teeth: summary-only equals / isSubsetOf / intersects are CAUGHT at every size class', () => {
    assert.equal(checkNear(BitSet, 33).mis, 0, 'baseline: the real class is clean on this checker');
    for (const n of SIZES.slice(1)) {
        for (const M of [QmEqSummaryOnly, QmSubSummaryOnly, QmIntSummaryOnly]) {
            const rep = checkNear(M, n);
            assert.deepEqual(rep.pre, []);
            assert.ok(rep.mis > 0, M.name + ' n=' + n + ' mis=' + rep.mis);
        }
    }
});

test('G1 teeth: QmEqFirstWord is clean at one data word, CAUGHT from n=1023', () => {
    assert.equal(checkNear(QmEqFirstWord, 32).mis, 0);
    for (const n of [1023, 1024, 1025, 32769]) {
        const rep = checkNear(QmEqFirstWord, n);
        assert.ok(rep.mis > 0, 'QmEqFirstWord n=' + n + ' mis=' + rep.mis);
    }
});

// ---- G2: reverse cursor ------------------------------------------------------------------

// (a) full set: prevSet(f) === f at 0, n-1 and b-1 / b / b+1 for EVERY word boundary b.
function checkFull(BS, n) {
    const rep = newReport();
    const bs = new BS(n);
    bs.setAll();
    const one = (f) => {
        rep.checks++;
        const got = bs.prevSet(f);
        if (got !== f || !isInt32(got)) note(rep, 'n=' + n + ' full prevSet(' + f + ') got ' + String(got));
    };
    one(0); one(n - 1);
    if (n > 1) { one(1); one(n - 2); }
    for (let b = 32; b <= n; b += 32) {
        one(b - 1);
        if (b < n) one(b);
        if (b + 1 < n) one(b + 1);
    }
    rep.checks++;
    const ls = bs.lastSet();
    if (ls !== n - 1 || !isInt32(ls)) note(rep, 'n=' + n + ' full lastSet got ' + String(ls));
    return rep;
}

// (b) empty, {0}, {n-1}, {0, n-1}; bit 0 is an ordinary hit (+0, never -0, never "none").
function checkZero(BS, n) {
    const rep = newReport();
    const fr = [...new Set([0, 1, 31, 32, 33, 1023, 1024, 1025, 32767, 32768, 32769, 1048575, 1048576,
        1048577, 31 * 1048576, n >>> 1, n - 2, n - 1].filter((f) => f >= 0 && f < n))];
    const want = (label, got, w) => {
        rep.checks++;
        if (!Object.is(got, w)) note(rep, 'n=' + n + ' ' + label + ' got ' + (Object.is(got, -0) ? '-0' : String(got)) + ' want ' + w);
    };
    const e = new BS(n);
    want('empty lastSet', e.lastSet(), -1);
    want('empty prevSet(-0)', e.prevSet(-0), -1);
    for (const f of fr) want('empty prevSet(' + f + ')', e.prevSet(f), -1);
    const z = new BS(n);
    z.set(0);
    want('{0} lastSet', z.lastSet(), 0);
    want('{0} nextSet(-0) (the forward twin)', z.nextSet(-0), 0);
    want('{0} prevSet(-0)', z.prevSet(-0), 0);
    for (const f of fr) want('{0} prevSet(' + f + ')', z.prevSet(f), 0);
    if (n > 1) {
        const t = new BS(n);
        t.set(n - 1);
        want('{n-1} lastSet', t.lastSet(), n - 1);
        want('{n-1} prevSet(-0)', t.prevSet(-0), -1);
        for (const f of fr) want('{n-1} prevSet(' + f + ')', t.prevSet(f), f === n - 1 ? n - 1 : -1);
        t.set(0);
        want('{0,n-1} lastSet', t.lastSet(), n - 1);
        for (const f of fr) want('{0,n-1} prevSet(' + f + ')', t.prevSet(f), f === n - 1 ? n - 1 : 0);
    }
    return rep;
}

// (c) structured sets: the lowest AND the highest position at every level (bit in word, word in
// _s1, _s1 word in _s2, _s2 word in _s3) across six _s3 words.
function structuredBits(n) {
    const out = new Set();
    for (const e of [0, 1, 3, 17, 30, 31]) for (const d of [0, 31]) for (const c of [0, 31]) {
        for (const b of [0, 31]) for (const a of [0, 31]) {
            const bit = a + 32 * b + 1024 * c + 32768 * d + 1048576 * e;
            if (bit < n) out.add(bit);
        }
    }
    return [...out].sort((x, y) => x - y);
}
function structuredFroms(n, bits) {
    const out = new Set([0, n - 1]);
    for (const bit of bits) {
        for (const d of [-1, 0, 1, 31, 32, 33, 1023, 1024, 32767, 32768, 1048575, 1048576]) out.add(bit + d);
    }
    for (let k = 1; k < 32; k++) for (const d of [-1, 0, 1]) out.add(k * 1048576 + d);
    return [...out].filter((f) => f >= 0 && f < n);
}
// max sorted[k] <= f over k in [lo, hi), -1 if none.
function refPrevIn(sorted, lo, hi, f) {
    for (let k = hi - 1; k >= lo; k--) if (sorted[k] <= f) return sorted[k];
    return -1;
}

function checkStructured(BS, n) {
    const rep = newReport();
    const bits = structuredBits(n), froms = structuredFroms(n, bits);
    rep.bits = bits.length;
    for (const dir of ['top', 'bottom']) {
        const bs = new BS(n);
        for (const b of bits) bs.set(b);
        let lo = 0, hi = bits.length;
        for (;;) {
            rep.checks++;
            const wantLast = hi > lo ? bits[hi - 1] : -1;
            let ls;
            try { ls = bs.lastSet(); } catch (e) { ls = 'threw ' + (e && e.message); }
            if (ls !== wantLast || !isInt32(ls)) {
                note(rep, 'n=' + n + ' peel-' + dir + ' [' + lo + ',' + hi + ') lastSet got ' + String(ls) + ' want ' + wantLast);
            }
            for (const f of froms) {
                rep.checks++;
                const want = refPrevIn(bits, lo, hi, f);
                let got;
                try { got = bs.prevSet(f); } catch (e) { got = 'threw ' + (e && e.message); }
                if (got !== want || !isInt32(got)) {
                    note(rep, 'n=' + n + ' peel-' + dir + ' [' + lo + ',' + hi + ') prevSet(' + f + ') got ' + String(got) + ' want ' + want);
                }
            }
            if (hi === lo) break;
            if (dir === 'top') { hi--; bs.unset(bits[hi]); } else { bs.unset(bits[lo]); lo++; }
        }
    }
    return rep;
}

// (d) the reverse-iteration idiom visits exactly the forEach sequence, reversed, and stops at
// prevSet(-1) === -1 after index 0.
function checkReverseIdiom(BS, n, idx, tag) {
    const rep = newReport();
    const bs = new BS(n);
    if (idx === null) bs.setAll(); else for (const i of idx) bs.set(i);
    const fwd = [];
    bs.forEach((i) => { fwd.push(i); });
    const s0 = snap(bs);
    let k = fwd.length, steps = 0;
    for (let i = bs.lastSet(); i >= 0; i = bs.prevSet(i - 1)) {
        steps++;
        if (steps > fwd.length + 1) { note(rep, 'n=' + n + ' ' + tag + ' runaway reverse walk'); break; }
        k--;
        if (k < 0 || fwd[k] !== i) {
            note(rep, 'n=' + n + ' ' + tag + ' reverse step ' + steps + ' got ' + i + ' want ' + (k >= 0 ? fwd[k] : 'end'));
            if (rep.mis > 8) break;
        }
    }
    rep.checks = steps + 1;
    if (k !== 0) note(rep, 'n=' + n + ' ' + tag + ' reverse walk stopped with ' + k + ' of ' + fwd.length + ' bits unvisited');
    if (!sameSnap(bs, s0)) note(rep, 'n=' + n + ' ' + tag + ' reverse walk mutated the set');
    rep.bits = fwd.length;
    return rep;
}
function idiomKinds(n) {
    return [
        ['full', null], ['empty', []], ['{0}', [0]], ['{n-1}', [n - 1]], ['structured', structuredBits(n)],
        ['r1', randIndices(n, 0.01, 0x1D10 ^ Math.imul(n, 0x9E3779B1))],
        ['r50', randIndices(n, 0.5, 0x1D11 ^ Math.imul(n, 0x85EBCA6B))],
        ['r99', randIndices(n, 0.99, 0x1D12 ^ Math.imul(n, 0xC2B2AE35))],
    ];
}

// (e) bad `from`: the integer wrap matrix, non-numbers, and objects that must never be coerced.
function badFromValues(n) {
    return [
        ['2^30', 2 ** 30], ['2^31-1', 2 ** 31 - 1], ['2^31', 2 ** 31], ['2^32-1', 2 ** 32 - 1],
        ['2^32', 2 ** 32], ['2^32+5', 2 ** 32 + 5], ['2^53-1', 2 ** 53 - 1], ['2^53', 2 ** 53],
        ['-2^31', -(2 ** 31)], ['-2^32', -(2 ** 32)], ['-1', -1], ['-Infinity', -Infinity],
        ['Infinity', Infinity], ['NaN', NaN], ['n', n], ['n+1', n + 1], ['n-0.5', n - 0.5], ['0.5', 0.5],
        ['MIN_VALUE', Number.MIN_VALUE], ['-MIN_VALUE', -Number.MIN_VALUE], ['MAX_VALUE', Number.MAX_VALUE],
        ['EPSILON', Number.EPSILON], ['new Number(0)', new Number(0)], ['new String("0")', new String('0')],
        ['"0"', '0'], ['""', ''], ['true', true], ['false', false], ['[]', []], ['[0]', [0]],
        ['Date(0)', new Date(0)], ['function', () => 0], ['null', null], ['undefined', undefined],
        ['Symbol.iterator', Symbol.iterator], ['0n', 0n],
    ];
}
function checkBadFrom(BS, n) {
    const rep = newReport();
    rep.calls = 0;
    const full = new BS(n), zero = new BS(n);
    full.setAll();
    zero.set(0);
    const s0 = snap(full), s1 = snap(zero);
    const trap = () => { rep.calls++; throw new Error('trap'); };
    const hostile = [
        ['coercible object', {
            valueOf() { rep.calls++; return 0; },
            toString() { rep.calls++; return '0'; },
            [Symbol.toPrimitive]() { rep.calls++; return 0; },
        }],
        ['throwing Proxy', new Proxy({}, { get: trap, has: trap, getPrototypeOf: trap, ownKeys: trap, getOwnPropertyDescriptor: trap })],
        ['throwing toPrimitive', { [Symbol.toPrimitive]() { rep.calls++; throw new Error('boom'); } }],
    ];
    for (const [label, f] of badFromValues(n).concat(hostile)) {
        for (const [tag, bs] of [['full', full], ['{0}', zero]]) {
            rep.checks++;
            let got;
            try { got = bs.prevSet(f); } catch (e) { got = 'threw ' + (e && e.message); }
            if (got !== -1) note(rep, 'n=' + n + ' ' + tag + ' prevSet(' + label + ') got ' + String(got));
        }
    }
    if (!sameSnap(full, s0) || !sameSnap(zero, s1)) note(rep, 'n=' + n + ' a bad from changed the set');
    return rep;
}

// ---- G2 mutants ------------------------------------------------------------------------------

// `<` for `<=` (written without the guard so it differs from BitSetB6a.test.js M1 only in shape).
class QmStrict extends BitSet {
    prevSet(from) { return from === 0 ? -1 : super.prevSet(typeof from === 'number' ? from - 1 : from); }
}
// Index 0 treated as "none" (the `if (!j) return -1` family).
class QmFalsy0 extends BitSet {
    prevSet(from) { const r = super.prevSet(from); return r > 0 ? r : -1; }
    lastSet() { const r = super.lastSet(); return r > 0 ? r : -1; }
}
// _lastWordTo rewritten from its contract (largest j <= sw with a non-empty word), with a mode:
// 'clean' (the faithful twin, must pass), 'asc' (the _s3 top scan ascending: the LOWEST non-empty
// lower _s3 word wins), 's2low' (the lowest _s2 bit taken after an _s3 hit).
function lastWordToTwin(self, sw, mode) {
    if (sw < 0) return -1;
    const s1 = self._s1, s2 = self._s2, s3 = self._s3;
    const pick2 = mode === 's2low' ? ctz32 : msb32;
    const i1 = sw >>> 5;
    const word1 = s1[i1] & (0xFFFFFFFF >>> (31 - (sw & 31)));
    if (word1 !== 0) return (i1 << 5) + msb32(word1);
    const i2 = i1 >>> 5, bit1 = i1 & 31;
    if (bit1 !== 0) {
        const word2 = s2[i2] & (0xFFFFFFFF >>> (32 - bit1));
        if (word2 !== 0) {
            const ni1 = (i2 << 5) + msb32(word2);
            return (ni1 << 5) + msb32(s1[ni1]);
        }
    }
    const i3 = i2 >>> 5, bit2 = i2 & 31;
    if (bit2 !== 0) {
        const word3 = s3[i3] & (0xFFFFFFFF >>> (32 - bit2));
        if (word3 !== 0) {
            const ni2 = (i3 << 5) + msb32(word3);
            const ni1 = (ni2 << 5) + pick2(s2[ni2]);
            return (ni1 << 5) + msb32(s1[ni1]);
        }
    }
    const hit = (t) => {
        const ni2 = (t << 5) + msb32(s3[t]);
        const ni1 = (ni2 << 5) + pick2(s2[ni2]);
        return (ni1 << 5) + msb32(s1[ni1]);
    };
    if (mode === 'asc') {
        for (let t = 0; t < i3; t++) if (s3[t] !== 0) return hit(t);
    } else {
        for (let t = i3 - 1; t >= 0; t--) if (s3[t] !== 0) return hit(t);
    }
    return -1;
}
class TwinClean extends BitSet { _lastWordTo(sw) { return lastWordToTwin(this, sw, 'clean'); } }
class QmAsc extends BitSet { _lastWordTo(sw) { return lastWordToTwin(this, sw, 'asc'); } }
class QmS2Low extends BitSet { _lastWordTo(sw) { return lastWordToTwin(this, sw, 's2low'); } }
// Rejects a bad from only AFTER coercing it (passes every primitive of the bad-from list).
class QmCoerce extends BitSet {
    prevSet(from) {
        let f;
        try { f = from >>> 0; } catch (e) { return -1; }
        if (f !== from) return -1;
        return super.prevSet(from);
    }
}

// ---- G2 tests ----------------------------------------------------------------------------------

test('G2 full set: prevSet(f) === f at 0, n-1 and every word boundary -1/0/+1, sizes to 2^25', () => {
    for (const n of SIZES.concat([N21, N25])) {
        const rep = checkFull(BitSet, n);
        assert.ok(rep.checks >= 3);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    }
});

test('G2 bit 0 / -0 / only-bit sets: empty, {0}, {n-1}, {0, n-1}; results are +0 or -1, never -0', () => {
    for (const n of SIZES.concat([N21, N25])) {
        const rep = checkZero(BitSet, n);
        assert.ok(rep.checks >= 6);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    }
});

test('G2 structured multi-bit sets peeled from the top and the bottom (lastSet + prevSet vs sorted list)', () => {
    const wantBits = { 33: 2, 1025: 4, 32769: 8, [N20]: 17, [N21]: 32, [N25]: 96 };
    for (const n of [33, 1025, 32769, N20, N21, N25]) {
        const rep = checkStructured(BitSet, n);
        assert.equal(rep.bits, wantBits[n], 'n=' + n + ' structured bit count');
        assert.ok(rep.checks > 2 * rep.bits * rep.bits);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    }
});

test('G2 reverse idiom `for (i = lastSet(); i >= 0; i = prevSet(i - 1))` == reversed forEach, 9 sizes x 8 kinds', () => {
    for (const n of SIZES) {
        for (const [tag, idx] of idiomKinds(n)) {
            const rep = checkReverseIdiom(BitSet, n, idx, tag);
            assert.equal(rep.mis, 0, rep.first.join('\n'));
            assert.equal(rep.checks, rep.bits + 1);
        }
    }
});

test('G2 bad from: wrap integers, non-numbers and hostile objects return -1 with ZERO user-code calls', () => {
    for (const n of [1, 32, 33, 1025, N20, N25]) {
        const rep = checkBadFrom(BitSet, n);
        assert.equal(rep.checks, 2 * (36 + 3));
        assert.equal(rep.mis, 0, rep.first.join('\n'));
        assert.equal(rep.calls, 0, 'n=' + n + ' prevSet ran user code on a bad from');
    }
});

test('G2 teeth: QmStrict / QmFalsy0 / QmCoerce CAUGHT', () => {
    assert.ok(checkFull(QmStrict, 33).mis > 0, 'QmStrict vs full');
    assert.ok(checkReverseIdiom(QmStrict, 33, null, 'full').mis > 0, 'QmStrict vs idiom');
    assert.ok(checkStructured(QmStrict, 1025).mis > 0, 'QmStrict vs structured');
    assert.ok(checkZero(QmFalsy0, 33).mis > 0, 'QmFalsy0 vs {0}');
    assert.ok(checkReverseIdiom(QmFalsy0, 33, null, 'full').mis > 0, 'QmFalsy0 vs idiom');
    const c = checkBadFrom(QmCoerce, 33);
    assert.ok(c.calls > 0, 'QmCoerce ran no user code? calls=' + c.calls);
});

test('G2 teeth: _lastWordTo twin is clean; QmS2Low CAUGHT at 2^20+1; QmAsc clean with <= 2 _s3 words, CAUGHT at 2^25', () => {
    for (const n of [1025, N20, N25]) {
        const rep = checkStructured(TwinClean, n);
        assert.equal(rep.mis, 0, 'TwinClean n=' + n + '\n' + rep.first.join('\n'));
    }
    assert.ok(checkStructured(QmS2Low, N20).mis > 0, 'QmS2Low n=2^20+1');
    assert.equal(checkStructured(QmAsc, N20).mis, 0, 'QmAsc n=2^20+1 (one lower _s3 word: no difference)');
    assert.equal(checkStructured(QmAsc, N21).mis, 0, 'QmAsc n=2^21');
    const asc = checkStructured(QmAsc, N25);
    assert.ok(asc.mis > 0, 'QmAsc n=2^25 mis=' + asc.mis);
});

// ---- G3: count identities ----------------------------------------------------------------------

function evalPair(rep, a, b, n, tag, want) {
    const sa = snap(a), sb = snap(b);
    const pa = a.popcount(), pb = b.popcount();
    const I = a.intersectionSize(b), I2 = b.intersectionSize(a);
    const U = a.unionSize(b), U2 = b.unionSize(a);
    const Dab = a.differenceSize(b), Dba = b.differenceSize(a);
    const X = a.symmetricDifferenceSize(b), X2 = b.symmetricDifferenceSize(a);
    const sub = a.isSubsetOf(b), sup = b.isSubsetOf(a);
    const eq = a.equals(b), eq2 = b.equals(a);
    const hit = a.intersects(b), hit2 = b.intersects(a);
    let anchor = 0;
    a.forEach((i) => { if (b.test(i)) anchor++; });          // forward cursor + test: no B6a code
    const law = (ok, name) => {
        rep.checks++;
        if (!ok) note(rep, 'n=' + n + ' ' + tag + ' ' + name + ' ' + JSON.stringify({ pa, pb, I, U, Dab, Dba, X, sub, sup, eq, hit, anchor }));
    };
    law([I, I2, U, U2, Dab, Dba, X, X2].every(isInt32) &&
        [sub, sup, eq, eq2, hit, hit2].every((v) => typeof v === 'boolean'), 'result types');
    law(I === anchor, 'intersectionSize == forEach/test count');
    law(pa + pb === U + I, '|A| + |B| == union + intersection');
    law(Dab + I === pa, 'difference(A,B) + intersection == |A|');
    law(Dba + I === pb, 'difference(B,A) + intersection == |B|');
    law(X === U - I, 'symmetricDifference == union - intersection');
    law(X === Dab + Dba, 'symmetricDifference == difference + difference');
    law(I === I2 && U === U2 && X === X2 && eq === eq2 && hit === hit2, 'symmetry');
    law(sub === (Dab === 0), 'isSubsetOf(A,B) <=> differenceSize(A,B) == 0');
    law(sup === (Dba === 0), 'isSubsetOf(B,A) <=> differenceSize(B,A) == 0');
    law(eq === (X === 0), 'equals <=> symmetricDifferenceSize == 0');
    law(eq === (sub && sup), 'equals <=> mutual subset');
    law(hit === (I > 0), 'intersects <=> intersectionSize > 0');
    law(U <= n && I <= Math.min(pa, pb), 'bounds');
    if (want !== undefined) law(want({ pa, pb, I, U, Dab, Dba, X, sub, sup, eq, hit }), 'known answer');
    law(sameSnap(a, sa) && sameSnap(b, sb), 'operands unchanged');
}

function checkIdentities(BS, n) {
    const rep = newReport();
    rep.pairs = 0;
    const mk = (idx) => {
        const b = new BS(n);
        if (idx === null) b.setAll(); else for (const i of idx) b.set(i);
        return b;
    };
    const dens = [0.01, 0.5, 0.99];
    const A = dens.map((p, k) => mk(randIndices(n, p, (0x1DE0 + k) ^ Math.imul(n, 0x9E3779B1))));
    const B = dens.map((p, k) => mk(randIndices(n, p, (0x2B00 + k) ^ Math.imul(n, 0x85EBCA6B))));
    const E = mk([]), F = mk(null);
    const run = (a, b, tag, want) => {
        rep.pairs++;
        try { evalPair(rep, a, b, n, tag, want); } catch (e) { note(rep, 'n=' + n + ' ' + tag + ' threw ' + (e && e.message)); }
    };
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) run(A[i], B[j], 'A' + i + '/B' + j);
    for (let i = 0; i < 3; i++) {
        const a = A[i];
        const copy = new BS(n); copy.or(a);
        const sup = new BS(n); sup.or(a); sup.or(B[1]);
        const comp = new BS(n); comp.setAll(); comp.andNot(a);
        run(a, copy, 'A' + i + '/copy', (v) => v.eq && v.sub && v.sup && v.X === 0 && v.I === v.pa);
        run(a, sup, 'A' + i + '/superset', (v) => v.sub && v.Dab === 0 && v.I === v.pa && v.U === v.pb);
        run(a, comp, 'A' + i + '/complement', (v) => !v.hit && v.I === 0 && v.U === n && v.X === n && v.pa + v.pb === n);
        run(E, a, 'empty/A' + i, (v) => v.sub && !v.hit && v.I === 0 && v.U === v.pb);
        run(a, F, 'A' + i + '/full', (v) => v.sub && v.U === n && v.I === v.pa && v.pb === n);
    }
    return rep;
}

class QmSubRev extends BitSet {
    isSubsetOf(other) { this._matchOrThrow(other); return BitSet.prototype.isSubsetOf.call(other, this); }
}
class QmDiffRev extends BitSet {
    differenceSize(other) { this._matchOrThrow(other); return BitSet.prototype.differenceSize.call(other, this); }
}
class QmXorAsOr extends BitSet {
    symmetricDifferenceSize(other) { return this.unionSize(other); }
}

for (const n of SIZES) {
    test('G3 count identities n=' + n + ': 24 pairs x 15-16 laws + forEach/test anchor', () => {
        const rep = checkIdentities(BitSet, n);
        assert.equal(rep.pairs, 24);
        assert.equal(rep.checks, 9 * 15 + 15 * 16);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    });
}

test('G3 teeth: QmSubRev / QmDiffRev / QmXorAsOr CAUGHT by the identities', () => {
    assert.equal(checkIdentities(BitSet, 33).mis, 0, 'baseline: the real class is clean on this checker');
    for (const n of [33, 1025]) {
        for (const M of [QmSubRev, QmDiffRev, QmXorAsOr]) {
            const rep = checkIdentities(M, n);
            assert.ok(rep.mis > 0, M.name + ' n=' + n + ' mis=' + rep.mis);
        }
    }
});

// ---- G4: capacity / type contract on both operands -----------------------------------------------

function checkContract(BS, n) {
    const rep = newReport();
    const a = new BS(n);
    for (const i of randIndices(n, 0.5, 0xC0DE ^ Math.imul(n, 0x9E3779B1))) a.set(i);
    a.set(n - 1);
    const sa = snap(a);
    const caps = [...new Set([n + 1, n - 1, n + 32, n + 1024, 2 * n, 1])].filter((c) => c >= 1 && c <= N25 && c !== n);
    const others = caps.map((c) => { const o = new BitSet(c); o.set(0); o.set(c - 1); return ['BitSet(' + c + ')', o, snap(o)]; });
    const W = (n + 31) >>> 5;
    const non = [
        ['null', null], ['undefined', undefined], ['{}', {}], ['[]', []], ['Uint32Array', new Uint32Array(W)],
        ['1024', 1024], ['n', n], ['"x"', 'x'], ['Symbol', Symbol('s')], ['10n', 10n], ['NaN', NaN],
        ['function', () => 0], ['Object.create(BitSet.prototype)', Object.create(BitSet.prototype)],
        ['forged fields', { _nbits: n, _w: a._w, _s1: a._s1, _s2: a._s2, _s3: a._s3 }],
    ];
    const expectThrow = (label, fn) => {
        rep.checks++;
        let err = null, got;
        try { got = fn(); } catch (e) { err = e; }
        if (err === null) note(rep, 'n=' + n + ' ' + label + ' returned ' + String(got));
        else if (!(err instanceof RangeError) || !/^\[lite-o1\]/.test(String(err.message))) {
            note(rep, 'n=' + n + ' ' + label + ' threw ' + err.name + ': ' + String(err.message).slice(0, 60));
        }
    };
    for (const m of TWO) {
        for (const [label, x] of non) expectThrow(m + '(' + label + ')', () => a[m](x));
        for (const [label, o] of others) {
            expectThrow(m + '(' + label + ')', () => a[m](o));
            expectThrow(label + '.' + m + '(this)', () => o[m](a));
        }
    }
    if (!sameSnap(a, sa)) note(rep, 'n=' + n + ' this changed by a throwing call');
    for (const [label, o, so] of others) if (!sameSnap(o, so)) note(rep, 'n=' + n + ' ' + label + ' changed by a throwing call');
    rep.others = others.length;
    return rep;
}

// A SMALLER capacity accepted (`>` for `!==`); a larger one still throws.
class QmLe extends BitSet {
    _matchOrThrow(other) {
        if (!(other instanceof BitSet) || other._nbits > this._nbits) this._mismatch(other);
    }
}

test('G4 contract: 14 non-BitSets + larger AND smaller capacities throw RangeError [lite-o1] for all 7, both operands unchanged', () => {
    for (const n of [1, 32, 33, 1025, 32769]) {
        const rep = checkContract(BitSet, n);
        assert.ok(rep.others >= 3, 'n=' + n + ' capacities ' + rep.others);
        assert.equal(rep.checks, 7 * (14 + 2 * rep.others));
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    }
});

test('G4 teeth: QmLe (smaller capacity accepted) CAUGHT', () => {
    assert.equal(checkContract(BitSet, 33).mis, 0, 'baseline: the real class is clean on this checker');
    for (const n of [33, 1025]) {
        const rep = checkContract(QmLe, n);
        assert.ok(rep.mis > 0, 'QmLe n=' + n + ' mis=' + rep.mis);
    }
});

test('G4 hostile non-BitSet (null-prototype / throwing or object-returning toString): never an answer, never a write', () => {
    // Fail-closed floor only: the error TYPE for these three is not pinned here (see the QA report).
    const n = 1025;
    const a = new BitSet(n);
    for (const i of randIndices(n, 0.5, 0xBAD0)) a.set(i);
    const sa = snap(a);
    const hostile = [
        Object.create(null),
        { toString() { throw new Error('boom'); } },
        { toString() { return {}; }, valueOf() { return {}; } },
    ];
    for (const m of TWO) assert.equal(typeof a[m], 'function', m + ' is not a method');
    for (const m of TWO) for (const x of hostile) assert.throws(() => a[m](x), m);
    assert.ok(sameSnap(a, sa));
});

// ---- G5: queries from inside forEach / the iterator -----------------------------------------------

function checkDuringIteration(BS, n, stride) {
    const rep = newReport();
    const a = new BS(n), b = new BS(n);
    for (const i of randIndices(n, 0.5, 0x17E0 ^ Math.imul(n, 0x9E3779B1))) a.set(i);
    for (const i of randIndices(n, 0.5, 0x17E1 ^ Math.imul(n, 0x85EBCA6B))) b.set(i);
    a.set(0); a.set(n - 1);
    const sa = snap(a), sb = snap(b);
    const exp = TWO.map((m) => a[m](b));
    const fwd = [];
    a.forEach((i) => { fwd.push(i); });
    const last = fwd[fwd.length - 1];
    let k = 0;
    const body = (i) => {
        rep.checks++;
        if (i !== fwd[k]) note(rep, 'n=' + n + ' visit ' + k + ' got ' + i + ' want ' + fwd[k]);
        if (a.prevSet(i) !== i) note(rep, 'n=' + n + ' prevSet(' + i + ') inside the walk');
        if (a.prevSet(i - 1) !== (k > 0 ? fwd[k - 1] : -1)) note(rep, 'n=' + n + ' prevSet(' + (i - 1) + ') inside the walk');
        if (a.lastSet() !== last) note(rep, 'n=' + n + ' lastSet inside the walk');
        if (k % stride === 0) {
            for (let t = 0; t < TWO.length; t++) if (a[TWO[t]](b) !== exp[t]) note(rep, 'n=' + n + ' ' + TWO[t] + ' inside the walk');
        }
        k++;
    };
    a.forEach((i) => body(i));
    if (k !== fwd.length) note(rep, 'n=' + n + ' forEach visited ' + k + ' of ' + fwd.length);
    k = 0;
    for (const i of a) body(i);
    if (k !== fwd.length) note(rep, 'n=' + n + ' iterator visited ' + k + ' of ' + fwd.length);
    if (!sameSnap(a, sa) || !sameSnap(b, sb)) note(rep, 'n=' + n + ' a query mutated a set');
    rep.bits = fwd.length;
    return rep;
}

// prevSet with "pop" semantics: removes the bit it reports.
class QmPop extends BitSet {
    prevSet(from) { const r = super.prevSet(from); if (r >= 0) this.unset(r); return r; }
}

test('G5 the 9 methods inside forEach and the iterator: same answers, walk undisturbed, sets unchanged', () => {
    for (const [n, stride] of [[33, 1], [1025, 1], [32769, 64]]) {
        const rep = checkDuringIteration(BitSet, n, stride);
        assert.equal(rep.checks, 2 * rep.bits);
        assert.equal(rep.mis, 0, rep.first.join('\n'));
    }
});

test('G5 teeth: QmPop (prevSet removes its hit) CAUGHT', () => {
    assert.equal(checkDuringIteration(BitSet, 1025, 1).mis, 0, 'baseline: the real class is clean on this checker');
    let caught;
    try { caught = checkDuringIteration(QmPop, 1025, 1).mis > 0; } catch (e) { caught = true; }
    assert.ok(caught);
});

// ---- G6: the capacity maximum 2^25 ------------------------------------------------------------------

function checkMax(BS) {
    const rep = newReport();
    const n = N25, M = N25;
    const F = new BS(n), E = new BS(n), G = new BS(n), T = new BS(n), Z = new BS(n);
    F.setAll(); G.setAll(); G.unset(n - 1); T.set(n - 1); Z.set(0);
    // [tag, a, b, intersects, isSubsetOf, equals, intersection, union, difference, symmetricDifference]
    const rows = [
        ['F/F', F, F, true, true, true, M, M, 0, 0],
        ['F/E', F, E, false, false, false, 0, M, M, M],
        ['E/F', E, F, false, true, false, 0, M, 0, M],
        ['E/E', E, E, false, true, true, 0, 0, 0, 0],
        ['F/G', F, G, true, false, false, M - 1, M, 1, 1],
        ['G/F', G, F, true, true, false, M - 1, M, 0, 1],
        ['T/G', T, G, false, false, false, 0, M, 1, M],
        ['G/T', G, T, false, false, false, 0, M, M - 1, M],
        ['T/Z', T, Z, false, false, false, 0, 2, 1, 2],
        ['T/F', T, F, true, true, false, 1, M, 0, M - 1],
        ['Z/F', Z, F, true, true, false, 1, M, 0, M - 1],
        ['F/T', F, T, true, false, false, 1, M, M - 1, M - 1],
    ];
    for (const row of rows) {
        for (let t = 0; t < TWO.length; t++) {
            rep.checks++;
            const want = row[3 + t];
            let got;
            try { got = row[1][TWO[t]](row[2]); } catch (e) { got = 'threw ' + (e && e.message); }
            if (!Object.is(got, want)) note(rep, row[0] + ' ' + TWO[t] + ' got ' + String(got) + ' want ' + want);
        }
    }
    const cur = [
        ['F.lastSet', F.lastSet(), M - 1], ['G.lastSet', G.lastSet(), M - 2], ['E.lastSet', E.lastSet(), -1],
        ['G.prevSet(M-1)', G.prevSet(M - 1), M - 2], ['T.prevSet(M-2)', T.prevSet(M - 2), -1],
        ['T.prevSet(M-1)', T.prevSet(M - 1), M - 1], ['Z.prevSet(M-1)', Z.prevSet(M - 1), 0],
        ['F.prevSet(M)', F.prevSet(M), -1],
    ];
    for (const [label, got, want] of cur) {
        rep.checks++;
        if (!Object.is(got, want)) note(rep, label + ' got ' + String(got) + ' want ' + want);
    }
    return rep;
}

class QmLastWord extends BitSet {
    intersectionSize(other) {
        this._matchOrThrow(other);
        const x = this._w, y = other._w;
        let c = 0;
        for (let i = 0; i < x.length - 1; i++) c += popcount32(x[i] & y[i]);
        return c;
    }
}

test('G6 capacity maximum 2^25: 12 pairs x 7 methods and the cursor against closed forms (counts reach 2^25 exactly)', () => {
    const rep = checkMax(BitSet);
    assert.equal(rep.checks, 12 * 7 + 8);
    assert.equal(rep.mis, 0, rep.first.join('\n'));
});

test('G6 teeth: QmLastWord (last data word never counted) CAUGHT at 2^25', () => {
    const rep = checkMax(QmLastWord);
    assert.ok(rep.mis > 0, 'QmLastWord mis=' + rep.mis);
});
