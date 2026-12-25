/**
 * @zakkster/lite-o1 -- the sampler numbers printed in the docs (node:test).
 *
 * The numbers the docs print as gated, or as a formula, for the AliasTable and RandomSet generators are pinned here
 * twice: the exact value (1e-12 relative) and the text the docs copy (PINS below). Run it with
 *   node --test test/SamplerDocNumbers.test.js
 * Not here: the 2^26 census figures and the 1.13.3 figures (computed once, reported, not gated). OLD_N1_full_b20 is a
 * count on the old multiplier, not a run of the 1.13.3 class.
 *   N1 AliasTable: worst accept error over every column and every threshold.
 *   N2 AliasTable: worst relative error of an accept probability of 0.01.
 *   N3 period of the generator, from the two constants read out of the class.
 *   N4 period of the lowest bit of the AliasTable column when n is a power of two.
 *   N5 column / index pick: how many of the 2^32 words each column gets.
 *   N6 RandomSet: after a given member, worst error (absolute probability), over every member and every cut point, of
 *      the chance that the next draw's 32-bit word falls below the cut; not the chance of one particular next member.
 * N7 (Reservoir slots at a large seen count) and N8 (neighbouring seeds) are gated in SamplerGates.test.js (A2, A3).
 *
 * N1, N2 and N6 are exact counts, not samples: they enumerate a model of the generator. A model alone proves only
 * arithmetic, so each lane also drives the real class through every word of its worst column and must get the model's
 * result for each word and the same worst error. The state is set to the pre-image of a chosen word (white-box).
 *
 * Build under test: env LITE_O1_SAMPLER_BUILD=<path to an O1.js>, else ../O1.js. There is no adapter for other
 * generators: a build that draws differently must fail here. No randomness, no timing, no node flag. Three tests use no
 * class and pass on any build: the census check, the 1664525 control and "N5 closed form".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BUILD = process.env.LITE_O1_SAMPLER_BUILD;
const { AliasTable, RandomSet } = await import(BUILD === undefined ? new URL('../O1.js', import.meta.url).href : pathToFileURL(resolve(BUILD)).href);

// id: [value, text printed in the docs]. The text is the nearest value with 2 significant digits and can be below the
// value: write "about", never "at most".
const PINS = {
    N1_b16: [0.0000748110469430685, '0.0075%'],
    N1_b20: [0.0009047221392393112, '0.090%'],
    N2_b20: [0.04980468749999998, '5.0%'],
    N2_never_b20: [0, '0%'],
    N1_b22: [0.003228371264412999, '0.32%'],
    N2_b22: [0.12109375000000001, '12%'],
    N2_never_b22: [0, '0%'],
    N3_AliasTable: [4294967296, '2^32'],
    N3_RandomSet: [4294967296, '2^32'],
    N4_b20: [8192, '8192'],
    N4_b26: [128, '128'],
    N5_100: [2.328306488580402e-8, '0.0000023%'],
    N5_fair_100: [2.2351741790771484e-8, '0.0000022%'],
    N5_1e6: [0.0002328830926874709, '0.023%'],
    N5_fair_1e6: [0.00022521615028381348, '0.023%'],
    N5_2p20: [0, '0%'],
    N5_fair_2p20: [0, '0%'],
    N5_2p20p1: [0.0002442002442002442, '0.024%'],
    N5_fair_2p20p1: [0.0002431871835142374, '0.024%'],
    N5_2p26m1: [0.015625, '1.6%'],
    N5_fair_2p26m1: [0.015624984866008162, '1.6%'],
    N5_3x2p30: [1, '100%'],
    N5_fair_3x2p30: [0.5, '50%'],
    N5_2p32m1: [1, '100%'],
    N5_fair_2p32m1: [0.9999999995343387, '100%'],
    N6_b20: [0.0008943125139921904, '0.089%'],
    N6_b22: [0.003493441501632333, '0.35%'],
    OLD_N1_full_b20: [0.15297689358703792, '15%'],
};

const M = 4294967296;
const A = 1812433253, C = 1013904223; // s = a * s + c mod 2^32
const G = 0x9E3779B1;                 // accept word = column word * G
const A_WEAK = 1664525;               // a multiplier that is too weak for this use: the must-fail control
const P = 0.01;

const inv32 = (a) => { let x = 1; for (let i = 0; i < 6; i++) x = Math.imul(x, 2 - Math.imul(a, x)); return x >>> 0; };
const next = (x) => (Math.imul(x, A) + C) >>> 0;
const INV_A = inv32(A);
const pre = (x) => Math.imul(x - C, INV_A);   // int32 state whose next word is x
const accept = (x) => Math.imul(x, G) >>> 0;
const percent = (x) => (x === 0 || x >= 0.995 ? Number((x * 100).toPrecision(2)) : (x * 100).toPrecision(2)) + '%'; // two significant digits

/** The one checker of printed numbers: the exact value and the printed text. */
function checkPin(id, value, text = percent(value)) {
    const [want, wantText] = PINS[id];
    assert.ok(Math.abs(value - want) <= 1e-12 * Math.abs(want), id + ': value ' + value + ', pinned ' + want);
    assert.equal(text, wantText, id + ': printed text');
}

