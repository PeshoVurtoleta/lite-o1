// test/d8/o1-pc.mjs -- the pointer-compressed d8 lane script (SPEC-A4 S5 + S7).
// d8 ONLY (module mode; it uses %-natives). test/d8/lane.mjs runs it as
//   d8 --allow-natives-syntax --expose-gc --trace-gc --min-semi-space-size=1
//      --max-semi-space-size=1 [--no-turbo-inlining] o1-pc.mjs -- part=<smi|pc> [arm=cuckoo-pc]
// d8 has no heap-usage API: the lane COUNTS `Scavenge` lines between the
// `MARK begin <w>` / `MARK end` print()s (print and --trace-gc share stdout, so
// the order is exact). On a pointer-compressed V8 a Smi is 31 bits; a value
// outside [-2^30, 2^30) that crosses a call V8 does not inline is a 12 B
// HeapNumber, so a 1 MB semi-space turns one box per op into ~13 scavenges per
// 1e6 ops (measured, a4-probes.log d).
//
// Field representation is PER MAP (a4-probes.log c): once an out-of-band CuckooMap
// exists, the in-band one's _seed / _seed2 are Double fields too, and the methods'
// code deopts and re-tiers on the new map. So the two CuckooMap seeds run in
// SEPARATE d8 processes:
//   part=smi  cuckoo-smi  CuckooMap(4096, CUCKOO_SMI_SEED), fields Smi
//             box         positive control
//   part=pc   cuckoo-pc   CuckooMap(4096, CUCKOO_PC_SEED), _seed / _seed2 Double
//             randomset   RandomSet removeRandom + add + sample; the int32 RNG word
//                         starts non-Smi
//             alias       AliasTable sample; same
//             reservoir   Reservoir add (full: one xoroshiro64* word per op, a second only
//                         when the item can be kept) + get, both state words start non-Smi
//             bitset      BitSet B6a: ALL 9 of intersects / isSubsetOf / equals /
//                         intersectionSize / unionSize / differenceSize /
//                         symmetricDifferenceSize / lastSet / prevSet per op (never a
//                         rotation, which would hide a 1-in-9 box), the 3 relations on
//                         BOTH a 1024-bit pair (s1 + data level) and a 2^20 + 1 pair
//                         (s3 / s2 / s1 / data level); every int32 word argument the
//                         window hands _bitsetCtz32 / _bitsetMsb32 / _bitsetPopcount32
//                         at the FIRST call of each level lies in [2^30, 2^31) -- Smi on
//                         Node, a HeapNumber on d8 when the helper is not inlined
//                         (SPEC-B6a T7 / A1 / A3); see the BitSet block for the per-level map
//             box         positive control
// CuckooMap window op: delete + set (re-insert) + get + has of a present key.
// box: one HeapNumber per op into a tagged slot, 5e5 ops -- it MUST scavenge
// (>= 2), or the counter is blind.
//
// Each measured window has its own loop function: a 2e5-op warm-up (feedback), a
// FORCED synchronous TurboFan compile of that function (%OptimizeFunctionOnNextCall),
// a 1e6-op post-compile warm-up ON that code (a member method the compiled loop
// calls without inlining -- measured: CuckooMap _h2 -- turns hot only now, by its
// own invocation count; with a 2e5 post-warm-up its concurrent compile still landed
// INSIDE the window in 1/3 runs), %FinalizeOptimization (install every pending
// concurrent job), a settle call, then the 1e6-op window -- NO gc() between
// warm-up and window. Callees are NOT force-compiled: forcing them on thin feedback
// produced code that read 1-2 scavenges per 1e6 (a harness artefact; the natural
// tier reads 0). The window function must carry the TurboFan bit before AND after
// its window, or RESULT is false (an unverified tier is not measured).
// S7: every answer goes into an Int32Array SINK; seeds, fields and RNG band
// visits are read OUTSIDE the windows. The only intended box is the box control
// (and the cuckoo-pc window when armed: arm=cuckoo-pc, LITE_O1_TORTURE_BREAK=d8).
import { CuckooMap, RandomSet, AliasTable, Reservoir, BitSet } from '../../O1.js';
import { CUCKOO_PC_SEED, CUCKOO_SMI_SEED, RANDOMSET_SEED, ALIAS_SEED, RESERVOIR_SEED } from './seeds.mjs';

