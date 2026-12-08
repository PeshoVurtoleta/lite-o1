/**
 * @zakkster/lite-o1 -- cache-tier disclosure curve.
 *
 *     npm run bench:tiers                      # markdown on stdout
 *     node benchmark/CacheTier.mjs --out f.json   # + the same result as JSON
 *     flags: --out <path>  --deep  --seed <uint32>  --host-quiet
 *
 * Repo-only. REPORTED tier: a measurement on a named host with provenance. It gates
 * NOTHING. No measured time is compared against a constant or against another measured
 * time to decide anything; the one guard is "dt <= 0 -> the string 'n/a'".
 *
 * What it measures: for five members whose NEXT slot is picked by the caller's key
 * (SparseSet.has, UnionFind.find, CuckooMap.has, BitSet.test, RankSelect.rank1), the
 * ns/op of a random-key lane and a sequential-key lane while the touched backing store
 * grows along a fixed x4 ladder of byte targets (2^14 .. 2^28). The SAME n runs on every
 * host; each row is labelled L1 / L2 / L3 / DRAM at run time from the caches the host
 * reports. The other sixteen members are listed in EXCLUDED with one reason class each.
 *
 * Keys are generated inside the loop (no key buffer): the top k bits of a full-period
 * 32-bit LCG state for the random lane, +1 for the sequential lane. Every op is a hit.
 * The cost of generating the keys is reported as its own KEYGEN lanes and is never subtracted.
 *
 * Importing this file prints nothing and starts nothing (main runs only as the entry point).
 *
 * @license MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { SparseSet, UnionFind, CuckooMap, BitSet, RankSelect } from '../O1.js';

const THIS_FILE = fileURLToPath(import.meta.url);

/** Sentinel for a cell that does not apply. A STRING, never 0. */
const NA = 'n/a';
/** Sentinel for a fact the host did not report. A STRING, never 0. */
const UNKNOWN = 'unknown';

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

/** The five members with a caller-chosen slot, in table order. */
export const MEMBERS = Object.freeze(['SparseSet', 'UnionFind', 'CuckooMap', 'BitSet', 'RankSelect']);

/** The sixteen members with no curve here, each with its reason class. */
export const EXCLUDED = Object.freeze({
    RingDeque: 'structure-fixed',
    MonoDeque: 'structure-fixed',
    MinStack: 'structure-fixed',
    RingLog: 'structure-fixed',
    WindowFold: 'structure-fixed',
    WindowFoldUint32: 'structure-fixed',
    BucketQueue: 'structure-fixed',
    TimerWheel: 'structure-fixed',
    HierarchicalTimerWheel: 'structure-fixed',
    CoarseTimerWheel: 'structure-fixed',
    RandomSet: 'same-substrate',
    FreqO1: 'same-substrate',
    AliasTable: 'own-prng',
    Reservoir: 'own-prng',
    SparseTable: 'second-dimension',
    EliasFano: 'second-dimension',
});

/** One sentence per reason class (shown in the output). */
const CT_EXCLUDED_WHY = Object.freeze({
    'structure-fixed': 'the structure, not the caller, picks the next slot (FIFO / LIFO / ring / window / cursor), so there is no random-key lane to run',
    'same-substrate': 'the op reads the SparseSet sparse / dense pair; it would repeat the SparseSet curve',
    'own-prng': 'the op draws its own index, so there is no sequential lane to compare against',
    'second-dimension': 'the working set is not set by n alone (SparseTable grows n log n and a far-tier row needs a table past the memory cap; EliasFano is set by U / n)',
});

/** Fixed x4 ladder of touched-byte targets: the same on every host. */
export const LADDER_BYTES = Object.freeze([2 ** 14, 2 ** 16, 2 ** 18, 2 ** 20, 2 ** 22, 2 ** 24, 2 ** 26, 2 ** 28]);

/** The op each member is timed on. */
const CT_OPS = Object.freeze({ SparseSet: 'has', UnionFind: 'find', CuckooMap: 'has', BitSet: 'test', RankSelect: 'rank1' });

/**
 * Largest n per member. BitSet / RankSelect: the constructor's own bound (2^25 bits).
 * The other three: 2^30, so every key and the mask stay small ints (CuckooMap's
 * constructor bound is 2^30 as well).
 */
const CT_N_CAP = Object.freeze({
    SparseSet: 2 ** 30, UnionFind: 2 ** 30, CuckooMap: 2 ** 30, BitSet: 2 ** 25, RankSelect: 2 ** 25,
});

const CT_DEFAULT_MAX_ALLOC = 2 ** 29;
const CT_DEEP_MAX_ALLOC = 2 ** 31;
const CT_DEEP_RUNG = 2 ** 30;
const CT_DEFAULT_K = 9;
const CT_DEFAULT_Q = 2 ** 20;
const CT_DEEP_Q = 2 ** 21;
const CT_DEFAULT_SEED = 0x9e3779b1;
const CT_WARM_N = 2 ** 10;      // entries of the warm-up instance
// RankSelect warms on 2^12 bits: rank1 picks one of four 512-bit blocks inside a 2048-bit
// lower block, so a 2^10-bit instance never runs two of its branches; they would then get
// their first type feedback inside the first timed rung (a bailout, then two slow reps).
const CT_WARM_N_BY_MEMBER = Object.freeze({
    SparseSet: CT_WARM_N, UnionFind: CT_WARM_N, CuckooMap: CT_WARM_N, BitSet: CT_WARM_N, RankSelect: 2 ** 12,
});
const CT_PREWARM_CALLS = 1024;  // short complete calls BEFORE the warm phase (see ctWarm)
const CT_PREWARM_Q = 64;        // ops per short call
const CT_WARM_CALLS = 64;       // kernel calls in the warm phase
const CT_WARM_Q = 2 ** 14;      // ops per warm-up call
const CT_UNTIMED_REPS = 2;      // untimed reps per rung, before the K timed reps
const CT_BUSY_CPU = 10;         // percent CPU at which another node process is listed

// ---------------------------------------------------------------------------
// Key stream
// ---------------------------------------------------------------------------

/** LCG multiplier (1 mod 4) and increment (odd): full period 2^32 by Hull-Dobell. */
export const LCG_A = 1664525;
export const LCG_C = 1013904223;

/**
 * One step of the random-lane generator: a 32-bit LCG with period 2^32. Pure. The rand
 * kernels below carry the same expression inline, with the two constants as literals.
 * @param {number} s  the current state (an int32)
 * @returns {number} the next state (an int32, may be negative)
 */
export function nextState(s) {
    return (Math.imul(s, LCG_A) + LCG_C) | 0;
}

/**
 * The key of a state: its TOP k bits, for mask = 2^k - 1 with 1 <= k <= 30. The top bits
 * of an LCG state are its well-mixed bits (bit j of the state repeats every 2^(j+1) steps,
 * so the low bits are the regular ones), and the state's period is 2^32: the key stream
 * does not repeat inside a run. Pure.
 * @param {number} s     a state (an int32)
 * @param {number} mask  2^k - 1, k >= 1 (mask 0 is not a key range: clz32(0) is 32)
 * @returns {number} a key in [0, mask]
 */
export function keyOf(s, mask) {
    return s >>> Math.clz32(mask);
}