/**
 * Exact count for n = 2^b columns. Column j holds the S = 2^(32 - b) words x = j * S + k; the second word is
 * mul * x + inc. sup = the largest |share of the column's second words below T - T / 2^32| over all j and T.
 * The second words of column j are one point set shifted by (mul * j mod n) * S, and mul is odd, so every shift occurs
 * once: one sorted point set covers all columns. All values are dyadic, so the arithmetic is exact.
 * col, T, prob name one worst case, so that the real class can be driven through it.
 */
function census(mul, inc, b, p) {
    const n = 2 ** b, S = 2 ** (32 - b), pts = new Uint32Array(S);
    for (let k = 0; k < S; k++) pts[k] = Math.imul(k, mul) + inc;
    pts.sort();
    // g(y) = (points below y) - (expected points below y); a column's error is g(end) - g(start), start = a multiple of S
    let maxX = -Infinity, minX = Infinity, maxAt = 0, minAt = 0;
    for (let j = 0, q = 0; j < n; j++) {
        while (q < S && pts[q] < j * S) q++;
        const g = q - j * S * S / M;
        if (g > maxX) { maxX = g; maxAt = j; }
        if (g < minX) { minX = g; minAt = j; }
    }
    let hi = -Infinity, lo = Infinity, hiAt = 0, loAt = 0;
    for (let k = 0; k < S; k++) {
        const e = pts[k] * S / M;
        if (k + 1 - e > hi) { hi = k + 1 - e; hiAt = pts[k]; } // threshold just past the point
        if (k - e < lo) { lo = k - e; loAt = pts[k]; }         // threshold on the point
    }
    const over = hi - minX >= maxX - lo;
    const start = over ? minAt : maxAt, INV = inv32(mul);
    const column = (r) => Math.imul((n - r) % n, INV) & (n - 1); // the column whose shift puts its start at r * S
    const T = ((over ? hiAt : loAt) - start * S + M) % M;
    const out = { n, S, sup: (over ? hi - minX : maxX - lo) / S, col: column(start), T, prob: (over ? T + 0.5 : T) / M };
    if (p === undefined) return out;
    let worst = 0, worstAt = 0, zero = 0;
    for (let j = 0, l = 0, h = 0; j < n; j++) {
        const x = j * S, y = x + p * M;
        while (l < S && pts[l] < x) l++;
        while (h < 2 * S && (h < S ? pts[h] : pts[h - S] + M) < y) h++;
        const c = h - l, e = Math.abs(c / S - p) / p;
        if (e > worst) { worst = e; worstAt = j; }
        if (c === 0) zero++;
    }
    out.rel = worst; out.relCol = column(worstAt); out.never = zero / n;
    return out;
}

/** The same error for ONE column, straight from the definition: sort its second words, compare at every step. */
function columnError(mul, inc, b, j) {
    const S = 2 ** (32 - b), w = new Uint32Array(S);
    for (let k = 0; k < S; k++) w[k] = Math.imul(j * S + k, mul) + inc;
    w.sort();
    let worst = 0;
    for (let k = 0; k < S; k++) worst = Math.max(worst, (k + 1) / S - w[k] / M, w[k] / M - k / S);
    return worst;
}

// Computed once per b and shared by the N1 and N2 lanes. Building 2^22 items takes 130 MB, and sample() reads only the
// size and the drawn column, so that size is set on a small instance; acceptShare fills in the one column it draws.
let shared = null;
function alias(b) {
    if (shared === null || shared.b !== b) {
        shared = null;
        const t = new AliasTable(new Uint8Array(b > 20 ? 2 : 2 ** b).fill(1));
        if (b > 20) { t._n = 2 ** b; t._prob = {}; t._alias = {}; }
        shared = { b, c: census(G, 0, b, P), t };
    }
    return shared;
}

