/**
 * @zakkster/lite-o1 -- CuckooMap stamped-clear parity vs the pre-B1 class (node:test).
 *
 * B1 replaced CuckooMap's occupancy byte array (_occ, 1 = live) with a stamp column
 * plus an epoch (_stamp / _epoch; live iff _stamp[i] === _epoch), so clear() is an epoch bump.
 * Since B1-U16 the column is a Uint16Array and the epoch stays in [1, 65535].
 * Nothing observable may change. This suite pins that:
 *   1. RefCuckooMap = the FROZEN pre-B1 class (44c6e36 / O1.js sha256/8 464b2d47), copied
 *      VERBATIM (class + _cuFmix32 / _cuHash / CUCKOO_* constants; only `export` dropped and the
 *      class renamed). 48 seeded traces x 4000 steps = 192,000 ops, capacities {1, 8, 14, 30,
 *      64, 300, 1000}, explicit and default seeds, keys incl. 0, -0, negatives, +/-(2^53-1) and
 *      invalid keys / values. Every step: result (Object.is semantics), thrown error class +
 *      message, size, seed, load. Every 64 steps and after each clear / throw / seed change:
 *      ordered iteration and forEach, _keys / _vals bytes, liveness vector (live build:
 *      `_stamp[i] === _epoch`; reference / frozen build: `_occ[i] === 1`). Walks mutate
 *      (set / delete / clear) inside the forEach callback and between iterator next() calls.
 *   2. The sha256 of everything observed and the exact counts equal the PINS cut on FROZEN.
 *   3. After-build only: each trace seams `_epoch = 0xffff - 2` (only UPWARD, only while
 *      size === 0) at its first empty post-clear state, so >= 48 epoch wraps are crossed.
 *   4. Must-fail teeth: RM1 (clear keeps occupancy), RM2 (walk snapshots first), RM3 (_place
 *      probes table 1 first) each diverge from the live build >= 1 time.
 *
 * LITE_O1_CUSTAMP_SRC=<path>  test another O1 build (resolved against cwd; a missing file FAILS;
 *                             its sha256/8 is printed). A build with no _stamp is read through
 *                             _occ on both sides and the seam part is skipped (and says so).
 * LITE_O1_CUSTAMP_PRINT=1     print the PINS (digest + exact counts) as JSON.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SRC_ENV = process.env.LITE_O1_CUSTAMP_SRC;
const PRINT = process.env.LITE_O1_CUSTAMP_PRINT === '1';
const SRC = SRC_ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), SRC_ENV);
if (!existsSync(SRC)) throw new Error('[CuckooMapStampParity] LITE_O1_CUSTAMP_SRC file not found: ' + SRC); // fail closed
if (SRC_ENV !== undefined) { // the ambient-variable hazard must be visible
    console.log('[CuckooMapStampParity] LITE_O1_CUSTAMP_SRC is SET -> testing ' + SRC + ' sha256/8 ' +
        createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 8));
}
const { CuckooMap } = await import(pathToFileURL(SRC).href);
if (typeof CuckooMap !== 'function') throw new Error('[CuckooMapStampParity] no CuckooMap export in ' + SRC);

const PROBE = new CuckooMap(8);
const HAS_STAMP = PROBE._stamp !== undefined;
if (HAS_STAMP) {
    if (!(PROBE._stamp instanceof Uint16Array) || PROBE._stamp.BYTES_PER_ELEMENT !== 2 || PROBE._epoch !== 1) {
        throw new Error('[CuckooMapStampParity] _stamp must be a Uint16Array and a fresh _epoch must be 1');
    }
} else if (!(PROBE._occ instanceof Uint8Array)) {
    throw new Error('[CuckooMapStampParity] build has neither _stamp nor _occ');
}
if (!HAS_STAMP) console.log('[CuckooMapStampParity] build has no _stamp: liveness read via _occ; the epoch-seam / wrap part is SKIPPED');

const EPOCH_MAX = 0xffff; // 2^16 - 1, from the spec (U1)
const TRACES = 48;
const STEPS = 4000;
const CAPS = [1, 8, 14, 30, 64, 300, 1000];
const SEEDS = [0, 1, 7, 0xdeadbeef, 0xffffffff, 0x80000000, 12345];
const SPECIAL_KEYS = [0, -0, 1, -1, 2 ** 53 - 1, -(2 ** 53 - 1), 2 ** 31, -(2 ** 31), 2 ** 32, 4294967295, 2 ** 52, -(2 ** 32)];
const BAD_KEYS = [NaN, 1.5, -2.5, 2 ** 53, -(2 ** 53), Infinity, '1', null, undefined, {}, 1n, Symbol('k'), [], true];
const BAD_VALS = [NaN, 'x', undefined, 1n, {}, null, Symbol('v')];
const SPECIAL_VALS = [0, -0, Infinity, -Infinity, 1e300, 5e-324, -1];
const BAD_CTOR = [[0], [-1], [1.5], [NaN], ['8'], [2 ** 30 + 1], [2 ** 53], [8, -1], [8, 2 ** 32], [8, 1.5], [8, '7'], [8, NaN], [8, null], [8, 0], [8, 0xffffffff]];

// ---- CuckooMap internals (module-level, cold-shared, no mutable module state) ----

/** Largest requested CuckooMap capacity: keeps total slots (8*B) under 2^31. */
const CUCKOO_MAX_CAP = 0x40000000; // 2^30
/** 53-bit safe-integer key ceiling: |k| <= 2^53 (Number.isSafeInteger range). */
const CUCKOO_KEY_MAX = 9007199254740991; // 2^53 - 1
/** Max fresh seeds a single set() will try before it fails closed. */
const CUCKOO_RESEED_TRIES = 32;

/**
 * MurmurHash3 32-bit finalizer (fmix32). Pure, branch-free, zero-alloc. Every internal
 * step stays in int32 (Math.imul + XOR + the unsigned shift), and the RESULT is returned
 * as a SIGNED int32 (`| 0`) so it is always a tagged SMI -- never a boxed HeapNumber at
 * the call boundary (a uint32 >= 2^31 would box, and that box scales with n on the hot
 * path). The low bits are bit-identical to `>>> 0`, and every consumer masks / XORs, so
 * signedness is irrelevant to the bucket. Cold constants are plain hex (ASCII-safe).
 * @param {number} h  an int32
 * @returns {number}  a well-mixed SIGNED int32 (SMI)
 */