const ARGS = typeof globalThis.arguments !== 'undefined' ? Array.from(globalThis.arguments) : [];
let PART = '', ARM = '';
for (const a of ARGS) {
  if (a === 'part=smi' || a === 'part=pc') PART = a.slice(5);
  else if (a === 'arm=cuckoo-pc') ARM = 'cuckoo-pc';
  else throw new Error('o1-pc.mjs: unknown argument ' + JSON.stringify(a) + ' (known: part=smi, part=pc, arm=cuckoo-pc)');
}
if (PART === '') throw new Error('o1-pc.mjs: part=smi or part=pc is required');

const WARM = 200000;
const POST = 1000000;
const SETTLE = 1000;
const WIN = 1000000;
// ops per measured instance (warm-up + post-compile warm-up + 3 settles + window)
const OPS = WARM + POST + 3 * SETTLE + WIN;
const BOX_N = 500000;
// Deterministic checksums of the seeded streams at OPS = 2203000 ops, computed by a
// replica of the whole stream that does not import O1.js (SPEC-sampler-1140 T6): a
// changed draw or op count fails RESULT, inlined and --no-turbo-inlining alike.
const ALIAS_COLSUM = 10280925;
const RESERVOIR_GETSUM = 2137495793;
const BOX_SUM = 447697416; // sum of i over boxes(2000) + boxes(5e5), int32-wrapped
const LO = 0x40000000, HI = 0x80000000; // [2^30, 2^31): the band of the BitSet helper arguments
const inb = (x) => x >= -0x40000000 && x < 0x40000000; // the 31-bit Smi band
const isI32 = (x) => typeof x === 'number' && (x | 0) === x;

const SINK = new Int32Array(16);
const KEYS = new Int32Array(2048);
for (let i = 0; i < 2048; i++) KEYS[i] = i;
const BOX = [{}];
const FACTS = [];
const FAILS = [];
const check = (cond, what) => { if (!cond) FAILS.push(what); };
check(OPS === 2203000, 'harness: OPS ' + OPS + ' != 2203000 (the literals below assume it)');

// ---- TurboFan bit of %GetOptimizationStatus (V8 14+ 0x20; V8 11.3-13.6 0x40),
// read from a forced probe; unknown layout -> 0 -> every tier check fails closed.
function tfProbe(n) { let s = 0; for (let i = 0; i < n; i++) s = (s + i) | 0; return s; }
%PrepareFunctionForOptimization(tfProbe);
tfProbe(8);
%OptimizeFunctionOnNextCall(tfProbe);
tfProbe(8);
const TF_WORD = %GetOptimizationStatus(tfProbe);
const TF_BIT = (TF_WORD & 0x20) !== 0 ? 0x20 : ((TF_WORD & 0x50) === 0x50 ? 0x40 : 0);
check(TF_BIT !== 0, 'tier: unknown %GetOptimizationStatus layout (forced probe 0x' + TF_WORD.toString(16) + ')');
const isTf = (f) => TF_BIT !== 0 && (%GetOptimizationStatus(f) & TF_BIT) !== 0;

function tierUp(f, o, base) {
  f(o, WARM, base);
  %PrepareFunctionForOptimization(f);
  f(o, SETTLE, base);
  %OptimizeFunctionOnNextCall(f);
  f(o, SETTLE, base);
  f(o, POST, base);
  %FinalizeOptimization();
  f(o, SETTLE, base);
  return isTf(f);
}
const TIER = [];
function tierNote(name, before, f) {
  const after = isTf(f);
  TIER.push(name + '=' + (before ? 'tf' : 'NOT-tf') + '/' + (after ? 'tf' : 'NOT-tf'));
  check(before && after, name + ': window function not TurboFan before/after the window (' + before + '/' + after + ')');
}