/** Give column col the accept probability prob, draw with each of its words, return the share that accepts. */
function acceptShare(t, col, prob) {
    const n = t.size, S = M / n, other = (col + 1) % n;
    t._prob[col] = prob;
    t._alias[col] = other;
    let acc = 0;
    for (let k = 0; k < S; k++) {
        const x = col * S + k;
        t._s = pre(x);
        const got = t.sample();
        assert.equal(t._s >>> 0, x, 'the state after the draw is not the target word');
        assert.equal(got, accept(x) / M < prob ? col : other, 'column ' + col + ', word ' + x + ': the class differs from the model');
        if (got === col) acc++;
    }
    return acc / S;
}

// ---------- the census itself ----------
test('census: agrees with a direct count, column by column', () => {
    for (const [mul, inc] of [[G, 0], [A, C]]) for (const b of [20, 22]) {
        const c = census(mul, inc, b);
        assert.equal(columnError(mul, inc, b, c.col), c.sup); // the named column reaches the maximum
        for (let i = 0; i < 256; i++) {
            const j = Math.imul(i, 0x01000193) >>> (32 - b);
            assert.ok(columnError(mul, inc, b, j) <= c.sup, 'column ' + j + ' is worse than the census maximum');
        }
    }
});

test('control: the weak multiplier 1664525 is far off, and the N1 checker rejects it', () => {
    const { sup } = census(A_WEAK, C, 20);
    assert.ok(sup > 0.1, 'sup ' + sup);
    checkPin('OLD_N1_full_b20', sup);
    assert.throws(() => checkPin('N1_b20', sup), { code: 'ERR_ASSERTION', message: /^N1_b20: value/ });
    checkPin('N1_b20', census(G, 0, 20).sup);
});

// ---------- N1, N2 ----------
for (const b of [16, 20, 22]) {
    test('N1 b=' + b + ': AliasTable worst accept error, n = 2^' + b, () => {
        const { c, t } = alias(b);
        checkPin('N1_b' + b, c.sup);
        assert.equal(Math.abs(acceptShare(t, c.col, c.prob) - c.T / M), c.sup, 'the real class does not reach the worst error');
    });
    if (b === 16) continue;
    test('N2 b=' + b + ': AliasTable worst relative error at accept probability 0.01, n = 2^' + b, () => {
        const { c, t } = alias(b);
        checkPin('N2_b' + b, c.rel);
        checkPin('N2_never_b' + b, c.never);
        assert.equal(Math.abs(acceptShare(t, c.relCol, P) - P) / P, c.rel, 'the real class does not reach the worst error');
    });
}

// ---------- N3 ----------
const threeMembers = () => new RandomSet(3).add(0).add(1).add(2);
/** Read a and c out of the class (state 0 -> c, state 1 -> a + c); the period is 2^32 iff c is odd and a % 4 is 1. */
function checkPeriod(id, make, draw) {
    const o = make();
    const step = (s) => { o._s = s; draw(o); return o._s >>> 0; };
    const c = step(0), a = (step(1) - c) >>> 0;
    for (const s of [2, 3, 0x7fffffff, -0x80000000, -1]) assert.equal(step(s), (Math.imul(s, a) + c) >>> 0, 'one draw is not one linear step');
    assert.equal(c % 2, 1, 'c = ' + c + ' is even');
    assert.equal(a % 4, 1, 'a = ' + a + ', a % 4 is not 1');
    assert.deepEqual([a, c], [A, C], 'the constants the docs print');
    checkPin(id, M, '2^' + Math.log2(M));
}
test('N3 AliasTable: period 2^32 draws', () => {
    checkPeriod('N3_AliasTable', () => new AliasTable([1, 1, 1]), (t) => t.sample());
});
test('N3 RandomSet: period 2^32 draws, sample and removeRandom', () => {
    checkPeriod('N3_RandomSet', threeMembers, (s) => s.sample());
    checkPeriod('N3_RandomSet', threeMembers, (s) => s.add(s.removeRandom()));
});

// ---------- N4 ----------
test('N4: the lowest column bit of AliasTable has period 2^(33 - b): 8192 draws at n = 2^20', () => {
    const t = new AliasTable(new Uint8Array(2 ** 20).fill(1)); // equal weights: every draw returns its column
    const bits = Uint8Array.from({ length: 4 * 8192 }, () => t.sample() & 1);
    const mismatches = (d) => { let m = 0; for (let i = 0; i + d < bits.length; i++) if (bits[i] !== bits[i + d]) m++; return m; };
    assert.equal(mismatches(8192), 0, 'does not repeat after 8192 draws');
    assert.ok(mismatches(4096) > 0, 'already repeats after 4096 draws'); // the period divides 8192, so it is 8192
    checkPin('N4_b20', 2 ** (33 - 20), String(2 ** (33 - 20)));
    checkPin('N4_b26', 2 ** (33 - 26), String(2 ** (33 - 26))); // formula only: a 2^26 table is not built here
});