/**
 * The low-k-bit truncation of the next state. Itself a full-period LCG mod 2^k (a
 * permutation of [0, 2^k)), which is how a test shows the period property at small k.
 * It is NOT the key of any lane (see keyOf). Pure.
 * @param {number} x     the current state (an int32)
 * @param {number} mask  2^k - 1
 * @returns {number} nextState(x) & mask
 */
export function nextKey(x, mask) {
    return nextState(x) & mask;
}

// ---------------------------------------------------------------------------
// Kernels. Contract: out is an Int32Array(2). The start state is read from out[1];
// q ops run; out[0] = the hit accumulator, out[1] = the final state; no return value.
// rand lanes: state = nextState(state), key = the top k bits of the NEW state (state >>> shift,
// shift = clz32(mask) read once before the loop); out[1] is an int32 and may be negative.
// seq lanes: state = (state + 1) & mask and the key is the NEW state.
// One function per member per lane, each with its own call site for the member method.
// Bodies hold int32 / small ints only (a key is < 2^30) and allocate nothing.
// ---------------------------------------------------------------------------

function ctSparseSetRand(obj, mask, q, out) {
    let s = out[1];
    const shift = Math.clz32(mask);
    let acc = 0;
    for (let i = 0; i < q; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        const x = s >>> shift;
        acc = (acc + (obj.has(x) ? 1 : 0)) | 0;
    }
    out[0] = acc;
    out[1] = s;
}

function ctSparseSetSeq(obj, mask, q, out) {
    let x = out[1];
    let acc = 0;
    for (let i = 0; i < q; i++) {
        x = (x + 1) & mask;
        acc = (acc + (obj.has(x) ? 1 : 0)) | 0;
    }
    out[0] = acc;
    out[1] = x;
}

function ctUnionFindRand(obj, mask, q, out) {
    let s = out[1];
    const shift = Math.clz32(mask);
    let acc = 0;
    for (let i = 0; i < q; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        const x = s >>> shift;
        acc = (acc + obj.find(x)) | 0;
    }
    out[0] = acc;
    out[1] = s;
}

function ctUnionFindSeq(obj, mask, q, out) {
    let x = out[1];
    let acc = 0;
    for (let i = 0; i < q; i++) {
        x = (x + 1) & mask;
        acc = (acc + obj.find(x)) | 0;
    }
    out[0] = acc;
    out[1] = x;
}

function ctCuckooMapRand(obj, mask, q, out) {
    let s = out[1];
    const shift = Math.clz32(mask);
    let acc = 0;
    for (let i = 0; i < q; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        const x = s >>> shift;
        acc = (acc + (obj.has(x) ? 1 : 0)) | 0;
    }
    out[0] = acc;
    out[1] = s;
}

function ctCuckooMapSeq(obj, mask, q, out) {
    let x = out[1];
    let acc = 0;
    for (let i = 0; i < q; i++) {
        x = (x + 1) & mask;
        acc = (acc + (obj.has(x) ? 1 : 0)) | 0;
    }
    out[0] = acc;
    out[1] = x;
}

function ctBitSetRand(obj, mask, q, out) {
    let s = out[1];
    const shift = Math.clz32(mask);
    let acc = 0;
    for (let i = 0; i < q; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        const x = s >>> shift;
        acc = (acc + (obj.test(x) ? 1 : 0)) | 0;
    }
    out[0] = acc;
    out[1] = s;
}

function ctBitSetSeq(obj, mask, q, out) {
    let x = out[1];
    let acc = 0;
    for (let i = 0; i < q; i++) {
        x = (x + 1) & mask;
        acc = (acc + (obj.test(x) ? 1 : 0)) | 0;
    }
    out[0] = acc;
    out[1] = x;
}

function ctRankSelectRand(obj, mask, q, out) {
    let s = out[1];
    const shift = Math.clz32(mask);
    let acc = 0;
    for (let i = 0; i < q; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        const x = s >>> shift;
        acc = (acc + obj.rank1(x)) | 0;
    }
    out[0] = acc;
    out[1] = s;
}

function ctRankSelectSeq(obj, mask, q, out) {
    let x = out[1];
    let acc = 0;
    for (let i = 0; i < q; i++) {
        x = (x + 1) & mask;
        acc = (acc + obj.rank1(x)) | 0;
    }
    out[0] = acc;
    out[1] = x;
}

/** Key generation alone (obj ignored): the same stepping, the key folded into out[0]. */
function ctKeygenRand(obj, mask, q, out) {
    let s = out[1];
    const shift = Math.clz32(mask);
    let acc = 0;
    for (let i = 0; i < q; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        const x = s >>> shift;
        acc = (acc + x) | 0;
    }
    out[0] = acc;
    out[1] = s;
}

function ctKeygenSeq(obj, mask, q, out) {
    let x = out[1];
    let acc = 0;
    for (let i = 0; i < q; i++) {
        x = (x + 1) & mask;
        acc = (acc + x) | 0;
    }
    out[0] = acc;
    out[1] = x;
}

/** Per-member lanes. */
export const KERNELS = Object.freeze({
    SparseSet: Object.freeze({ rand: ctSparseSetRand, seq: ctSparseSetSeq }),
    UnionFind: Object.freeze({ rand: ctUnionFindRand, seq: ctUnionFindSeq }),
    CuckooMap: Object.freeze({ rand: ctCuckooMapRand, seq: ctCuckooMapSeq }),
    BitSet: Object.freeze({ rand: ctBitSetRand, seq: ctBitSetSeq }),
    RankSelect: Object.freeze({ rand: ctRankSelectRand, seq: ctRankSelectSeq }),
});

/** Key-generation lanes (reported per rung, never subtracted). */
export const KEYGEN = Object.freeze({ rand: ctKeygenRand, seq: ctKeygenSeq });

// ---------------------------------------------------------------------------
// Subjects: construction, byte accounting, sizing
// ---------------------------------------------------------------------------

/** Exact power-of-two test by halving (cold; no float log). */
function ctIsPow2(n) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return false;
    let v = n;
    while (v > 1 && v % 2 === 0) v /= 2;
    return v === 1;
}

function ctCheckMember(member, where) {
    if (typeof member === 'string' && MEMBERS.includes(member)) return;
    if (typeof member === 'string' && Object.prototype.hasOwnProperty.call(EXCLUDED, member)) {
        throw new Error('[bench] ' + where + ': member ' + member + ' is EXCLUDED (' + EXCLUDED[member] + ')');
    }
    throw new Error('[bench] ' + where + ': unknown member ' + String(member) + ctHint(member, MEMBERS));
}

/** Total CuckooMap slots for a requested capacity (the constructor's own rounding). */
function ctCuckooSlots(n) {
    const minB = Math.ceil((n * 10) / 72);
    let B = 1;
    while (B < minB) B *= 2;
    return B * 8;
}

/** RankSelect lower-block count for nbits (the constructor's own geometry). */
function ctRankLower(n) {
    const W = Math.ceil(n / 32);
    const numBasic = Math.ceil(W / 16);
    return Math.ceil(numBasic / 4);
}