// ---- CuckooMap ---------------------------------------------------------------
function cuckOps(m, n, base) {
  for (let i = 0; i < n; i++) {
    const k = KEYS[i & 2047];
    m.delete(k);
    m.set(k, k * 3);
    SINK[base] = (SINK[base] + ((m.get(k) | 0) === k * 3 ? 1 : 0)) | 0;
    SINK[base + 1] = (SINK[base + 1] + (m.has(k ^ 1) ? 1 : 0)) | 0;
  }
}
function cuckOpsArmed(m, n, base) {
  for (let i = 0; i < n; i++) {
    const k = KEYS[i & 2047];
    m.delete(k);
    m.set(k, k * 3);
    SINK[base] = (SINK[base] + ((m.get(k) | 0) === k * 3 ? 1 : 0)) | 0;
    SINK[base + 1] = (SINK[base + 1] + (m.has(k ^ 1) ? 1 : 0)) | 0;
    BOX[0] = i + 0.5; // ARMED: one HeapNumber per op into a tagged slot
  }
}
function cuckooWindow(name, seed, want1, want2, inBand, armed) {
  const m = new CuckooMap(4096, seed);
  for (let k = 0; k < 2048; k++) m.set(k, k * 3);
  const s1 = m._seed, s2 = m._seed2;
  const smi0 = %IsSmi(s1) && %IsSmi(s2);
  check(s1 === want1 && s2 === want2 && inb(s1) === inBand && inb(s2) === inBand && smi0 === inBand,
    name + ': fields ' + s1 + ' / ' + s2 + ' IsSmi ' + smi0 + ' (want ' + want1 + ' / ' + want2 + ', in band ' + inBand + ')');
  const f = armed ? cuckOpsArmed : cuckOps;
  const tf = tierUp(f, m, 0);
  print('MARK begin ' + name);
  f(m, WIN, 0);
  print('MARK end');
  tierNote(name, tf, f);
  const smi1 = %IsSmi(m._seed) && %IsSmi(m._seed2);
  let good = 0;
  for (let k = 0; k < 2048; k++) if (m.get(k) === k * 3) good++;
  check(SINK[0] === 2203000, name + ': get answers ' + SINK[0] + ' (want 2203000)');
  check(SINK[1] === 2203000, name + ': has answers ' + SINK[1] + ' (want 2203000)');
  check(m.size === 2048 && good === 2048, name + ': final size ' + m.size + ', entries ' + good + ' (want 2048 / 2048)');
  check(m._seed === s1 && m._seed2 === s2, name + ': seed fields moved in the window (a reseed ran)');
  check(smi1 === inBand, name + ': fields IsSmi ' + smi1 + ' after the window (want ' + inBand + ')');
  FACTS.push(name + ' seed=0x' + (seed >>> 0).toString(16) + ' _seed=' + s1 + ' _seed2=' + s2 + ' IsSmi=' + smi0 + '/' + smi1);
}