function _cuFmix32(h) {
    h = h ^ (h >>> 16);
    h = Math.imul(h, 0x85ebca6b);
    h = h ^ (h >>> 13);
    h = Math.imul(h, 0xc2b2ae35);
    h = h ^ (h >>> 16);
    return h | 0;
}

/**
 * Hash a 53-bit signed integer key with an int32 seed to a SIGNED int32 (SMI) bucket hash.
 * The key is split into its low 32 bits (ToUint32 = a mod 2^32) and its high bits (0..2^21),
 * folded with the sign, and finalized -- all in int32 math, so a hot lookup allocates
 * nothing and produces no heap double. Every value crossing a call boundary is forced to an
 * SMI (`| 0`). Two decorrelated sub-hashes come from the two per-instance seeds (proven
 * non-colliding-in-practice by the differential fuzz).
 * @param {number} key   a safe integer, |key| <= 2^53
 * @param {number} seed  an int32 seed
 * @returns {number}     a SIGNED int32 (SMI); mask with (B-1) for the bucket index
 */
function _cuHash(key, seed) {
    let neg = 0;
    let a = key;
    if (a < 0) { a = -a; neg = 1; }
    const lo = a >>> 0;                 // low 32 bits (ToUint32 -> a mod 2^32)
    const hi = (a - lo) / 4294967296;   // high 21 bits, exact (a - lo divisible by 2^32)
    let h = _cuFmix32((seed ^ lo) | 0);                       // SMI arg + SMI return
    h = (h ^ Math.imul(hi | 0, 0x9e3779b1)) ^ neg;            // int32 (fold high word + sign)
    return _cuFmix32(h | 0);                                  // SMI arg + SMI return
}

/**
 * CuckooMap -- a zero-GC, bounded-probe exact map from GENERAL INTEGER keys to numbers.
 *
 * The suite's first GENERAL-KEY exact dictionary: keys are ANY safe integer (|k| <= 2^53,
 * Number.isSafeInteger range), NOT a dense [0, universe) like SparseSet -- that is the
 * whole point. It buys O(capacity) space over a sparse / large integer key domain, versus
 * SparseSet's O(universe) space over a dense one. Values are any finite number plus
 * +/-Infinity (typeof 'number', not NaN), stored in a Float64 column. Keys and values are
 * numbers ONLY -- the zero-GC law forbids storing object / string references.
 *
 * Algorithm: BUCKETIZED cuckoo hashing, 2 tables x 4 slots. A lookup probes AT MOST 8
 * slots ALWAYS (2 candidate buckets x 4 slots) -> HARD bounded-probe WORST-CASE O(1) for
 * get / has / delete. Insert is AMORTIZED O(1): a set that fills a home bucket kicks a
 * resident to its alternate bucket (the eviction chain, bounded by MaxLoop), and on a
 * MaxLoop dead end performs ONE in-place RE-SEED OPERATION (up to CUCKOO_RESEED_TRIES = 32
 * candidate seed tries, each a fresh per-instance seed + re-insert of every live entry into
 * the SAME-SIZE tables) -- an O(capacity) rehash. That re-seed is the member's MAX-SINGLE-OP
 * line, the thematic sibling of HierarchicalTimerWheel's cascade spike: it WEARS its worst
 * single op rather than hiding it behind the flat average.
 *
 * Capacity: FIXED, fail closed. The constructor rounds the bucket count up (power of two)
 * so the requested capacity fits UNDER a 0.90 load ceiling; the `capacity` getter reports
 * the usable capacity. A set() that would exceed the ceiling, or whose eviction chain
 * cannot place the key even after the re-seed, THROWS [lite-o1] -- fail closed. The
 * load-ceiling reject is a BYTE-IDENTICAL no-op (the check precedes every write).
 *
 * Sentinel discipline: 0 is a LEGAL key and any finite number a legal value. Emptiness is
 * signalled ONLY by the occupancy byte array (`_occ`), NEVER by a key / value being 0
 * ("null is not zero"). Every slot read checks _occ first. Deletion clears the occupancy
 * byte -- cuckoo needs no tombstones (a lookup only ever visits the two home buckets).
 *
 * Fail closed on every unverified state: set() typeof-guards BOTH the key and the value
 * FIRST (a Symbol / BigInt / object never reaches arithmetic or coercion), and a rejected
 * mutation is a byte-identical no-op. get / has / delete NEVER throw (a bad / absent key
 * reads as undefined / false).
 *
 * The only allocators are the constructor, the per-protocol [Symbol.iterator], and the
 * rare O(capacity) re-seed (its snapshot arrays) -- set / get / has / delete allocate
 * ZERO bytes on their hot bodies.
 */