/** Touched bytes as a function of n (must equal touchedBytes on the built subject). */
function ctTouchedFor(member, n) {
    if (member === 'SparseSet') return 8 * n;                      // _sparse (4n) + _dense (4n)
    if (member === 'UnionFind') return 4 * n;                      // _parent
    if (member === 'CuckooMap') return 12 * ctCuckooSlots(n);      // _stamp (4) + _keys (8) per slot
    if (member === 'BitSet') return 4 * Math.ceil(n / 32);         // _w
    // RankSelect: _w + _l0 (one Float64) + _l1 + _l2 (numLower + 1 Uint32 each)
    return 4 * Math.ceil(n / 32) + 8 + 8 * (ctRankLower(n) + 1);
}

/**
 * Build a subject with n keys. Every key in [0, n) is present (SparseSet, CuckooMap),
 * in one flattened component (UnionFind), or -- BitSet / RankSelect -- EVERY bit
 * of [0, n) is set. Keys go in ascending, so the sequential lane is sequential in memory.
 * @param {string} member
 * @param {number} n  a power of two
 */
export function buildSubject(member, n) {
    ctCheckMember(member, 'buildSubject');
    // n >= 2: at n = 1 the mask is 0, the rand-lane shift clz32(0) = 32 acts as 0, and the
    // key would be the whole uint32 state instead of a key in [0, n).
    if (!ctIsPow2(n) || n < 2 || n > CT_N_CAP[member]) {
        throw new Error('[bench] buildSubject: n must be a power of two in [2, ' + CT_N_CAP[member] +
            '] for ' + member + ', got ' + String(n));
    }
    if (member === 'SparseSet') {
        const s = new SparseSet(n);
        for (let k = 0; k < n; k++) s.add(k);
        if (s.size !== n) throw new Error('[bench] buildSubject: SparseSet self-check failed');
        return s;
    }
    if (member === 'UnionFind') {
        // A flattened star: everything unioned under one root, then one find per element,
        // so the forest is depth <= 1 before any timing.
        const u = new UnionFind(n);
        for (let x = 1; x < n; x++) u.union(0, x);
        for (let x = 0; x < n; x++) u.find(x);
        if (u.count !== 1) throw new Error('[bench] buildSubject: UnionFind self-check failed');
        return u;
    }
    if (member === 'CuckooMap') {
        // capacity n -> 2n slots for n >= 4 (the constructor's rounding): half the slots live.
        const c = new CuckooMap(n);
        for (let k = 0; k < n; k++) c.set(k, k);
        if (c.size !== n) throw new Error('[bench] buildSubject: CuckooMap self-check failed');
        return c;
    }
    if (member === 'BitSet') {
        const b = new BitSet(n);
        for (let i = 0; i < n; i++) b.set(i);
        if (b.popcount() !== n) throw new Error('[bench] buildSubject: BitSet self-check failed');
        return b;
    }
    // RankSelect: a transient word source (copied by the constructor, then dropped).
    const src = new Uint32Array(Math.ceil(n / 32)).fill(0xffffffff);
    const r = new RankSelect(src, n);
    if (r.size !== n) throw new Error('[bench] buildSubject: RankSelect self-check failed');
    return r;
}

/**
 * Bytes of the typed arrays the timed op reads.
 * @param {string} member
 * @param {object} obj  a subject from buildSubject
 */
export function touchedBytes(member, obj) {
    ctCheckMember(member, 'touchedBytes');
    if (member === 'SparseSet') return obj._sparse.byteLength + obj._dense.byteLength;
    if (member === 'UnionFind') return obj._parent.byteLength;
    if (member === 'CuckooMap') return obj._stamp.byteLength + obj._keys.byteLength;
    if (member === 'BitSet') return obj._w.byteLength;
    return obj._w.byteLength + obj._l0.byteLength + obj._l1.byteLength + obj._l2.byteLength;
}

/**
 * Bytes alive at once while a subject of n keys is built: every typed array the member
 * owns, plus (RankSelect) the transient word source handed to its constructor.
 * @param {string} member
 * @param {number} n  a power of two
 */
export function allocBytes(member, n) {
    ctCheckMember(member, 'allocBytes');
    if (!ctIsPow2(n)) throw new Error('[bench] allocBytes: n must be a power of two, got ' + String(n));
    if (member === 'SparseSet') return 8 * n;                      // _sparse + _dense
    if (member === 'UnionFind') return 8 * n;                      // _parent + _size
    if (member === 'CuckooMap') return 20 * ctCuckooSlots(n);      // _stamp + _keys + _vals
    if (member === 'BitSet') {
        const W = Math.ceil(n / 32);
        const L1 = Math.ceil(W / 32);
        const L2 = Math.ceil(L1 / 32);
        const L3 = Math.ceil(L2 / 32);
        return 4 * (W + L1 + L2 + L3);                             // _w + _s1 + _s2 + _s3
    }
    const s1 = Math.floor((n - 1) / 8192) + 1;                    // every bit set: n ones, one sample per 8192
    const s0 = 1;                                                  // no clear bit: the one-slot placeholder
    // touched (_w + _l0 + _l1 + _l2) + _sel1 + _sel0 + the transient source
    return ctTouchedFor(member, n) + 4 * (s1 + s0) + 4 * Math.ceil(n / 32);
}

/**
 * n for a touched-byte target: the largest power of two whose touched bytes fit it.
 * @param {string} member
 * @param {number} targetBytes
 * @param {number} [maxAlloc=2^29]
 * @returns {{ n: number|'n/a', reason: 'ok'|'ctor-cap'|'alloc-cap' }}
 */
export function sizeFor(member, targetBytes, maxAlloc = CT_DEFAULT_MAX_ALLOC) {
    ctCheckMember(member, 'sizeFor');
    if (typeof targetBytes !== 'number' || !Number.isFinite(targetBytes) || !(targetBytes > 0)) {
        throw new Error('[bench] sizeFor: targetBytes must be a positive finite number, got ' + String(targetBytes));
    }
    if (typeof maxAlloc !== 'number' || Number.isNaN(maxAlloc) || !(maxAlloc > 0)) {
        throw new Error('[bench] sizeFor: maxAlloc must be a positive number, got ' + String(maxAlloc));
    }
    // n >= 2: the key range needs at least one bit (keyOf takes mask >= 1).
    if (ctTouchedFor(member, 2) > targetBytes) {
        throw new Error('[bench] sizeFor: target ' + targetBytes + ' B is below the smallest ' + member +
            ' subject (' + ctTouchedFor(member, 2) + ' B)');
    }
    let n = 2;
    while (ctTouchedFor(member, n * 2) <= targetBytes) n *= 2;
    if (n > CT_N_CAP[member]) return { n: NA, reason: 'ctor-cap' };
    if (allocBytes(member, n) > maxAlloc) return { n: NA, reason: 'alloc-cap' };
    return { n, reason: 'ok' };
}

// ---------------------------------------------------------------------------
// Tiers
// ---------------------------------------------------------------------------

function ctPos(x) {
    return typeof x === 'number' && Number.isFinite(x) && x > 0;
}

function ctCachesValid(c) {
    if (c === null || typeof c !== 'object') return false;
    if (!ctPos(c.l1d) || !ctPos(c.l2)) return false;
    if (c.l3 !== 'none' && !ctPos(c.l3)) return false;
    if (c.l1d > c.l2) return false;
    if (c.l3 !== 'none' && c.l2 > c.l3) return false;
    return true;
}