// ---- RNG replicas (outside windows) ---------------------------------------------
// RandomSet / AliasTable: the LCG word _s (int32), one advance per draw, every word stored;
// the index / column of a draw is floor((s >>> 0) / 2^32 * n).
// Counts the words of the window that lie outside [-2^30, 2^30) (the non-Smi RNG field).
function replay(s0, advances) {
  let s = s0, visits = 0;
  for (let a = 0; a < advances; a++) {
    s = (Math.imul(s, 1812433253) + 1013904223) | 0;
    if (!inb(s)) visits++;
  }
  return { end: s, visits };
}
function rngWindow(name, o, f, perOp) {
  const s0 = o._s;
  check(isI32(s0) && !inb(s0) && !%IsSmi(s0), name + ': start word ' + s0 + ' not an int32 outside [-2^30, 2^30)');
  const tf = tierUp(f, o, 0);
  const sw = o._s; // window start word, read OUTSIDE the window
  print('MARK begin ' + name);
  f(o, WIN, 0);
  print('MARK end');
  tierNote(name, tf, f);
  const se = o._s;
  check(isI32(sw) && isI32(se), name + ': state word ' + sw + ' / ' + se + ' (window start / end) not int32');
  const r = replay(sw, WIN * perOp);
  check(r.end === se, name + ': LCG replay end ' + r.end + ' != field ' + se);
  check(r.visits > 0, name + ': 0 RNG band visits in the window (the window never held a non-Smi RNG word)');
  FACTS.push(name + ' s0=' + s0 + ' bandVisits=' + r.visits + '/' + (WIN * perOp) + ' replayEnd=' + r.end + ' fieldEnd=' + se);
}
// Reservoir (full): xoroshiro64* state _a / _b (int32), one step per add and a second one
// only when hi * X < k -- so the replay needs the seen count at the window start. Counts the
// words each field holds after an add that lie outside [-2^30, 2^30).
function xoroReplay(a0, b0, seen, k, adds) {
  let a = a0, b = b0, visA = 0, visB = 0, second = 0;
  for (let i = 0; i < adds; i++) {
    const hi = Math.imul(a, 0x9E3779BB) >>> 0;
    const steps = hi * ((seen + i + 1) / 4294967296) < k ? 2 : 1;
    if (steps === 2) second++;
    for (let t = 0; t < steps; t++) {
      b ^= a;
      a = ((a << 26) | (a >>> 6)) ^ b ^ (b << 9);
      b = (b << 13) | (b >>> 19);
    }
    if (!inb(a)) visA++;
    if (!inb(b)) visB++;
  }
  return { a, b, visA, visB, second };
}
function reservoirWindow(name, o, f) {
  const a0 = o._a, b0 = o._b;
  for (const w of [a0, b0]) check(Number.isInteger(w) && !inb(w) && !%IsSmi(w), name + ': start word ' + w + ' not outside [-2^30, 2^30)');
  const tf = tierUp(f, o, 0);
  const aw = o._a, bw = o._b, seen = o.seen; // window start state, read OUTSIDE the window
  print('MARK begin ' + name);
  f(o, WIN, 0);
  print('MARK end');
  tierNote(name, tf, f);
  const ae = o._a, be = o._b;
  check(seen === 1203064 && o.seen === 2203064, name + ': seen ' + seen + ' -> ' + o.seen + ' (want 1203064 -> 2203064)');
  const r = xoroReplay(aw, bw, seen, o.capacity, WIN);
  check(r.a === ae && r.b === be, name + ': xoroshiro64* replay end ' + r.a + ' / ' + r.b + ' != fields ' + ae + ' / ' + be);
  check(r.visA > 0 && r.visB > 0, name + ': RNG band visits _a ' + r.visA + ' _b ' + r.visB + ' in the window (a field never held a non-Smi word)');
  check(r.second > 0 && r.second < WIN, name + ': second word drawn in ' + r.second + ' of ' + WIN + ' adds (want both branches)');
  FACTS.push(name + ' a0=' + a0 + ' b0=' + b0 + ' bandVisits=' + r.visA + '+' + r.visB + '/' + WIN + ' secondWords=' + r.second + ' replayEnd=' + r.a + '/' + r.b + ' fieldEnd=' + ae + '/' + be);
}

// RandomSet: removeRandom + add + sample (2 advances, both stored).
function rsOps(r, n) {
  for (let i = 0; i < n; i++) {
    const k = r.removeRandom();
    r.add(k);
    const v = r.sample();
    SINK[4] = (SINK[4] + (v >= 0 && v < 64 ? 1 : 0)) | 0;
    SINK[5] = (SINK[5] + (k >= 0 && k < 64 ? 1 : 0)) | 0;
  }
}
// AliasTable: sample (1 advance, stored; the accept word imul(s, 0x9E3779B1) is derived from
// it and never stored).
function atOps(t, n) {
  for (let i = 0; i < n; i++) {
    const c = t.sample();
    SINK[6] = (SINK[6] + (c >= 0 && c < 8 ? 1 : 0)) | 0;
    SINK[7] = (SINK[7] + c) | 0;
  }
}
// Reservoir: add once full (1 step, 2 when the item can be kept; both words stored) + get.
function rvOps(r, n) {
  for (let i = 0; i < n; i++) {
    r.add(KEYS[i & 2047]);
    SINK[8] = (SINK[8] + (r.get(i & 63) | 0)) | 0;
    SINK[9] = (SINK[9] + 1) | 0;
  }
}