class RefCuckooMap {
    /**
     * @param {number} capacity   requested max live entries; an integer in [1, 2^30]. The
     *                            usable `capacity` getter reports the value after rounding
     *                            the table up to fit under the 0.90 load ceiling.
     * @param {number} [seed]     OPTIONAL uint32 seed (for reproducible placement / tests);
     *                            defaults to a deterministic function of the table size.
     */
    constructor(capacity, seed) {
        // typeof guard BEFORE any coercion: Number.isInteger never coerces (false on a
        // Symbol / BigInt), and String(x) in the cold message is Symbol / BigInt-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > CUCKOO_MAX_CAP) {
            throw new RangeError(
                '[lite-o1] CuckooMap capacity must be an integer in [1, 2^30], got ' + String(capacity));
        }
        // Smallest power-of-two bucket count B so floor(8*B * 0.9) >= capacity.
        const minB = Math.ceil((capacity * 10) / 72); // capacity / 7.2, exact-enough integer
        let B = 1;
        while (B < minB) B *= 2;
        const total = B * 8;                       // 2 tables x B buckets x 4 slots
        this._B = B;                               // buckets per table (power of two)
        this._mask = B - 1;                        // bucket index mask (B is a power of two)
        this._fourB = B * 4;                       // slot base of table 1 (table 0 is [0, 4B))
        this._cap = Math.floor((total * 9) / 10);  // usable capacity = floor(0.9 * total)
        this._occ = new Uint8Array(total);         // occupancy: 1 iff the slot holds a live entry
        this._keys = new Float64Array(total);      // key column (safe integers, exact in f64)
        this._vals = new Float64Array(total);      // value column (any clean number)
        // MaxLoop ~ 8 * log2(cap): the eviction-chain bound before an in-place re-seed.
        this._maxLoop = 8 * Math.max(1, Math.ceil(Math.log2(this._cap + 1)));
        this._size = 0;
        // Per-instance seeds, kept as SIGNED int32 (SMI) fields so a hot _h1 / _h2 reads a
        // tagged SMI, never a boxed HeapNumber. Default is deterministic (reproducible);
        // an optional uint32 override is accepted (coerced to its int32 bit pattern).
        let s;
        if (seed === undefined) {
            s = _cuFmix32(total | 0);
        } else {
            if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
                throw new RangeError(
                    '[lite-o1] CuckooMap seed must be a uint32 integer in [0, 2^32-1], got ' + String(seed));
            }
            s = seed | 0; // same 32 bits, signed
        }
        this._seed = s | 0;
        this._seed2 = _cuFmix32((s ^ 0x85ebca6b) | 0);
        // Scratch for the floating entry of a stalled eviction chain (see _evict / _reseed).
        this._pk = 0;
        this._pv = 0;
    }

    /** Number of live entries. O(1). */
    get size() { return this._size; }

    /** Usable capacity (max live entries under the 0.90 load ceiling). O(1). */
    get capacity() { return this._cap; }

    /** Current per-instance hash seed as a uint32 (changes on an in-place re-seed). O(1). */
    get seed() { return this._seed >>> 0; }

    /** Current load factor: size / capacity, in [0, 1]. O(1). */
    get load() { return this._size / this._cap; }

    /** @private table-0 bucket index for key k. */
    _h1(k) { return _cuHash(k, this._seed) & this._mask; }

    /** @private table-1 bucket index for key k. */
    _h2(k) { return _cuHash(k, this._seed2) & this._mask; }

    /**
     * Insert / update k -> v. AMORTIZED O(1), zero-alloc on the common path. Returns this.
     * Guards typeof of BOTH k and v FIRST (a Symbol / BigInt / object never coerces); a bad
     * key or value throws [lite-o1] a byte-identical no-op. An UPDATE of a present key
     * overwrites the value (no eviction, size unchanged). A NEW key past the 0.90 load
     * ceiling throws [lite-o1] as a byte-identical no-op (the check precedes every write). A
     * full home-bucket pair triggers the bounded eviction chain, then -- if it stalls -- one
     * in-place re-seed (the O(capacity) max-single-op spike); if even that cannot place the
     * key, set throws [lite-o1] fail-closed.
     * @param {number} k  a safe integer, |k| <= 2^53
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {this}
     */
    set(k, v) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return this._badKey(k);
        if (typeof v !== 'number' || v !== v) return this._badVal(v); // v !== v -> NaN
        const occ = this._occ, keys = this._keys, vals = this._vals, fourB = this._fourB;
        const b1 = this._h1(k), b2 = this._h2(k);
        let empty = -1;
        // Scan table 0 bucket b1 (4 slots): update-in-place on a match, note first empty.
        let base = b1 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (occ[idx]) { if (keys[idx] === k) { vals[idx] = v; return this; } }
            else if (empty < 0) empty = idx;
        }
        // Scan table 1 bucket b2 (4 slots): same.
        base = fourB + b2 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (occ[idx]) { if (keys[idx] === k) { vals[idx] = v; return this; } }
            else if (empty < 0) empty = idx;
        }
        // Not present: this is a NEW key. Fail closed at the load ceiling (byte-identical).
        if (this._size >= this._cap) return this._full(k);
        if (empty >= 0) { occ[empty] = 1; keys[empty] = k; vals[empty] = v; this._size++; return this; }
        // Both home buckets full: kick a resident down its alternate bucket chain.
        if (this._evict(k, v, b1, b2)) return this;
        // Chain stalled at MaxLoop: one in-place re-seed of the floating entry + rebuild.
        return this._reseed(k, this._pk, this._pv);
    }

    /**
     * The value bound to k, or `undefined` if k is absent / not a safe integer. WORST-CASE
     * O(1): at most 8 slot reads (2 home buckets x 4). NEVER throws; typeof-guarded FIRST so
     * a Symbol / BigInt never reaches arithmetic.
     * @param {number} k
     * @returns {number|undefined}
     */
    get(k) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return undefined;
        const occ = this._occ, keys = this._keys, vals = this._vals, fourB = this._fourB;
        let base = this._h1(k) * 4;
        if (occ[base] && keys[base] === k) return vals[base];
        if (occ[base + 1] && keys[base + 1] === k) return vals[base + 1];
        if (occ[base + 2] && keys[base + 2] === k) return vals[base + 2];
        if (occ[base + 3] && keys[base + 3] === k) return vals[base + 3];
        base = fourB + this._h2(k) * 4;
        if (occ[base] && keys[base] === k) return vals[base];
        if (occ[base + 1] && keys[base + 1] === k) return vals[base + 1];
        if (occ[base + 2] && keys[base + 2] === k) return vals[base + 2];
        if (occ[base + 3] && keys[base + 3] === k) return vals[base + 3];
        return undefined;
    }

    /**
     * True iff k is present. WORST-CASE O(1), at most 8 slot reads. NEVER throws; a bad key
     * is absent. typeof-guarded FIRST.
     * @param {number} k
     * @returns {boolean}
     */
    has(k) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return false;
        const occ = this._occ, keys = this._keys, fourB = this._fourB;
        let base = this._h1(k) * 4;
        if (occ[base] && keys[base] === k) return true;
        if (occ[base + 1] && keys[base + 1] === k) return true;
        if (occ[base + 2] && keys[base + 2] === k) return true;
        if (occ[base + 3] && keys[base + 3] === k) return true;
        base = fourB + this._h2(k) * 4;
        if (occ[base] && keys[base] === k) return true;
        if (occ[base + 1] && keys[base + 1] === k) return true;
        if (occ[base + 2] && keys[base + 2] === k) return true;
        if (occ[base + 3] && keys[base + 3] === k) return true;
        return false;
    }

    /**
     * Remove k. WORST-CASE O(1): clears the occupancy byte in one of the 8 home slots and
     * decrements size. Returns true iff k was present. NEVER throws; a bad / absent key
     * returns false. No tombstone is needed (a lookup only ever visits the two home buckets).
     * @param {number} k
     * @returns {boolean}
     */
    delete(k) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return false;
        const occ = this._occ, keys = this._keys, fourB = this._fourB;
        let base = this._h1(k) * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (occ[idx] && keys[idx] === k) { occ[idx] = 0; this._size--; return true; }
        }
        base = fourB + this._h2(k) * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (occ[idx] && keys[idx] === k) { occ[idx] = 0; this._size--; return true; }
        }
        return false;
    }

    /**
     * Empty the map. O(capacity): zeroes the occupancy signal (a single Uint8Array.fill(0))
     * and resets size. The key / value columns are left untouched -- stale numbers are
     * unreachable (every read checks _occ first) and retain no references. Honest cost:
     * unlike RingLog / RingDeque (whose O(1) clear rides a bounded read window), a hashed
     * map's live slots are scattered, so emptiness must be signalled per slot -> O(capacity).
     */
    clear() { this._occ.fill(0); this._size = 0; }

    /**
     * Iterate live entries in DENSE SLOT order, alloc-free. O(capacity). A HOISTED callback
     * makes this a zero-allocation scan.
     * @param {(key:number, value:number, map:CuckooMap)=>void} fn
     */
    forEach(fn) {
        const occ = this._occ, keys = this._keys, vals = this._vals, total = occ.length;
        for (let i = 0; i < total; i++) if (occ[i]) fn(keys[i], vals[i], this);
    }

    /** Iterate [key, value] tuples in dense slot order. O(capacity). Allocates per protocol. */
    *[Symbol.iterator]() {
        const occ = this._occ, keys = this._keys, vals = this._vals, total = occ.length;
        for (let i = 0; i < total; i++) if (occ[i]) yield [keys[i], vals[i]];
    }

    // ---- private insert machinery -----------------------------------------

    /**
     * @private
     * The cuckoo eviction chain. Places (k, v) starting from table-0 bucket b1: at each step
     * it scans the current bucket for an empty slot (place + size++ + true), else kicks a
     * resident (rotating which slot, for spread), carries the displaced entry to ITS
     * alternate table / bucket, and repeats up to MaxLoop. On MaxLoop it stores the still-
     * homeless entry in _pk/_pv (a REAL pre-existing entry, distinct from the new key) and
     * returns false so the caller can re-seed. Zero-alloc: all state is number locals.
     * @returns {boolean} true iff placed within MaxLoop
     */
    _evict(k, v, b1, b2) {
        const occ = this._occ, keys = this._keys, vals = this._vals, fourB = this._fourB, maxLoop = this._maxLoop;
        // Caller guarantees BOTH home buckets (table-0 b1, table-1 b2) are full, so begin the
        // chain by kicking from table-0 b1; each displaced resident is carried to ITS OWN
        // alternate table / bucket. `b2` is unused here (documented in the signature for the
        // caller's intent) because the new key's table-1 bucket was already probed full.
        let ck = k, cv = v, ti = 0, bb = b1;
        for (let n = 0; n < maxLoop; n++) {
            const base = ti === 0 ? bb * 4 : fourB + bb * 4;
            for (let s = 0; s < 4; s++) {
                const idx = base + s;
                if (!occ[idx]) { occ[idx] = 1; keys[idx] = ck; vals[idx] = cv; this._size++; return true; }
            }
            // No empty slot: kick a resident (rotate slot by n) and carry it onward.
            const vidx = base + (n & 3);
            const tk = keys[vidx], tv = vals[vidx];
            keys[vidx] = ck; vals[vidx] = cv; // occ[vidx] stays 1
            ck = tk; cv = tv;
            ti ^= 1; // hop to the carried entry's alternate table
            bb = ti === 0 ? this._h1(ck) : this._h2(ck);
        }
        this._pk = ck; this._pv = cv; // still homeless: hand to the re-seed
        return false;
    }

    /**
     * @private
     * Full insert used ONLY by the re-seed rebuild: place (k, v) via empty-slot-then-evict.
     * Returns false (leaving a floating entry in _pk/_pv) if the chain stalls at MaxLoop, so
     * the re-seed can abandon this seed and try another. Never recurses into _reseed.
     * @returns {boolean}
     */
    _place(k, v) {
        const occ = this._occ, keys = this._keys, vals = this._vals, fourB = this._fourB;
        const b1 = this._h1(k), b2 = this._h2(k);
        let base = b1 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (!occ[idx]) { occ[idx] = 1; keys[idx] = k; vals[idx] = v; this._size++; return true; }
        }
        base = fourB + b2 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (!occ[idx]) { occ[idx] = 1; keys[idx] = k; vals[idx] = v; this._size++; return true; }
        }
        return this._evict(k, v, b1, b2);
    }

    /**
     * @private
     * The MAX-SINGLE-OP line: an in-place O(capacity) re-seed. The eviction chain for the new
     * key stalled at MaxLoop, leaving `floatK`/`floatV` homeless (a real pre-existing entry)
     * while the new key `newK` is stored somewhere in the chain. Gather every live entry plus
     * the floating one, then try fresh seeds (up to CUCKOO_RESEED_TRIES = 32 seed tries) until
     * all of them (the originals + the new key) re-place into the same-size tables. On success
     * size becomes oldSize + 1. If NO seed succeeds within CUCKOO_RESEED_TRIES, restore the
     * LOGICAL pre-set contents (the originals, excluding newK) under the original seed and throw
     * [lite-o1] fail-closed -- size intact, every prior key survives (see decisions/0017 for why
     * this rare path restores logical, not byte, state; the reachable load-ceiling reject IS
     * byte-identical). If even the RESTORE cannot re-place a live entry (an unverified state that
     * would silently drop a key + undercount size), it fails CLOSED with a LOUD [lite-o1]
     * invariant error rather than proceeding.
     * @returns {this}
     */
    _reseed(newK, floatK, floatV) {
        const occ = this._occ, keys = this._keys, vals = this._vals, total = occ.length;
        const oldSeed = this._seed, oldSeed2 = this._seed2;
        const cnt = this._size + 1;                 // live entries + the floating one
        const sk = new Float64Array(cnt);           // snapshot (sanctioned re-seed allocation)
        const sv = new Float64Array(cnt);
        let m = 0;
        for (let i = 0; i < total; i++) if (occ[i]) { sk[m] = keys[i]; sv[m] = vals[i]; m++; }
        sk[m] = floatK; sv[m] = floatV; m++;        // m === cnt
        for (let attempt = 1; attempt <= CUCKOO_RESEED_TRIES; attempt++) {
            this._seed = _cuFmix32((oldSeed + Math.imul(attempt, 0x9e3779b1)) | 0);
            this._seed2 = _cuFmix32((this._seed ^ 0x85ebca6b) | 0);
            occ.fill(0); this._size = 0;
            let ok = true;
            for (let j = 0; j < cnt; j++) if (!this._place(sk[j], sv[j])) { ok = false; break; }
            if (ok) return this;                    // every entry (incl. newK) placed
        }
        // Total failure (astronomically rare at the 0.90 ceiling): restore the logical
        // originals (every prior key, EXCLUDING the rejected newK) under the original seed.
        this._seed = oldSeed; this._seed2 = oldSeed2;
        occ.fill(0); this._size = 0;
        for (let j = 0; j < cnt; j++) {
            if (sk[j] !== newK && !this._place(sk[j], sv[j])) {
                // A live entry could not be re-placed during restore -- an unverified state
                // (silent key drop + size undercount). Fail CLOSED, loudly, rather than
                // proceed: this invariant cannot hold if the originals fit before.
                throw new Error(
                    '[lite-o1] CuckooMap invariant: reseed restore failed to re-place a live entry');
            }
        }
        return this._fail(newK);
    }

    // ---- cold path only: throw builders (string concat off the hot body) ----

    /** @private */
    _badKey(k) {
        throw new TypeError(
            '[lite-o1] CuckooMap key must be a safe integer in [-(2^53-1), 2^53-1], got ' + String(k));
    }

    /** @private */
    _badVal(v) {
        throw new TypeError(
            '[lite-o1] CuckooMap value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _full(k) {
        throw new RangeError(
            '[lite-o1] CuckooMap at capacity ' + this._cap + ' (0.90 load ceiling), cannot set key ' + String(k));
    }

    /** @private */
    _fail(k) {
        throw new RangeError(
            '[lite-o1] CuckooMap could not place key ' + String(k) + ' after an in-place re-seed (load too high)');
    }
}