/**
 * Label a byte count against one core class's caches. `<=` at each boundary. Pure.
 * Any invalid field or an invalid byte count -> 'unknown' (never a default tier).
 * @param {number} bytes
 * @param {{ l1d: number, l2: number, l3: number|'none' }} caches
 * @returns {'L1'|'L2'|'L3'|'DRAM'|'unknown'}
 */
export function tierOf(bytes, caches) {
    if (!ctPos(bytes) || !ctCachesValid(caches)) return UNKNOWN;
    if (bytes <= caches.l1d) return 'L1';
    if (bytes <= caches.l2) return 'L2';
    if (caches.l3 === 'none') return 'DRAM';
    if (bytes <= caches.l3) return 'L3';
    return 'DRAM';
}

function ctIsTier(t) {
    return t === 'L1' || t === 'L2' || t === 'L3' || t === 'DRAM';
}

function ctNearBoundary(bytes, B) {
    return ctPos(B) && B / 2 < bytes && bytes < 2 * B;
}

/**
 * How much weight a row's tier label carries. Pure.
 * 'class-split': the other core class labels it a different tier.
 * 'edge'       : within a factor of two of a label-class cache boundary.
 * 'clear'      : neither.
 * 'unknown'    : tierOf(bytes, caches) is 'unknown' (fail closed).
 * @param {number} bytes
 * @param {object} caches          the label class
 * @param {object|null} altCaches  the other core class, or null
 * @returns {'class-split'|'edge'|'clear'|'unknown'}
 */
export function nearOf(bytes, caches, altCaches) {
    const tier = tierOf(bytes, caches);
    if (tier === UNKNOWN) return UNKNOWN; // invalid label class or bytes: no claim, whatever alt is
    const tierAlt = (altCaches === null || altCaches === undefined) ? NA : tierOf(bytes, altCaches);
    if (ctIsTier(tierAlt) && tier !== tierAlt) return 'class-split'; // an invalid alt alone counts as no alt
    if (ctNearBoundary(bytes, caches.l1d) || ctNearBoundary(bytes, caches.l2) ||
        ctNearBoundary(bytes, caches.l3)) return 'edge';
    return 'clear';
}

// ---------------------------------------------------------------------------
// Host caches
// ---------------------------------------------------------------------------

function ctUnknownClass() {
    return { name: UNKNOWN, l1d: UNKNOWN, l2: UNKNOWN, l3: UNKNOWN };
}

function ctUnknownHost() {
    return { source: UNKNOWN, label: ctUnknownClass(), alt: null, cacheLine: UNKNOWN, pageSize: UNKNOWN, memBytes: UNKNOWN };
}

/** A decimal string of a positive integer -> the number; anything else -> 'unknown'. */
function ctPosInt(s) {
    if (typeof s !== 'string' || !/^[0-9]+$/.test(s)) return UNKNOWN;
    const v = Number(s);
    return ctPos(v) ? v : UNKNOWN;
}

function ctSysctlClass(kv, prefix) {
    const l1d = ctPosInt(kv.get(prefix + 'l1dcachesize'));
    const l2 = ctPosInt(kv.get(prefix + 'l2cachesize'));
    let l3;
    if (kv.has(prefix + 'l3cachesize')) l3 = ctPosInt(kv.get(prefix + 'l3cachesize'));
    else l3 = (l1d !== UNKNOWN && l2 !== UNKNOWN) ? 'none' : UNKNOWN;
    const rawName = kv.get(prefix + 'name');
    const name = (typeof rawName === 'string' && rawName !== '') ? rawName : UNKNOWN;
    return { name, l1d, l2, l3 };
}

/**
 * Parse `sysctl hw` text ("key: value" lines) into a host record. Pure.
 * The label class is hw.perflevel0 when the text has it (alt = hw.perflevel1 when
 * present); otherwise the un-prefixed hw.* keys with alt null.
 * @param {string} text
 */
export function parseSysctl(text) {
    const kv = new Map();
    if (typeof text === 'string') {
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const c = line.indexOf(':');
            if (c <= 0) continue;
            const key = line.slice(0, c).trim();
            if (key.slice(0, 3) !== 'hw.') continue;
            if (!kv.has(key)) kv.set(key, line.slice(c + 1).trim());
        }
    }
    if (kv.size === 0) return ctUnknownHost();
    const hasP0 = kv.has('hw.perflevel0.l1dcachesize') || kv.has('hw.perflevel0.l2cachesize');
    const hasP1 = kv.has('hw.perflevel1.l1dcachesize') || kv.has('hw.perflevel1.l2cachesize');
    return {
        source: 'sysctl',
        label: ctSysctlClass(kv, hasP0 ? 'hw.perflevel0.' : 'hw.'),
        alt: (hasP0 && hasP1) ? ctSysctlClass(kv, 'hw.perflevel1.') : null,
        cacheLine: ctPosInt(kv.get('hw.cachelinesize')),
        pageSize: ctPosInt(kv.get('hw.pagesize')),
        memBytes: ctPosInt(kv.get('hw.memsize')),
    };
}

/** '32K' / '1024K' / '16M' / '2G' / plain bytes -> a number; anything else -> 'unknown'. */
function ctSysfsSize(s) {
    if (typeof s !== 'string') return UNKNOWN;
    const m = /^([0-9]+)([KMG]?)$/.exec(s.trim());
    if (m === null) return UNKNOWN;
    const mult = m[2] === 'K' ? 1024 : m[2] === 'M' ? 1048576 : m[2] === 'G' ? 1073741824 : 1;
    const v = Number(m[1]) * mult;
    return ctPos(v) ? v : UNKNOWN;
}

/**
 * Parse Linux sysfs cache entries (cpu0) into a host record. Pure. Only Data and
 * Unified caches count; a level listed twice keeps its first entry. Line size, page
 * size and RAM are not in these entries: 'unknown' here.
 * @param {{ level: string, type: string, size: string }[]} entries
 */
export function parseSysfs(entries) {
    const host = ctUnknownHost();
    if (!Array.isArray(entries)) return host;
    const sizes = [UNKNOWN, UNKNOWN, UNKNOWN];  // levels 1..3
    const seen = [false, false, false];
    let used = 0;
    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e === null || typeof e !== 'object') continue;
        const type = typeof e.type === 'string' ? e.type.trim() : '';
        if (type !== 'Data' && type !== 'Unified') continue;
        const level = typeof e.level === 'string' ? e.level.trim() : '';
        if (level !== '1' && level !== '2' && level !== '3') continue;
        const at = Number(level) - 1;
        if (seen[at]) continue;
        seen[at] = true;
        sizes[at] = ctSysfsSize(e.size);
        used++;
    }
    if (used === 0) return host;
    host.source = 'sysfs';
    host.label.name = 'cpu0';
    host.label.l1d = sizes[0];
    host.label.l2 = sizes[1];
    if (seen[2]) host.label.l3 = sizes[2];
    else host.label.l3 = (sizes[0] !== UNKNOWN && sizes[1] !== UNKNOWN) ? 'none' : UNKNOWN;
    return host;
}

/**
 * Read this host's data caches. Impure (one `sysctl hw` child on macOS; sysfs reads on
 * Linux). Does not throw: an unreadable host gives 'unknown' fields, so tierOf says 'unknown'.
 */