// ---- BitSet B6a (SPEC-B6a T7): every op calls ALL 9 new methods ----------------
// Operands (built OUTSIDE the window):
//   a, b, c  1024 bits (32 words, _s1 / _s2 / _s3 one word each). Words 0..30 of a and b
//            hold bits {30, k & 15}: each in [2^30, 2^31) (bit 30 set, bit 31 clear); word 31
//            is empty, so _s1 = 0x7FFFFFFF is in the band too. b = a + bit 20 of word 30:
//            isSubsetOf walks all 31 words (true), equals walks 30 then fails on word 30.
//            c = a minus bit 30 (same _s1): a & ~c and a ^ c are 2^30 per word, so the
//            differenceSize / symmetricDifferenceSize popcount arguments are in the band too
//            (with both operands in the band, x & ~y and x ^ y always clear bit 30).
//   g        2^20 + 1 bits (W 32769, L1 1025, L2 33, L3 2), the 16 bits
//            ((q3 * 32 + q2) * 32 + q1) * 32 + q0, q* in {0, 30}: EVERY non-empty word at
//            every level (_s3[0], _s2[0], _s2[30], _s1[0 / 30 / 960 / 990], data) is
//            (1 << 30) | 1. lastSet runs the _lastWordTo top scan (i3 = 1); BS_FROMS walks
//            prevSet through the in-word hit, the level-1 / level-2 / level-3 climbs and
//            the low region.
//   h        g + bit 1014725 (word 31710 = the LAST non-empty word): same summaries as g,
//            so g.intersects(h) / g.isSubsetOf(h) / g.equals(h) hand _bitsetCtz32 the
//            band masks (1 << 30) | 1 at the s3, s2 and s1 levels too (A3: the 1024-bit
//            pair's s3 / s2 masks are the Smi 1). isSubsetOf walks all 16 words (true);
//            equals walks them and fails on the last; intersects exits on the first word.
// Only the POSITIVE non-Smi half [2^30, 2^31) is sampled; the negative half
// [-2^31, -2^30) (bit 31 set) is not -- V8 boxes both halves alike (a non-Smi int32 is a
// HeapNumber either way), and bit 31 in a raw word is the Node lanes' (torture.mjs) job.
const BS_METHODS = ['intersects', 'isSubsetOf', 'equals', 'intersectionSize', 'unionSize',
  'differenceSize', 'symmetricDifferenceSize', 'lastSet', 'prevSet'];
