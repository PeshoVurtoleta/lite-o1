/**
 * @zakkster/lite-o1 -- UnionFind depth bound (node:test).
 *
 * Contract (ADR 0007): union by size keeps every tree's depth <= floor(log2 n), so a
 * find walks at most floor(log2 n) hops (<= 31 at the 2^32 - 1 element ceiling).
 *
 *   1. EXTREMAL: unioning equal-size trees by their roots (a binomial build) reaches
 *      depth EXACTLY k at n = 2^k, k = 1..20 -- the bound is tight, not slack.
 *   2. FUZZ: seeded random unions, with and without interleaved finds, at n on and off
 *      powers of two: the maximum depth sampled during the run stays <= floor(log2 n).
 *   3. PREFIX: a binomial build over the 2^p prefix plus singletons joined on stays at
 *      exactly floor(log2 n) (a singleton hangs one level under the root).
 *   4. MUST-FAIL FOIL: the same chain build without union by size blows the bound
 *      (n = 1024 -> depth 1023), so the bound check has teeth.
 *   5. The 31-hop ceiling is arithmetic: floor(log2(2^32 - 1)) === 31.
 *
 * TEST-ONLY: depth is read by peeking the private `_parent` array. No clock, no
 * Math.random; every random stream is a seeded 32-bit xorshift.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { UnionFind } from '../O1.js';

const flog2 = (n) => 31 - Math.clz32(n);
const depth = (par, x) => { let d = 0; while (par[x] !== x) { x = par[x]; d++; } return d; };
const maxDepth = (par, n) => { let m = 0; for (let i = 0; i < n; i++) { const d = depth(par, i); if (d > m) m = d; } return m; };
// seeded 32-bit xorshift; every stream is independent (its own seed)
function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
// binomial build over the first p = 2^j elements: equal-size trees joined by ROOT
const binomial = (uf, p) => { for (let w = 1; w < p; w <<= 1) for (let a = 0; a < p; a += 2 * w) uf.union(a, a + w); };

test('binomial build reaches depth EXACTLY k at n = 2^k, k = 1..20, count === 1', () => {
    for (let k = 1; k <= 20; k++) {
        const n = 1 << k;
        const uf = new UnionFind(n);
        binomial(uf, n);
        assert.equal(maxDepth(uf._parent, n), k, 'k=' + k);
        assert.equal(uf.count, 1, 'count k=' + k);
    }
});

const NS = [2, 3, 1000, 1023, 1024, 1025, 12345, 65535, 65536, 65537];
for (const withFind of [false, true]) {
    test('random-union fuzz depth <= floor(log2 n), ' + (withFind ? 'with' : 'without') + ' interleaved finds', () => {
        let worst = 0, merges = 0;
        for (const n of NS) for (let seed = 1; seed <= 3; seed++) {
            const keys = rng(seed * 7919 + n);          // union operand stream
            const ops = rng(seed * 104729 + n + 1);     // find operand stream (independent)
            const uf = new UnionFind(n);
            const total = 3 * n;
            const every = n > 4096 ? 2048 : 256;
            let seen = 0;
            for (let i = 0; i < total; i++) {
                uf.union(keys() % n, keys() % n);
                if (withFind && (i & 3) === 0) uf.find(ops() % n);
                if (i % every === 0 || i === total - 1) { const md = maxDepth(uf._parent, n); if (md > seen) seen = md; }
            }
            assert.ok(seen <= flog2(n), 'n=' + n + ' seed=' + seed + ' depth ' + seen + ' > ' + flog2(n));
            if (seen > worst) worst = seen;
            merges += n - uf.count;
        }
        // coverage floor: the fuzz really built trees (3n random unions merge most of n) and got deep
        assert.ok(merges > 0.5 * 3 * NS.reduce((a, b) => a + b, 0), 'too few merges ' + merges);
        assert.ok(worst >= 3, 'fuzz never built a tree of depth >= 3: ' + worst);
    });
}

test('binomial prefix + joined singletons: depth === floor(log2 n) at n = 1025, 3000, 65537', () => {
    for (const n of [1025, 3000, 65537]) {
        const uf = new UnionFind(n);
        const p = 1 << flog2(n);
        binomial(uf, p);
        for (let i = p; i < n; i++) uf.union(i, 0);
        assert.equal(maxDepth(uf._parent, n), flog2(n), 'n=' + n);
        assert.equal(uf.count, 1);
    }
});

// foil: same build, union by size REMOVED (b's root always goes under a's root)
class NoSizeUF {
    constructor(n) { this._parent = new Uint32Array(n); for (let i = 0; i < n; i++) this._parent[i] = i; }
    find(x) { const p = this._parent; while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }
    union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra === rb) return false; this._parent[rb] = ra; return true; }
}
test('must-fail foil: chain build WITHOUT union by size exceeds the bound (n = 1024 -> 1023)', () => {
    const n = 1024;
    const foil = new NoSizeUF(n);
    for (let i = 1; i < n; i++) foil.union(i, i - 1);   // the old root goes under each new singleton: a chain
    assert.equal(maxDepth(foil._parent, n), n - 1);
    assert.ok(maxDepth(foil._parent, n) > flog2(n));
});
test('the same chain build on the real UnionFind stays within floor(log2 n)', () => {
    const n = 1024;
    const uf = new UnionFind(n);
    for (let i = 1; i < n; i++) uf.union(i, i - 1);
    assert.ok(maxDepth(uf._parent, n) <= flog2(n));
});

test('ceiling: floor(log2(2^32 - 1)) === 31 hops (arithmetic)', () => {
    assert.equal(flog2(0xffffffff), 31);
    assert.equal(Math.floor(Math.log2(2 ** 32 - 1)), 31);
});