export function readHostCaches() {
    try {
        if (process.platform === 'darwin') {
            return parseSysctl(execFileSync('sysctl', ['hw'], {
                encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
            }));
        }
        if (process.platform === 'linux') {
            const dir = '/sys/devices/system/cpu/cpu0/cache/';
            const names = readdirSync(dir).filter((d) => /^index[0-9]+$/.test(d)).sort();
            const entries = [];
            let line = UNKNOWN;
            for (let i = 0; i < names.length; i++) {
                const base = dir + names[i] + '/';
                entries.push({
                    level: readFileSync(base + 'level', 'utf8'),
                    type: readFileSync(base + 'type', 'utf8'),
                    size: readFileSync(base + 'size', 'utf8'),
                });
                if (line === UNKNOWN) line = ctReadPosInt(base + 'coherency_line_size');
            }
            const host = parseSysfs(entries);
            host.cacheLine = line;
            const mem = os.totalmem();
            host.memBytes = ctPos(mem) ? mem : UNKNOWN;
            return host;
        }
    } catch (e) {
        return ctUnknownHost();
    }
    return ctUnknownHost();
}

function ctReadPosInt(path) {
    try {
        return ctPosInt(readFileSync(path, 'utf8').trim());
    } catch (e) {
        return UNKNOWN;
    }
}

// ---------------------------------------------------------------------------
// Cold runner
// ---------------------------------------------------------------------------

/** Default clock: nanoseconds from process.hrtime. Cold (called twice per timed rep). */
function ctNowNs() {
    return Number(process.hrtime.bigint());
}

/** Other `node` processes at or over CT_BUSY_CPU percent: one `ps` call, outside every timed loop. */
function ctBusyNodes() {
    try {
        // One -o per column: a POSIX ps reads everything after the first "=" as that column's header.
        // LC_ALL=C: the percent column keeps a "." decimal on every locale.
        const text = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'pcpu=', '-o', 'comm='], {
            encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
            env: Object.assign({}, process.env, { LC_ALL: 'C' }),
        });
        const busy = [];
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const m = /^\s*([0-9]+)\s+([0-9.]+)\s+(.*)$/.exec(lines[i]);
            if (m === null) continue;
            const pid = Number(m[1]);
            const comm = m[3].trim();
            if (comm.slice(comm.lastIndexOf('/') + 1) !== 'node' || pid === process.pid) continue;
            const cpu = Number(m[2]);
            if (!(cpu < CT_BUSY_CPU)) busy.push({ pid, cpu });
        }
        return busy;
    } catch (e) {
        return UNKNOWN;
    }
}

function ctEditDistance(a, b) {
    const prev = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
        let diag = prev[0];
        prev[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const up = prev[j];
            const sub = diag + (a[i - 1] === b[j - 1] ? 0 : 1);
            prev[j] = Math.min(sub, up + 1, prev[j - 1] + 1);
            diag = up;
        }
    }
    return prev[b.length];
}

/** " -- did you mean "x"?" for a near miss, else the list of known names. */
function ctHint(key, known) {
    const k = String(key).toLowerCase();
    let best = '';
    let bestD = 3;
    for (let i = 0; i < known.length; i++) {
        const d = ctEditDistance(k, known[i].toLowerCase());
        if (d < bestD) { bestD = d; best = known[i]; }
    }
    return best === '' ? ' (known: ' + known.join(', ') + ')' : ' -- did you mean "' + best + '"?';
}

const CT_OPT_KEYS = Object.freeze(['host', 'now', 'K', 'Q', 'rungs', 'maxAlloc', 'seed', 'members', 'preliminary', 'flags']);

function ctCheckOpts(opts) {
    if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
        throw new Error('[bench] runCurve: opts must be a plain object');
    }
    const proto = Object.getPrototypeOf(opts);
    if (proto !== Object.prototype && proto !== null) {
        throw new Error('[bench] runCurve: opts must be a plain object');
    }
    const keys = Reflect.ownKeys(opts);
    for (let i = 0; i < keys.length; i++) {
        if (typeof keys[i] !== 'string' || !CT_OPT_KEYS.includes(keys[i])) {
            throw new Error('[bench] runCurve: unknown option ' + String(keys[i]) + ctHint(keys[i], CT_OPT_KEYS));
        }
    }
}

function ctIntIn(x, lo, hi) {
    return typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
}

/** Default allocation ceiling: `base`, lowered to RAM / 8 when the host reports its RAM. */
function ctMaxAllocFor(host, base) {
    return ctPos(host.memBytes) ? Math.min(base, Math.floor(host.memBytes / 8)) : base;
}

/** median / min / max / first of K per-rep ns/op values (cold). */
function ctStats(ns) {
    const s = Float64Array.from(ns).sort();
    const k = s.length;
    const median = (k & 1) === 1 ? s[k >> 1] : (s[(k >> 1) - 1] + s[k >> 1]) / 2;
    return { median, min: s[0], max: s[k - 1], first: ns[0] };
}

/**
 * Warm one lane on the small instance: CT_PREWARM_CALLS short calls, then CT_WARM_CALLS
 * calls of CT_WARM_Q ops. The short calls come FIRST so the kernel has run to completion
 * (its two stores after the loop have type feedback) before any long call can trigger
 * on-stack replacement. Without them the first long call is compiled mid-loop with no
 * feedback for the loop exit, and that code bails out at the end of every later call:
 * the lane then reads several times slower for whole rungs (seen on UnionFind rand).
 */
function ctWarm(kernel, obj, mask, seed) {
    const out = new Int32Array(2);
    out[1] = seed | 0;
    for (let c = 0; c < CT_PREWARM_CALLS; c++) kernel(obj, mask, CT_PREWARM_Q, out);
    for (let c = 0; c < CT_WARM_CALLS; c++) kernel(obj, mask, CT_WARM_Q, out);
}

/**
 * Build, check and time one row. The subject is referenced only from this frame, so it
 * is unreachable the moment the row returns (one subject alive at a time).
 */
function ctRunRow(member, n, K, Q, seed, now) {
    const obj = buildSubject(member, n);
    const bytes = touchedBytes(member, obj);
    if (bytes !== ctTouchedFor(member, n)) {
        throw new Error('[bench] runCurve: ' + member + ' n=' + n + ' touches ' + bytes +
            ' B, the sizing formula says ' + ctTouchedFor(member, n) + ' B');
    }
    // ArrayBuffer bytes V8 counts as live while this row's subject exists (cold: one read per row).
    const live = process.memoryUsage().arrayBuffers;
    return { bytes, live, t: ctMeasure(member, obj, n - 1, K, Q, seed, now) };
}

/**
 * Release the dropped subject now, when the process exposes gc (main re-runs itself with
 * --expose-gc). Without it V8 frees the dropped backing stores late, and several subjects'
 * bytes stay live at once (provenance.peakLiveArrayBufferBytes shows which case a run was).
 * Called between rows only, outside every timed loop.
 * @returns {boolean} true iff a collection was requested
 */
function ctCollect() {
    if (typeof globalThis.gc !== 'function') return false;
    globalThis.gc();
    return true;
}

/**
 * Time the four lanes of one row, interleaved rep by rep. The generator state of each
 * lane carries across reps through its own out[1]. A lane with any rep whose dt is not
 * a positive finite number reports the string 'n/a' (the one guard on a measured time).
 */
