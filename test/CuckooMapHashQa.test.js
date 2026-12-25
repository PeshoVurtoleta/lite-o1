/**
 * @zakkster/lite-o1 -- CuckooMap: edge keys moved by _evict, values through a re-seed (node:test).
 *
 * The hash is written out three times (_h1, _h2, _evict) and the three must agree: a key that
 * _evict moved with a different hash is lost. This file covers, for seeds 0, 1, 2^30, 2^31-1,
 * 2^31 and 2^32-1:
 *   - every edge key (0, -0, +/-1, +/-2^30, +/-(2^31-1), +/-2^31, +/-(2^31+1), +/-(2^32-1),
 *     +/-2^32, +/-(2^32+1), +/-2^52, +/-(2^53-1)) moved by _evict from table 0 to table 1
 *     (its seed2 side) and from table 1 to table 0 (its seed side), each move built on purpose
 *     and then checked: found, updated, deleted, its value unchanged (-0, +/-Infinity, fractions);
 *   - nine keys of one bucket pair (0 / -0 and large negative keys) that force an in-place
 *     re-seed, with the same special values.
 *
 * Oracle: native Map for the contents, and a BigInt model of the hash, written from the
 * MurmurHash3 finalizer, for the bucket every live slot must sit in. Neither imports from O1.js.
 * Deterministic: no random source, no timing.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CuckooMap } from '../O1.js';

const M32 = 0xffffffffn;
const fmix = (h) => {
    h ^= h >> 16n; h = (h * 0x85ebca6bn) & M32;
    h ^= h >> 13n; h = (h * 0xc2b2ae35n) & M32;
    return h ^ (h >> 16n);
};
const CAP = 115;
const B = 16; // buckets per table at CAP
const bucket = (key, seed) => {
    const neg = key < 0 ? 1n : 0n;
    const a = BigInt(Math.abs(key));
    const h = fmix(seed ^ (a & M32)) ^ (((a >> 32n) * 0x9e3779b1n) & M32) ^ neg;
    return Number(fmix(h) % BigInt(B));
};
/** Table-0 and table-1 bucket of key under the uint32 seed. */
const cell = (key, seed) => {
    const s = BigInt(seed);
    return [bucket(key, s), bucket(key, fmix(s ^ 0x85ebca6bn))];
};

const SEEDS = [0, 1, 2 ** 30, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1];
const EDGES = [0, -0];
for (const x of [1, 2 ** 30, 2 ** 31 - 1, 2 ** 31, 2 ** 31 + 1, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1, 2 ** 52, 2 ** 53 - 1]) EDGES.push(x, -x);
const VALUES = [-0, Infinity, -Infinity, 0.1, -1.5e300, 5e-324, 0, 9007199254740993];
const name = (k) => (Object.is(k, -0) ? '-0' : String(k));

// Filler keys: large negative (low word past 2^31, high word, near -(2^53-1)) and high-word-only.
const POOL = [];
{
    const edge = new Set(EDGES);
    for (let i = 0; i < 2000; i++) {
        for (const k of [-(2 ** 31 + 7 * i), -((i + 3) * 4294967296 + 5), -(2 ** 53 - 2001 - i), (i + 3) * 4294967296 + 5]) {
            if (!edge.has(k)) POOL.push(k);
        }
    }
}
const pools = new Map(); // seed -> [{ k, b1, b2 }]
function poolOf(seed) {
    let p = pools.get(seed);
    if (p === undefined) {
        p = POOL.map((k) => { const [b1, b2] = cell(k, seed); return { k, b1, b2 }; });
        pools.set(seed, p);
    }
    return p;
}

/** A map plus its Map oracle; pick(n, match) takes n unused filler keys of this seed. */
function rig(seed) {
    const map = new CuckooMap(CAP, seed);
    assert.equal(map._B, B, 'the model assumes 16 buckets per table');
    const oracle = new Map();
    const used = new Set();
    let fill = 0;
    return {
        map,
        oracle,
        pick(n, match) {
            const out = [];
            for (const e of poolOf(seed)) {
                if (out.length === n) break;
                if (!used.has(e.k) && match(e)) { used.add(e.k); out.push(e.k); }
            }
            assert.equal(out.length, n, 'filler pool too small for seed ' + seed);
            return out;
        },
        set(k, v = (++fill) + 0.5) {
            map.set(k, v);
            oracle.set(k === 0 ? 0 : k, v);
        },
        del(k) {
            assert.equal(map.delete(k), true, 'delete ' + name(k));
            oracle.delete(k === 0 ? 0 : k);
        },
    };
}

/** Every live slot sits in the bucket the model gives its key; contents equal the oracle. */
function check(r, tag) {
    const { map, oracle } = r;
    let live = 0;
    for (let i = 0; i < map._stamp.length; i++) {
        if (map._stamp[i] !== map._epoch) continue;
        live++;
        const k = map._keys[i];
        const table = i < B * 4 ? 0 : 1;
        assert.equal((i >> 2) % B, cell(k, map.seed)[table], tag + ': key ' + name(k) + ' sits in a wrong bucket of table ' + table);
    }
    assert.equal(live, oracle.size, tag + ': live slots');
    assert.equal(map.size, oracle.size, tag + ': size');
    for (const [k, v] of oracle) {
        assert.equal(map.has(k), true, tag + ': has ' + name(k));
        assert.ok(Object.is(map.get(k), v), tag + ': get ' + name(k) + ' -> ' + name(map.get(k)) + ', want ' + name(v));
    }
}