// BSINK slot labels (0..8 = BS_METHODS on a / b / c / g; 9..11 = the relations on g / h)
const BS_SLOTS = BS_METHODS.concat(['g.intersects(h)', 'g.isSubsetOf(h)', 'g.equals(h)']);
const BS_BIG = 0x100001;
// in-word bit 30 | in-word bit 31 | L1 climb | L2 climb | L3 climb (n - 1) | in-word, s2[30]
// region low word | in-word, s2[0] region | L1 climb to word 0
const BS_FROMS = new Int32Array([1014750, 1014751, 1014757, 1015811, 1048576, 984031, 31711, 32]);
// The call schedule of one window function: it MIRRORS tierUp (WARM, SETTLE, SETTLE, POST,
// SETTLE) + the window. It fails closed: a tierUp edit that changes the schedule changes the
// replayed prevSet checksum below (and OPS, pinned at 2203000), so RESULT goes false.
const BS_CALLS = [WARM, SETTLE, SETTLE, POST, SETTLE, WIN];
const BSINK = new Int32Array(12);
function bsOps(o, n) {
  const a = o.a, b = o.b, c = o.c, g = o.g, h = o.h;
  for (let i = 0; i < n; i++) {
    BSINK[0] = (BSINK[0] + (a.intersects(b) ? 1 : 0)) | 0;
    BSINK[1] = (BSINK[1] + (a.isSubsetOf(b) ? 1 : 0)) | 0;
    BSINK[2] = (BSINK[2] + (a.equals(b) ? 1 : 0)) | 0;
    BSINK[3] = (BSINK[3] + a.intersectionSize(b)) | 0;
    BSINK[4] = (BSINK[4] + a.unionSize(b)) | 0;
    BSINK[5] = (BSINK[5] + a.differenceSize(c)) | 0;
    BSINK[6] = (BSINK[6] + a.symmetricDifferenceSize(c)) | 0;
    BSINK[7] = (BSINK[7] + g.lastSet()) | 0;
    BSINK[8] = (BSINK[8] + g.prevSet(BS_FROMS[i & 7])) | 0;
    BSINK[9] = (BSINK[9] + (g.intersects(h) ? 1 : 0)) | 0;
    BSINK[10] = (BSINK[10] + (g.isSubsetOf(h) ? 1 : 0)) | 0;
    BSINK[11] = (BSINK[11] + (g.equals(h) ? 1 : 0)) | 0;
  }
}
// Band check: v is the exact int32 value a B6a body hands to its helper, computed here by
// the same expression; on a pointer-compressed d8 it must be a HeapNumber (not a Smi).
const BS_BAND = [];
function bsBand(name, v) {
  const ok = !%IsSmi(v) && v >= LO && v < HI;
  BS_BAND.push(name + (ok ? '' : '=' + v + '!'));
  check(ok, 'bitset: band sample ' + name + ' = ' + v + ' IsSmi ' + %IsSmi(v) + ' (want a non-Smi in [2^30, 2^31))');
}
const bsSnap = (s) => [new Uint32Array(s._w), new Uint32Array(s._s1), new Uint32Array(s._s2), new Uint32Array(s._s3)];
function bsSame(s, snap) {
  const cur = [s._w, s._s1, s._s2, s._s3];
  for (let l = 0; l < 4; l++) {
    if (cur[l].length !== snap[l].length) return false;
    for (let i = 0; i < snap[l].length; i++) if (cur[l][i] !== snap[l][i]) return false;
  }
  return true;
}
function bitsetWindow() {
  // Pre-B6a O1.js (e.g. git HEAD before B6a): fail LOUDLY, never skip the window.
  for (const m of BS_METHODS) {
    if (typeof BitSet.prototype[m] !== 'function') throw new Error('o1-pc.mjs bitset window: BitSet.prototype.' + m + ' is missing -- this O1.js predates B6a');
  }
  const a = new BitSet(1024), b = new BitSet(1024), c = new BitSet(1024);
  for (let k = 0; k < 31; k++) {
    a.set((k << 5) + 30); a.set((k << 5) + (k & 15));
    b.set((k << 5) + 30); b.set((k << 5) + (k & 15));
    c.set((k << 5) + (k & 15));
  }
  b.set((30 << 5) + 20);
  const g = new BitSet(BS_BIG);
  for (let q = 0; q < 16; q++) {
    const q3 = (q & 8) ? 30 : 0, q2 = (q & 4) ? 30 : 0, q1 = (q & 2) ? 30 : 0, q0 = (q & 1) ? 30 : 0;
    g.set(((q3 * 32 + q2) * 32 + q1) * 32 + q0);
  }
  const h = new BitSet(BS_BIG);
  for (let q = 0; q < 16; q++) {
    const q3 = (q & 8) ? 30 : 0, q2 = (q & 4) ? 30 : 0, q1 = (q & 2) ? 30 : 0, q0 = (q & 1) ? 30 : 0;
    h.set(((q3 * 32 + q2) * 32 + q1) * 32 + q0);
  }
  h.set(1014725);
  const o = { a, b, c, g, h };

  // Reference (outside the window): a naive per-bit scan over test(), the pre-B6a API.
  let rInt = 0, rSub = 1, rEq = 1, rIs = 0, rUs = 0, rDs = 0, rXs = 0, rLast = -1;
  for (let i = 0; i < 1024; i++) {
    const ta = a.test(i), tb = b.test(i), tc = c.test(i);
    if (ta && tb) { rInt = 1; rIs++; }
    if (ta || tb) rUs++;
    if (ta && !tb) rSub = 0;
    if (ta !== tb) rEq = 0;
    if (ta && !tc) rDs++;
    if (ta !== tc) rXs++;
  }
  for (let i = BS_BIG - 1; i >= 0; i--) if (g.test(i)) { rLast = i; break; }
  let rGInt = 0, rGSub = 1, rGEq = 1;
  for (let i = 0; i < BS_BIG; i++) {
    const tg = g.test(i), th = h.test(i);
    if (tg && th) rGInt = 1;
    if (tg && !th) rGSub = 0;
    if (tg !== th) rGEq = 0;
  }
  const rPrev = new Int32Array(8);
  for (let k = 0; k < 8; k++) {
    rPrev[k] = -1;
    for (let i = BS_FROMS[k]; i >= 0; i--) if (g.test(i)) { rPrev[k] = i; break; }
  }
  // Single-call answers (outside the window) against the reference, exact.
  const one = [a.intersects(b) ? 1 : 0, a.isSubsetOf(b) ? 1 : 0, a.equals(b) ? 1 : 0, a.intersectionSize(b),
    a.unionSize(b), a.differenceSize(c), a.symmetricDifferenceSize(c), g.lastSet()];
  const ref = [rInt, rSub, rEq, rIs, rUs, rDs, rXs, rLast];
  for (let m = 0; m < 8; m++) check(one[m] === ref[m], 'bitset: ' + BS_METHODS[m] + ' = ' + one[m] + ' (reference ' + ref[m] + ')');
  const oneG = [g.intersects(h) ? 1 : 0, g.isSubsetOf(h) ? 1 : 0, g.equals(h) ? 1 : 0];
  const refG = [rGInt, rGSub, rGEq];
  for (let m = 0; m < 3; m++) check(oneG[m] === refG[m], 'bitset: ' + BS_SLOTS[9 + m] + ' = ' + oneG[m] + ' (reference ' + refG[m] + ')');
  check(rGInt === 1 && rGSub === 1 && rGEq === 0, 'bitset: g / h design drifted (reference ' + refG.join(',') + ', want 1,1,0)');
  for (let k = 0; k < 8; k++) check(g.prevSet(BS_FROMS[k]) === rPrev[k], 'bitset: prevSet(' + BS_FROMS[k] + ') = ' + g.prevSet(BS_FROMS[k]) + ' (reference ' + rPrev[k] + ')');
  check(rInt === 1 && rSub === 1 && rEq === 0 && rIs === 62 && rUs === 63 && rDs === 31 && rXs === 31 && rLast === 1014750,
    'bitset: operand design drifted (reference ' + ref.join(',') + ', want 1,1,0,62,63,31,31,1014750)');

  // Band check: the helper arguments of every method / every level the window reaches.
  bsBand('intersects.m1', a._s1[0] & b._s1[0]);
  bsBand('isSubsetOf.m1', a._s1[0] | 0);
  bsBand('equals.m1', a._s1[0] | 0);
  bsBand('rel.s3', g._s3[0] & h._s3[0]);
  bsBand('rel.s2', g._s2[30] | 0);
  bsBand('intersectionSize.w', a._w[30] & b._w[30]);
  bsBand('unionSize.w', a._w[30] | b._w[30]);
  bsBand('differenceSize.w', a._w[30] & ~c._w[30]);
  bsBand('symmetricDifferenceSize.w', a._w[30] ^ c._w[30]);
  bsBand('lastSet.top.s3', g._s3[0] | 0);
  bsBand('lastSet.s2', g._s2[30] | 0);
  bsBand('lastSet.s1', g._s1[990] | 0);
  bsBand('lastSet.w', g._w[31710] | 0);
  bsBand('prevSet.inword', g._w[31710] & (0xFFFFFFFF >>> (31 - (1014750 & 31))));
  bsBand('prevSet.L1', g._s1[990] & (0xFFFFFFFF >>> (31 - (31710 & 31))));
  bsBand('prevSet.L2', g._s2[30] & (0xFFFFFFFF >>> (32 - (991 & 31))));
  bsBand('prevSet.L3', g._s3[0] & (0xFFFFFFFF >>> (32 - (31 & 31))));
  // ... and the counter's teeth: an in-band (31-bit) value of the same shape IS a Smi.
  check(%IsSmi(c._w[30] | 0) && %IsSmi(a._w[30] & 0x3FFFFFFF), 'bitset: %IsSmi does not see a 31-bit Smi (band check blind)');

  const snap = [bsSnap(a), bsSnap(b), bsSnap(c), bsSnap(g), bsSnap(h)];
  const tf = tierUp(bsOps, o, 0);
  print('MARK begin bitset');
  bsOps(o, WIN, 0);
  print('MARK end');
  tierNote('bitset', tf, bsOps);

  // Checksums (outside the window): replay the call schedule over the reference answers.
  const want = new Int32Array(12);
  for (let m = 0; m < 8; m++) want[m] = Math.imul(ref[m], OPS);
  for (let m = 0; m < 3; m++) want[9 + m] = Math.imul(refG[m], OPS);
  let wp = 0;
  for (const n of BS_CALLS) for (let i = 0; i < n; i++) wp = (wp + rPrev[i & 7]) | 0;
  want[8] = wp;
  for (let m = 0; m < 12; m++) check(BSINK[m] === want[m], 'bitset: ' + BS_SLOTS[m] + ' checksum ' + BSINK[m] + ' (want ' + want[m] + ')');
  const ops = [a, b, c, g, h];
  for (let s = 0; s < 5; s++) check(bsSame(ops[s], snap[s]), 'bitset: operand ' + 'abcgh'[s] + ' changed (a read-only method wrote)');
  FACTS.push('bitset ref=' + ref.join(',') + ' refGH=' + refG.join(',') + ' prev=' + Array.from(rPrev).join(',') + ' band=' + (BS_BAND.length - BS_BAND.filter((x) => x.endsWith('!')).length) + '/' + BS_BAND.length + ' nonSmi [' + BS_BAND.join(' ') + '] sink=' + Array.from(BSINK).join(','));
}

