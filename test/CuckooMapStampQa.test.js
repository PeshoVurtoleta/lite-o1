/**
 * @zakkster/lite-o1 -- CuckooMap stamped clear, QA boundary groups (B1-qa, node:test).
 *
 * Independent boundary oracle written from SPEC-B1 (L1-L5, Rules, ASSERTIONS). It covers what
 * test/CuckooMapStamp.test.js (A1-A3, restore path) leaves to the parity fuzz. Each check is a
 * `scenario(Ctor) -> failures[]`: the live build must return [] and each named mutant (ONE exact
 * single-match substitution on the live O1.js TEXT, written to an mkdtemp O1.mjs) must return >= 1.
 *
 * Scenario   what it drives                                                        killed mutants
 *   G1e   eviction chain whose free slot is a STALE NONZERO stamp                  QE
 *   G1r   forced re-seed (9 full colliders) over stale stamps of two epochs        QR
 *   G1p   _place called over stale stamps (PRIVATE-CALL seam, see below)           QP0, QP1
 *   G1x   total re-seed failure with leftovers in BOTH tables (review r2 nits)     QX8, QX4
 *   G2    wrap bound with LIVE entries, public surface at 0xfffe / 0xffff  QW, QU
 *   G3    capacity 1: set / update / delete / clear / ceiling reject / wrap        QW
 *   G4fe  two clears (the first WRAPS) + sets inside one forEach, mid-walk         QF
 *   G4it  the same through the iterator, between next() calls                      QI
 *   G5    same key: delete-clear-set, set-clear-set, set-delete-set, delete of an
 *         absent key after a clear; key stale in table 0, table 1, and BOTH        QS0, QS1, QD0, QD1
 *   G6    clear() on an EMPTY map x3; x3 from 0xfffe (max, 1 + refill, 2)      QW
 *   G7    key / value boundary matrix across clears                                PARITY-ONLY
 *   G8    capacity 1, the wrap by 65535 PUBLIC clears (no _epoch write)            QW, QU
 * PARITY-ONLY = public surface only; equals the pre-B1 build by design (passes on FROZEN).
 *
 * Mutants (anchors are in MUTANTS below; count !== 1 or a no-op substitution fails the test):
 *   QE   _evict free-slot test by truthiness              QR   _reseed snapshot by truthiness
 *   QS0  set() table-0 scan by truthiness                 QS1  set() table-1 scan by truthiness
 *   QD0  delete() table-0 test by truthiness              QD1  delete() table-1 test by truthiness
 *   QP0  _place table-0 free test by truthiness           QP1  _place table-1 free test by truthiness
 *   QW   clear() wraps one clear early (>= MAX - 1)       QU   stamp column narrowed to Uint8Array (below the epoch range)
 *   QF   forEach hoists the epoch (= M4 text)             QI   iterator hoists the epoch (= M5 text)
 *   QX8  restore fill clears table 0 only                 QX4  restore leaves _seed2 from the last try
 *
 * Seams (the same two test/CuckooMapStamp.test.js uses, plus one direct call):
 *   - m._epoch is written only UPWARD and only while size === 0.
 *   - G1x: an instance-level _place stub fails one placement of each of the 32 seed tries, then
 *     _reseed is called directly (no public op reaches a total failure).
 *   - G1p calls m._place directly. Through the public surface QP0 / QP1 are EQUIVALENT mutants:
 *     _place runs only after _reseed's stamp.fill(0), where every stamp is 0 or the epoch. G1p pins
 *     the SPEC Rules line ("tests === epoch / !== epoch, never truthiness"), not reachable behaviour.
 * Collisions are built with a white-box hash replica (as test/CuckooMap.test.js does); every
 * construction asserts its slot coverage, so a drifted replica fails loudly, never vacuously.
 * Expected values come from the spec or from independent scans of _stamp / _keys / _vals.
 *
 * LITE_O1_CUSTAMP_SRC=<path>  test another O1 build (resolved against cwd; a missing file FAILS).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SRC_ENV = process.env.LITE_O1_CUSTAMP_SRC;
const SRC = SRC_ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), SRC_ENV);
if (!existsSync(SRC)) throw new Error('[CuckooMapStampQa] LITE_O1_CUSTAMP_SRC file not found: ' + SRC); // fail closed
const SRC_TEXT = readFileSync(SRC, 'utf8');
if (SRC_ENV !== undefined) {
    console.log('[CuckooMapStampQa] SRC ' + SRC + ' sha256/8 ' + createHash('sha256').update(SRC_TEXT).digest('hex').slice(0, 8));
}
const LIVE = (await import(pathToFileURL(SRC).href)).CuckooMap;
if (typeof LIVE !== 'function') throw new Error('[CuckooMapStampQa] no CuckooMap export in ' + SRC);

const EPOCH_MAX = 0xffff; // 2^16 - 1 (U1)
const hex = (n) => (Number(n) < 0 ? '-0x' + (-Number(n)).toString(16) : '0x' + Number(n).toString(16));

// ---------------------------------------------------------------- helpers
function mulberry32(a) { // seeded 32-bit-exact PRNG
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function snap(col) { return col.slice(); }
function sameCol(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}
function sameSeq(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}
function guard(fn, name, failures) { // a scenario that throws is a failure, not a crash
    try { fn(); } catch (e) { failures.push(name + ': threw ' + (e && e.message ? e.message : String(e))); }
}
function countEq(col, v) { let n = 0; for (let i = 0; i < col.length; i++) if (col[i] === v) n++; return n; }
function scanLive(m) { // independent liveness scan: slot indices with stamp === epoch, in slot order
    const st = m._stamp, e = m._epoch, out = [];
    for (let i = 0; i < st.length; i++) if (st[i] === e) out.push(i);
    return out;
}
function liveAbove(m, cursor) {
    const st = m._stamp, e = m._epoch, out = [];
    for (let i = cursor + 1; i < st.length; i++) if (st[i] === e) out.push(i);
    return out;
}
function checkEpoch(m, tag, F) {
    const e = m._epoch;
    if (!Number.isInteger(e) || e < 1 || e > EPOCH_MAX) F.push(tag + ': _epoch ' + String(e) + ' outside [1, 0xffff]');
}
// Full state check: size, slot scan, public reads, and the three walks against the slot scan.
function checkState(m, oracle, absent, tag, F) {
    checkEpoch(m, tag, F);
    if (m.size !== oracle.size) F.push(tag + ': size ' + m.size + ' !== ' + oracle.size);
    const slots = scanLive(m);
    if (slots.length !== oracle.size) F.push(tag + ': ' + slots.length + ' live stamps !== ' + oracle.size);
    const seen = new Set();
    let wrong = 0, dup = 0;
    const exp = [];
    for (const i of slots) {
        const k = m._keys[i], v = m._vals[i];
        if (seen.has(k)) dup++;
        seen.add(k);
        if (!oracle.has(k) || !Object.is(oracle.get(k), v)) wrong++;
        exp.push(k, v);
    }
    if (dup !== 0) F.push(tag + ': ' + dup + ' keys live in more than one slot');
    if (wrong !== 0) F.push(tag + ': ' + wrong + ' live slots hold a key / value the oracle does not');
    let miss = 0, ghost = 0;
    for (const [k, v] of oracle) if (m.has(k) !== true || !Object.is(m.get(k), v)) miss++;
    for (const k of absent) if (m.has(k) !== false || m.get(k) !== undefined) ghost++;
    if (miss !== 0) F.push(tag + ': ' + miss + ' of ' + oracle.size + ' expected keys missing or wrong value');
    if (ghost !== 0) F.push(tag + ': ' + ghost + ' of ' + absent.length + ' absent (pre-clear / deleted) keys present');
    const fe = [], sp = [], man = [];
    m.forEach((k, v) => { fe.push(k, v); });
    for (const e of [...m]) sp.push(e[0], e[1]);
    const it = m[Symbol.iterator]();
    for (let r = it.next(); !r.done; r = it.next()) man.push(r.value[0], r.value[1]);
    if (!sameSeq(fe, exp)) F.push(tag + ': forEach visited ' + (fe.length / 2) + ', slot scan has ' + (exp.length / 2) + ' (or order differs)');
    if (!sameSeq(sp, exp)) F.push(tag + ': [...m] yielded ' + (sp.length / 2) + ', slot scan has ' + (exp.length / 2) + ' (or order differs)');
    if (!sameSeq(man, exp)) F.push(tag + ': manual next() yielded ' + (man.length / 2) + ', slot scan has ' + (exp.length / 2) + ' (or order differs)');
}

// WHITE-BOX hash replica (the same bits as the hash written out in O1.js CuckooMap _h1, _h2 and
// _evict, and as _cuFmix32, which mixes the seeds). Used ONLY to build colliding inputs;
// every construction below asserts the slot coverage it relies on.
function fmix32(h) {
    h = h ^ (h >>> 16);
    h = Math.imul(h, 0x85ebca6b);
    h = h ^ (h >>> 13);
    h = Math.imul(h, 0xc2b2ae35);
    h = h ^ (h >>> 16);
    return h | 0;
}
function cuHash(key, seed) {
    let neg = 0, a = key;
    if (a < 0) { a = -a; neg = 1; }
    const lo = a >>> 0;
    const hi = (a - lo) / 4294967296;
    let h = fmix32((seed ^ lo) | 0);
    h = (h ^ Math.imul(hi | 0, 0x9e3779b1)) ^ neg;
    return fmix32(h | 0);
}
const seed2Of = (seed) => fmix32((seed ^ 0x85ebca6b) | 0);
const classCache = new Map();
// want = [[h1, h2, n], ...] -> one key array per entry (keys 1, 2, 3, ... in ascending order).
function classKeys(B, seed, want) {
    const id = B + '/' + seed + '/' + JSON.stringify(want);
    if (classCache.has(id)) return classCache.get(id);
    const s1 = seed | 0, s2 = seed2Of(s1), mask = B - 1;
    const out = want.map(() => []);
    let open = want.length;
    for (let k = 1; k < 4000000 && open > 0; k++) {
        const a = cuHash(k, s1) & mask, b = cuHash(k, s2) & mask;
        for (let w = 0; w < want.length; w++) {
            if (want[w][0] === a && want[w][1] === b && out[w].length < want[w][2]) {
                out[w].push(k);
                if (out[w].length === want[w][2]) open--;
                break;
            }
        }
    }
    if (open !== 0) throw new Error('classKeys: search exhausted');
    classCache.set(id, out);
    return out;
}
// n keys sharing ONE (h1, h2) pair (any pair), keys ascending from 1.
function colliders(B, seed, n) {
    const id = 'c/' + B + '/' + seed + '/' + n;
    if (classCache.has(id)) return classCache.get(id);
    const s1 = seed | 0, s2 = seed2Of(s1), mask = B - 1, bins = new Map();
    for (let k = 1; k < 4000000; k++) {
        const key = (cuHash(k, s1) & mask) * B + (cuHash(k, s2) & mask);
        let arr = bins.get(key);
        if (!arr) { arr = []; bins.set(key, arr); }
        arr.push(k);
        if (arr.length >= n) { classCache.set(id, arr); return arr; }
    }
    throw new Error('colliders: search exhausted');
}
// B = 2 geometry (capacity 8..14): 16 slots, table 0 = buckets at 0..3 / 4..7, table 1 = 8..11 / 12..15, cap 14.
const SEED2 = 7;
function expectStamps(m, from, to, v, tag, F) {
    for (let i = from; i < to; i++) if (m._stamp[i] !== v) { F.push(tag + ': coverage, _stamp[' + i + '] is ' + m._stamp[i] + ', expected ' + v); return; }
}

// ---------------------------------------------------------------- G1e: eviction over a stale slot
function scenarioG1e(Ctor) {
    const F = [], tag = 'G1e';
    guard(() => {
        const [c00, c11, c01] = classKeys(2, SEED2, [[0, 0, 12], [1, 1, 8], [0, 1, 1]]);
        const P = c00.slice(0, 8), X = c00.slice(8, 12), Y = c11, K = c01[0];
        const m = new Ctor(8, SEED2);
        if (m._stamp.length !== 16 || m.capacity !== 14) F.push(tag + ': geometry ' + m._stamp.length + ' slots / capacity ' + m.capacity + ', expected 16 / 14');
        for (let i = 0; i < 8; i++) m.set(P[i], 100 + i);
        expectStamps(m, 0, 4, 1, tag + ' pre', F); expectStamps(m, 8, 12, 1, tag + ' pre', F);
        expectStamps(m, 4, 8, 0, tag + ' pre', F); expectStamps(m, 12, 16, 0, tag + ' pre', F);
        m.clear();
        const oracle = new Map();
        for (let i = 0; i < 4; i++) { m.set(X[i], 200 + i); oracle.set(X[i], 200 + i); }
        for (let i = 0; i < 8; i++) { m.set(Y[i], 300 + i); oracle.set(Y[i], 300 + i); }
        expectStamps(m, 0, 8, 2, tag + ' mid', F); expectStamps(m, 12, 16, 2, tag + ' mid', F);
        expectStamps(m, 8, 12, 1, tag + ' mid (stale nonzero)', F);
        if (m.size !== 12) F.push(tag + ': setup size ' + m.size + ' !== 12');
        const seed0 = m.seed;
        // Both home buckets of K are full of LIVE entries -> _evict. The resident kicked from slot 0
        // (X[0]) hops to its table-1 bucket, slots 8..11, all STALE: the first of them is free.
        m.set(K, 777); oracle.set(K, 777);
        if (m.seed !== seed0) F.push(tag + ': the eviction re-seeded (a stale slot one hop away was not free)');
        if (m._epoch !== 2) F.push(tag + ': _epoch ' + m._epoch + ' !== 2');
        checkState(m, oracle, P, tag, F);
        if (!(m._stamp[0] === 2 && m._keys[0] === K)) F.push(tag + ': slot 0 does not hold the new key');
        if (!(m._stamp[8] === 2 && m._keys[8] === X[0] && m._vals[8] === 200)) F.push(tag + ': the kicked resident is not in stale slot 8');
        expectStamps(m, 9, 12, 1, tag + ' post (untouched stale)', F);
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G1r: forced re-seed over stale stamps
function scenarioG1r(Ctor) {
    const F = [], tag = 'G1r';
    guard(() => {
        const m = new Ctor(300, 42); // 64 buckets per table, 512 slots, cap 460
        if (m._stamp.length !== 512) F.push(tag + ': _stamp.length ' + m._stamp.length + ' !== 512');
        const gone = [];
        for (let i = 0; i < 200; i++) { m.set(3000000 + i, i); gone.push(3000000 + i); }
        m.clear();
        for (let i = 0; i < 100; i++) { m.set(4000000 + i, i); gone.push(4000000 + i); }
        m.clear();
        if (m._epoch !== 3) F.push(tag + ': _epoch ' + m._epoch + ' !== 3 after two clears');
        const s1 = countEq(m._stamp, 1), s2 = countEq(m._stamp, 2);
        if (s1 === 0 || s2 !== 100) F.push(tag + ': coverage, stale stamps 1 x' + s1 + ' / 2 x' + s2 + ' (need > 0 / 100)');
        const oracle = new Map();
        for (let i = 0; i < 120; i++) { m.set(5000000 + i, -(5000000 + i)); oracle.set(5000000 + i, -(5000000 + i)); }
        const col = colliders(64, 42, 9);
        for (let i = 0; i < 8; i++) { m.set(col[i], col[i] + 0.5); oracle.set(col[i], col[i] + 0.5); }
        const seedBefore = m.seed;
        if (m.size !== 128) F.push(tag + ': setup size ' + m.size + ' !== 128');
        m.set(col[8], col[8] + 0.5); oracle.set(col[8], col[8] + 0.5); // 9th full collider: MaxLoop -> re-seed
        if (m.seed === seedBefore) F.push(tag + ': coverage, the 9th collider did not force a re-seed');
        if (m._epoch !== 3) F.push(tag + ': _epoch moved to ' + m._epoch + ' across the re-seed');
        const live = countEq(m._stamp, 3), zero = countEq(m._stamp, 0);
        if (live + zero !== 512) F.push(tag + ': ' + (512 - live - zero) + ' stamps outside {0, epoch} after the re-seed');
        checkState(m, oracle, gone, tag, F);
        // and the map keeps working over the re-seeded table
        for (let i = 0; i < 40; i++) { if (m.delete(5000000 + i) !== true) F.push(tag + ': post-re-seed delete missed'); oracle.delete(5000000 + i); gone.push(5000000 + i); }
        m.clear();
        for (const k of oracle.keys()) gone.push(k);
        checkState(m, new Map(), gone, tag + ' after clear', F);
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G1p: _place over stale stamps (private call)
function scenarioG1p(Ctor) {
    const F = [], tag = 'G1p';
    guard(() => {
        const [c00, c01] = classKeys(2, SEED2, [[0, 0, 13], [0, 1, 1]]);
        // table 0: the home bucket holds 4 STALE stamps -> they are free, the key lands on slot 0
        const a = new Ctor(8, SEED2);
        if (typeof a._place !== 'function') { F.push(tag + ': no _place method'); return; }
        for (let i = 0; i < 4; i++) a.set(c00[i], i);
        a.clear();
        expectStamps(a, 0, 4, 1, tag + ' t0 pre (stale nonzero)', F);
        const r0 = a._place(c01[0], 5);
        if (r0 !== true) F.push(tag + ' t0: _place returned ' + String(r0));
        if (!(a._stamp[0] === 2 && a._keys[0] === c01[0] && a._vals[0] === 5)) F.push(tag + ' t0: the key is not on stale slot 0 (stale stamp treated as occupied)');
        expectStamps(a, 1, 4, 1, tag + ' t0 post', F);
        checkState(a, new Map([[c01[0], 5]]), c00.slice(0, 4), tag + ' t0', F);
        // table 1: table-0 bucket full of LIVE entries, table-1 bucket holds 4 STALE stamps -> slot 8
        const b = new Ctor(8, SEED2);
        for (let i = 0; i < 8; i++) b.set(c00[i], i);
        b.clear();
        const oracle = new Map();
        for (let i = 8; i < 12; i++) { b.set(c00[i], i); oracle.set(c00[i], i); }
        expectStamps(b, 0, 4, 2, tag + ' t1 pre', F); expectStamps(b, 8, 12, 1, tag + ' t1 pre (stale nonzero)', F);
        const r1 = b._place(c00[12], 9); oracle.set(c00[12], 9);
        if (r1 !== true) F.push(tag + ' t1: _place returned ' + String(r1));
        if (!(b._stamp[8] === 2 && b._keys[8] === c00[12] && b._vals[8] === 9)) F.push(tag + ' t1: the key is not on stale slot 8 (stale stamp treated as occupied)');
        if (b._keys[0] !== c00[8]) F.push(tag + ' t1: the table-0 resident of slot 0 was displaced');
        checkState(b, oracle, c00.slice(0, 8), tag + ' t1', F);
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G1x: total re-seed failure, both tables
// Same seam as test/CuckooMapStamp.test.js scenarioRESTORE, with a wider leftover: the forced failure comes
// at placement 181 of each try, when the second table already holds live entries (asserted).
function scenarioG1x(Ctor) {
    const F = [], tag = 'G1x';
    guard(() => {
        const m = new Ctor(300, 11);
        const gone = [];
        for (let i = 0; i < 150; i++) { m.set(7000000 + i, i); gone.push(7000000 + i); }
        m.clear(); // epoch 2, 150 stale stamps
        const oracle = new Map();
        for (let i = 0; i < 200; i++) { m.set(i * 13 + 5, i); oracle.set(i * 13 + 5, i); }
        const seed0 = m.seed, seed2_0 = m._seed2, e0 = m._epoch, real = m._place, fourB = m._fourB;
        let last = null, attempts = 0, n = 0, forced = 0, t2AtLastFail = -1;
        m._place = function (k, v) {
            if (this._seed !== last) { last = this._seed; attempts++; n = 0; }
            n++;
            if (attempts <= 32 && n === 181) {
                forced++;
                t2AtLastFail = 0;
                for (let i = fourB; i < this._stamp.length; i++) if (this._stamp[i] === this._epoch) t2AtLastFail++;
                return false;
            }
            return real.call(this, k, v);
        };
        let threw = '';
        try { m._reseed(999999, 999999, 1); } catch (e) { threw = String(e && e.message); }
        delete m._place;
        if (forced !== 32) F.push(tag + ': forced ' + forced + ' failures !== 32 (total failure not driven)');
        if (!(t2AtLastFail > 0)) F.push(tag + ': coverage, no live entry in the second table at the last forced failure (' + t2AtLastFail + ')');
        if (!/^\[lite-o1\].*could not place key/.test(threw)) F.push(tag + ': expected a [lite-o1] "could not place key" throw, got: ' + threw);
        if (m.seed !== seed0) F.push(tag + ': seed not restored');
        if (m._seed2 !== seed2_0) F.push(tag + ': _seed2 not restored');
        if (m._epoch !== e0) F.push(tag + ': _epoch moved');
        const live = countEq(m._stamp, m._epoch), zero = countEq(m._stamp, 0);
        if (live + zero !== m._stamp.length) F.push(tag + ': ' + (m._stamp.length - live - zero) + ' stamps outside {0, epoch}');
        gone.push(999999);
        checkState(m, oracle, gone, tag, F);
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G2: wrap bound with live entries
function scenarioG2(Ctor) {
    const F = [], tag = 'G2';
    guard(() => {
        const m = new Ctor(300, 7);
        const seed0 = m.seed;
        if (m._epoch !== 1 || m.size !== 0) F.push(tag + ': fresh map _epoch ' + m._epoch + ' / size ' + m.size);
        m._epoch = EPOCH_MAX - 1; // seam: upward, size 0
        const A = new Map();
        for (let i = 0; i < 150; i++) { m.set(i * 3 + 1, i); A.set(i * 3 + 1, i); }
        checkState(m, A, [0, 2, -1], tag + ' live at 0xfffe', F);
        if (countEq(m._stamp, EPOCH_MAX - 1) !== 150) F.push(tag + ': ' + countEq(m._stamp, EPOCH_MAX - 1) + ' slots hold stamp 0xfffe, expected 150');
        const sS = snap(m._stamp), sK = snap(m._keys), sV = snap(m._vals);
        m.clear();
        if (m._epoch !== EPOCH_MAX) F.push(tag + ': clear() from 0xfffe landed on ' + hex(m._epoch) + ', expected 0xffff');
        if (!sameCol(sS, m._stamp)) F.push(tag + ': clear() to 0xffff wrote _stamp (refill one clear early)');
        if (!sameCol(sK, m._keys) || !sameCol(sV, m._vals)) F.push(tag + ': clear() wrote _keys / _vals');
        checkState(m, new Map(), [...A.keys()], tag + ' empty at 0xffff', F);
        // ---- the whole public surface with the epoch AT the bound
        const Bm = new Map();
        const ints = [-1, 0, 1, 2 ** 30, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 1, -(2 ** 53 - 1), -(2 ** 31), -(2 ** 32)];
        for (let j = 0; j < ints.length; j++) { if (m.set(ints[j], j + 0.5) !== m) F.push(tag + ': set did not return the map'); Bm.set(ints[j], j + 0.5); }
        for (let i = 100; i < 240; i++) { m.set(i * 3 + 1, -i); Bm.set(i * 3 + 1, -i); } // 100..149 re-set pre-clear keys
        for (let i = 100; i < 110; i++) { m.set(i * 3 + 1, i + 0.25); Bm.set(i * 3 + 1, i + 0.25); } // updates
        m.set(-0, 42); Bm.set(0, 42); // -0 aliases key 0: an update
        for (let i = 200; i < 220; i++) { if (m.delete(i * 3 + 1) !== true) F.push(tag + ': delete of a live key returned false at the bound'); Bm.delete(i * 3 + 1); }
        if (m.delete(4) !== false) F.push(tag + ': delete of a pre-clear key returned true at the bound');
        if (m.delete(601) !== false) F.push(tag + ': second delete of the same key returned true'); // 601 = key of i 200
        if (m._epoch !== EPOCH_MAX) F.push(tag + ': _epoch moved to ' + hex(m._epoch) + ' during set / delete at the bound');
        const absentB = [...A.keys()].filter((k) => !Bm.has(k));
        for (let i = 200; i < 220; i++) absentB.push(i * 3 + 1);
        checkState(m, Bm, absentB, tag + ' live at 0xffff', F);
        if (countEq(m._stamp, EPOCH_MAX) !== Bm.size) F.push(tag + ': ' + countEq(m._stamp, EPOCH_MAX) + ' slots hold stamp 0xffff, expected ' + Bm.size);
        // ---- the clear that would pass the bound
        m.clear();
        if (m._epoch !== 1) F.push(tag + ': _epoch ' + hex(m._epoch) + ' !== 1 after the wrap');
        if (countEq(m._stamp, 0) !== m._stamp.length) F.push(tag + ': ' + (m._stamp.length - countEq(m._stamp, 0)) + ' stamps nonzero after the wrap');
        checkState(m, new Map(), [...A.keys(), ...Bm.keys()], tag + ' after the wrap', F);
        // ---- normal work at epoch 1, vs a Map oracle
        const oracle = new Map(), rnd = mulberry32(0x51A7E);
        let bad = 0, moved = 0;
        for (let i = 0; i < 3000; i++) {
            const k = Math.floor(rnd() * 300) - 50, r = rnd();
            if (r < 0.55) { if (m.set(k, i) !== m) bad++; oracle.set(k, i); }
            else if (r < 0.8) { if (m.delete(k) !== oracle.delete(k)) bad++; }
            else if (m.has(k) !== oracle.has(k) || !Object.is(m.get(k), oracle.get(k))) bad++;
            if (m.size !== oracle.size) bad++;
            if (m._epoch !== 1) moved++;
        }
        if (bad !== 0) F.push(tag + ': ' + bad + ' divergences from the Map oracle at epoch 1');
        if (moved !== 0) F.push(tag + ': _epoch left 1 during ' + moved + ' set / delete / get steps');
        if (m.seed !== seed0) F.push(tag + ': coverage, the run re-seeded (meant to be re-seed-free)');
        const absentC = [];
        for (let k = -50; k < 250; k++) if (!oracle.has(k)) absentC.push(k);
        checkState(m, oracle, absentC, tag + ' churn at epoch 1', F);
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G3: capacity 1
function scenarioG3(Ctor) {
    const F = [], tag = 'G3';
    const litRange = (fn) => { try { fn(); } catch (e) { return e instanceof RangeError && /^\[lite-o1\]/.test(e.message); } return false; };
    const litType = (fn) => { try { fn(); } catch (e) { return e instanceof TypeError && /^\[lite-o1\]/.test(e.message); } return false; };
    guard(() => {
        const m = new Ctor(1); // ceil(10 / 72) = 1 bucket per table: 8 slots, capacity floor(0.9 * 8) = 7
        if (m._stamp.length !== 8 || m.capacity !== 7) F.push(tag + ': geometry ' + m._stamp.length + ' slots / capacity ' + m.capacity + ', expected 8 / 7');
        if (m._epoch !== 1 || countEq(m._stamp, 0) !== 8) F.push(tag + ': fresh map is not epoch 1 with 8 dead stamps');
        const o = new Map();
        m.set(5, 50); o.set(5, 50); checkState(m, o, [0, 6], tag + ' set', F);
        m.set(5, 51); o.set(5, 51); checkState(m, o, [0, 6], tag + ' update', F);
        if (m.delete(5) !== true) F.push(tag + ': delete returned false'); o.delete(5);
        if (m.delete(5) !== false) F.push(tag + ': duplicate delete returned true');
        checkState(m, o, [5], tag + ' delete', F);
        if (countEq(m._stamp, 0) !== 8) F.push(tag + ': delete left a nonzero stamp');
        // rejectAtCeiling: fill to 7, then every refusal is a byte-identical no-op
        const rejectAtCeiling = (label, newKey) => {
            const sS = snap(m._stamp), sK = snap(m._keys), sV = snap(m._vals), e = m._epoch, sz = m.size;
            if (!litRange(() => m.set(newKey, 1))) F.push(label + ': set past the ceiling did not throw a [lite-o1] RangeError');
            for (const bk of [null, undefined, NaN, 2 ** 53, 1.5, '1']) if (!litType(() => m.set(bk, 1))) F.push(label + ': set(' + String(bk) + ', 1) did not throw a [lite-o1] TypeError');
            for (const bv of [NaN, undefined, null]) if (!litType(() => m.set(newKey, bv))) F.push(label + ': set(k, ' + String(bv) + ') did not throw a [lite-o1] TypeError');
            for (const bk of [null, undefined, NaN, 2 ** 53]) {
                if (m.get(bk) !== undefined || m.has(bk) !== false || m.delete(bk) !== false) F.push(label + ': get / has / delete(' + String(bk) + ') is not undefined / false / false');
            }
            if (m.size !== sz || m._epoch !== e || !sameCol(sS, m._stamp) || !sameCol(sK, m._keys) || !sameCol(sV, m._vals)) F.push(label + ': a rejected call changed size / epoch / columns');
        };
        for (let k = 0; k < 7; k++) { m.set(k, k + 0.5); o.set(k, k + 0.5); }
        checkState(m, o, [7, 100], tag + ' full at epoch 1', F);
        rejectAtCeiling(tag + ' reject at epoch 1', 100);
        m.set(0, 99); o.set(0, 99); // an update at the ceiling is allowed
        checkState(m, o, [7, 100], tag + ' update at the ceiling', F);
        const sS = snap(m._stamp);
        m.clear();
        if (m._epoch !== 2 || !sameCol(sS, m._stamp)) F.push(tag + ': clear is not epoch 2 with the stamps untouched');
        checkState(m, new Map(), [0, 1, 2, 3, 4, 5, 6], tag + ' cleared', F);
        // refill over 7 stale stamps: all keys share both buckets, so placement is slot 0, 1, 2, ...
        const o2 = new Map();
        for (let k = 10; k < 17; k++) { m.set(k, -k); o2.set(k, -k); }
        checkState(m, o2, [0, 1, 2, 3, 4, 5, 6], tag + ' refill over stale', F);
        if (!sameSeq([...m].map((e) => e[0]), [10, 11, 12, 13, 14, 15, 16])) F.push(tag + ': refill over stale stamps is not in first-free slot order: ' + [...m].map((e) => e[0]).join(','));
        rejectAtCeiling(tag + ' reject at epoch 2', 100);
        if (m.delete(12) !== true) F.push(tag + ': delete(12) returned false'); o2.delete(12);
        m.set(99, 1); o2.set(99, 1);
        if (!sameSeq([...m].map((e) => e[0]), [10, 11, 99, 13, 14, 15, 16])) F.push(tag + ': a deleted slot was not reused first: ' + [...m].map((e) => e[0]).join(','));
        checkState(m, o2, [12, 0, 6], tag + ' delete + reuse', F);
        // wrap at capacity 1
        m.clear();
        if (m._epoch !== 3 || m.size !== 0) F.push(tag + ': second clear is not epoch 3 / size 0');
        m._epoch = EPOCH_MAX - 1; // seam: upward, size 0
        const o3 = new Map();
        for (let k = 20; k < 27; k++) { m.set(k, k); o3.set(k, k); }
        checkState(m, o3, [10, 99, 0], tag + ' full at 0xfffe', F);
        const sS2 = snap(m._stamp);
        m.clear();
        if (m._epoch !== EPOCH_MAX) F.push(tag + ': clear() from 0xfffe landed on ' + hex(m._epoch) + ', expected 0xffff');
        if (!sameCol(sS2, m._stamp)) F.push(tag + ': clear() to 0xffff wrote _stamp');
        const o4 = new Map();
        for (let k = 30; k < 37; k++) { m.set(k, k); o4.set(k, k); }
        rejectAtCeiling(tag + ' reject at 0xffff', 100);
        if (m.delete(33) !== true) F.push(tag + ': delete(33) returned false at the bound'); o4.delete(33);
        m.set(30, -1); o4.set(30, -1);
        checkState(m, o4, [20, 21, 26, 33, 100], tag + ' live at 0xffff', F);
        m.clear();
        if (m._epoch !== 1) F.push(tag + ': _epoch ' + hex(m._epoch) + ' !== 1 after the wrap');
        if (countEq(m._stamp, 0) !== 8) F.push(tag + ': ' + (8 - countEq(m._stamp, 0)) + ' of 8 stamps nonzero after the wrap');
        checkState(m, new Map(), [20, 30, 31, 36], tag + ' after the wrap', F);
        m.set(5, 1);
        checkState(m, new Map([[5, 1]]), [20, 30], tag + ' set after the wrap', F);
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G4: clears (the first WRAPS) + sets inside one walk
// mode: 'forEach' | 'iter'. Visit 40 clears (wrap, the epoch is AT the bound) and sets 100 keys; the next
// visit clears again (epoch 2) and sets 60 keys. Every later visit must be a live slot above the cursor.
function scenarioG4(Ctor, mode) {
    const F = [], tag = 'G4 ' + mode;
    guard(() => {
        const m = new Ctor(300, 7);
        for (let k = 0; k < 80; k++) m.set(500000 + k, 1);
        m.clear(); // stale stamp 1
        m._epoch = EPOCH_MAX - 1; // seam: upward, size 0
        for (let k = 0; k < 60; k++) m.set(600000 + k, 2);
        m.clear(); // lands on the bound, no refill: stale stamps 1 and 0xfffe remain
        if (m._epoch !== EPOCH_MAX) F.push(tag + ': setup _epoch ' + hex(m._epoch) + ' !== 0xffff');
        if (countEq(m._stamp, EPOCH_MAX - 1) !== 60) F.push(tag + ': coverage, ' + countEq(m._stamp, EPOCH_MAX - 1) + ' stale 0xfffe stamps, expected 60');
        for (let k = 0; k < 100; k++) m.set(k, k + 1000);
        const pre = scanLive(m);
        if (pre.length !== 100) { F.push(tag + ': setup has ' + pre.length + ' live slots, expected 100'); return; }
        const expSeq = [];
        for (let i = 0; i <= 40; i++) expSeq.push(m._keys[pre[i]], m._vals[pre[i]]);
        const visits = [];
        let n = 0, e1 = -1, e2 = -1, exp1 = null, exp2 = null;
        const step = (k, v) => {
            const idx = n++;
            visits.push(k, v);
            if (idx === 40) {
                m.clear();
                for (let j = 0; j < 100; j++) m.set(10000 + j, j);
                e1 = m._epoch;
                exp1 = liveAbove(m, pre[40]);
                if (exp1.length > 0) expSeq.push(m._keys[exp1[0]], m._vals[exp1[0]]);
            } else if (idx === 41 && exp1 !== null && exp1.length > 0) {
                m.clear();
                for (let j = 0; j < 60; j++) m.set(20000 + j, -j);
                e2 = m._epoch;
                exp2 = liveAbove(m, exp1[0]);
            }
        };
        if (mode === 'forEach') {
            m.forEach((k, v, self) => { if (self !== m) F.push(tag + ': third arg is not the map'); step(k, v); });
        } else {
            const it = m[Symbol.iterator]();
            for (let r = it.next(); !r.done; r = it.next()) step(r.value[0], r.value[1]);
            const again = it.next();
            if (again.done !== true || again.value !== undefined) F.push(tag + ': next() after done is not { done: true, value: undefined }');
        }
        if (e1 !== 1) F.push(tag + ': the clear at visit 40 left _epoch ' + hex(e1) + ', expected 1 (wrap inside the walk)');
        if (e2 !== 2) F.push(tag + ': the clear at visit 41 left _epoch ' + hex(e2) + ', expected 2');
        if (exp1 === null || exp1.length < 10) F.push(tag + ': coverage, fewer than 10 live slots above the cursor after the first clear');
        if (exp2 === null || exp2.length < 10) F.push(tag + ': coverage, fewer than 10 live slots above the cursor after the second clear');
        if (exp2 !== null) for (const i of exp2) expSeq.push(m._keys[i], m._vals[i]);
        if (visits.length !== expSeq.length) F.push(tag + ': ' + (visits.length / 2) + ' visits, expected ' + (expSeq.length / 2));
        else if (!sameSeq(visits, expSeq)) F.push(tag + ': the visit sequence differs from the live slots above the cursor');
        let preKeys = 0, midKeys = 0;
        for (let i = 82; i < visits.length; i += 2) if (visits[i] < 10000) preKeys++;          // visits after index 40
        for (let i = 84; i < visits.length; i += 2) if (visits[i] < 20000) midKeys++;          // visits after index 41
        if (preKeys !== 0) F.push(tag + ': ' + preKeys + ' pre-clear keys visited after the wrapping clear');
        if (midKeys !== 0) F.push(tag + ': ' + midKeys + ' keys of the first refill visited after the second clear');
        const oracle = new Map();
        for (let j = 0; j < 60; j++) oracle.set(20000 + j, -j);
        checkState(m, oracle, [0, 99, 10000, 10099, 500000, 600000], tag + ' end', F);
    }, tag, F);
    // A wrapping clear + sets, then the walk is ABANDONED (throw from forEach / break from for-of).
    guard(() => {
        const m = new Ctor(300, 7);
        m._epoch = EPOCH_MAX; // seam: upward, size 0
        for (let k = 0; k < 50; k++) m.set(k, k);
        const act = () => { m.clear(); for (let j = 0; j < 5; j++) m.set(900 + j, j); };
        if (mode === 'forEach') {
            let caught = '';
            try { m.forEach(() => { act(); throw new Error('stop'); }); } catch (e) { caught = e.message; }
            if (caught !== 'stop') F.push(tag + ': the callback throw did not propagate');
        } else {
            for (const e of m) { if (e) act(); break; }
        }
        if (m._epoch !== 1) F.push(tag + ' abandoned: _epoch ' + hex(m._epoch) + ' !== 1');
        const oracle = new Map();
        for (let j = 0; j < 5; j++) oracle.set(900 + j, j);
        const absent = [];
        for (let k = 0; k < 50; k++) absent.push(k);
        checkState(m, oracle, absent, tag + ' abandoned', F);
    }, tag + ' abandoned', F);
    return F;
}

// ---------------------------------------------------------------- G5: the same key across delete / clear / set
function scenarioG5(Ctor) {
    const F = [], tag = 'G5';
    const one = (m, k, v, slot, label) => { // exactly one live entry, on `slot`
        const s = scanLive(m);
        if (m.size !== 1) F.push(label + ': size ' + m.size + ' !== 1');
        if (m.has(k) !== true || m.get(k) !== v) F.push(label + ': has / get is ' + m.has(k) + ' / ' + m.get(k) + ', expected true / ' + v);
        if (s.length !== 1 || s[0] !== slot) F.push(label + ': live slots [' + s.join(',') + '], expected [' + slot + ']');
        else if (m._keys[slot] !== k || m._vals[slot] !== v) F.push(label + ': slot ' + slot + ' holds another key / value');
    };
    const none = (m, k, label) => {
        if (m.size !== 0) F.push(label + ': size ' + m.size + ' !== 0');
        if (m.has(k) !== false || m.get(k) !== undefined) F.push(label + ': has / get is ' + m.has(k) + ' / ' + m.get(k) + ', expected false / undefined');
        if (scanLive(m).length !== 0) F.push(label + ': ' + scanLive(m).length + ' live stamps, expected 0');
    };
    guard(() => {
        const [c00] = classKeys(2, SEED2, [[0, 0, 6]]);
        const K0 = c00[5];
        // ---- the key's home slot is table 0, slot 0
        const m = new Ctor(8, SEED2);
        m.set(K0, 1); one(m, K0, 1, 0, tag + ' a set');
        if (m.delete(K0) !== true) F.push(tag + ' a: delete returned false');
        if (m._stamp[0] !== 0) F.push(tag + ' a: delete left stamp ' + m._stamp[0] + ', expected the dead stamp 0');
        none(m, K0, tag + ' a deleted');
        m.clear(); // delete-then-clear-then-set
        if (m._epoch !== 2) F.push(tag + ' a: _epoch ' + m._epoch + ' !== 2');
        m.set(K0, 2); one(m, K0, 2, 0, tag + ' a delete-clear-set');
        if (m._stamp[0] !== 2) F.push(tag + ' a: slot 0 stamp ' + m._stamp[0] + ' !== 2');
        m.clear(); // set-clear-set
        if (m._stamp[0] !== 2 || m._epoch !== 3) F.push(tag + ' b: after clear the stale stamp / epoch is ' + m._stamp[0] + ' / ' + m._epoch + ', expected 2 / 3');
        none(m, K0, tag + ' b cleared');
        m.set(K0, 3); one(m, K0, 3, 0, tag + ' b set-clear-set');
        if (m._stamp[0] !== 3) F.push(tag + ' b: slot 0 stamp ' + m._stamp[0] + ' !== 3');
        if (m.delete(K0) !== true) F.push(tag + ' c: delete returned false'); // set-delete-set
        if (m._stamp[0] !== 0) F.push(tag + ' c: delete left stamp ' + m._stamp[0]);
        m.set(K0, 4); one(m, K0, 4, 0, tag + ' c set-delete-set');
        if (m.delete(K0) !== true || m.delete(K0) !== false) F.push(tag + ' c: delete / duplicate delete is not true / false');
        none(m, K0, tag + ' c deleted twice');
        m.set(K0, 5); m.clear(); // delete of an absent key after a clear
        if (m.delete(K0) !== false) F.push(tag + ' d: delete of an absent key after a clear returned true');
        if (m._stamp[0] !== 3) F.push(tag + ' d: that delete wrote the stale stamp (now ' + m._stamp[0] + ', expected 3)');
        none(m, K0, tag + ' d delete after clear');
        if (m._epoch !== 4) F.push(tag + ' d: _epoch ' + m._epoch + ' !== 4');
        // ---- the key's stale copy is in TABLE 1 (slot 8), then in BOTH tables
        const K1 = c00[4], fill = c00.slice(0, 4);
        const t = new Ctor(8, SEED2);
        for (let i = 0; i < 4; i++) t.set(fill[i], i);
        t.set(K1, 11);
        if (!(t._stamp[8] === 1 && t._keys[8] === K1)) F.push(tag + ' e: coverage, the key is not on table-1 slot 8');
        t.clear();
        if (t.delete(K1) !== false) F.push(tag + ' e: delete of an absent key (stale in table 1) returned true');
        if (t._stamp[8] !== 1) F.push(tag + ' e: that delete wrote the stale table-1 stamp');
        none(t, K1, tag + ' e cleared');
        t.set(K1, 12); one(t, K1, 12, 0, tag + ' e set-clear-set (stale in table 1)');
        if (t._stamp[8] !== 1) F.push(tag + ' e: the stale table-1 copy was written by set');
        t.clear(); // stale copies of K1: slot 0 (stamp 2) and slot 8 (stamp 1)
        if (!(t._stamp[0] === 2 && t._keys[0] === K1 && t._stamp[8] === 1 && t._keys[8] === K1)) F.push(tag + ' f: coverage, the key is not stale in both tables');
        none(t, K1, tag + ' f cleared');
        if (t.delete(K1) !== false) F.push(tag + ' f: delete of an absent key (stale in both tables) returned true');
        none(t, K1, tag + ' f delete after clear');
        t.set(K1, 13); one(t, K1, 13, 0, tag + ' f set (stale in both tables)');
        if (t.delete(K1) !== true) F.push(tag + ' f: delete returned false');
        none(t, K1, tag + ' f deleted (the stale table-1 copy must not answer)');
        if (t.delete(K1) !== false) F.push(tag + ' f: duplicate delete returned true');
        t.set(K1, 14); one(t, K1, 14, 0, tag + ' f set again');
        if (t._epoch !== 3) F.push(tag + ' f: _epoch ' + t._epoch + ' !== 3');
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G6: clear() on an empty map
function scenarioG6(Ctor) {
    const F = [], tag = 'G6';
    for (const cap of [1, 300]) {
        guard(() => {
            const m = new Ctor(cap);
            const sS = snap(m._stamp), sK = snap(m._keys), sV = snap(m._vals), e0 = m._epoch;
            if (e0 !== 1) F.push(tag + ' cap ' + cap + ': fresh _epoch ' + e0 + ' !== 1');
            for (let i = 1; i <= 3; i++) {
                const ret = m.clear();
                if (ret !== undefined) F.push(tag + ' cap ' + cap + ': clear() returned ' + String(ret));
                if (m._epoch !== e0 + i) F.push(tag + ' cap ' + cap + ': empty clear ' + i + ' left _epoch ' + m._epoch + ', expected ' + (e0 + i));
                if (m.size !== 0) F.push(tag + ' cap ' + cap + ': size ' + m.size);
                if (!sameCol(sS, m._stamp) || !sameCol(sK, m._keys) || !sameCol(sV, m._vals)) F.push(tag + ' cap ' + cap + ': empty clear ' + i + ' wrote a column');
            }
        }, tag + ' cap ' + cap, F);
    }
    guard(() => {
        const m = new Ctor(300, 7);
        const keys = [];
        for (let k = 0; k < 20; k++) { m.set(k * 11 + 3, k); keys.push(k * 11 + 3); }
        m.clear(); // epoch 2, 20 stale stamps of epoch 1: they would read LIVE again at epoch 1 without the refill
        m._epoch = EPOCH_MAX - 1; // seam: upward, size 0
        const sS = snap(m._stamp), sK = snap(m._keys), sV = snap(m._vals);
        if (countEq(sS, 1) !== 20) F.push(tag + ' bound: coverage, ' + countEq(sS, 1) + ' stale stamps of epoch 1, expected 20');
        m.clear();
        if (m._epoch !== EPOCH_MAX) F.push(tag + ' bound: first empty clear left _epoch ' + hex(m._epoch) + ', expected 0xffff');
        if (!sameCol(sS, m._stamp)) F.push(tag + ' bound: the clear to 0xffff wrote _stamp');
        m.clear();
        if (m._epoch !== 1) F.push(tag + ' bound: second empty clear left _epoch ' + hex(m._epoch) + ', expected 1');
        if (countEq(m._stamp, 0) !== m._stamp.length) F.push(tag + ' bound: ' + (m._stamp.length - countEq(m._stamp, 0)) + ' stamps nonzero after the wrap (no refill)');
        checkState(m, new Map(), keys, tag + ' bound at epoch 1', F);
        m.clear();
        if (m._epoch !== 2) F.push(tag + ' bound: third empty clear left _epoch ' + hex(m._epoch) + ', expected 2');
        if (countEq(m._stamp, 0) !== m._stamp.length) F.push(tag + ' bound: a stamp is nonzero at epoch 2');
        if (!sameCol(sK, m._keys) || !sameCol(sV, m._vals)) F.push(tag + ' bound: an empty clear wrote _keys / _vals');
        if (m.size !== 0) F.push(tag + ' bound: size ' + m.size);
    }, tag + ' bound', F);
    return F;
}

// ---------------------------------------------------------------- G7: key / value boundary matrix (PARITY-ONLY)
// Public surface only (no _stamp / _epoch read): must hold on the pre-B1 build too.
function scenarioG7(Ctor) {
    const F = [], tag = 'G7';
    const lit = (fn, Type) => { try { fn(); } catch (e) { return e instanceof Type && /^\[lite-o1\]/.test(e.message); } return false; };
    guard(() => {
        const good = [0, 1, -1, 2 ** 30 - 1, 2 ** 30, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 1, -(2 ** 31), -(2 ** 32), -(2 ** 53 - 1)];
        const badKeys = [2 ** 53, -(2 ** 53), null, undefined, NaN, 1.5, Infinity, -Infinity, '1', '', true, {}, [], 1n, Symbol('k')];
        const badVals = [NaN, null, undefined, '1', true, {}, 1n, Symbol('v')];
        const goodVals = [0, -0, 1, -1, Infinity, -Infinity, 2 ** 53, 5e-324, 1.5];
        const m = new Ctor(64);
        for (let stage = 0; stage < 4; stage++) {
            const lab = tag + ' stage ' + stage;
            const o = new Map();
            for (let j = 0; j < good.length; j++) {
                const k = good[j], v = goodVals[(j + stage) % goodVals.length];
                if (m.has(k) !== false || m.get(k) !== undefined || m.delete(k) !== false) F.push(lab + ': key ' + k + ' present before its set');
                if (m.set(k, v) !== m) F.push(lab + ': set(' + k + ') did not return the map');
                o.set(k, v);
                if (m.has(k) !== true || !Object.is(m.get(k), v)) F.push(lab + ': key ' + k + ' does not read back ' + String(v));
                if (m.size !== o.size) F.push(lab + ': size ' + m.size + ' !== ' + o.size + ' after set(' + k + ')');
            }
            if (m.has(-0) !== true || !Object.is(m.get(-0), o.get(0))) F.push(lab + ': -0 does not alias key 0');
            m.set(-0, 7); o.set(0, 7);
            if (m.size !== o.size || m.get(0) !== 7) F.push(lab + ': set(-0) is not an update of key 0');
            for (const bk of badKeys) {
                if (!lit(() => m.set(bk, 1), TypeError)) F.push(lab + ': set(' + String(bk) + ', 1) did not throw a [lite-o1] TypeError');
                let r;
                try { r = [m.get(bk), m.has(bk), m.delete(bk)]; } catch (e) { r = null; }
                if (r === null || r[0] !== undefined || r[1] !== false || r[2] !== false) F.push(lab + ': get / has / delete(' + String(bk) + ') threw or is not undefined / false / false');
            }
            for (const bv of badVals) if (!lit(() => m.set(12345, bv), TypeError)) F.push(lab + ': set(k, ' + String(bv) + ') did not throw a [lite-o1] TypeError');
            if (m.has(12345) !== false || m.size !== o.size) F.push(lab + ': a rejected set changed the map');
            // delete half, duplicate delete, compare the walks with the Map oracle (as sets: order is slot order)
            for (let j = 0; j < good.length; j += 2) {
                if (m.delete(good[j]) !== true || m.delete(good[j]) !== false) F.push(lab + ': delete / duplicate delete(' + good[j] + ') is not true / false');
                o.delete(good[j]);
            }
            const fe = new Map(), sp = new Map();
            m.forEach((k, v) => { fe.set(k, v); });
            for (const e of m) sp.set(e[0], e[1]);
            for (const w of [fe, sp]) {
                let bad = w.size === o.size ? 0 : 1;
                for (const [k, v] of o) if (!w.has(k) || !Object.is(w.get(k), v)) bad++;
                if (bad !== 0) F.push(lab + ': a walk disagrees with the Map oracle (' + w.size + ' vs ' + o.size + ')');
            }
            if (m.size !== o.size) F.push(lab + ': size ' + m.size + ' !== ' + o.size);
            // clear: returns undefined, ignores arguments, is idempotent on an empty map
            const ret = stage === 1 ? m.clear(0, null, NaN) : m.clear();
            if (ret !== undefined) F.push(lab + ': clear() returned ' + String(ret));
            if (stage === 2) { m.clear(); m.clear(); }
            if (m.size !== 0) F.push(lab + ': size ' + m.size + ' after clear');
            let ghosts = 0, visits = 0;
            for (const k of good) if (m.has(k) !== false || m.get(k) !== undefined || m.delete(k) !== false) ghosts++;
            m.forEach(() => { visits++; });
            for (const e of m) { if (e) visits++; }
            if (ghosts !== 0 || visits !== 0) F.push(lab + ': ' + ghosts + ' keys / ' + visits + ' visits after clear');
            if (m.size !== 0) F.push(lab + ': a delete after clear moved size to ' + m.size);
        }
    }, tag, F);
    return F;
}

// ---------------------------------------------------------------- G8: capacity 1, the wrap driven by public clears only
// No `_epoch` write. Spec: a fresh map starts at epoch 1, each clear bumps it, the clear that would pass 65535 refills and
// restarts at 1 (so epoch === 1 + (N mod 65535) after N clears). 1 + 65534 clears = the bound; the 65535th clear wraps.
function scenarioG8(Ctor) {
    const F = [], tag = 'G8';
    guard(() => {
        const m = new Ctor(1); // 8 slots, capacity 7
        const o1 = new Map(), keysA = [100, 101, 102, 103, 104, 105, 106], keysB = [200, 201, 202, 203, 204, 205, 206];
        for (const k of keysA) { m.set(k, k + 0.5); o1.set(k, k + 0.5); }
        checkState(m, o1, keysB, tag + ' 7 keys at epoch 1', F);
        m.clear(); // clear 1 -> epoch 2
        if (m._epoch !== 2) F.push(tag + ': first clear left _epoch ' + m._epoch + ', expected 2');
        for (let n = 2; n <= EPOCH_MAX - 1; n++) m.clear(); // 65533 more: N = 65534
        if (m._epoch !== EPOCH_MAX) F.push(tag + ': after ' + (EPOCH_MAX - 1) + ' public clears _epoch is ' + hex(m._epoch) + ', expected 0xffff');
        if (m.size !== 0) F.push(tag + ': size ' + m.size + ' after the clears');
        const o2 = new Map();
        for (const k of keysB) { m.set(k, -k); o2.set(k, -k); }
        checkState(m, o2, keysA, tag + ' 7 keys at 0xffff', F);
        if (countEq(m._stamp, EPOCH_MAX) !== 7) F.push(tag + ': ' + countEq(m._stamp, EPOCH_MAX) + ' slots hold stamp 0xffff, expected 7');
        m.clear(); // N = 65535: the wrap
        if (m._epoch !== 1) F.push(tag + ': the wrapping clear left _epoch ' + hex(m._epoch) + ', expected 1');
        if (countEq(m._stamp, 0) !== 8) F.push(tag + ': ' + (8 - countEq(m._stamp, 0)) + ' of 8 stamps nonzero after the wrap');
        checkState(m, new Map(), [...keysA, ...keysB], tag + ' 14 keys absent after the wrap', F);
        m.set(300, 1.5);
        checkState(m, new Map([[300, 1.5]]), [...keysA, ...keysB], tag + ' set after the wrap', F);
        if (m._epoch !== 1) F.push(tag + ': set moved _epoch to ' + m._epoch);
    }, tag, F);
    return F;
}

const SCENARIOS = {
    G1e: (C) => scenarioG1e(C),
    G1r: (C) => scenarioG1r(C),
    G1p: (C) => scenarioG1p(C),
    G1x: (C) => scenarioG1x(C),
    G2: (C) => scenarioG2(C),
    G3: (C) => scenarioG3(C),
    G4fe: (C) => scenarioG4(C, 'forEach'),
    G4it: (C) => scenarioG4(C, 'iter'),
    G5: (C) => scenarioG5(C),
    G6: (C) => scenarioG6(C),
    G7: (C) => scenarioG7(C),
    G8: (C) => scenarioG8(C),
};
const PARITY_ONLY = ['G7'];

// ---------------------------------------------------------------- mutants (exact single-match text substitutions)
const LOOP = '\n        for (let s = 0; s < 4; s++) {\n            const idx = base + s;\n            ';
const L4 = 'for (let i = 0; i < total; i++) if (stamp[i] === this._epoch) fn(keys[i], vals[i], this);';
const L5 = 'for (let i = 0; i < total; i++) if (stamp[i] === this._epoch) yield [keys[i], vals[i]];';
const RESTORE = 'this._seed = oldSeed; this._seed2 = oldSeed2;\n        stamp.fill(0); this._size = 0;';
const MUTANTS = {
    QE: {
        from: 'if (stamp[idx] !== epoch) { stamp[idx] = epoch; keys[idx] = ck; vals[idx] = cv; this._size++; return true; }',
        to: 'if (!stamp[idx]) { stamp[idx] = epoch; keys[idx] = ck; vals[idx] = cv; this._size++; return true; }',
        fails: ['G1e'],
    },
    QR: {
        from: 'for (let i = 0; i < total; i++) if (stamp[i] === epoch) { sk[m] = keys[i]; sv[m] = vals[i]; m++; }',
        to: 'for (let i = 0; i < total; i++) if (stamp[i]) { sk[m] = keys[i]; sv[m] = vals[i]; m++; }',
        fails: ['G1r'],
    },
    QS0: { from: 'let base = b1 * 4;' + LOOP + 'if (stamp[idx] === epoch) {', to: 'let base = b1 * 4;' + LOOP + 'if (stamp[idx]) {', fails: ['G5'] },
    QS1: { from: 'base = fourB + b2 * 4;' + LOOP + 'if (stamp[idx] === epoch) {', to: 'base = fourB + b2 * 4;' + LOOP + 'if (stamp[idx]) {', fails: ['G5'] },
    QD0: { from: 'let base = this._h1(k) * 4;' + LOOP + 'if (stamp[idx] === epoch && keys[idx] === k) {', to: 'let base = this._h1(k) * 4;' + LOOP + 'if (stamp[idx] && keys[idx] === k) {', fails: ['G5'] },
    QD1: { from: 'base = fourB + this._h2(k) * 4;' + LOOP + 'if (stamp[idx] === epoch && keys[idx] === k) {', to: 'base = fourB + this._h2(k) * 4;' + LOOP + 'if (stamp[idx] && keys[idx] === k) {', fails: ['G5'] },
    QP0: { from: 'let base = b1 * 4;' + LOOP + 'if (stamp[idx] !== epoch) {', to: 'let base = b1 * 4;' + LOOP + 'if (!stamp[idx]) {', fails: ['G1p'] },
    QP1: { from: 'base = fourB + b2 * 4;' + LOOP + 'if (stamp[idx] !== epoch) {', to: 'base = fourB + b2 * 4;' + LOOP + 'if (!stamp[idx]) {', fails: ['G1p'] },
    QW: { from: 'if (this._epoch === CUCKOO_EPOCH_MAX) {', to: 'if (this._epoch >= CUCKOO_EPOCH_MAX - 1) {', fails: ['G2', 'G3', 'G6', 'G8'] },
    QU: { from: 'this._stamp = new Uint16Array(total);', to: 'this._stamp = new Uint8Array(total);', fails: ['G2', 'G8'] },
    QF: { from: L4, to: 'for (let i = 0, e = this._epoch; i < total; i++) if (stamp[i] === e) fn(keys[i], vals[i], this);', fails: ['G4fe'] },
    QI: { from: L5, to: 'for (let i = 0, e = this._epoch; i < total; i++) if (stamp[i] === e) yield [keys[i], vals[i]];', fails: ['G4it'] },
    QX8: { from: RESTORE, to: 'this._seed = oldSeed; this._seed2 = oldSeed2;\n        stamp.fill(0, 0, this._fourB); this._size = 0;', fails: ['G1x'] },
    QX4: { from: RESTORE, to: 'this._seed = oldSeed;\n        stamp.fill(0); this._size = 0;', fails: ['G1x'] },
};

// One exact single-match substitution; anything else is a harness error, never a silent pass.
function substitute(text, from, to, name) {
    const parts = text.split(from);
    if (parts.length - 1 !== 1) throw new Error('mutant ' + name + ': anchor matched ' + (parts.length - 1) + ' times (need exactly 1): ' + from);
    const mutated = parts[0] + to + parts[1];
    if (mutated === text) throw new Error('mutant ' + name + ': substitution is a no-op');
    return mutated;
}
async function loadMutant(name) {
    const { from, to } = MUTANTS[name];
    let mutated;
    try { mutated = substitute(SRC_TEXT, from, to, name); } catch (e) { assert.fail(e.message); }
    const dir = mkdtempSync(join(tmpdir(), 'cuqa-'));
    try {
        const file = join(dir, 'O1.mjs');
        writeFileSync(file, mutated);
        const mod = await import(pathToFileURL(file).href);
        return mod.CuckooMap;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

// ---------------------------------------------------------------- tests
const LIVE_TITLES = {
    G1e: 'G1 an eviction chain treats a stale nonzero stamp as free and resurrects no pre-clear key',
    G1r: 'G1 a forced re-seed over stale stamps keeps exactly the live entries; the walks agree with the slot scan',
    G1p: 'G1 _place treats stale stamps as free in both tables (private call; pins the Rules line)',
    G1x: 'G1 a total re-seed failure with leftovers in both tables restores the logical contents and both seeds',
    G2: 'G2 the wrap bound with live entries: 0xfffe -> 0xffff (no refill) -> 1, public surface at the bound',
    G3: 'G3 capacity 1: set / update / delete / clear / ceiling reject / wrap',
    G4fe: 'G4 a wrapping clear, a second clear and sets inside one forEach walk',
    G4it: 'G4 a wrapping clear, a second clear and sets between next() calls of one iterator',
    G5: 'G5 the same key across delete / clear / set (stale in table 0, table 1 and both)',
    G6: 'G6 clear() on an empty map: epoch + 3, columns untouched; 0xfffe -> 0xffff -> 1 (refill) -> 2',
    G7: 'G7 key / value boundary matrix across clears (PARITY-ONLY, public surface)',
    G8: 'G8 capacity 1: the wrap reached by public clear() calls only (65534 clears to 0xffff, the 65535th wraps)',
};
for (const id of Object.keys(SCENARIOS)) {
    test('live build: ' + LIVE_TITLES[id], () => {
        assert.deepEqual(SCENARIOS[id](LIVE), []);
    });
}

test('harness: a mutant anchor must match exactly once and change the text (fail closed)', () => {
    assert.equal(substitute('abc', 'b', 'd', 't'), 'adc');
    assert.throws(() => substitute('abc', 'z', 'y', 't'), /matched 0 times/);
    assert.throws(() => substitute('aXbXc', 'X', 'Y', 't'), /matched 2 times/);
    assert.throws(() => substitute('abc', 'b', 'b', 't'), /no-op/);
    // every scenario is either killed by a named mutant or declared PARITY-ONLY, never neither
    const covered = new Set(PARITY_ONLY);
    for (const name of Object.keys(MUTANTS)) for (const id of MUTANTS[name].fails) { assert.ok(SCENARIOS[id], name + ' names unknown scenario ' + id); covered.add(id); }
    for (const id of Object.keys(SCENARIOS)) assert.ok(covered.has(id), 'scenario ' + id + ' has no mutant and is not PARITY-ONLY');
});

for (const name of Object.keys(MUTANTS)) {
    test('mutant ' + name + ' is killed by ' + MUTANTS[name].fails.join(', '), async () => {
        const C = await loadMutant(name);
        const row = [];
        for (const id of Object.keys(SCENARIOS)) {
            const f = SCENARIOS[id](C);
            row.push(id + '=' + f.length);
            if (MUTANTS[name].fails.includes(id)) {
                assert.ok(f.length >= 1, name + ' survived ' + id + ' (0 failures)');
                console.log('[CuckooMapStampQa] ' + name + ' x ' + id + ': ' + f.length + ' failure(s); first: ' + f[0]);
            }
        }
        console.log('[CuckooMapStampQa] ' + name + ' failures per scenario: ' + row.join(' '));
    });
}