// RM1: clear keeps occupancy (only size is reset).
class RefRM1 extends RefCuckooMap { clear() { this._size = 0; } }
// RM2: a walk snapshots the live entries first, then visits the snapshot.
class RefRM2 extends RefCuckooMap {
    forEach(fn) {
        const ks = [], vs = [];
        for (let i = 0; i < this._occ.length; i++) if (this._occ[i]) { ks.push(this._keys[i]); vs.push(this._vals[i]); }
        for (let j = 0; j < ks.length; j++) fn(ks[j], vs[j], this);
    }
    *[Symbol.iterator]() {
        const ks = [], vs = [];
        for (let i = 0; i < this._occ.length; i++) if (this._occ[i]) { ks.push(this._keys[i]); vs.push(this._vals[i]); }
        for (let j = 0; j < ks.length; j++) yield [ks[j], vs[j]];
    }
}
// RM3: _place probes table 1 first.
class RefRM3 extends RefCuckooMap {
    _place(k, v) {
        const occ = this._occ, keys = this._keys, vals = this._vals, fourB = this._fourB;
        const b1 = this._h1(k), b2 = this._h2(k);
        let base = fourB + b2 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (!occ[idx]) { occ[idx] = 1; keys[idx] = k; vals[idx] = v; this._size++; return true; }
        }
        base = b1 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (!occ[idx]) { occ[idx] = 1; keys[idx] = k; vals[idx] = v; this._size++; return true; }
        }
        return this._evict(k, v, b1, b2);
    }
}