function ctMeasure(member, obj, mask, K, Q, seed, now) {
    const fns = [KERNELS[member].seq, KERNELS[member].rand, KEYGEN.seq, KEYGEN.rand];
    const outs = [new Int32Array(2), new Int32Array(2), new Int32Array(2), new Int32Array(2)];
    const ns = [new Float64Array(K), new Float64Array(K), new Float64Array(K), new Float64Array(K)];
    const bad = [false, false, false, false];
    for (let l = 0; l < 4; l++) outs[l][1] = seed | 0;
    for (let w = 0; w < CT_UNTIMED_REPS; w++) {
        for (let l = 0; l < 4; l++) fns[l](obj, mask, Q, outs[l]);
    }
    for (let r = 0; r < K; r++) {
        for (let l = 0; l < 4; l++) {
            const t0 = now();
            fns[l](obj, mask, Q, outs[l]);
            const t1 = now();
            const dt = t1 - t0;
            if (!(dt > 0) || !Number.isFinite(dt)) bad[l] = true;
            else ns[l][r] = dt / Q;
        }
    }
    return {
        seq: bad[0] ? NA : ctStats(ns[0]),
        rand: bad[1] ? NA : ctStats(ns[1]),
        keygenSeq: bad[2] ? NA : ctStats(ns[2]),
        keygenRand: bad[3] ? NA : ctStats(ns[3]),
    };
}

/**
 * Run the curve. Cold orchestration around the kernels; one subject alive at a time.
 * The structural fields of every row (member, op, rung, n, bytes, pages, tier, tierAlt,
 * near, reason) depend only on host + rungs + members + maxAlloc -- never on the clock.
 * @param {object} [opts]  { host, now, K, Q, rungs, maxAlloc, seed, members, preliminary, flags }
 * @returns {{ rows: object[], provenance: object }}
 */
export function runCurve(opts = {}) {
    ctCheckOpts(opts);
    const host = opts.host === undefined ? readHostCaches() : opts.host;
    if (host === null || typeof host !== 'object' || host.label === null || typeof host.label !== 'object') {
        throw new Error('[bench] runCurve: host must be a host record with a label class');
    }
    const alt = (host.alt === null || host.alt === undefined) ? null : host.alt;
    const now = opts.now === undefined ? ctNowNs : opts.now;
    if (typeof now !== 'function') throw new Error('[bench] runCurve: now must be a function');
    const K = opts.K === undefined ? CT_DEFAULT_K : opts.K;
    if (!ctIntIn(K, 1, 4096)) throw new Error('[bench] runCurve: K must be an integer in [1, 4096], got ' + String(K));
    const Q = opts.Q === undefined ? CT_DEFAULT_Q : opts.Q;
    if (!ctIntIn(Q, 1, 2 ** 30)) throw new Error('[bench] runCurve: Q must be an integer in [1, 2^30], got ' + String(Q));
    if ((K + CT_UNTIMED_REPS) * Q >= 2 ** 32) {
        throw new Error('[bench] runCurve: (K + ' + CT_UNTIMED_REPS + ') * Q must stay below 2^32, got K ' + K + ', Q ' + Q +
            ': a lane would run past the 2^32 period of the key generator and its key stream would repeat inside the run');
    }
    const seed = opts.seed === undefined ? CT_DEFAULT_SEED : opts.seed;
    if (!ctIntIn(seed, 0, 0xffffffff)) throw new Error('[bench] runCurve: seed must be a uint32, got ' + String(seed));
    const rungs = opts.rungs === undefined ? LADDER_BYTES : opts.rungs;
    if (!Array.isArray(rungs) || rungs.length === 0) throw new Error('[bench] runCurve: rungs must be a non-empty array');
    const members = opts.members === undefined ? MEMBERS : opts.members;
    if (!Array.isArray(members) || members.length === 0) throw new Error('[bench] runCurve: members must be a non-empty array');
    for (let i = 0; i < members.length; i++) ctCheckMember(members[i], 'runCurve');
    const maxAlloc = opts.maxAlloc === undefined ? ctMaxAllocFor(host, CT_DEFAULT_MAX_ALLOC) : opts.maxAlloc;
    const preliminary = opts.preliminary === undefined ? process.env.LITE_O1_HOST_QUIET !== '1' : opts.preliminary;
    if (typeof preliminary !== 'boolean') throw new Error('[bench] runCurve: preliminary must be a boolean');
    const flags = opts.flags === undefined ? [] : opts.flags;
    if (!Array.isArray(flags)) throw new Error('[bench] runCurve: flags must be an array of strings');
    // Size every row before anything is built or timed: a bad rung throws here.
    const plan = [];
    for (let m = 0; m < members.length; m++) {
        for (let r = 0; r < rungs.length; r++) plan.push(sizeFor(members[m], rungs[r], maxAlloc));
    }

    const date = new Date().toISOString();
    const wall0 = Date.now();
    const loadBefore = os.loadavg();
    const busyNode = ctBusyNodes();
    const cpus = os.cpus();

    ctWarm(KEYGEN.seq, null, CT_WARM_N - 1, seed);
    ctWarm(KEYGEN.rand, null, CT_WARM_N - 1, seed);

    const rows = [];
    // The small warm-up instance of the member being measured stays referenced for that
    // member's whole ladder. With no live instance, a collection (ours between rows, or one
    // V8 starts while the next subject's arrays are allocated) can free the member's hidden
    // class; the optimized kernels depend on it and are then discarded, and the next reps
    // run in a lower tier (seen as two slow reps at the start of every row).
    const keepAlive = [null];
    let peakLive = 0;
    for (let m = 0; m < members.length; m++) {
        const member = members[m];
        const warmN = CT_WARM_N_BY_MEMBER[member];
        keepAlive[0] = buildSubject(member, warmN);
        ctCollect(); // the previous member's instance and last subject are unreachable here
        ctWarm(KERNELS[member].seq, keepAlive[0], warmN - 1, seed);
        ctWarm(KERNELS[member].rand, keepAlive[0], warmN - 1, seed);
        for (let r = 0; r < rungs.length; r++) {
            const size = plan[m * rungs.length + r];
            if (size.n === NA) {
                rows.push({
                    member, op: CT_OPS[member], rung: rungs[r], n: NA, bytes: NA, pages: NA,
                    tier: NA, tierAlt: NA, near: NA, reason: size.reason,
                    rand: NA, seq: NA, keygenRand: NA, keygenSeq: NA,
                });
                continue;
            }
            const row = ctRunRow(member, size.n, K, Q, seed, now);
            const bytes = row.bytes;
            const t = row.t;
            if (ctPos(row.live) && row.live > peakLive) peakLive = row.live;
            ctCollect(); // the row's subject is unreachable here
            rows.push({
                member, op: CT_OPS[member], rung: rungs[r], n: size.n, bytes,
                pages: ctPos(host.pageSize) ? Math.ceil(bytes / host.pageSize) : UNKNOWN,
                tier: tierOf(bytes, host.label),
                tierAlt: alt === null ? NA : tierOf(bytes, alt),
                near: nearOf(bytes, host.label, alt),
                reason: size.reason,
                rand: t.rand, seq: t.seq, keygenRand: t.keygenRand, keygenSeq: t.keygenSeq,
            });
        }
    }

    keepAlive[0] = null;
    const usage = process.resourceUsage();
    const provenance = {
        date,
        cpu: (cpus && cpus.length > 0 && typeof cpus[0].model === 'string' && cpus[0].model !== '') ? cpus[0].model : UNKNOWN,
        platform: process.platform,
        arch: process.arch,
        host,
        node: process.version,
        loadBefore,
        loadAfter: os.loadavg(),
        busyNode,
        K, Q, seed,
        rungs: rungs.slice(),
        members: members.slice(),
        maxAlloc,
        warm: {
            preCalls: CT_PREWARM_CALLS, preQ: CT_PREWARM_Q, calls: CT_WARM_CALLS, q: CT_WARM_Q,
            n: CT_WARM_N, nByMember: CT_WARM_N_BY_MEMBER, untimedReps: CT_UNTIMED_REPS,
        },
        gcBetweenSubjects: typeof globalThis.gc === 'function',
        peakLiveArrayBufferBytes: peakLive > 0 ? peakLive : UNKNOWN,
        peakRssBytes: (usage !== null && typeof usage === 'object' && ctPos(usage.maxRSS)) ? usage.maxRSS * 1024 : UNKNOWN,
        flags: flags.slice(),
        preliminary,
        wallMs: Date.now() - wall0,
    };
    if (process.env.QUIET_LOCK_HOST !== undefined) provenance.quietLockHost = process.env.QUIET_LOCK_HOST;
    if (process.env.QUIET_LOCK_WHY !== undefined) provenance.quietLockWhy = process.env.QUIET_LOCK_WHY;
    return { rows, provenance };
}

