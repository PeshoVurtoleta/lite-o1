// test/d8/cuckoo-nat.mjs -- the NATURAL-TIER CuckooMap child of the pointer-compressed d8
// lane (SPEC-cuckoo-pcbox C-1 / C-2). d8 ONLY, module mode. test/d8/lane.mjs runs it as
//   d8 --trace-gc --min-semi-space-size=1 --max-semi-space-size=1
//      [--no-turbo-inlining --no-maglev-inlining] cuckoo-nat.mjs -- seed=<smi|pc> [arm=<oldevict|oldhash>]
// Nothing here forces a compile and nothing calls the collector: no % functions, no gc().
// Each window is warmed up by running it, as user code would be, so V8 picks the tier and the
// inlining. Never add a flag that traces optimisation: it can change what V8 inlines.
//
// One seed per process, because field representation is per map (see o1-pc.mjs):
//   seed=smi  CUCKOO_SMI_SEED: both stored seeds are small integers on d8
//   seed=pc   CUCKOO_PC_SEED: both stored seeds are outside [-2^30, 2^30)
//
// Windows, in this order; the lane counts `Scavenge` lines between MARK begin / MARK end:
//   delset  delete + set, small keys                                          1e6 iterations
//   rest    update + get + has, small keys                                    1e6
//   neg     delete + set + update + get + has, every key outside +/-2^32,
//           half of them negative                                             1e6
//   evict   delete + set with 1650 of 2048 slots in use, so sets move entries;
//           every key outside +/-2^32, half negative, fractional values       4e6
//   call    control: a local function whose int32 result is outside the
//           small-integer range in half of the calls; it must allocate
//           whenever calls stay real                                          1e6
//   box     control: one heap number per iteration                            1e6
// Large keys and fractional values come from arrays that also hold an object, so they already
// exist as heap numbers. Large keys computed in the loop or read from a Float64Array are a
// documented limit, not gated here.
//
// Arms (the must-fail controls), a prototype patch before any map is built:
//   arm=oldevict  _evict as in 1.13.3: no `+`, and the next bucket comes from _h1 / _h2
//   arm=oldhash   _h1 / _h2 as in 1.13.3: a function that returns the int32 hash
// Both give the same answers as the real methods, so RESULT stays ok and only counts change.
//
// The last line is `RESULT ok=<true|false> seed=<smi|pc> arm=<arm|->`; the lane compares it whole.
import { CuckooMap } from '../../O1.js';
import { CUCKOO_PC_SEED, CUCKOO_SMI_SEED } from './seeds.mjs';

const ARGS = typeof globalThis.arguments !== 'undefined' ? Array.from(globalThis.arguments) : [];
let SEED_TAG = '', ARM = '';
for (const a of ARGS) {
  if ((a === 'seed=smi' || a === 'seed=pc') && SEED_TAG === '') SEED_TAG = a.slice(5);
  else if ((a === 'arm=oldevict' || a === 'arm=oldhash') && ARM === '') ARM = a.slice(4);
  else throw new Error('cuckoo-nat.mjs: unknown or repeated argument ' + JSON.stringify(a) + ' (known: seed=smi, seed=pc, arm=oldevict, arm=oldhash)');
}
if (SEED_TAG === '') throw new Error('cuckoo-nat.mjs: seed=smi or seed=pc is required');

// raw seed, stored _seed / _seed2 (the values seeds.mjs documents), and the number of _evict
// calls in EVICT_PIN_N steps after the windows: exact, the same for every correct build.
const CASE = SEED_TAG === 'smi'
  ? { seed: CUCKOO_SMI_SEED, s1: 0, s2: -881690865, evicts: 2016 }
  : { seed: CUCKOO_PC_SEED, s1: 1073741825, s2: -1998157557, evicts: 1998 };
const EVICT_PIN_N = 8192;

if (ARM === 'oldhash') {
  const mix = (h) => { h = h ^ (h >>> 16); h = Math.imul(h, 0x85ebca6b); h = h ^ (h >>> 13); h = Math.imul(h, 0xc2b2ae35); h = h ^ (h >>> 16); return h | 0; };
  const hash = (key, seed) => {
    let neg = 0, a = key;
    if (a < 0) { a = -a; neg = 1; }
    const lo = a >>> 0, hi = (a - lo) / 4294967296;
    let h = mix((seed ^ lo) | 0);
    h = (h ^ Math.imul(hi | 0, 0x9e3779b1)) ^ neg;
    return mix(h | 0);
  };
  CuckooMap.prototype._h1 = function (k) { return hash(k, this._seed) & this._mask; };
  CuckooMap.prototype._h2 = function (k) { return hash(k, this._seed2) & this._mask; };
}
if (ARM === 'oldevict') {
  CuckooMap.prototype._evict = function (k, v, b1, b2) {
    const stamp = this._stamp, keys = this._keys, vals = this._vals, fourB = this._fourB, maxLoop = this._maxLoop;
    const epoch = this._epoch;
    let ck = k, cv = v, ti = 0, bb = b1;
    for (let n = 0; n < maxLoop; n++) {
      const base = ti === 0 ? bb * 4 : fourB + bb * 4;
      for (let s = 0; s < 4; s++) {
        const idx = base + s;
        if (stamp[idx] !== epoch) { stamp[idx] = epoch; keys[idx] = ck; vals[idx] = cv; this._size++; return true; }
      }
      const vidx = base + (n & 3);
      const tk = keys[vidx], tv = vals[vidx];
      keys[vidx] = ck; vals[vidx] = cv;
      ck = tk; cv = tv;
      ti ^= 1;
      bb = ti === 0 ? this._h1(ck) : this._h2(ck);
    }
    this._pk = ck; this._pv = cv;
    return false;
  };
}