// mulberry32 -- 32-bit-exact (Math.imul), one independent stream per purpose per trace.
function rng(seed) {
    let a = seed | 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function fmt(x) {
    if (typeof x === 'number') return Object.is(x, -0) ? '-0' : String(x);
    if (x === undefined) return 'u';
    if (typeof x === 'boolean') return x ? 't' : 'f';
    return String(x);
}
function bytes(f64) { return new Uint8Array(f64.buffer, f64.byteOffset, f64.byteLength); }

// Liveness vector: stamped build -> _stamp[i] === _epoch; reference / frozen -> _occ[i] === 1.
function liveVec(m, out) {
    const n = m._keys.length;
    if (m._stamp !== undefined) {
        const st = m._stamp, e = m._epoch;
        for (let i = 0; i < n; i++) out[i] = st[i] === e ? 1 : 0;
    } else {
        const oc = m._occ;
        for (let i = 0; i < n; i++) out[i] = oc[i] === 1 ? 1 : 0;
    }
}

function apply(m, op, k, v) {
    try {
        if (op === 0) return m.set(k, v) === m ? 'this' : 'other';
        if (op === 1) return fmt(m.get(k));
        if (op === 2) return fmt(m.has(k));
        return fmt(m.delete(k));
    } catch (e) {
        return 'T ' + e.constructor.name + ' ' + e.message;
    }
}

// clear() on the side under test (st !== null): counts epoch wraps; the reference side has no epoch.
function clearWrap(m, st) {
    if (st !== null && HAS_STAMP) {
        const e = m._epoch;
        m.clear();
        if (e === EPOCH_MAX && m._epoch === 1) st.wraps++;
        if (!(m._epoch >= 1 && m._epoch <= EPOCH_MAX)) st.epochBad++;
    } else m.clear();
}

function act(m, a, st, log) {
    if (a.t === 0) { clearWrap(m, st); if (st !== null) st.inWalkClears++; log.push('C'); }
    else if (a.t === 1) { log.push('S' + apply(m, 0, a.k, a.v)); if (st !== null) st.inWalkSets++; }
    else { log.push('D' + apply(m, 3, a.k)); if (st !== null) st.inWalkDels++; }
}

// A mutating walk: after visit `at` of the plan, run its actions (in the callback / between next()).
function walkMut(m, kind, plan, st) {
    const log = [];
    let n = 0, pi = 0;
    const visit = (k, v) => {
        log.push(fmt(k) + ',' + fmt(v));
        while (pi < plan.length && plan[pi].at === n) { act(m, plan[pi], st, log); pi++; }
        n++;
    };
    if (kind === 0) {
        m.forEach((k, v, mm) => { if (mm !== m) log.push('BADMAP'); visit(k, v); });
    } else {
        const it = m[Symbol.iterator]();
        for (;;) {
            const r = it.next();
            if (r.done) break;
            visit(r.value[0], r.value[1]);
        }
    }
    log.push('end' + n);
    if (st !== null) st.visits += n;
    return log;
}

function collectIter(m, out) { let n = 0; for (const e of m) { out[n++] = e[0]; out[n++] = e[1]; } return n; }
function collectEach(m, out) { let n = 0, bad = 0; m.forEach((k, v, mm) => { out[n++] = k; out[n++] = v; if (mm !== m) bad++; }); return bad === 0 ? n : -1; }

// Full-state comparison; returns '' on parity (and feeds the live state into hash H), else a message.
function fullCompare(L, R, W, H) {
    if (L.size !== R.size) return 'size ' + L.size + ' vs ' + R.size;
    if (L.seed !== R.seed) return 'seed ' + L.seed + ' vs ' + R.seed;
    if (L.capacity !== R.capacity) return 'capacity';
    if (!Object.is(L.load, R.load)) return 'load ' + L.load + ' vs ' + R.load;
    if (L._keys.length !== R._keys.length) return 'slot count';
    if (HAS_STAMP && L._stamp !== undefined && L._stamp.length !== L._keys.length) return '_stamp length';
    if (Buffer.compare(bytes(L._keys), bytes(R._keys)) !== 0) return '_keys bytes';
    if (Buffer.compare(bytes(L._vals), bytes(R._vals)) !== 0) return '_vals bytes';
    const n = L._keys.length;
    liveVec(L, W.a); liveVec(R, W.b);
    let live = 0;
    for (let i = 0; i < n; i++) {
        if (W.a[i] !== W.b[i]) return 'liveness slot ' + i + ': ' + W.a[i] + ' vs ' + W.b[i];
        live += W.a[i];
    }
    if (live !== L.size) return 'live count ' + live + ' vs size ' + L.size;
    const il = collectIter(L, W.x), ir = collectIter(R, W.y);
    if (il !== 2 * live || il !== ir || Buffer.compare(bytes(W.x.subarray(0, il)), bytes(W.y.subarray(0, ir))) !== 0) return 'iterator order';
    const el = collectEach(L, W.z), er = collectEach(R, W.w);
    if (el !== il || er !== il || Buffer.compare(bytes(W.z.subarray(0, el)), bytes(W.x.subarray(0, il))) !== 0 ||
        Buffer.compare(bytes(W.w.subarray(0, er)), bytes(W.x.subarray(0, il))) !== 0) return 'forEach order';
    if (H !== null) { H.update(bytes(L._keys)); H.update(bytes(L._vals)); H.update(W.a.subarray(0, n)); H.update(bytes(W.x.subarray(0, il))); }
    return '';
}

function ctorSig(C, args) {
    try { new C(args[0], args[1]); return 'ok'; } catch (e) { return 'T ' + e.constructor.name + ' ' + e.message; }
}

function runTraces(Ref) {
    const H = createHash('sha256');
    const S = {
        ops: 0, sets: 0, gets: 0, hases: 0, dels: 0, clears: 0, plainWalks: 0, mutWalks: 0, opThrows: 0, ctorThrows: 0,
        seedChanges: 0, fullChecks: 0, visits: 0, inWalkClears: 0, inWalkSets: 0, inWalkDels: 0,
        wraps: 0, seams: 0, epochBad: 0, mismatches: 0, first: '',
    };
    for (let t = 0; t < TRACES; t++) {
        const cap = CAPS[t % CAPS.length];
        const seed = t % 2 === 0 ? SEEDS[(t >> 1) % SEEDS.length] : undefined;
        const opR = rng(0xA11CE000 ^ Math.imul(t + 1, 0x9E3779B1));
        const keyR = rng(0xBEEF0000 ^ Math.imul(t + 1, 0x85EBCA6B));
        const valR = rng(0xC0FFEE00 ^ Math.imul(t + 1, 0xC2B2AE35));
        const planR = rng(0xD00D0000 ^ Math.imul(t + 1, 0x27D4EB2F));
        const univR = rng(0x5EED0000 ^ Math.imul(t + 1, 0x165667B1));
        // key universe slightly above the capacity so the map reaches its load ceiling
        const uni = new Set();
        const want = Math.ceil(cap * 1.3) + 3;
        while (uni.size < want) {
            const r = univR();
            if (r < 0.4) uni.add(((univR() * 4001) | 0) - 2000);
            else if (r < 0.7) uni.add((univR() * 4294967296) | 0);
            else uni.add(Math.trunc((univR() * 2 - 1) * 9007199254740991));
        }
        const U = Array.from(uni);
        const clearP = cap <= 64 ? 0.01 : 0.002;
        H.update('trace ' + t + ' cap ' + cap + ' seed ' + fmt(seed) + '\n');
        for (let c = 0; c < BAD_CTOR.length; c++) {
            const a = ctorSig(CuckooMap, BAD_CTOR[c]), b = ctorSig(Ref, BAD_CTOR[c]);
            if (a !== b) { S.mismatches++; if (S.first === '') S.first = 'ctor ' + c + ': ' + a + ' | ' + b; }
            if (a !== 'ok') S.ctorThrows++;
            H.update('ctor ' + c + ' ' + a + '\n');
        }
        const L = new CuckooMap(cap, seed), R = new Ref(cap, seed);
        const total = R._keys.length;
        const W = { a: new Uint8Array(total), b: new Uint8Array(total), x: new Float64Array(2 * total), y: new Float64Array(2 * total), z: new Float64Array(2 * total), w: new Float64Array(2 * total) };
        let msg = fullCompare(L, R, W, H);
        let seamed = false;
        let lastSeed = L.seed;
        let broke = false;
        for (let s = 0; s < STEPS && msg === ''; s++) {
            S.ops++;
            const a = opR();
            let sigL, sigR, need = (s & 63) === 63;
            if ((s % 800) === 799 || a < clearP) {
                clearWrap(L, S); R.clear();
                S.clears++;
                sigL = sigR = 'clear';
                need = true;
                if (HAS_STAMP && !seamed && L.size === 0 && L._epoch < EPOCH_MAX - 2) { L._epoch = EPOCH_MAX - 2; seamed = true; S.seams++; }
            } else if (a < clearP + 0.012) {
                const kind = opR() < 0.5 ? 0 : 1;
                const cnt = 1 + ((planR() * 3) | 0);
                const plan = [];
                for (let j = 0; j < cnt; j++) {
                    const r = planR();
                    plan.push({ at: (planR() * 8) | 0, t: r < 0.4 ? 0 : (r < 0.8 ? 1 : 2), k: U[(planR() * U.length) | 0], v: planR() * 1000 });
                }
                plan.sort((p, q) => p.at - q.at);
                const lg = walkMut(L, kind, plan, S), rg = walkMut(R, kind, plan, null);
                S.mutWalks++;
                sigL = 'walk' + kind + ' ' + lg.join(';'); sigR = 'walk' + kind + ' ' + rg.join(';');
                need = true;
            } else {
                const b = opR();
                const op = b < 0.52 ? 0 : (b < 0.64 ? 1 : (b < 0.74 ? 2 : 3));
                let k;
                const kr = keyR();
                if (kr < 0.03) k = BAD_KEYS[(keyR() * BAD_KEYS.length) | 0];
                else if (kr < 0.15) k = SPECIAL_KEYS[(keyR() * SPECIAL_KEYS.length) | 0];
                else k = U[(keyR() * U.length) | 0];
                let v;
                const vr = valR();
                if (vr < 0.03) v = BAD_VALS[(valR() * BAD_VALS.length) | 0];
                else if (vr < 0.10) v = SPECIAL_VALS[(valR() * SPECIAL_VALS.length) | 0];
                else v = vr < 0.5 ? Math.floor(valR() * 2000000) - 1000000 : valR() * 2000 - 1000;
                sigL = apply(L, op, k, v); sigR = apply(R, op, k, v);
                if (op === 0) S.sets++; else if (op === 1) S.gets++; else if (op === 2) S.hases++; else S.dels++;
                if (sigL.charCodeAt(0) === 84 && sigL.charCodeAt(1) === 32) { S.opThrows++; need = true; }
            }
            H.update(sigL + '\n');
            if (sigL !== sigR) { msg = 'step ' + s + ' result: ' + sigL + ' | ' + sigR; break; }
            if (L.seed !== lastSeed) { S.seedChanges++; lastSeed = L.seed; need = true; }
            if (need) { S.fullChecks++; msg = fullCompare(L, R, W, H); }
        }
        if (msg === '') { msg = fullCompare(L, R, W, H); S.fullChecks++; }
        if (msg !== '') { S.mismatches++; if (S.first === '') S.first = 'trace ' + t + ' (cap ' + cap + '): ' + msg; broke = true; }
        void broke;
    }
    S.sha = H.digest('hex');
    return S;
}

let MAIN = null;
function main() {
    if (MAIN === null) {
        MAIN = runTraces(RefCuckooMap);
        if (PRINT) {
            const pin = { sha: MAIN.sha };
            for (const k of ['ops', 'sets', 'gets', 'hases', 'dels', 'clears', 'mutWalks', 'opThrows', 'ctorThrows', 'seedChanges', 'fullChecks', 'visits', 'inWalkClears', 'inWalkSets', 'inWalkDels']) pin[k] = MAIN[k];
            console.log('CUSTAMP PINS ' + JSON.stringify(pin));
            console.log('CUSTAMP after-build only: seams=' + MAIN.seams + ' wraps=' + MAIN.wraps + ' epochBad=' + MAIN.epochBad + ' mismatches=' + MAIN.mismatches);
        }
    }
    return MAIN;
}

// Pins cut on FROZEN (44c6e36 / 464b2d47) via LITE_O1_CUSTAMP_SRC=<frozen> LITE_O1_CUSTAMP_PRINT=1.
const PINS = {
    sha: 'f10a3b03b9b8ac4a28c2e3e0ce6983339a9697b22c82677292a3b20fc914588b',
    ops: 192000, sets: 97739, gets: 22735, hases: 18761, dels: 48811, clears: 1729, mutWalks: 2225,
    opThrows: 9272, ctorThrows: 624, seedChanges: 37, fullChecks: 15981, visits: 22122,
    inWalkClears: 1199, inWalkSets: 1132, inWalkDels: 608,
};

test('CuckooMap == frozen RefCuckooMap on every step + checked state, 192,000 ops', () => {
    const S = main();
    assert.equal(S.mismatches, 0, S.first);
    assert.equal(S.ops, TRACES * STEPS);
    assert.equal(S.ops, 192000);
});

test('observed digest + exact counts == the pre-B1 pins', () => {
    const S = main();
    assert.notEqual(PINS, null, 'PINS not cut yet');
    assert.equal(S.sha, PINS.sha, 'digest');
    const got = {};
    for (const k of Object.keys(PINS)) if (k !== 'sha') got[k] = S[k];
    const want = {};
    for (const k of Object.keys(PINS)) if (k !== 'sha') want[k] = PINS[k];
    assert.deepEqual(got, want);
});

test('coverage floors: seed changes >= 20, clears >= 500, in-walk clears >= 48, throws, walks', () => {
    const S = main();
    assert.ok(S.seedChanges >= 20, 'seed changes ' + S.seedChanges);
    assert.ok(S.clears >= 500, 'clears ' + S.clears);
    assert.ok(S.inWalkClears >= 48, 'in-walk clears ' + S.inWalkClears);
    assert.ok(S.inWalkSets > 0 && S.inWalkDels > 0 && S.mutWalks >= 48, 'in-walk sets/dels/walks');
    assert.ok(S.opThrows > 0 && S.ctorThrows > 0, 'throw coverage');
    assert.ok(S.sets > 0 && S.gets > 0 && S.hases > 0 && S.dels > 0, 'op coverage');
});

test('after-build only: >= 48 epoch wraps crossed via the seam, epoch stays in [1, 65535]',
    { skip: HAS_STAMP ? false : 'build has no _stamp (frozen / pre-B1): seam part skipped' }, () => {
        const S = main();
        assert.ok(S.seams >= TRACES, 'seams ' + S.seams);
        assert.ok(S.wraps >= 48, 'wraps ' + S.wraps);
        assert.equal(S.epochBad, 0);
    });

test('teeth RM1 (clear keeps occupancy): diverges >= 1', () => {
    const S = runTraces(RefRM1);
    assert.ok(S.mismatches >= 1, 'RM1 never diverged -- parity is blind to clear');
});
test('teeth RM2 (walk snapshots first): diverges >= 1', () => {
    const S = runTraces(RefRM2);
    assert.ok(S.mismatches >= 1, 'RM2 never diverged -- parity is blind to in-walk mutation');
});
test('teeth RM3 (_place probes table 1 first): diverges >= 1', () => {
    const S = runTraces(RefRM3);
    assert.ok(S.mismatches >= 1, 'RM3 never diverged -- parity is blind to re-seed placement');
});

// ---- B1-U16: the PUBLIC wrap. Own function; it never feeds the PINS hash (H === null) and writes no _epoch.
// Closed form (SPEC): a fresh map after N clears has _epoch === 1 + (N mod 65535) and crossed floor(N / 65535)
// wraps. N = 131,170 = 2 x 65535 + 100 -> exactly 2 wraps (at clears 65535 and 131070), final epoch 101.
// Each round: 4 sets, 1 get, 1 has, every 7th round a delete, then clear() on both sides. Every result is compared;
// fullCompare every 4096 rounds and on each round whose live _epoch (read before the round) is EPOCH_MAX - 1,
// EPOCH_MAX, 1 or 2. The wrap count reads _epoch only (before === EPOCH_MAX and after === 1).
const PUBWRAP_ROUNDS = 131170;
function runPublicWrap(Ref) {
    const L = new CuckooMap(64, 7), R = new Ref(64, 7);
    const total = R._keys.length;
    const W = { a: new Uint8Array(total), b: new Uint8Array(total), x: new Float64Array(2 * total), y: new Float64Array(2 * total), z: new Float64Array(2 * total), w: new Float64Array(2 * total) };
    const keyR = rng(0x70B1C002), valR = rng(0x70B1C003); // independent key / value streams
    const out = { rounds: 0, clears: 0, wraps: 0, fulls: 0, mismatches: 0, first: '', epoch: 0 };
    const miss = (m) => { out.mismatches++; if (out.first === '') out.first = m; };
    for (let r = 0; r < PUBWRAP_ROUNDS; r++) {
        out.rounds++;
        const e0 = L._epoch;
        const need = (r & 4095) === 4095 || e0 === EPOCH_MAX - 1 || e0 === EPOCH_MAX || e0 === 1 || e0 === 2;
        for (let j = 0; j < 4; j++) {
            const k = (keyR() * 120) | 0, v = (valR() * 1000) | 0;
            const a = apply(L, 0, k, v), b = apply(R, 0, k, v);
            if (a !== b) miss('round ' + r + ' set ' + k + ': ' + a + ' | ' + b);
        }
        const kg = (keyR() * 120) | 0, kh = (keyR() * 120) | 0;
        const g1 = apply(L, 1, kg), g2 = apply(R, 1, kg), h1 = apply(L, 2, kh), h2 = apply(R, 2, kh);
        if (g1 !== g2) miss('round ' + r + ' get ' + kg + ': ' + g1 + ' | ' + g2);
        if (h1 !== h2) miss('round ' + r + ' has ' + kh + ': ' + h1 + ' | ' + h2);
        if (r % 7 === 6) {
            const kd = (keyR() * 120) | 0;
            const d1 = apply(L, 3, kd), d2 = apply(R, 3, kd);
            if (d1 !== d2) miss('round ' + r + ' delete ' + kd + ': ' + d1 + ' | ' + d2);
        }
        if (need) { out.fulls++; const m = fullCompare(L, R, W, null); if (m !== '') miss('round ' + r + ' pre-clear state: ' + m); }
        const eb = L._epoch;
        L.clear(); R.clear(); out.clears++;
        if (eb === EPOCH_MAX && L._epoch === 1) out.wraps++;
        if (!(L._epoch >= 1 && L._epoch <= EPOCH_MAX)) miss('round ' + r + ' epoch out of range: ' + L._epoch);
        if (need || (r & 4095) === 4095) { out.fulls++; const m = fullCompare(L, R, W, null); if (m !== '') miss('round ' + r + ' post-clear state: ' + m); }
        if (out.mismatches > 0) break;
    }
    out.epoch = L._epoch;
    return out;
}

test('B1-U16 public wrap: 131,170 clears on one map, no _epoch write, parity vs RefCuckooMap, wraps === 2',
    { skip: HAS_STAMP ? false : 'build has no _stamp (frozen / pre-B1): wrap part skipped' }, () => {
        const t0 = Date.now();
        const S = runPublicWrap(RefCuckooMap);
        console.log('CUSTAMP public-wrap: rounds=' + S.rounds + ' clears=' + S.clears + ' wraps=' + S.wraps + ' fulls=' + S.fulls + ' ms=' + (Date.now() - t0));
        assert.equal(S.mismatches, 0, S.first);
        assert.equal(S.clears, 131170);
        assert.equal(S.wraps, 2);
        assert.equal(S.epoch, 1 + (131170 % 65535)); // 101, closed form
        assert.ok(S.fulls >= 131170 / 4096, 'fullCompare floor ' + S.fulls);
    });

test('teeth RM1 on the public-wrap trace: diverges >= 1',
    { skip: HAS_STAMP ? false : 'build has no _stamp: wrap part skipped' }, () => {
        const S = runPublicWrap(RefRM1);
        assert.ok(S.mismatches >= 1, 'RM1 never diverged on the public-wrap trace');
    });