// ---------- N5 ----------
const BM = 1n << 32n;
/** First word of column j of n, exactly: the least x with floor(x * n / 2^32) = j. */
const firstWord = (j, n) => Number((BigInt(j) * BM + BigInt(n) - 1n) / BigInt(n));

test('N5 closed form: every column gets floor(2^32 / n) words or one more', () => {
    for (const n of [3, 100, 1000, 65536, 1e6]) {
        const q = Math.floor(M / n);
        let extra = 0;
        for (let j = 0, x = 0; j < n; j++) {
            const y = firstWord(j + 1, n);
            assert.ok(y - x === q || y - x === q + 1, 'n ' + n + ', column ' + j + ': ' + (y - x) + ' words');
            if (y - x > q) extra++;
            x = y;
        }
        assert.equal(extra, M % n);
    }
    for (const [id, n] of [['100', 100], ['1e6', 1e6], ['2p20', 2 ** 20], ['2p20p1', 2 ** 20 + 1], ['2p26m1', 2 ** 26 - 1],
        ['3x2p30', 3 * 2 ** 30], ['2p32m1', 2 ** 32 - 1]]) { // the last two are RandomSet sizes: formula only, not built here
        const q = BM / BigInt(n), r = Number(BM % BigInt(n));
        checkPin('N5_' + id, r === 0 ? 0 : 1 / Number(q));      // the larger column against the smaller
        const fair = r === 0 ? 0 : Math.max(r, n - r) / M;      // either one against the fair share 2^32 / n
        checkPin('N5_fair_' + id, fair);
        assert.ok(fair < n / M);
    }
});

/** The first and the last word of columns spread over [0, n) must pick that column. */
function checkEdges(n, pick) {
    const step = Math.max(1, Math.floor(n / 997));
    for (let j = 0; j < n; j += step) {
        const lo = firstWord(j, n), hi = firstWord(j + 1, n) - 1;
        assert.equal(pick(lo), j, 'n ' + n + ': first word ' + lo + ' of column ' + j);
        assert.equal(pick(hi), j, 'n ' + n + ': last word ' + hi + ' of column ' + j);
    }
    assert.equal(pick(M - 1), n - 1, 'n ' + n + ': the last word of all');
}
const SIZES = [3, 100, 1000, 65536, 100003];

test('N5 AliasTable: the first and last word of a column pick that column', () => {
    for (const n of SIZES) {
        const t = new AliasTable(new Uint8Array(n).fill(1));
        checkEdges(n, (x) => { t._s = pre(x); return t.sample(); });
    }
});
test('N5 RandomSet: the first and last word of an index pick that index, sample and removeRandom', () => {
    for (const n of SIZES) {
        const s = new RandomSet(n);
        for (let i = 0; i < n; i++) s.add(i);
        checkEdges(n, (x) => { s._s = pre(x); return s.sample(); }); // member i sits at index i
        checkEdges(n, (x) => { // the index removeRandom picked = where its key sat before the call
            const want = Number(BigInt(x) * BigInt(n) / BM), key = s._dense[want];
            s._s = pre(x);
            const got = s.removeRandom();
            s.add(got);
            return got === key ? want : -1;
        });
    }
});

// ---------- N6 ----------
for (const b of [20, 22]) {
    test('N6 b=' + b + ': RandomSet next draw after a given member, 2^' + b + ' members', () => {
        const c = census(A, C, b), s = new RandomSet(c.n);
        checkPin('N6_b' + b, c.sup);
        for (let i = 0; i < c.n; i++) s.add(i);
        let below = 0;
        for (let k = 0; k < c.S; k++) { // every word that draws the worst member
            const x = c.col * c.S + k;
            s._s = pre(x);
            assert.equal(s.sample(), c.col, 'word ' + x + ' does not draw the member');
            const follower = s.sample(), word = s._s >>> 0;
            assert.equal(word, next(x), 'word after ' + x);
            assert.equal(follower, Math.floor(word / c.S), 'member after word ' + x);
            if (word / M < c.prob) below++;
        }
        assert.equal(Math.abs(below / c.S - c.T / M), c.sup, 'the real class does not reach the worst error');
    });
}