const N = 1000;             // iterations per call of a window function
const WARM_CALLS = 3000;    // 3e6 iterations of warm-up per window
const SINK = new Int32Array(4);
const BOX = [{}];           // {} first: the array holds tagged values, so a number stored here is a heap number
const FAILS = [];
const check = (cond, what) => { if (!cond) FAILS.push(what); };

function win(name, f, m, calls) {
  for (let j = 0; j < WARM_CALLS; j++) f(m, N);
  print('MARK begin ' + name);
  for (let j = 0; j < calls; j++) f(m, N);
  print('MARK end');
}

// ---- windows ----------------------------------------------------------------
function delset(m, n) { for (let i = 0; i < n; i++) { const k = i & 2047; m.delete(k); m.set(k, k * 3); } }
function rest(m, n) {
  for (let i = 0; i < n; i++) {
    const k = i & 2047;
    m.set(k, k * 3);
    SINK[0] = (SINK[0] + (m.get(k) === k * 3 ? 1 : 0)) | 0;
    SINK[1] = (SINK[1] + (m.has(k) ? 1 : 0)) | 0;
  }
}
const NK = [{}]; // 2048 keys, all outside +/-2^32, half of them negative
for (let i = 0; i < 2048; i++) NK[i] = (i & 1 ? 1 : -1) * (i + 1) * 4294967311;
function neg(m, n) {
  for (let i = 0; i < n; i++) {
    const k = NK[i & 2047];
    m.delete(k); m.set(k, i); m.set(k, i & 7);
    SINK[3] = (SINK[3] + (m.get(k) === (i & 7) ? 1 : 0) + (m.has(k) ? 1 : 0)) | 0;
  }
}
const LIVE = 1650, PK = [{}], FV = [{}]; // 8192 scattered keys, all outside +/-2^32, half negative; fractional values
let head = 0;
for (let i = 0; i < 8192; i++) {
  const z = (Math.imul(i + 1, 0x9e3779b1) >>> 0) * 1048576 + 5;
  PK[i] = i & 1 ? z : -z;
  FV[i] = i / 8 + 0.0625;
}
function evict(m, n) {
  for (let i = 0; i < n; i++) {
    m.delete(PK[head]);
    m.set(PK[(head + LIVE) & 8191], FV[head]);
    head = (head + 1) & 8191;
  }
}
function esc(k) { return Math.imul(k + 1, 0x9e3779b1) | 0x40000000; }
function call(m, n) { for (let i = 0; i < n; i++) SINK[2] = (SINK[2] + (esc(i) & 7)) | 0; }
function box(m, n) { for (let i = 0; i < n; i++) BOX[0] = i + 0.5; }

const m = new CuckooMap(4096, CASE.seed);
for (let k = 0; k < 2048; k++) m.set(k, k * 3);
win('delset', delset, m, 1000);
win('rest', rest, m, 1000);
const g = new CuckooMap(4096, CASE.seed);
for (let i = 0; i < 2048; i++) g.set(NK[i], i);
win('neg', neg, g, 1000);
const e = new CuckooMap(1700, CASE.seed);
for (let i = 0; i < LIVE; i++) e.set(PK[i], FV[i]);
win('evict', evict, e, 4000);
win('call', call, null, 1000);
win('box', box, null, 1000);

// ---- answers, all outside the windows -----------------------------------------
check(NK.every((k) => Math.abs(k) > 4294967296) && PK.every((k) => Math.abs(k) > 4294967296), 'keys: one is inside +/-2^32');
check(NK.filter((k) => k < 0).length === 1024 && PK.filter((k) => k < 0).length === 4096 && FV.every((v) => !Number.isInteger(v)), 'inputs: not half of the keys negative, or a whole-number value in evict');
check(SINK[0] === 4000000, 'rest: get answers ' + SINK[0] + ' (want 4000000)');
check(SINK[1] === 4000000, 'rest: has answers ' + SINK[1] + ' (want 4000000)');
check(SINK[3] === 8000000, 'neg: get + has answers ' + SINK[3] + ' (want 8000000)');
let live = 0;
for (let j = 0; j < LIVE; j++) { const x = (head + j) & 8191; if (e.get(PK[x]) === FV[(x - LIVE) & 8191]) live++; }
check(live === LIVE, 'evict: ' + live + ' of ' + LIVE + ' live keys return their value');
// the eviction pin: the evict loop must really reach _evict, and exactly this often
let evicts = 0;
const realEvict = e._evict;
e._evict = function (k, v, b1, b2) { evicts++; return realEvict.call(this, k, v, b1, b2); };
evict(e, EVICT_PIN_N);
check(evicts === CASE.evicts, 'evict: ' + evicts + ' _evict calls in ' + EVICT_PIN_N + ' steps (want ' + CASE.evicts + ')');
check(m.size === 2048 && g.size === 2048 && e.size === LIVE, 'sizes ' + m.size + ' / ' + g.size + ' / ' + e.size + ' (want 2048 / 2048 / ' + LIVE + ')');
for (const [name, o] of [['delset / rest', m], ['neg', g], ['evict', e]]) {
  check(o._seed === CASE.s1 && o._seed2 === CASE.s2, name + ': stored seeds ' + o._seed + ' / ' + o._seed2 + ' (want ' + CASE.s1 + ' / ' + CASE.s2 + '; a reseed ran, or the seed is wrong)');
}

for (const f of FAILS) print('CHECK FAIL ' + f);
print('RESULT ok=' + (FAILS.length === 0) + ' seed=' + SEED_TAG + ' arm=' + (ARM || '-'));
