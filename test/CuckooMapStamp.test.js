/**
 * @zakkster/lite-o1 -- CuckooMap stamped clear (B1 / T2, node:test).
 *
 * Independent oracle written from SPEC-B1 + SPEC-B1-U16 (Uint16 stamp column, epoch in [1, 65535];
 * ASSERTIONS A1-A3). Each check is `scenario(Ctor) -> failures[]`: the live build must return []
 * and each named mutant (exact single-match substitution(s) on the live O1.js TEXT, written to an
 * mkdtemp O1.mjs) must return >= 1.
 *   A1 O(1) non-wrap clear + stamps after churn / re-seed   FAILS on M3
 *   A2 forced wrap (seam)                                   FAILS on M1, M2, M6, M8, OLD
 *   A3 re-entrant clear during forEach / iterator           FAILS on M4 (forEach), M5 (iterator)
 *      (arms: no wrap, wrap by seam, wrap by public clears)
 *   Wpub  public-surface wrap, no `_` read, no seam          FAILS on M1, M2, M6, M8; [] on OLD, M9
 *   Wpriv private stamp state (Uint16, epoch values)         FAILS on M3, M9, OLD
 *   RESTORE re-seed restore path (total re-seed failure)     FAILS on M7; driven through the instance-level
 *      `_place` seam (a stub that fails placements; deleted again before the checks read state)
 * Seam: tests write m._epoch only UPWARD and only while size === 0 (Wpub / Wpriv / the seam-free
 * arms write none).
 * Expected values come from the spec (counts, epochs) or from independent slot scans of the
 * public-by-contract columns _stamp / _keys / _vals; never from running the build and copying.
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
if (!existsSync(SRC)) throw new Error('[CuckooMapStamp] LITE_O1_CUSTAMP_SRC file not found: ' + SRC); // fail closed
const SRC_TEXT = readFileSync(SRC, 'utf8');
if (SRC_ENV !== undefined) {
    console.log('[CuckooMapStamp] SRC ' + SRC + ' sha256/8 ' + createHash('sha256').update(SRC_TEXT).digest('hex').slice(0, 8));
}
const LIVE = (await import(pathToFileURL(SRC).href)).CuckooMap;
if (typeof LIVE !== 'function') throw new Error('[CuckooMapStamp] no CuckooMap export in ' + SRC);

const EPOCH_MAX = 0xffff; // 2^16 - 1 (U1, Q-FIX)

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
function guard(fn, name, failures) { // a scenario that throws is a failure, not a crash
    try { fn(); } catch (e) { failures.push(name + ': threw ' + (e && e.message ? e.message : String(e))); }
}
function countEq(col, v) { let n = 0; for (let i = 0; i < col.length; i++) if (col[i] === v) n++; return n; }

// ---------------------------------------------------------------- A1
function scenarioA1(Ctor) {
    const failures = [];
    for (const cap of [1, 300, 20000, 200000]) {
        guard(() => {
            const m = new Ctor(cap);
            const n = Math.max(1, cap >> 1);
            const keys = new Array(n);
            for (let i = 0; i < n; i++) { keys[i] = i * 7 + 3; m.set(keys[i], i + 1); }
            if (m.size !== n) failures.push('A1 cap ' + cap + ': size ' + m.size + ' !== ' + n + ' before clear');
            const sS = snap(m._stamp), sK = snap(m._keys), sV = snap(m._vals), e0 = m._epoch;
            m.clear();
            if (!sameCol(sS, m._stamp)) failures.push('A1 cap ' + cap + ': _stamp written by non-wrap clear');
            if (!sameCol(sK, m._keys)) failures.push('A1 cap ' + cap + ': _keys written by clear');
            if (!sameCol(sV, m._vals)) failures.push('A1 cap ' + cap + ': _vals written by clear');
            if (m._epoch !== e0 + 1) failures.push('A1 cap ' + cap + ': _epoch ' + m._epoch + ' !== ' + (e0 + 1));
            if (m.size !== 0) failures.push('A1 cap ' + cap + ': size ' + m.size + ' after clear');
            let present = 0;
            for (let i = 0; i < n; i++) if (m.has(keys[i]) || m.get(keys[i]) !== undefined) present++;
            if (present !== 0) failures.push('A1 cap ' + cap + ': ' + present + ' keys present after clear');
        }, 'A1 cap ' + cap, failures);
    }
    // 1000 set / delete + one forced re-seed: epoch unchanged, stamps only {0, epoch}, exactly size live.
    guard(() => {
        let reseeded = 0;
        for (let attempt = 0; attempt < 40 && reseeded === 0; attempt++) {
            const m = new Ctor(300, 1000 + attempt);
            const rk = mulberry32(0xA1000 + attempt), ro = mulberry32(0xB2000 + attempt); // independent key / op streams
            m.clear(); // epoch 2 so a stale-vs-live distinction exists
            const e0 = m._epoch;
            for (let i = 0; i < 1000; i++) {
                const k = Math.floor(rk() * 400) - 200;
                if (ro() < 0.7) { if (m.size < 200) m.set(k, i); } else m.delete(k);
            }
            const seed0 = m.seed;
            for (let i = 0; i < 20000 && m.seed === seed0; i++) {
                const k = Math.floor(rk() * 4294967296) - 2147483648;
                try { m.set(k, i); } catch (e) { break; } // full: stop filling
            }
            if (m.seed !== seed0) reseeded++;
            if (m._epoch !== e0) failures.push('A1 churn: _epoch moved ' + e0 + ' -> ' + m._epoch);
            const st = m._stamp;
            let live = 0, bad = 0;
            for (let i = 0; i < st.length; i++) { if (st[i] === m._epoch) live++; else if (st[i] !== 0) bad++; }
            if (bad !== 0) failures.push('A1 churn: ' + bad + ' stamps outside {0, epoch}');
            if (live !== m.size) failures.push('A1 churn: ' + live + ' live stamps !== size ' + m.size);
        }
        if (reseeded === 0) failures.push('A1 coverage: no re-seed forced in 40 attempts');
    }, 'A1 churn', failures);
    return failures;
}

// ---------------------------------------------------------------- A2
function scenarioA2(Ctor) {
    const failures = [];
    guard(() => {
        const m = new Ctor(256, 7); // 512 slots, cap 460
        if (m._stamp.length !== 512) failures.push('A2: _stamp.length ' + m._stamp.length + ' !== 512');
        const allKeys = [];
        for (let k = 0; k < 200; k++) { m.set(k, k + 1); allKeys.push(k); }
        m.clear();
        const stale = countEq(m._stamp, 1);
        if (stale !== 200) failures.push('A2: ' + stale + ' slots hold stamp 1 after first clear, expected 200');
        m._epoch = EPOCH_MAX; // seam: upward, size 0
        for (let k = 1000; k < 1010; k++) { m.set(k, k); allKeys.push(k); }
        m.clear();
        if (m._epoch !== 1) failures.push('A2: _epoch 0x' + Number(m._epoch).toString(16) + ' !== 1 after wrap');
        const nz = 512 - countEq(m._stamp, 0);
        if (nz !== 0) failures.push('A2: ' + nz + ' of 512 stamps nonzero after wrap');
        if (m.size !== 0) failures.push('A2: size ' + m.size + ' after wrap');
        let present = 0;
        for (const k of allKeys) if (m.has(k) || m.get(k) !== undefined) present++;
        if (present !== 0) failures.push('A2: ' + present + ' of 210 keys present after wrap');
        let fe = 0, it = 0;
        m.forEach(() => { fe++; });
        for (const e of m) { if (e) it++; }
        if (fe !== 0) failures.push('A2: forEach visited ' + fe + ' after wrap');
        if (it !== 0) failures.push('A2: iterator visited ' + it + ' after wrap');
        for (let k = 5000; k < 5050; k++) m.set(k, k);
        if (m.size !== 50) failures.push('A2: size ' + m.size + ' !== 50 after refill');
        let fe2 = 0;
        m.forEach(() => { fe2++; });
        if (fe2 !== 50) failures.push('A2: forEach visited ' + fe2 + ' !== 50 after refill');
    }, 'A2', failures);
    return failures;
}

// ---------------------------------------------------------------- A3
// mode: 'forEach' | 'iter'; wrap: false | 'seam' | 'public'. 'seam' writes the epoch to the max so the
// mid-walk clear() wraps; 'public' reaches the max with EPOCH_MAX - 1 public clears (no `_epoch` write).
function scenarioA3(Ctor, mode, wrap) {
    const failures = [];
    const tag = 'A3 ' + mode + (wrap ? ' wrap-' + wrap : '');
    guard(() => {
        const m = new Ctor(256, 7);
        if (wrap === 'seam') { m.clear(); m._epoch = EPOCH_MAX; } // size 0, upward only
        else if (wrap === 'public') { for (let c = 0; c < EPOCH_MAX - 1; c++) m.clear(); } // 1 + 65534 = 65535
        for (let k = 0; k < 100; k++) m.set(k, k + 1000);
        if (m.size !== 100) failures.push(tag + ': setup size ' + m.size);
        // first live slot in slot order (independent scan; the walk is slot-ordered)
        let first = -1;
        for (let i = 0; i < m._stamp.length; i++) if (m._stamp[i] === m._epoch) { first = i; break; }
        if (first < 0) { failures.push(tag + ': no live slot before walk'); return; }
        const seen = [];
        let n = 0;
        const act = () => {
            m.clear();
            for (let k = 10000; k < 10100; k++) m.set(k, k + 1);
        };
        if (mode === 'forEach') {
            m.forEach((k, v, self) => {
                if (self !== m) failures.push(tag + ': third arg is not the map');
                if (n++ === 0) act(); else seen.push(k, v);
            });
        } else {
            for (const e of m) {
                if (n++ === 0) act(); else seen.push(e[0], e[1]);
            }
        }
        if (wrap && m._epoch !== 1) failures.push(tag + ': _epoch ' + m._epoch + ' !== 1 (clear did not wrap)');
        // expected: the live slots above `first` after the mutation, in slot order
        const exp = [];
        for (let i = first + 1; i < m._stamp.length; i++) {
            if (m._stamp[i] === m._epoch) exp.push(m._keys[i], m._vals[i]);
        }
        if (exp.length < 100) failures.push(tag + ': fewer than 50 live slots above the first slot (' + (exp.length / 2) + ')'); // oracle floor
        if (seen.length !== exp.length) failures.push(tag + ': visited ' + (seen.length / 2) + ' after the first, expected ' + (exp.length / 2));
        else for (let i = 0; i < exp.length; i++) if (!Object.is(seen[i], exp[i])) { failures.push(tag + ': visit sequence differs at ' + i); break; }
        let orig = 0;
        for (let i = 0; i < seen.length; i += 2) if (seen[i] < 10000) orig++;
        if (orig !== 0) failures.push(tag + ': ' + orig + ' original keys visited after clear');
        if (m.size !== 100) failures.push(tag + ': size ' + m.size + ' !== 100');
    }, tag, failures);
    return failures;
}

// ---------------------------------------------------------------- RESTORE (re-seed restore path)
// A TOTAL re-seed failure (all 32 seed tries fail) is astronomically rare, so no public op reaches
// it: the seam is an instance-level _place stub that fails the 51st placement of each of the first 32
// seed attempts, then _reseed is called directly. The restore (attempt 33, original seed) runs real.
function scenarioRESTORE(Ctor) {
    const failures = [];
    guard(() => {
        const m = new Ctor(300, 11);
        m.clear(); // epoch 2: stale-vs-live distinction
        const keys = [];
        for (let k = 0; k < 100; k++) { keys.push(k * 13 + 5); m.set(k * 13 + 5, k); }
        const seed0 = m.seed, size0 = m.size, e0 = m._epoch, real = m._place;
        let last = null, attempts = 0, n = 0, forced = 0;
        m._place = function (k, v) {
            if (this._seed !== last) { last = this._seed; attempts++; n = 0; }
            n++;
            if (attempts <= 32 && n === 51) { forced++; return false; }
            return real.call(this, k, v);
        };
        let threw = '';
        try { m._reseed(999999, 999999, 1); } catch (e) { threw = String(e && e.message); }
        delete m._place;
        if (forced !== 32) failures.push('RESTORE: forced ' + forced + ' failures !== 32 (total failure not driven)');
        if (!/could not place key/.test(threw)) failures.push('RESTORE: expected "could not place key" throw, got: ' + threw);
        if (m.seed !== seed0) failures.push('RESTORE: seed not restored');
        if (m.size !== size0) failures.push('RESTORE: size ' + m.size + ' !== ' + size0);
        if (m._epoch !== e0) failures.push('RESTORE: _epoch moved');
        let live = 0, bad = 0;
        const st = m._stamp;
        for (let i = 0; i < st.length; i++) { if (st[i] === m._epoch) live++; else if (st[i] !== 0) bad++; }
        if (live !== size0) failures.push('RESTORE: ' + live + ' live stamps !== size ' + size0);
        if (bad !== 0) failures.push('RESTORE: ' + bad + ' stamps outside {0, epoch}');
        let fe = 0, it = 0;
        m.forEach(() => { fe++; });
        for (const e of m) { if (e) it++; }
        if (fe !== size0) failures.push('RESTORE: forEach visited ' + fe + ' !== ' + size0);
        if (it !== size0) failures.push('RESTORE: iterator visited ' + it + ' !== ' + size0);
        let wrongVal = 0;
        for (let i = 0; i < keys.length; i++) if (m.get(keys[i]) !== i) wrongVal++;
        if (wrongVal !== 0) failures.push('RESTORE: ' + wrongVal + ' prior keys missing or wrong value');
        if (m.has(999999)) failures.push('RESTORE: rejected key present');
    }, 'RESTORE', failures);
    return failures;
}

// ---------------------------------------------------------------- W (public wrap + private stamp state)
// One op sequence on new Ctor(256, 7), NO `_epoch` write. N = clears so far. The sequence is driven once
// per Ctor; `pub` holds the public-surface failures (no `_` field is read to feed them), `priv` the
// private-state failures of A2 (Uint16 column, epoch values, stamp counts).
//   set 0..199; clear (N 1); set 1000..1009; clear x 65533 (N 65534, epoch at the bound);
//   set 2000..2049; clear (N 65535, the wrap); set 5000..5049, update set(5000, -1), delete(5001);
//   clear x 65535 (N 131070); set(7, 7).
// Expected epoch after N clears = 1 + (N mod 65535): 2, 65535, 1, 1 (spec arithmetic, not a build run).
const wCache = new WeakMap();
function scenarioW(Ctor) {
    if (wCache.has(Ctor)) return wCache.get(Ctor);
    const pub = [], priv = [];
    const walk = (m) => {
        let fe = 0, it = 0;
        m.forEach(() => { fe++; });
        for (const e of m) { if (e) it++; }
        return [fe, it];
    };
    const presentCount = (m, keys) => { let n = 0; for (const k of keys) if (m.has(k) || m.get(k) !== undefined) n++; return n; };
    const earlier = []; // the 260 keys set before the wrap clear: 0..199, 1000..1009, 2000..2049
    guard(() => {
        const m = new Ctor(256, 7); // 512 slots
        // ---- fresh private shape (A2): Uint16 column, 2 B per slot
        if (!(m._stamp instanceof Uint16Array)) priv.push('W: _stamp is not a Uint16Array');
        if (m._stamp.BYTES_PER_ELEMENT !== 2) priv.push('W: BYTES_PER_ELEMENT ' + m._stamp.BYTES_PER_ELEMENT + ' !== 2');
        if (m._stamp.length !== 512) priv.push('W: _stamp.length ' + m._stamp.length + ' !== 512');
        if (m._stamp.byteLength !== 1024) priv.push('W: _stamp.byteLength ' + m._stamp.byteLength + ' !== 1024');
        if (m._stamp.byteLength !== 2 * m._keys.length) priv.push('W: _stamp.byteLength ' + m._stamp.byteLength + ' !== 2 x _keys.length ' + m._keys.length);
        if (m._epoch !== 1) priv.push('W: fresh _epoch ' + m._epoch + ' !== 1');
        // ---- set 0..199, clear (N 1)
        for (let k = 0; k < 200; k++) { m.set(k, k + 1); earlier.push(k); }
        if (m.size !== 200) pub.push('W: size ' + m.size + ' !== 200 after 200 sets');
        m.clear();
        if (m.size !== 0) pub.push('W: size ' + m.size + ' after clear N=1');
        if (presentCount(m, earlier) !== 0) pub.push('W: keys 0..199 present after clear N=1');
        if (m._epoch !== 2) priv.push('W: _epoch ' + m._epoch + ' !== 2 at N=1');
        const s1 = countEq(m._stamp, 1);
        if (s1 !== 200) priv.push('W: ' + s1 + ' slots hold stamp 1 after the first clear, expected 200');
        // ---- set 1000..1009, clear x 65533 (N 65534)
        const mid = [];
        for (let k = 1000; k < 1010; k++) { m.set(k, k); mid.push(k); earlier.push(k); }
        if (m.size !== 10) pub.push('W: size ' + m.size + ' !== 10 after 10 sets');
        for (let c = 0; c < 65533; c++) m.clear();
        if (m.size !== 0) pub.push('W: size ' + m.size + ' at N=65534');
        if (presentCount(m, mid) !== 0) pub.push('W: keys 1000..1009 present at N=65534');
        if (m._epoch !== 65535) priv.push('W: _epoch ' + m._epoch + ' !== 65535 at N=65534');
        // ---- at the bound: set 2000..2049, read back, walks
        const bound = [];
        for (let k = 2000; k < 2050; k++) { m.set(k, k * 2); bound.push(k); earlier.push(k); }
        let miss = 0, wrongV = 0;
        for (const k of bound) { if (!m.has(k)) miss++; if (m.get(k) !== k * 2) wrongV++; }
        if (miss !== 0) pub.push('W: ' + miss + ' of 50 bound keys missing at the bound');
        if (wrongV !== 0) pub.push('W: ' + wrongV + ' of 50 bound keys read a wrong value');
        if (m.size !== 50) pub.push('W: size ' + m.size + ' !== 50 at the bound');
        let w = walk(m);
        if (w[0] !== 50) pub.push('W: forEach visited ' + w[0] + ' !== 50 at the bound');
        if (w[1] !== 50) pub.push('W: iterator visited ' + w[1] + ' !== 50 at the bound');
        const sb = countEq(m._stamp, 65535);
        if (sb !== 50) priv.push('W: ' + sb + ' slots hold stamp 65535 at the bound, expected 50');
        if (earlier.length !== 260) pub.push('W: oracle bug, ' + earlier.length + ' earlier keys');
        // ---- the wrap clear (N 65535)
        m.clear();
        if (m.size !== 0) pub.push('W: size ' + m.size + ' after the wrap clear');
        const back = presentCount(m, earlier);
        if (back !== 0) pub.push('W: ' + back + ' of 260 earlier keys present after the wrap clear');
        w = walk(m);
        if (w[0] !== 0) pub.push('W: forEach visited ' + w[0] + ' after the wrap clear');
        if (w[1] !== 0) pub.push('W: iterator visited ' + w[1] + ' after the wrap clear');
        if (m._epoch !== 1) priv.push('W: _epoch ' + m._epoch + ' !== 1 at N=65535 (the wrap)');
        const nz = 512 - countEq(m._stamp, 0);
        if (nz !== 0) priv.push('W: ' + nz + ' of 512 stamps nonzero after N=65535');
        // ---- P3: set 5000..5049 after the wrap
        const post = [];
        for (let j = 0; j < 50; j++) { m.set(5000 + j, 5000 + j); post.push(5000 + j); }
        let pm = 0, pv = 0;
        for (let j = 0; j < 50; j++) { if (!m.has(5000 + j)) pm++; if (m.get(5000 + j) !== 5000 + j) pv++; }
        if (pm !== 0) pub.push('W: P3 ' + pm + ' of 50 post-wrap keys not present');
        if (pv !== 0) pub.push('W: P3 ' + pv + ' of 50 post-wrap keys read a wrong value');
        if (m.size !== 50) pub.push('W: P3 size ' + m.size + ' !== 50');
        w = walk(m);
        if (w[0] !== 50) pub.push('W: P3 forEach visited ' + w[0] + ' !== 50');
        if (w[1] !== 50) pub.push('W: P3 iterator visited ' + w[1] + ' !== 50');
        m.set(5000, -1);
        if (m.size !== 50) pub.push('W: size ' + m.size + ' !== 50 after the update');
        if (m.get(5000) !== -1) pub.push('W: update of 5000 reads ' + m.get(5000));
        m.delete(5001);
        if (m.size !== 49) pub.push('W: size ' + m.size + ' !== 49 after delete(5001)');
        if (m.has(5001)) pub.push('W: 5001 present after delete');
        // ---- clear x 65535 (N 131070)
        for (let c = 0; c < 65535; c++) m.clear();
        if (m.size !== 0) pub.push('W: size ' + m.size + ' at N=131070');
        if (presentCount(m, post) !== 0) pub.push('W: post-wrap keys present at N=131070');
        if (m._epoch !== 1) priv.push('W: _epoch ' + m._epoch + ' !== 1 at N=131070');
        const nz2 = 512 - countEq(m._stamp, 0);
        if (nz2 !== 0) priv.push('W: ' + nz2 + ' of 512 stamps nonzero after N=131070');
        m.set(7, 7);
        if (m.size !== 1 || !m.has(7) || m.get(7) !== 7) pub.push('W: set(7, 7) does not read back after N=131070 (size ' + m.size + ')');
    }, 'W', pub);
    const r = { pub, priv };
    wCache.set(Ctor, r);
    return r;
}

const SCENARIOS = {
    A1: (C) => scenarioA1(C),
    A2: (C) => scenarioA2(C),
    A3fe: (C) => scenarioA3(C, 'forEach', false).concat(scenarioA3(C, 'forEach', 'seam'), scenarioA3(C, 'forEach', 'public')),
    A3fePub: (C) => scenarioA3(C, 'forEach', 'public'),
    RESTORE: (C) => scenarioRESTORE(C),
    A3it: (C) => scenarioA3(C, 'iter', false).concat(scenarioA3(C, 'iter', 'seam'), scenarioA3(C, 'iter', 'public')),
    A3itPub: (C) => scenarioA3(C, 'iter', 'public'),
    Wpub: (C) => scenarioW(C).pub,
    Wpriv: (C) => scenarioW(C).priv,
};

// ---------------------------------------------------------------- mutants (exact single-match text substitutions)
const L4 = 'for (let i = 0; i < total; i++) if (stamp[i] === this._epoch) fn(keys[i], vals[i], this);';
const L5 = 'for (let i = 0; i < total; i++) if (stamp[i] === this._epoch) yield [keys[i], vals[i]];';
const U1_FROM = 'const CUCKOO_EPOCH_MAX = 0xffff;';
const U2_FROM = 'this._stamp = new Uint16Array(total);';
const WRAP = 'this._stamp.fill(0); this._epoch = 1;';
// subs: list of [from, to]; each is count-checked to exactly 1 on the live text. pubClean: Wpub must be [].
const MUTANTS = {
    M1: { subs: [[WRAP, 'this._epoch = 1;']], fails: ['A2', 'Wpub'] },
    M2: { subs: [[WRAP, 'this._stamp.fill(0); this._epoch = 0;']], fails: ['A2', 'Wpub'] },
    M3: { subs: [['if (this._epoch === CUCKOO_EPOCH_MAX) {', 'if (this._epoch !== 0) {']], fails: ['A1', 'Wpriv'] },
    M4: { subs: [[L4, 'for (let i = 0, e = this._epoch; i < total; i++) if (stamp[i] === e) fn(keys[i], vals[i], this);']], fails: ['A3fe', 'A3fePub'] },
    M5: { subs: [[L5, 'for (let i = 0, e = this._epoch; i < total; i++) if (stamp[i] === e) yield [keys[i], vals[i]];']], fails: ['A3it', 'A3itPub'] },
    M7: { subs: [['this._seed = oldSeed; this._seed2 = oldSeed2;\n        stamp.fill(0); this._size = 0;', 'this._seed = oldSeed; this._seed2 = oldSeed2;\n        this._size = 0;']], fails: ['RESTORE'] },
    M6: { subs: [[U1_FROM, 'const CUCKOO_EPOCH_MAX = 0x10000;']], fails: ['A2', 'Wpub'] },
    M8: { subs: [[U1_FROM, 'const CUCKOO_EPOCH_MAX = 0x3fffffff;']], fails: ['A2', 'Wpub'] }, // half-change: Uint16 column, old bound
    M9: { subs: [[U2_FROM, 'this._stamp = new Uint32Array(total);']], fails: ['Wpriv'], pubClean: true }, // half-change: Uint32 column, new bound
    OLD: { subs: [[U2_FROM, 'this._stamp = new Uint32Array(total);'], [U1_FROM, 'const CUCKOO_EPOCH_MAX = 0x3fffffff;']], fails: ['Wpriv', 'A2'], pubClean: true }, // code-equal to the pre-B1-U16 build
};

const mutantCache = new Map();
async function loadMutant(name) {
    if (mutantCache.has(name)) return mutantCache.get(name);
    let mutated = SRC_TEXT;
    for (const [from, to] of MUTANTS[name].subs) {
        const parts = mutated.split(from);
        if (parts.length - 1 !== 1) assert.fail('mutant ' + name + ': anchor matched ' + (parts.length - 1) + ' times (need exactly 1): ' + from);
        mutated = parts[0] + to + parts[1];
    }
    if (mutated === SRC_TEXT) assert.fail('mutant ' + name + ': substitution is a no-op');
    const dir = mkdtempSync(join(tmpdir(), 'cucustamp-'));
    try {
        const file = join(dir, 'O1.mjs');
        writeFileSync(file, mutated);
        const mod = await import(pathToFileURL(file).href);
        mutantCache.set(name, mod.CuckooMap);
        return mod.CuckooMap;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

// ---------------------------------------------------------------- tests
test('live build: A1 O(1) non-wrap clear, stamps after churn and re-seed', () => {
    assert.deepEqual(SCENARIOS.A1(LIVE), []);
});
test('live build: A2 forced epoch wrap', () => {
    assert.deepEqual(SCENARIOS.A2(LIVE), []);
});
test('live build: A3 re-entrant clear during forEach (non-wrap and wrap)', () => {
    assert.deepEqual(SCENARIOS.A3fe(LIVE), []);
});
test('live build: A3 re-entrant clear during the iterator (non-wrap and wrap)', () => {
    assert.deepEqual(SCENARIOS.A3it(LIVE), []);
});
test('live build: RESTORE total re-seed failure restores the logical contents', () => {
    assert.deepEqual(SCENARIOS.RESTORE(LIVE), []);
});
test('live build: Wpub public-surface wrap (no _ read, no seam)', () => {
    assert.deepEqual(SCENARIOS.Wpub(LIVE), []);
});
test('live build: Wpriv private stamp state (Uint16 column, epoch values)', () => {
    assert.deepEqual(SCENARIOS.Wpriv(LIVE), []);
});
test('live build: the epoch stays in [1, 65535] across the wrap (Q-FIX)', () => {
    const m = new LIVE(8);
    m._epoch = EPOCH_MAX - 1; // seam arm
    m.clear();
    assert.equal(m._epoch, EPOCH_MAX);
    m.clear(); // the clear that would pass the bound wraps
    assert.equal(m._epoch, 1);
    // seam-free arm: 1 + 65534 clears = 65535, +1 wraps to 1, +65535 returns to 1 (1 + N mod 65535)
    const f = new LIVE(8);
    for (let c = 0; c < EPOCH_MAX - 1; c++) f.clear();
    assert.equal(f._epoch, EPOCH_MAX);
    f.clear();
    assert.equal(f._epoch, 1);
    for (let c = 0; c < EPOCH_MAX; c++) f.clear();
    assert.equal(f._epoch, 1);
});

for (const name of Object.keys(MUTANTS)) {
    test('mutant ' + name + ' is killed by ' + MUTANTS[name].fails.join(', '), async () => {
        const C = await loadMutant(name);
        for (const id of MUTANTS[name].fails) {
            const f = SCENARIOS[id](C);
            assert.ok(f.length >= 1, name + ' survived ' + id + ' (0 failures)');
            console.log('[CuckooMapStamp] ' + name + ' x ' + id + ': ' + f.length + ' failure(s); first: ' + f[0]);
        }
        if (MUTANTS[name].pubClean) assert.deepEqual(SCENARIOS.Wpub(C), [], name + ': Wpub must be [] (public surface equal to the real build)');
    });
}