if (PART === 'smi') {
  // No out-of-band CuckooMap is ever built in this process.
  cuckooWindow('cuckoo-smi', CUCKOO_SMI_SEED, 0, -881690865, true, false);
} else {
  cuckooWindow('cuckoo-pc', CUCKOO_PC_SEED, 1073741825, -1998157557, false, ARM === 'cuckoo-pc');

  const rs = new RandomSet(64, 64, RANDOMSET_SEED);
  for (let k = 0; k < 64; k++) rs.add(k);
  rngWindow('randomset', rs, rsOps, 2);
  let rsAll = 0;
  for (let k = 0; k < 64; k++) if (rs.has(k)) rsAll++;
  check(SINK[4] === 2203000 && SINK[5] === 2203000, 'randomset: in-range answers ' + SINK[4] + ' / ' + SINK[5] + ' (want 2203000)');
  check(rs.size === 64 && rsAll === 64, 'randomset: final size ' + rs.size + ', members ' + rsAll + ' (want 64 / 64)');

  const at = new AliasTable([1, 2, 3, 4, 5, 6, 7, 8], ALIAS_SEED);
  rngWindow('alias', at, atOps, 1);
  check(SINK[6] === 2203000, 'alias: in-range answers ' + SINK[6] + ' (want 2203000)');
  check(SINK[7] === ALIAS_COLSUM, 'alias: column checksum ' + SINK[7] + ' (want ' + ALIAS_COLSUM + ')');

  const rv = new Reservoir(64, RESERVOIR_SEED);
  for (let k = 0; k < 64; k++) rv.add(k);
  reservoirWindow('reservoir', rv, rvOps);
  check(SINK[9] === 2203000, 'reservoir: ops ' + SINK[9] + ' (want 2203000)');
  check(SINK[8] === RESERVOIR_GETSUM, 'reservoir: get checksum ' + SINK[8] + ' (want ' + RESERVOIR_GETSUM + ')');
  check(rv.size === 64, 'reservoir: final size ' + rv.size + ' (want 64)');

  bitsetWindow();
}

// ---- box: the positive control (the counter is blind if this reads < 2) -------
function boxes(n) { for (let i = 0; i < n; i++) { BOX[0] = i + 0.5; SINK[15] = (SINK[15] + (BOX[0] | 0)) | 0; } }
boxes(2000);
gc();
print('MARK begin box');
boxes(BOX_N);
print('MARK end');
check(SINK[15] === BOX_SUM, 'box: sink ' + SINK[15] + ' (want ' + BOX_SUM + ')');

for (const f of FACTS) print('FACT ' + f);
print('TIER ' + TIER.join(' '));
for (const f of FAILS) print('CHECK FAIL ' + f);
print('RESULT ok=' + (FAILS.length === 0) + ' part=' + PART + ' arm=' + (ARM || '-') + ' checks=' + FAILS.length +
  ' sink=' + Array.from(SINK).join(','));
