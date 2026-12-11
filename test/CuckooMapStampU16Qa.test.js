/**
 * @zakkster/lite-o1 -- CuckooMap Uint16 stamp column, QA boundary groups (B1-U16 qa, node:test).
 *
 * Written from SPEC-B1-U16 (epoch in [1, 65535], one O(capacity) refill per 65535 clears, the wrap
 * reachable through the public API). It pins three things the sibling files leave open
 * (test/CuckooMapStamp.test.js A1-A3 / W, test/CuckooMapStampQa.test.js G1-G8,
 * test/CuckooMapStampParity.test.js):
 *   - they cross the wrap on columns of at most 2048 slots, so a refill that stops at slot 2^16
 *     passes all three (ZT, ZE);
 *   - a refill that leaves stale stamps other than 1 is caught there by private stamp counts or
 *     through the `_epoch` write seam only: their two seam-free public traces (Wpub, the Parity
 *     public-wrap trace) pass on it (ZS), because they read the map again only at epoch 1;
 *   - their walk scenarios (A3, G4) pass on a dropped or partial refill (M1, Z0, Z1): none keeps
 *     stale stamps of the restart epoch above a pending cursor, none spans a full cycle.
 *
 * Each check is `scenario(Ctor) -> { pub, cov }`:
 *   pub  failures of the PUBLIC surface (size / capacity / set / get / has / delete / forEach / the
 *        iterator). No `_` field is read to feed them and no `_epoch` is ever written: the epoch is
 *        moved by public clear() calls only.
 *   cov  coverage failures (PRIVATE reads of _epoch / _stamp / _fourB / _keys): they prove that the
 *        run really stood where the title says (epoch value, stamps in both tables, slots on both
 *        sides of 2^16). A scenario whose coverage fails proves nothing, so the live build must
 *        return [] for both lists.
 *
 * Scenario  what it drives                                                          killed mutants
 *   H1   ABA across ONE FULL CYCLE: 200 keys planted at epoch e, 65535 public
 *        clears later the epoch is e again; e = 1, 2, 3, 0x8000, 0xfffe, 0xffff.
 *        No key may read back, delete() of one is false and leaves size 0,
 *        a re-set counts as a NEW key                                               ZS, Z0, Z1, M1
 *   H2   the refill on a column LONGER than 2^16 slots (262144), stale stamps on
 *        both sides of slot 65536 and on slots 65535 / 65536 themselves             ZT, ZE, Z0, Z1, M1
 *   H4   the LAST slot: capacity 8 (16 slots), 12 fixed keys planted at epoch 1 fill table 0
 *        and table 1's last bucket (slots 12..15), then 65535 public clears. No planted
 *        key reads back (has / get / delete / forEach / iterator), a re-set is NEW     ZL
 *   H3   a PENDING forEach / iterator walk: (a) the wrapping clear at 0xffff with
 *        live entries and stale stamp-1 entries in BOTH tables above the cursor,
 *        (b) the same + sets, (c) one full cycle of 65535 clears inside the walk    ZS, Z0, Z1, M1
 *
 * Mutants (exact single-match substitutions on the live O1.js TEXT; count !== 1 or a no-op fails):
 *   ZS   the refill zeroes only the stamps equal to 1 (the restart epoch), not the column
 *   ZT   the refill stops at slot 2^16:        fill(0, 0, 0x10000)
 *   ZE   the refill stops at the epoch bound:  fill(0, 0, CUCKOO_EPOCH_MAX), slot 65535 is left
 *        ZE also leaves slot 65535 stamped: asserted by refillProbe() below, not only printed.
 *   ZL   the refill is one slot short:          fill(0, 0, length - 1), the last slot is left
 *   Z0   the refill covers table 0 only        Z1   the refill covers table 1 only
 *   M1   the refill is dropped (the text of test/CuckooMapStamp.test.js M1; a control here)
 *   OLD  Uint32 column + bound 0x3fffffff (code-equal to the pre-B1-U16 build): every `pub` list must
 *        be [] (the public surface is equal by design) and every `cov` list must be >= 1 (the epoch
 *        never wraps there). That proves the pub lists are independent of the epoch values and of
 *        the wrap (a build with other epochs and no wrap reads the same); it does not prove that
 *        no private field is read -- the code of the pub lists above is the evidence for that.
 *
 * Expected values come from the spec (a cleared map is empty at every later epoch; epoch after N
 * clears = 1 + (N mod 65535)), never from running the build and copying.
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
if (!existsSync(SRC)) throw new Error('[CuckooMapStampU16Qa] LITE_O1_CUSTAMP_SRC file not found: ' + SRC); // fail closed
const SRC_TEXT = readFileSync(SRC, 'utf8');
if (SRC_ENV !== undefined) {
    console.log('[CuckooMapStampU16Qa] SRC ' + SRC + ' sha256/8 ' + createHash('sha256').update(SRC_TEXT).digest('hex').slice(0, 8));
}
const LIVE = (await import(pathToFileURL(SRC).href)).CuckooMap;
if (typeof LIVE !== 'function') throw new Error('[CuckooMapStampU16Qa] no CuckooMap export in ' + SRC);

const EPOCH_MAX = 0xffff; // 2^16 - 1 (SPEC-B1-U16 U1)
const hex = (n) => '0x' + Number(n).toString(16);

// ---------------------------------------------------------------- helpers
function guard(fn, name, failures) { // a scenario that throws is a failure, not a crash
    try { fn(); } catch (e) { failures.push(name + ': threw ' + (e && e.message ? e.message : String(e))); }
}
function walkCounts(m) { // PUBLIC: entries visited by forEach and by the iterator
    let fe = 0, it = 0;
    m.forEach(() => { fe++; });
    for (const e of m) { if (e) it++; }
    return [fe, it];
}
function walkOrder(m) { // PUBLIC: the forEach visit sequence k0, v0, k1, v1, ...
    const out = [];
    m.forEach((k, v) => { out.push(k, v); });
    return out;
}
// PRIVATE (coverage only): slots whose stamp is `v`, counted below / from slot `cut`, above slot `from`.
function split(m, v, cut, from) {
    const st = m._stamp;
    let lo = 0, hi = 0;
    for (let i = from === undefined ? 0 : from + 1; i < st.length; i++) if (st[i] === v) { if (i < cut) lo++; else hi++; }
    return [lo, hi];
}
function firstLive(m) { // PRIVATE (coverage only): the slot a walk visits first
    for (let i = 0; i < m._stamp.length; i++) if (m._stamp[i] === m._epoch) return i;
    return -1;
}

// ---------------------------------------------------------------- H1: ABA across one full cycle
// A fresh map is moved to epoch e by e - 1 public clears, 200 keys are planted, then 65535 more
// clears walk the epoch through EVERY value once and back to e (one wrap on the way). A stale stamp
// that survived the refill would equal the live epoch again exactly here.
const H1_EPOCHS = [1, 2, 3, 0x8000, EPOCH_MAX - 1, EPOCH_MAX];
function scenarioH1(Ctor) {
    const pub = [], cov = [];
    for (const e of H1_EPOCHS) {
        const tag = 'H1 e=' + hex(e);
        guard(() => {
            const m = new Ctor(256, 7); // 512 slots, capacity 460; table 1 = slots 256..511
            for (let c = 1; c < e; c++) m.clear();
            if (m._epoch !== e) cov.push(tag + ': _epoch ' + m._epoch + ' after ' + (e - 1) + ' clears, expected ' + e);
            const S = [], V = [];
            for (let j = 0; j < 200; j++) { S.push(e * 4099 + j * 7 + 1); V.push(-(j + 0.5)); m.set(S[j], V[j]); }
            let miss = 0;
            for (let j = 0; j < 200; j++) if (m.has(S[j]) !== true || m.get(S[j]) !== V[j]) miss++;
            if (m.size !== 200 || miss !== 0) pub.push(tag + ': planting, size ' + m.size + ' / ' + miss + ' of 200 keys do not read back');
            const planted = split(m, m._epoch, m._fourB);
            if (!(planted[0] >= 100 && planted[1] >= 5)) cov.push(tag + ': coverage, planted stamps table 0 x' + planted[0] + ' / table 1 x' + planted[1] + ' (need >= 100 / >= 5)');
            // ---- the cycle: after EVERY clear the map is empty and 8 fixed sleepers stay absent
            let sightings = 0, firstAt = 0, sizeBad = 0;
            for (let c = 1; c <= EPOCH_MAX; c++) {
                m.clear();
                if (m.size !== 0) sizeBad++;
                for (let p = 0; p < 200; p += 28) if (m.has(S[p])) { sightings++; if (firstAt === 0) firstAt = c; }
            }
            if (m._epoch !== e) cov.push(tag + ': _epoch ' + m._epoch + ' after one full cycle of 65535 clears, expected ' + e + ' again');
            if (sizeBad !== 0) pub.push(tag + ': size !== 0 after ' + sizeBad + ' of the 65535 clears');
            if (sightings !== 0) pub.push(tag + ': ' + sightings + ' sightings of 8 probed sleepers during the cycle (first after clear ' + firstAt + ' of 65535)');
            // ---- one cycle later, at the epoch NUMBER of the planting
            const w = walkCounts(m);
            if (w[0] !== 0 || w[1] !== 0) pub.push(tag + ': forEach / iterator visit ' + w[0] + ' / ' + w[1] + ' entries one cycle later, expected 0 / 0');
            let seen = 0; // half A: by has / get
            for (let j = 0; j < 100; j++) if (m.has(S[j]) !== false || m.get(S[j]) !== undefined) seen++;
            if (seen !== 0) pub.push(tag + ': ' + seen + ' of 100 sleepers read present one cycle later (a stale stamp equals the live epoch again)');
            let delTrue = 0; // half B: by delete FIRST, no read before it
            for (let j = 100; j < 200; j++) if (m.delete(S[j]) !== false) delTrue++;
            if (delTrue !== 0) pub.push(tag + ': delete returned true for ' + delTrue + ' of 100 keys planted one cycle earlier');
            if (m.size !== 0) pub.push(tag + ': size ' + m.size + ' after deleting absent keys, expected 0');
            // ---- the map still works here: a re-set of a sleeper is a NEW key, fresh keys read back
            let notNew = 0;
            for (let j = 0; j < 100; j++) { const s0 = m.size; m.set(S[j], j + 0.25); if (m.size !== s0 + 1) notNew++; }
            if (notNew !== 0) pub.push(tag + ': ' + notNew + ' of 100 re-sets of a sleeper did not grow size (taken as an update of a stale entry)');
            for (let j = 0; j < 60; j++) m.set(900000 + j, j);
            let bad = 0;
            for (let j = 0; j < 100; j++) if (m.get(S[j]) !== j + 0.25) bad++;
            for (let j = 0; j < 60; j++) if (m.get(900000 + j) !== j) bad++;
            for (let j = 100; j < 200; j++) if (m.has(S[j]) !== false) bad++;
            const w2 = walkCounts(m);
            if (m.size !== 160 || bad !== 0 || w2[0] !== 160 || w2[1] !== 160) {
                pub.push(tag + ': after the cycle, size ' + m.size + ' / ' + bad + ' wrong reads / walks ' + w2[0] + ', ' + w2[1] + ' (expected 160 / 0 / 160, 160)');
            }
        }, tag, pub);
    }
    return { pub, cov };
}

// ---------------------------------------------------------------- H2: the refill on a column longer than 2^16
// The stamp holds an epoch, never a slot index, so the column length is free of the 16-bit width:
// the refill must reach every slot of a column that is longer than 65536 elements.
function scenarioH2(Ctor) {
    const pub = [], cov = [], tag = 'H2';
    guard(() => {
        const m = new Ctor(120000, 7); // minB = ceil(1200000 / 72) = 16667 -> 32768 buckets per table, 262144 slots
        const N = 200000, EDGE = 0x10000, key = (j) => j * 11 + 5;
        if (m.capacity !== 235929) cov.push(tag + ': capacity ' + m.capacity + ' !== 235929 (floor(0.9 x 262144))');
        if (m._stamp.length !== 262144 || m._fourB !== 131072) cov.push(tag + ': geometry ' + m._stamp.length + ' slots / table 1 at ' + m._fourB + ', expected 262144 / 131072');
        for (let j = 0; j < N; j++) m.set(key(j), j + 0.5);
        if (m.size !== N) pub.push(tag + ': size ' + m.size + ' !== ' + N + ' after planting');
        if (m._epoch !== 1) cov.push(tag + ': planting epoch ' + m._epoch + ' !== 1');
        const sides = split(m, 1, EDGE), tables = split(m, 1, m._fourB);
        if (!(sides[0] >= 30000 && sides[1] >= 90000 && tables[1] >= 10000)) {
            cov.push(tag + ': coverage, planted stamps below 2^16 x' + sides[0] + ' / from 2^16 x' + sides[1] + ' / table 1 x' + tables[1] + ' (need >= 30000 / >= 90000 / >= 10000)');
        }
        if (m._stamp[EDGE - 1] !== 1 || m._stamp[EDGE] !== 1) cov.push(tag + ': coverage, stamps of slots 65535 / 65536 are ' + m._stamp[EDGE - 1] + ' / ' + m._stamp[EDGE] + ', expected 1 / 1');
        const kBelow = m._keys[EDGE - 1], kAt = m._keys[EDGE]; // named in a failure message only
        for (let c = 1; c <= EPOCH_MAX; c++) m.clear(); // N = 65535: the wrap; the epoch restarts at 1
        if (m._epoch !== 1) cov.push(tag + ': _epoch ' + m._epoch + ' after 65535 clears, expected 1 (the wrap)');
        if (m.size !== 0) pub.push(tag + ': size ' + m.size + ' after the wrap');
        let ghosts = 0, first = 0;
        for (let j = 0; j < N; j++) if (m.has(key(j)) !== false || m.get(key(j)) !== undefined) { if (ghosts === 0) first = key(j); ghosts++; }
        if (ghosts !== 0) {
            pub.push(tag + ': ' + ghosts + ' of ' + N + ' pre-wrap keys present after the wrap (first ' + first + '; key of slot 65535 present: ' +
                m.has(kBelow) + ', of slot 65536: ' + m.has(kAt) + '): the refill did not reach the whole column');
        }
        const w = walkCounts(m);
        if (w[0] !== 0 || w[1] !== 0) pub.push(tag + ': forEach / iterator visit ' + w[0] + ' / ' + w[1] + ' entries after the wrap, expected 0 / 0');
        for (let j = 0; j < 1000; j++) m.set(-(j + 1), j); // fresh keys (negative: none was planted)
        let bad = 0;
        for (let j = 0; j < 1000; j++) if (m.get(-(j + 1)) !== j) bad++;
        const w2 = walkCounts(m);
        if (m.size !== 1000 || bad !== 0 || w2[0] !== 1000 || w2[1] !== 1000) {
            pub.push(tag + ': after the wrap + 1000 sets, size ' + m.size + ' / ' + bad + ' wrong reads / walks ' + w2[0] + ', ' + w2[1] + ' (expected 1000 / 0 / 1000, 1000)');
        }
    }, tag, pub);
    return { pub, cov };
}

// ---------------------------------------------------------------- H4: the LAST slot of the column
// capacity 8 -> 16 slots (table 0 = slots 0..7, table 1 = slots 8..15, table 1's last bucket = 12..15).
// H4_KEYS were found by an offline search (not part of this file): planted in this order at epoch 1 with
// seed 7, they fill all 8 slots of table 0 and all 4 slots of table 1's LAST bucket, so slot 15 (the last
// slot) and slot 0 both carry stamp 1. A refill that stops one slot short leaves slot 15 at stamp 1, live
// again at epoch 1 after the wrap (ZL); every other scenario leaves its last slot unstamped or unobserved.
const H4_KEYS = [247,264,281,298,315,332,349,366,383,400,417,434];
function scenarioH4(Ctor) {
    const pub = [], cov = [], tag = 'H4';
    guard(() => {
        const m = new Ctor(8, 7);
        const N = H4_KEYS.length;
        if (m._stamp.length !== 16 || m._fourB !== 8) cov.push(tag + ': geometry ' + m._stamp.length + ' slots / table 1 at ' + m._fourB + ', expected 16 / 8');
        for (let j = 0; j < N; j++) m.set(H4_KEYS[j], j + 0.5);
        if (m.size !== N) pub.push(tag + ': size ' + m.size + ' !== ' + N + ' after planting');
        let miss = 0;
        for (let j = 0; j < N; j++) if (m.has(H4_KEYS[j]) !== true || m.get(H4_KEYS[j]) !== j + 0.5) miss++;
        if (miss !== 0) pub.push(tag + ': ' + miss + ' of ' + N + ' planted keys do not read back');
        if (m._epoch !== 1) cov.push(tag + ': planting epoch ' + m._epoch + ' !== 1');
        const st = m._stamp;
        if (st[st.length - 1] !== 1 || st[0] !== 1) cov.push(tag + ': coverage, stamps of slots 15 / 0 are ' + st[st.length - 1] + ' / ' + st[0] + ', expected 1 / 1');
        const t0 = split(m, 1, m._fourB);
        if (t0[0] !== 8) cov.push(tag + ': coverage, table 0 holds ' + t0[0] + ' stamps of 1, expected 8 (full)');
        for (let i = 12; i < 16; i++) if (st[i] !== 1) cov.push(tag + ': coverage, slot ' + i + ' of the last bucket of table 1 has stamp ' + st[i] + ', expected 1');
        for (let c = 1; c <= EPOCH_MAX; c++) m.clear(); // N = 65535: the wrap; the epoch restarts at 1
        if (m._epoch !== 1) cov.push(tag + ': _epoch ' + m._epoch + ' after 65535 clears, expected 1 (the wrap)');
        if (m.size !== 0) pub.push(tag + ': size ' + m.size + ' after the wrap');
        let has = 0, get = 0;
        for (let j = 0; j < N; j++) { if (m.has(H4_KEYS[j]) !== false) has++; if (m.get(H4_KEYS[j]) !== undefined) get++; }
        if (has !== 0 || get !== 0) pub.push(tag + ': after the wrap ' + has + ' planted keys read present by has, ' + get + ' by get (of ' + N + ')');
        const w = walkCounts(m);
        if (w[0] !== 0 || w[1] !== 0) pub.push(tag + ': forEach / iterator visit ' + w[0] + ' / ' + w[1] + ' entries after the wrap, expected 0 / 0');
        let del = 0;
        for (let j = 0; j < N; j++) if (m.delete(H4_KEYS[j]) !== false) del++;
        if (del !== 0) pub.push(tag + ': delete returned true for ' + del + ' of ' + N + ' keys planted before the wrap');
        if (m.size !== 0) pub.push(tag + ': size ' + m.size + ' after deleting absent keys, expected 0');
        let notNew = 0;
        for (let j = 0; j < N; j++) { const s0 = m.size; m.set(H4_KEYS[j], -j); if (m.size !== s0 + 1) notNew++; }
        if (notNew !== 0) pub.push(tag + ': ' + notNew + ' of ' + N + ' re-sets of a planted key did not grow size (taken as an update of a stale entry)');
        let bad = 0;
        for (let j = 0; j < N; j++) if (m.get(H4_KEYS[j]) !== -j) bad++;
        const w2 = walkCounts(m);
        if (m.size !== N || bad !== 0 || w2[0] !== N || w2[1] !== N) pub.push(tag + ': after the re-sets, size ' + m.size + ' / ' + bad + ' wrong reads / walks ' + w2[0] + ', ' + w2[1] + ' (expected ' + N + ' / 0 / ' + N + ', ' + N + ')');
    }, tag, pub);
    return { pub, cov };
}

// ---------------------------------------------------------------- H3: a pending walk across the wrap / a full cycle
// mode: 'forEach' | 'iter'. The walk runs `onFirst` at its FIRST visit and records every later visit.
function scenarioH3(Ctor, mode) {
    const pub = [], cov = [], base = 'H3 ' + mode;
    const walkAfterFirst = (m, onFirst) => {
        const after = [];
        let n = 0;
        if (mode === 'forEach') m.forEach((k, v) => { if (n++ === 0) onFirst(); else after.push(k, v); });
        else {
            const it = m[Symbol.iterator]();
            for (let r = it.next(); !r.done; r = it.next()) { if (n++ === 0) onFirst(); else after.push(r.value[0], r.value[1]); }
        }
        return { after, n };
    };
    const allAbsent = (m, lo, n) => { let g = 0; for (let j = 0; j < n; j++) if (m.has(lo + j) !== false || m.get(lo + j) !== undefined) g++; return g; };
    // 200 sleepers at epoch 1, 65534 public clears (epoch 0xffff), 200 live keys at the bound.
    const atBound = (tag) => {
        const m = new Ctor(256, 7); // 512 slots; table 1 = slots 256..511
        for (let j = 0; j < 200; j++) m.set(100000 + j, j);
        for (let c = 1; c <= EPOCH_MAX - 1; c++) m.clear();
        if (m._epoch !== EPOCH_MAX) cov.push(tag + ': _epoch ' + hex(m._epoch) + ' after 65534 clears, expected 0xffff');
        if (allAbsent(m, 100000, 200) !== 0) pub.push(tag + ': sleepers present at the bound');
        for (let j = 0; j < 200; j++) m.set(200000 + j, -j);
        if (m.size !== 200) pub.push(tag + ': size ' + m.size + ' !== 200 at the bound');
        const cur = firstLive(m), live = split(m, EPOCH_MAX, m._fourB, cur), stale = split(m, 1, m._fourB, cur);
        if (!(live[0] >= 100 && live[1] >= 5 && stale[0] >= 10 && stale[1] >= 3)) {
            cov.push(tag + ': coverage above the cursor, live table 0 x' + live[0] + ' / table 1 x' + live[1] + ', stale stamp 1 table 0 x' + stale[0] + ' / table 1 x' + stale[1] + ' (need >= 100 / 5 / 10 / 3)');
        }
        return m;
    };
    // ---- (a) the wrapping clear under a pending walk: nothing may be visited after it
    guard(() => {
        const tag = base + ' a';
        const m = atBound(tag);
        const r = walkAfterFirst(m, () => { m.clear(); }); // N = 65535: the wrap
        if (m._epoch !== 1) cov.push(tag + ': _epoch ' + hex(m._epoch) + ' after the wrapping clear, expected 1');
        if (r.n < 1) pub.push(tag + ': the walk visited nothing');
        if (r.after.length !== 0) pub.push(tag + ': ' + (r.after.length / 2) + ' entries visited after the wrapping clear emptied the map (first key ' + r.after[0] + ')');
        const g = allAbsent(m, 100000, 200) + allAbsent(m, 200000, 200);
        if (m.size !== 0 || g !== 0) pub.push(tag + ': after the walk, size ' + m.size + ' / ' + g + ' of 400 earlier keys present');
    }, base + ' a', pub);
    // ---- (b) the wrapping clear + 60 sets under a pending walk: only the fresh keys, in slot order
    guard(() => {
        const tag = base + ' b';
        const m = atBound(tag);
        const r = walkAfterFirst(m, () => { m.clear(); for (let j = 0; j < 60; j++) m.set(300000 + j, j + 0.5); });
        if (m._epoch !== 1) cov.push(tag + ': _epoch ' + hex(m._epoch) + ' after the wrapping clear, expected 1');
        const seen = new Set();
        let stray = 0, dup = 0, wrongV = 0;
        for (let i = 0; i < r.after.length; i += 2) {
            const k = r.after[i], v = r.after[i + 1];
            if (!(k >= 300000 && k < 300060)) { stray++; continue; }
            if (seen.has(k)) dup++;
            seen.add(k);
            if (v !== k - 300000 + 0.5) wrongV++;
        }
        if (stray !== 0 || dup !== 0 || wrongV !== 0) pub.push(tag + ': after the wrapping clear the walk visited ' + stray + ' pre-clear keys, ' + dup + ' duplicates, ' + wrongV + ' wrong values');
        if (seen.size < 1) pub.push(tag + ': the walk visited no key set after the wrapping clear');
        // public order oracle: nothing changes after onFirst, so the rest of the pending walk is a SUFFIX of a full walk
        const full = walkOrder(m), off = full.length - r.after.length;
        let suffix = off >= 0;
        for (let i = 0; suffix && i < r.after.length; i++) if (!Object.is(full[off + i], r.after[i])) suffix = false;
        if (!suffix) pub.push(tag + ': the visits after the clear are not the tail of a full walk (' + (r.after.length / 2) + ' vs ' + (full.length / 2) + ' entries)');
        const w = walkCounts(m), g = allAbsent(m, 100000, 200) + allAbsent(m, 200000, 200);
        if (m.size !== 60 || w[0] !== 60 || w[1] !== 60 || g !== 0) pub.push(tag + ': after the walk, size ' + m.size + ' / walks ' + w[0] + ', ' + w[1] + ' / ' + g + ' of 400 earlier keys present (expected 60 / 60, 60 / 0)');
    }, base + ' b', pub);
    // ---- (c) one full cycle of 65535 clears inside the walk: the epoch is the number the walk started under
    guard(() => {
        const tag = base + ' c', E = 0x8000;
        const m = new Ctor(256, 7);
        for (let c = 1; c < E; c++) m.clear();
        if (m._epoch !== E) cov.push(tag + ': _epoch ' + hex(m._epoch) + ' before the walk, expected 0x8000');
        for (let j = 0; j < 200; j++) m.set(400000 + j, j);
        if (m.size !== 200) pub.push(tag + ': size ' + m.size + ' !== 200 before the walk');
        const live = split(m, E, m._fourB, firstLive(m));
        if (!(live[0] >= 100 && live[1] >= 5)) cov.push(tag + ': coverage above the cursor, live table 0 x' + live[0] + ' / table 1 x' + live[1] + ' (need >= 100 / >= 5)');
        const r = walkAfterFirst(m, () => { for (let c = 0; c < EPOCH_MAX; c++) m.clear(); });
        if (m._epoch !== E) cov.push(tag + ': _epoch ' + hex(m._epoch) + ' after the cycle inside the walk, expected 0x8000 again');
        if (r.n < 1) pub.push(tag + ': the walk visited nothing');
        if (r.after.length !== 0) pub.push(tag + ': ' + (r.after.length / 2) + ' pre-cycle entries visited after 65535 clears inside the walk (first key ' + r.after[0] + ')');
        const g = allAbsent(m, 400000, 200);
        if (m.size !== 0 || g !== 0) pub.push(tag + ': after the walk, size ' + m.size + ' / ' + g + ' of 200 pre-cycle keys present');
    }, base + ' c', pub);
    return { pub, cov };
}

const RUNNERS = {
    H1: (C) => scenarioH1(C),
    H2: (C) => scenarioH2(C),
    H3fe: (C) => scenarioH3(C, 'forEach'),
    H3it: (C) => scenarioH3(C, 'iter'),
    H4: (C) => scenarioH4(C),
};
const cache = new Map(); // Ctor -> { id -> { pub, cov } }: each scenario runs once per build
function result(C, id) {
    let per = cache.get(C);
    if (!per) { per = {}; cache.set(C, per); }
    if (!per[id]) per[id] = RUNNERS[id](C);
    return per[id];
}

// ---------------------------------------------------------------- mutants (exact single-match text substitutions)
const WRAP = 'this._stamp.fill(0); this._epoch = 1;';
const U1_FROM = 'const CUCKOO_EPOCH_MAX = 0xffff;';
const U2_FROM = 'this._stamp = new Uint16Array(total);';
// fails: scenario ids whose `pub` list must be >= 1. pubClean: every `pub` list must be [], every `cov` list >= 1.
const MUTANTS = {
    ZS: { subs: [[WRAP, 'for (let i = 0, st = this._stamp; i < st.length; i++) if (st[i] === 1) st[i] = 0; this._epoch = 1;']], fails: ['H1', 'H3fe', 'H3it'] },
    ZT: { subs: [[WRAP, 'this._stamp.fill(0, 0, 0x10000); this._epoch = 1;']], fails: ['H2'] },
    ZE: { subs: [[WRAP, 'this._stamp.fill(0, 0, CUCKOO_EPOCH_MAX); this._epoch = 1;']], fails: ['H2'] },
    Z0: { subs: [[WRAP, 'this._stamp.fill(0, 0, this._fourB); this._epoch = 1;']], fails: ['H1', 'H2', 'H3fe', 'H3it'] },
    Z1: { subs: [[WRAP, 'this._stamp.fill(0, this._fourB); this._epoch = 1;']], fails: ['H1', 'H2', 'H3fe', 'H3it'] },
    ZL: { subs: [[WRAP, 'this._stamp.fill(0, 0, this._stamp.length - 1); this._epoch = 1;']], fails: ['H4'] },
    M1: { subs: [[WRAP, 'this._epoch = 1;']], fails: ['H1', 'H2', 'H3fe', 'H3it'] },
    OLD: { subs: [[U2_FROM, 'this._stamp = new Uint32Array(total);'], [U1_FROM, 'const CUCKOO_EPOCH_MAX = 0x3fffffff;']], fails: [], pubClean: true },
};

// PRIVATE (harness check of a mutant's own claim): on the 262144-slot column stamp slots 65534 / 65535
// with 1 and run the wrapping clear (65535 public clears from the fresh epoch 1). A refill of the whole
// column zeroes both -> [0, 0]; ZE (end bound 65535) zeroes 65534 and leaves 65535 -> [0, 1].
function refillProbe(Ctor) {
    const m = new Ctor(120000, 7);
    m._stamp[0xfffe] = 1; m._stamp[0xffff] = 1;
    for (let c = 1; c <= EPOCH_MAX; c++) m.clear();
    return [m._epoch, m._stamp[0xfffe], m._stamp[0xffff]];
}

// One exact single-match substitution; anything else is a harness error, never a silent pass.
function substitute(text, from, to, name) {
    const parts = text.split(from);
    if (parts.length - 1 !== 1) throw new Error('mutant ' + name + ': anchor matched ' + (parts.length - 1) + ' times (need exactly 1): ' + from);
    const mutated = parts[0] + to + parts[1];
    if (mutated === text) throw new Error('mutant ' + name + ': substitution is a no-op');
    return mutated;
}
async function loadMutant(name) {
    let mutated = SRC_TEXT;
    try { for (const [from, to] of MUTANTS[name].subs) mutated = substitute(mutated, from, to, name); } catch (e) { assert.fail(e.message); }
    const dir = mkdtempSync(join(tmpdir(), 'cuu16qa-'));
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
    H1: 'H1 no key planted at epoch e reads back, deletes or updates 65535 public clears later (e = 1, 2, 3, 0x8000, 0xfffe, 0xffff)',
    H2: 'H2 the wrap refill reaches every stamped slot of a 262144-slot column (200000 stale stamps on both sides of slot 2^16; the unstamped slots, the last one among them, are not pinned)',
    H3fe: 'H3 a pending forEach across the wrapping clear at 0xffff (both tables) and across a full cycle of 65535 clears',
    H4: 'H4 the last slot of a 16-slot column: 12 keys planted at epoch 1 (table 0 full, table 1 last bucket full) are gone after 65535 clears (has / get / delete / forEach / iterator), a re-set is new',
    H3it: 'H3 a pending iterator across the wrapping clear at 0xffff (both tables) and across a full cycle of 65535 clears',
};
for (const id of Object.keys(RUNNERS)) {
    test('live build: ' + LIVE_TITLES[id] + ' -- public surface', () => {
        assert.deepEqual(result(LIVE, id).pub, []);
    });
    test('live build: ' + id + ' coverage (private reads: the epoch values and the stamped slots the title names)', () => {
        assert.deepEqual(result(LIVE, id).cov, []);
    });
}

test('harness: a mutant anchor must match exactly once and change the text; every scenario has a mutant (fail closed)', () => {
    assert.equal(substitute('abc', 'b', 'd', 't'), 'adc');
    assert.throws(() => substitute('abc', 'z', 'y', 't'), /matched 0 times/);
    assert.throws(() => substitute('aXbXc', 'X', 'Y', 't'), /matched 2 times/);
    assert.throws(() => substitute('abc', 'b', 'b', 't'), /no-op/);
    const covered = new Set();
    for (const name of Object.keys(MUTANTS)) for (const id of MUTANTS[name].fails) { assert.ok(RUNNERS[id], name + ' names unknown scenario ' + id); covered.add(id); }
    for (const id of Object.keys(RUNNERS)) assert.ok(covered.has(id), 'scenario ' + id + ' has no mutant');
});

test('live build: the wrap refill zeroes slots 65534 and 65535 of the 262144-slot column (the ZE claim, control)', () => {
    assert.deepEqual(refillProbe(LIVE), [1, 0, 0]);
});

for (const name of Object.keys(MUTANTS)) {
    const M = MUTANTS[name];
    const title = M.pubClean ? 'mutant ' + name + ' (the pre-B1-U16 build): every public list is [], every coverage list fails'
        : 'mutant ' + name + ' is killed by the public lists of ' + M.fails.join(', ');
    test(title, async () => {
        const C = await loadMutant(name);
        const row = [];
        if (name === 'ZE') assert.deepEqual(refillProbe(C), [1, 0, 1], 'ZE must zero slot 65534 and leave slot 65535 stamped');
        for (const id of Object.keys(RUNNERS)) {
            const r = result(C, id);
            row.push(id + '=' + r.pub.length + '/' + r.cov.length);
            if (M.pubClean) {
                assert.deepEqual(r.pub, [], name + ' x ' + id + ': the public list must be [] (public surface equal to the real build)');
                assert.ok(r.cov.length >= 1, name + ' x ' + id + ': the coverage list must fail on a build whose epoch never wraps');
            } else if (M.fails.includes(id)) {
                assert.ok(r.pub.length >= 1, name + ' survived ' + id + ' (0 public failures)');
                assert.ok(!r.pub.some((s) => s.includes(': threw ')), name + ' x ' + id + ': killed by a throw, not by a wrong read: ' + r.pub.join(' | '));
                console.log('[CuckooMapStampU16Qa] ' + name + ' x ' + id + ': ' + r.pub.length + ' public failure(s); first: ' + r.pub[0]);
            }
        }
        console.log('[CuckooMapStampU16Qa] ' + name + ' public/coverage failures per scenario: ' + row.join(' '));
    });
}