// ---------------------------------------------------------------------------
// Markdown (pure)
// ---------------------------------------------------------------------------

function ctNs(x) {
    return typeof x === 'number' ? x.toFixed(2) : String(x);
}

function ctLane(lane, field) {
    return (lane !== null && typeof lane === 'object') ? ctNs(lane[field]) : String(lane);
}

function ctPow(x) {
    return ctIsPow2(x) ? '2^' + Math.round(Math.log2(x)) : String(x);
}

function ctBytes(x) {
    return typeof x === 'number' ? x + ' B' : String(x);
}

function ctClassLine(tag, c) {
    return '- ' + tag + ' core class: ' + String(c.name) + ' -- L1d ' + ctBytes(c.l1d) + ', L2 ' + ctBytes(c.l2) +
        ', L3 ' + ctBytes(c.l3);
}

function ctLoad(l) {
    if (!Array.isArray(l)) return String(l);
    let s = '';
    for (let i = 0; i < l.length; i++) s += (i > 0 ? ' / ' : '') + ctNs(l[i]);
    return s;
}

function ctBusyLine(b) {
    if (!Array.isArray(b)) return String(b);
    if (b.length === 0) return 'none';
    let s = '';
    for (let i = 0; i < b.length; i++) s += (i > 0 ? ', ' : '') + 'pid ' + b[i].pid + ' (' + ctNs(b[i].cpu) + '%)';
    return s;
}

/**
 * Render a runCurve result as markdown. Pure (no clock, no host read).
 * @param {{ rows: object[], provenance: object }} result
 * @returns {string}
 */