/** Slot of the live entry k (-0 and 0 are one key), or -1. */
function slotOf(map, k) {
    for (let i = 0; i < map._stamp.length; i++) if (map._stamp[i] === map._epoch && map._keys[i] === k) return i;
    return -1;
}

function findUpdateDelete(r, k, v, tag) {
    const { map } = r;
    const alias = k === 0 ? (Object.is(k, -0) ? 0 : -0) : k;
    assert.ok(Object.is(map.get(alias), v), tag + ': value of the moved key');
    const at = slotOf(map, k);
    r.set(alias, -v - 0.25);
    assert.equal(slotOf(map, k), at, tag + ': update stays in place');
    check(r, tag + ' after update');
    r.del(alias);
    assert.equal(map.has(k), false, tag + ': gone');
    assert.equal(map.get(k), undefined, tag + ': get after delete');
    assert.equal(map.delete(k), false, tag + ': second delete');
    check(r, tag + ' after delete');
}

test('every edge key moved table 0 -> table 1 by _evict is found, updated and deleted', () => {
    let n = 0;
    for (const seed of SEEDS) {
        for (const K of EDGES) {
            const r = rig(seed), v = VALUES[n++ % VALUES.length], tag = 'seed ' + seed + ' key ' + name(K) + ' 0->1';
            const [e, d] = cell(K, seed), c = (d + 1) % B;
            r.set(K, v);                                              // table 0, bucket e, slot 0
            for (const k of r.pick(3, (x) => x.b1 === e)) r.set(k);   // table 0, bucket e is full
            const pair = r.pick(5, (x) => x.b1 === e && x.b2 === c);
            for (let i = 0; i < 4; i++) r.set(pair[i]);               // table 1, bucket c is full
            assert.ok(slotOf(r.map, K) < B * 4, tag + ': setup, key starts in table 0');
            r.set(pair[4]);                                           // kicks slot 0 = K
            assert.equal(r.map.seed, seed >>> 0, tag + ': no re-seed');
            assert.ok(slotOf(r.map, K) >= B * 4, tag + ': key was moved to table 1');
            check(r, tag);
            findUpdateDelete(r, K, v, tag);
        }
    }
    assert.equal(n, SEEDS.length * EDGES.length);
});

test('every edge key moved table 1 -> table 0 by _evict is found, updated and deleted', () => {
    let n = 0;
    for (const seed of SEEDS) {
        for (const K of EDGES) {
            const r = rig(seed), v = VALUES[n++ % VALUES.length], tag = 'seed ' + seed + ' key ' + name(K) + ' 1->0';
            const [e, d] = cell(K, seed), b = (e + 1) % B;
            const home = r.pick(4, (x) => x.b1 === e && x.b2 !== d);
            for (const k of home) r.set(k);                           // table 0, bucket e is full
            const pair = r.pick(3, (x) => x.b1 === e && x.b2 === d);
            r.set(pair[0]);                                           // table 1, bucket d, slot 0
            r.set(K, v);                                              // slot 1
            r.set(pair[1]);
            r.set(pair[2]);
            r.del(home[0]);                                           // one free slot for K to return to
            const other = r.pick(2, (x) => x.b1 === b && x.b2 === d);
            r.set(other[0]);                                          // table 0, bucket b, slot 0
            for (const k of r.pick(3, (x) => x.b1 === b)) r.set(k);
            assert.ok(slotOf(r.map, K) >= B * 4, tag + ': setup, key starts in table 1');
            r.set(other[1]);                                          // other[0] to table 1, kicks K out
            assert.equal(r.map.seed, seed >>> 0, tag + ': no re-seed');
            const at = slotOf(r.map, K);
            assert.ok(at >= 0 && at < B * 4, tag + ': key was moved to table 0');
            check(r, tag);
            findUpdateDelete(r, K, v, tag);
        }
    }
    assert.equal(n, SEEDS.length * EDGES.length);
});

test('a forced re-seed carries -0, +/-Infinity and fractions under 0 / -0 and large negative keys', () => {
    for (const seed of SEEDS) {
        for (const zero of [0, -0]) {
            for (let shift = 0; shift < VALUES.length; shift++) {
                const r = rig(seed), tag = 'seed ' + seed + ' zero ' + name(zero) + ' shift ' + shift;
                const [e, d] = cell(zero, seed);
                const same = r.pick(8, (x) => x.b1 === e && x.b2 === d && x.k < 0);
                const keys = [zero, ...same]; // nine keys, eight slots
                for (let i = 0; i < 8; i++) r.set(keys[i], VALUES[(i + shift) % VALUES.length]);
                assert.equal(r.map.seed, seed >>> 0, tag + ': eight keys fit');
                r.set(keys[8], VALUES[shift]);
                assert.notEqual(r.map.seed, seed >>> 0, tag + ': the ninth key forced a re-seed');
                check(r, tag);
                for (const k of keys) r.del(k);
                assert.equal(r.map.size, 0, tag + ': emptied');
            }
        }
    }
});