export function renderMarkdown(result) {
    const p = result.provenance;
    const host = p.host;
    const L = [];
    L.push('# lite-o1 cache-tier curve -- a measurement on this host');
    L.push('');
    L.push(p.preliminary === false
        ? '- status: QUIET-flagged -- declared by --host-quiet / LITE_O1_HOST_QUIET=1; this script does not verify it'
        : '- status: PRELIMINARY -- the host was not declared quiet for this run');
    L.push('- date: ' + p.date);
    L.push('- host: ' + p.cpu + ' (' + p.platform + ' ' + p.arch + '), cache source ' + host.source);
    L.push(ctClassLine('label', host.label));
    if (host.alt !== null && host.alt !== undefined) L.push(ctClassLine('alt', host.alt));
    else if (host.source === 'sysctl') L.push('- alt core class: n/a (the host reports one class)');
    else L.push('- alt core class: unknown (this cache source reads one core class; a second class is not ruled out)');
    L.push('- cache line ' + ctBytes(host.cacheLine) + ', page ' + ctBytes(host.pageSize) + ', RAM ' + ctBytes(host.memBytes));
    L.push('- node: ' + p.node);
    L.push('- load (1 / 5 / 15 min): before ' + ctLoad(p.loadBefore) + ', after ' + ctLoad(p.loadAfter));
    L.push('- other node processes >= ' + CT_BUSY_CPU + '% CPU at start: ' + ctBusyLine(p.busyNode));
    L.push('- K ' + p.K + ' timed reps, Q ' + p.Q + ' ops per rep, seed 0x' + (p.seed >>> 0).toString(16) +
        ', max alloc ' + ctBytes(p.maxAlloc));
    if (p.warm !== null && typeof p.warm === 'object') {
        L.push('- warm-up: ' + p.warm.preCalls + ' x ' + p.warm.preQ + ' then ' + p.warm.calls + ' x ' + p.warm.q +
            ' ops per kernel on a ' + p.warm.n + '-entry instance (RankSelect: ' +
            ((p.warm.nByMember !== null && typeof p.warm.nByMember === 'object') ? p.warm.nByMember.RankSelect : UNKNOWN) +
            ' bits), then ' + p.warm.untimedReps + ' untimed reps per rung');
    } else {
        L.push('- warm-up: ' + UNKNOWN);
    }
    L.push('- gc between subjects: ' + (p.gcBetweenSubjects === true ? 'yes (gc exposed)'
        : p.gcBetweenSubjects === false ? 'no (gc not exposed: dropped subjects are freed late, resident memory can pass max alloc)'
            : UNKNOWN));
    L.push('- live ArrayBuffer bytes, largest reading over the rows (read once per row, subject built): ' +
        ctBytes(p.peakLiveArrayBufferBytes === undefined ? UNKNOWN : p.peakLiveArrayBufferBytes));
    L.push('- peak resident set of the process: ' + ctBytes(p.peakRssBytes === undefined ? UNKNOWN : p.peakRssBytes) +
        ' (resident pages can include blocks already handed back to the allocator)');
    L.push('- flags: ' + (Array.isArray(p.flags) ? (p.flags.length === 0 ? '(none)' : p.flags.join(' ')) : UNKNOWN));
    if (p.quietLockHost !== undefined || p.quietLockWhy !== undefined) {
        L.push('- quiet lock: host ' + String(p.quietLockHost) + ', why ' + String(p.quietLockWhy));
    }
    L.push('- wall: ' + (typeof p.wallMs === 'number' ? (p.wallMs / 1000).toFixed(1) + ' s' : UNKNOWN));
    L.push('');
    L.push('Unit: ns/op (median of K reps unless the column says otherwise). `tier` is labelled from the label');
    L.push('core class, `tierAlt` from the alt class; `n/a` and `unknown` are strings, not zeros.');

    const order = [];
    for (let i = 0; i < result.rows.length; i++) {
        if (!order.includes(result.rows[i].member)) order.push(result.rows[i].member);
    }
    for (let m = 0; m < order.length; m++) {
        let first = true;
        for (let i = 0; i < result.rows.length; i++) {
            const r = result.rows[i];
            if (r.member !== order[m]) continue;
            if (first) {
                first = false;
                L.push('');
                L.push('## ' + r.member + '.' + r.op);
                L.push('');
                L.push('| target | n | bytes | pages | tier | tierAlt | near | seq median | rand median | rand min | rand max | rand first | keygen seq | keygen rand |');
                L.push('|---:|---:|---:|---:|:---|:---|:---|---:|---:|---:|---:|---:|---:|---:|');
            }
            L.push('| ' + ctPow(r.rung) + ' | ' + (r.reason === 'ok' ? ctPow(r.n) : String(r.n) + ' (' + r.reason + ')') +
                ' | ' + String(r.bytes) + ' | ' + String(r.pages) + ' | ' + r.tier + ' | ' + r.tierAlt + ' | ' + r.near +
                ' | ' + ctLane(r.seq, 'median') + ' | ' + ctLane(r.rand, 'median') + ' | ' + ctLane(r.rand, 'min') +
                ' | ' + ctLane(r.rand, 'max') + ' | ' + ctLane(r.rand, 'first') + ' | ' + ctLane(r.keygenSeq, 'median') +
                ' | ' + ctLane(r.keygenRand, 'median') + ' |');
        }
    }

    L.push('');
    L.push('## EXCLUDED (' + Object.keys(EXCLUDED).length + ' members, no curve here)');
    L.push('');
    const classes = Object.keys(CT_EXCLUDED_WHY);
    for (let c = 0; c < classes.length; c++) {
        const names = [];
        for (const name of Object.keys(EXCLUDED)) if (EXCLUDED[name] === classes[c]) names.push(name);
        L.push('- ' + classes[c] + ' (' + names.length + '): ' + names.join(', ') + ' -- ' + CT_EXCLUDED_WHY[classes[c]] + '.');
    }

    L.push('');
    L.push('## Reading notes');
    L.push('');
    L.push('- These rows are measurements on the host named above, with the load shown; nothing in this script');
    L.push('  compares a time against a threshold, and another host or another run gives other numbers.');
    L.push('- ns/op is THROUGHPUT with independent keys: out-of-order execution overlaps cache misses, so a row');
    L.push('  can sit below one miss latency. It is not a miss-latency measurement.');
    L.push('- TLB: `pages` counts the pages the touched bytes span (page size ' + ctBytes(host.pageSize) + '). TLB reach is a');
    L.push('  second cliff inside a cache tier; TLB sizes are not read here: unknown.');
    L.push('- P / E cores: the process may migrate between core classes during a run. `near` = class-split marks');
    L.push('  the rows the two classes label differently.');
    L.push('- A shared L2 is not all this process\'s: `near` = edge marks rows within a factor of two of a');
    L.push('  label-class boundary; read rand min / max and the busy-node line with them.');
    L.push('- JIT tier-up: `rand first` is the first timed rep after the warm phase, shown so a slow first rep is visible.');
    L.push('  A row whose rand max sits far above its rand median can have had reps in a lower JIT tier, on a busy core, or after a core-class migration.');
    L.push('- CuckooMap.has: the hash scatters keys, so the sequential lane is not sequential in memory. Its key order');
    L.push('  still repeats every n ops while the random lane does not repeat, so the two lanes can sit far apart at');
    L.push('  small n for a reason that is not cache behaviour.');
    L.push('- UnionFind.find on the flattened star: path halving writes a same-value word per call (a store, not only loads).');
    L.push('- The two lanes differ by more than memory order at every rung, the smallest included: the random key costs');
    L.push('  more to generate (the keygen lanes), and an op with key-dependent branches (the CuckooMap.has slot scan, the');
    L.push('  RankSelect.rank1 in-block walk) predicts differently per lane. Read a tier effect down a column, not across lanes.');
    L.push('- 100% hits: every key is present and every bit is set, so no lane carries a hit / miss branch.');
    L.push('- The random key is the top k bits of a 32-bit LCG state with period 2^32, so the stream does not repeat');
    L.push('  inside a run.');
    L.push('- keygen lanes are the cost of the key stream alone: reported, never subtracted.');
    L.push('');
    return L.join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const CT_FLAGS = Object.freeze(['--out', '--deep', '--seed', '--host-quiet']);

function ctParseFlags(argv) {
    const f = { out: null, deep: false, seed: CT_DEFAULT_SEED, hostQuiet: false, given: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--deep') { f.deep = true; f.given.push(a); continue; }
        if (a === '--host-quiet') { f.hostQuiet = true; f.given.push(a); continue; }
        if (a === '--out' || a === '--seed') {
            if (i + 1 >= argv.length) throw new Error('[bench] ' + a + ' needs a value');
            const v = argv[++i];
            if (a === '--out') {
                f.out = v;
            } else {
                if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(v) || !ctIntIn(Number(v), 0, 0xffffffff)) {
                    throw new Error('[bench] --seed must be a uint32, got ' + v);
                }
                f.seed = Number(v);
            }
            f.given.push(a, v);
            continue;
        }
        throw new Error('[bench] unknown flag ' + a + ctHint(a, CT_FLAGS));
    }
    return f;
}

function main(argv) {
    let f;
    try {
        f = ctParseFlags(argv);
    } catch (e) {
        process.stderr.write(e.message + '\n');
        process.exitCode = 2;
        return;
    }
    // Re-run once with --expose-gc (the Bench.mjs child idiom) so each dropped subject is
    // released before the next one is built. The env mark stops a second re-run.
    if (typeof globalThis.gc !== 'function' && process.env.LITE_O1_CACHETIER_REEXEC !== '1') {
        const r = spawnSync(process.execPath, process.execArgv.concat(['--expose-gc', THIS_FILE], argv), {
            stdio: 'inherit',
            env: Object.assign({}, process.env, { LITE_O1_CACHETIER_REEXEC: '1' }),
        });
        if (r.error !== undefined && r.error !== null) {
            process.stderr.write('[bench] could not re-run with --expose-gc: ' + String(r.error.message || r.error) + '\n');
            process.exitCode = 1;
            return;
        }
        process.exitCode = typeof r.status === 'number' ? r.status : 1;
        return;
    }
    const host = readHostCaches();
    const result = runCurve({
        host,
        K: CT_DEFAULT_K,
        Q: f.deep ? CT_DEEP_Q : CT_DEFAULT_Q,
        rungs: f.deep ? LADDER_BYTES.concat([CT_DEEP_RUNG]) : LADDER_BYTES.slice(),
        maxAlloc: ctMaxAllocFor(host, f.deep ? CT_DEEP_MAX_ALLOC : CT_DEFAULT_MAX_ALLOC),
        seed: f.seed,
        preliminary: !(f.hostQuiet || process.env.LITE_O1_HOST_QUIET === '1'),
        flags: f.given,
    });
    process.stdout.write(renderMarkdown(result));
    if (f.out !== null) {
        writeFileSync(f.out, JSON.stringify({ members: MEMBERS, excluded: EXCLUDED, ladder: LADDER_BYTES, ...result }, null, 2) + '\n');
    }
}

// Guard: run the CLI only when this file is the process entry point (the Bench.mjs idiom).
const isMain = process.argv[1] === THIS_FILE;
if (isMain) main(process.argv.slice(2));
