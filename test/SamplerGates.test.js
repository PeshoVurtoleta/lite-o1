/**
 * @zakkster/lite-o1 -- SAMPLER-1140 gates (H1 / T5, node:test).
 *
 * Written FROM .handoff/archive/1.14.0/SPEC-sampler-1140.md (CURRENT R-1..R-4, R-7..R-9, R-11 + ASSERTIONS A1, A2, A3, A4, A6, A8),
 * never from the implementation. Every expected value is the spec's, or a closed form noted at the lane.
 *
 * Build under test: env LITE_O1_SAMPLER_BUILD=<abs path to an O1.js>, else ../O1.js. The adapter is picked by the
 * build's sha256/8: 047d36ab (HEAD d6755c1, published 1.13.3) -> OLD adapter (asserts every "Before" value);
 * anything else -> NEW adapter (asserts every "After" value; it first checks the build SHAPE and fails closed).
 * LITE_O1_SAMPLER_SELFTEST=1 swaps the three classes for in-file replicas of the new generators (R-1..R-4, R-7, R-8)
 * so the After thresholds are proven before the real build lands; it ignores LITE_O1_SAMPLER_BUILD.
 *
 * Stored form of the LCG word (RandomSet._s, AliasTable._s / ._s0): INT32 in a NEW build (R-9 as amended by C-10;
 * LEDGER B2), uint32 in the OLD one. word() below is that form; every injection stores word(x) and every comparison is
 * strict against word(x). Never read the field through `>>> 0` here: that would accept a uint32 field.
 *
 * Word injection is white-box: private state is set to the pre-image of a target word.
 *   LCG:        s_prev = imul(s - 1013904223, inv(a))            a = 1812433253 (new) / 1664525 (old)
 *   xoroshiro64*: hi -> a by inv(K), K = 0x9E3779BB; lo -> a' by inv(K); t = b ^ a from t ^ (t << 9) = a' ^ rotl(a, 26)
 * Every injection lane also compares the real class with a replica of the generator, so a wrong inverse cannot pass.
 * No timing assertions. Randomness: none (every lane is an enumeration).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const M32 = 4294967296;
const OLD_SHA = '047d36ab';
const C_INC = 1013904223;
const A_OLD = 1664525;
const A_NEW = 1812433253;
const K_OUT = 0x9E3779BB;
const G_ACC = 0x9E3779B1;
const C_ALIAS = 0x416c6961;
const C_RSET = 0x52616e64;
const C_RES1 = 0x52657376;
const C_RES2 = 0x6a09e667;

const SELFTEST = process.env.LITE_O1_SAMPLER_SELFTEST === '1';
const FROZEN = fileURLToPath(new URL('../.handoff/before-SAMPLER/d6755c1-047d36ab/O1.js', import.meta.url));
const ENV = process.env.LITE_O1_SAMPLER_BUILD;
const SRC = SELFTEST ? FROZEN : (ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), ENV));
if (!existsSync(SRC)) throw new Error('[SamplerGates] build not found: ' + SRC); // fail closed
const SRC_BYTES = readFileSync(SRC);
const SRC_TEXT = SRC_BYTES.toString('utf8');
const SHA8 = createHash('sha256').update(SRC_BYTES).digest('hex').slice(0, 8);
if (SELFTEST && SHA8 !== OLD_SHA) throw new Error('[SamplerGates] selftest needs the frozen before build, got sha ' + SHA8);
const MODE = SELFTEST ? 'NEW' : (SHA8 === OLD_SHA ? 'OLD' : 'NEW');
const NEW = MODE === 'NEW';
const A_MUL = NEW ? A_NEW : A_OLD;
const TMP = mkdtempSync(join(tmpdir(), 'o1-sampler-'));
process.on('exit', () => { try { rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* best effort */ } });
const importFile = (p, tag) => import(pathToFileURL(p).href + '?t=' + tag);

// ---------- pure helpers (independent of the build) ----------
const fmix = (h) => { h = h ^ (h >>> 16); h = Math.imul(h, 0x85ebca6b); h = h ^ (h >>> 13); h = Math.imul(h, 0xc2b2ae35); h = h ^ (h >>> 16); return h | 0; };
const inv32 = (a) => { let x = 1; for (let i = 0; i < 6; i++) x = Math.imul(x, 2 - Math.imul(a, x)); return x | 0; };
const lcgNext = (a, s) => (Math.imul(s, a) + C_INC) >>> 0;
/** The STORED form of an LCG word in the build under test: int32 (NEW) or uint32 (OLD). */
const word = NEW ? (x) => x | 0 : (x) => x >>> 0;
const lcgPre = (a, x) => Math.imul((x - C_INC) | 0, inv32(a)) >>> 0;
const rotl = (x, r) => (x << r) | (x >>> (32 - r));
const INV_K = inv32(K_OUT);
/** xoroshiro64* step (Blackman + Vigna): returns [a', b']. */
const xstep = (a, b) => { b ^= a; a = rotl(a, 26) ^ b ^ (b << 9); b = rotl(b, 13); return [a | 0, b | 0]; };
/** Pre-image state (a, b) whose first output word is hi and whose second output word is lo. */
function xinject(hi, lo) {
    const a0 = Math.imul(hi | 0, INV_K);
    const a1 = Math.imul(lo | 0, INV_K);
    const u = a1 ^ rotl(a0, 26); // = t ^ (t << 9)
    let t = u;
    for (let i = 0; i < 4; i++) t = u ^ (t << 9);
    return [a0 | 0, (t ^ a0) | 0];
}
const outWord = (a) => Math.imul(a, K_OUT) >>> 0;

// ---------- replica source of the NEW Reservoir (R-3, R-8); also the A8 selftest source ----------
function refReservoirSource() {
    return [
        'function fmix(h) { h = h ^ (h >>> 16); h = Math.imul(h, 0x85ebca6b); h = h ^ (h >>> 13); h = Math.imul(h, 0xc2b2ae35); h = h ^ (h >>> 16); return h | 0; }',
        'export class Reservoir {',
        '    constructor(k, seed = 0x9e3779b1) {',
        "        if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > 2147483648) throw new RangeError('[lite-o1] Reservoir k must be an integer in [1, 2^31], got ' + String(k));",
        "        if (typeof seed !== 'number' || !Number.isInteger(seed)) throw new RangeError('[lite-o1] seed must be an integer, got ' + String(seed));",
        '        const a = fmix((seed ^ 0x52657376) | 0);',
        '        const b = fmix((seed ^ 0x6a09e667) | 0);',
        "        if ((a | b) === 0) throw new RangeError('[lite-o1] Reservoir seed mixing produced an all-zero state');",
        '        this._k = k; this._store = new Float64Array(k); this._n = 0; this._seed = seed >>> 0;',
        '        this._a = a; this._b = b; this._a0 = a; this._b0 = b;',
        '    }',
        '    get size() { return this._n < this._k ? this._n : this._k; }',
        '    get seen() { return this._n; }',
        '    get capacity() { return this._k; }',
        '    get seed() { return this._seed; }',
        '    get(i) { if (typeof i !== "number" || (i | 0) !== i || i < 0 || i >= this.size) return undefined; return this._store[i]; }',
        '    clear() { this._n = 0; }',
        '    reset() { this._n = 0; this._a = this._a0; this._b = this._b0; }',
        '    add(v) {',
        "        if (typeof v !== 'number' || v !== v) throw new RangeError('[lite-o1] Reservoir value must be a number and not NaN');",
        '        const n = this._n;',
        "        if (n >= 9007199254740992) throw new RangeError('[lite-o1] Reservoir seen count ceiling 2^53 reached');",
        '        const k = this._k;',
        '        if (n < k) { this._store[n] = v; this._n = n + 1; return this; }',
        '        let a = this._a, b = this._b;',
        '        const hi = Math.imul(a, 0x9E3779BB) >>> 0, X = (n + 1) / 4294967296;',
        '        b ^= a; a = ((a << 26) | (a >>> 6)) ^ b ^ (b << 9); b = (b << 13) | (b >>> 19);',
        '        if (hi * X < k) {',
        '            const j = Math.floor((hi + (Math.imul(a, 0x9E3779BB) >>> 0) / 4294967296) * X);',
        '            b ^= a; a = ((a << 26) | (a >>> 6)) ^ b ^ (b << 9); b = (b << 13) | (b >>> 19);',
        '            if (j < k) this._store[j] = v;',
        '        }',
        '        this._a = a; this._b = b; this._n = n + 1; return this;',
        '    }',
        '}',
        '',
    ].join('\n');
}

// ---------- the classes under test ----------
let AliasTable, RandomSet, Reservoir;
if (SELFTEST) {
    const Old = await import(pathToFileURL(FROZEN).href);
    AliasTable = class extends Old.AliasTable {
        constructor(w, seed = 0x9e3779b1) { super(w, seed); const s = fmix((seed ^ C_ALIAS) | 0); this._s0 = s; this._s = s; }
        sample() {
            const n = this._n; const s = (Math.imul(this._s, A_NEW) + C_INC) | 0; this._s = s;
            const col = Math.floor((s >>> 0) / M32 * n);
            return (Math.imul(s, G_ACC) >>> 0) / M32 < this._prob[col] ? col : this._alias[col];
        }
        clear() { this._s = this._s0; return this; }
    };
    RandomSet = class extends Old.RandomSet {
        constructor(u, c = u, seed = 0x9e3779b1) { super(u, c, seed); this._s = fmix((seed ^ C_RSET) | 0); }
        sample() {
            const n = this._n; if (n === 0) return undefined;
            const s = (Math.imul(this._s, A_NEW) + C_INC) | 0; this._s = s;
            return this._dense[Math.floor((s >>> 0) / M32 * n)];
        }
        removeRandom() {
            const n = this._n; if (n === 0) return undefined;
            const s = (Math.imul(this._s, A_NEW) + C_INC) | 0; this._s = s;
            const idx = Math.floor((s >>> 0) / M32 * n); const key = this._dense[idx];
            const last = this._n = n - 1; const moved = this._dense[last];
            this._dense[idx] = moved; this._sparse[moved] = idx; return key;
        }
    };
    const f = join(TMP, 'RefReservoir.mjs');
    writeFileSync(f, refReservoirSource());
    Reservoir = (await importFile(f, 'ref')).Reservoir;
} else {
    const m = await import(pathToFileURL(SRC).href);
    ({ AliasTable, RandomSet, Reservoir } = m);
}
if (NEW) { // fail closed on the build shape (R-9)
    const bad = [];
    const r = new Reservoir(4);
    if (!(Number.isInteger(r._a) && (r._a | 0) === r._a)) bad.push('Reservoir._a not int32');
    if (!(Number.isInteger(r._b) && (r._b | 0) === r._b)) bad.push('Reservoir._b not int32');
    if ('_s' in r) bad.push('Reservoir still has _s');
    for (const f of ['_a0', '_b0', '_seed', '_n', '_k', '_store']) if (!(f in r)) bad.push('Reservoir lacks ' + f);
    const at = new AliasTable([1, 1]);
    if (typeof at._s0 !== 'number' || typeof at._s !== 'number' || typeof at._seed !== 'number') bad.push('AliasTable lacks _s0/_s/_seed');
    const rs = new RandomSet(4);
    if (typeof rs._s !== 'number') bad.push('RandomSet lacks _s');
    // The LCG word is stored as int32. A word below 2^31 is the same number in both forms, so look only at words with
    // bit 31 set: seeds whose mixed word has it, then every such word of the next 32 draws, per writer.
    const note = (v, want, what) => { if (v !== want && !bad.includes(what)) bad.push(what); };
    const bit31Seeds = (C) => { const o = []; for (let q = 0; o.length < 8; q++) if (fmix((q ^ C) | 0) < 0) o.push(q); return o; };
    const follow = (o, w0, draw, what) => { // w0 = the start word by the replica; returns how many bit-31 words were seen
        let w = w0, high = 0;
        for (let i = 0; i < 32; i++) { draw(o); w = lcgNext(A_NEW, w) | 0; if (w < 0) { high++; note(o._s, w, what); } }
        return high;
    };
    let high = 0;
    for (const q of bit31Seeds(C_RSET)) {
        const w0 = fmix((q ^ C_RSET) | 0);
        const mk = () => { const s = new RandomSet(8, 8, q); for (let k = 0; k < 8; k++) s.add(k); return s; };
        note(mk()._s, w0, 'RandomSet._s not int32 after the constructor');
        high += follow(mk(), w0, (s) => s.sample(), 'RandomSet._s not int32 after sample');
        high += follow(mk(), w0, (s) => s.add(s.removeRandom()), 'RandomSet._s not int32 after removeRandom');
    }
    for (const q of bit31Seeds(C_ALIAS)) {
        const w0 = fmix((q ^ C_ALIAS) | 0), t = new AliasTable([1, 2, 3], q);
        note(t._s, w0, 'AliasTable._s not int32 after the constructor');
        note(t._s0, w0, 'AliasTable._s0 not int32');
        high += follow(t, w0, (s) => s.sample(), 'AliasTable._s not int32 after sample');
        t.clear();
        note(t._s, w0, 'AliasTable._s not int32 after clear');
    }
    if (high < 24) bad.push('int32 check saw only ' + high + ' words with bit 31 set'); // 24 streams of 32 words
    if (bad.length) throw new Error('[SamplerGates] NEW adapter build shape check failed: ' + bad.join('; '));
}
const LABEL = (SELFTEST ? 'selftest(replica)' : MODE + ' ' + SHA8);
const T = (name, fn, opts) => test('[' + LABEL + '] ' + name, opts, fn);

// ---------- generic inverses are themselves correct (spec-independent arithmetic) ----------
T('injection inverses: LCG pre-image and xoroshiro64* pre-image round-trip', () => {
    for (const a of [A_OLD, A_NEW]) {
        assert.equal(Math.imul(a, inv32(a)), 1);
        for (const x of [0, 1, 4095, 0x7fffffff, 0x80000000, 0xdeadbeef, 0xffffffff]) assert.equal(lcgNext(a, lcgPre(a, x)), x);
    }
    assert.equal(Math.imul(K_OUT, INV_K), 1);
    for (const [hi, lo] of [[0, 0], [1, 2], [31, 0x80000000], [3, 0xffffffff], [0xffffffff, 7], [0x12345678, 0x9abcdef0]]) {
        const [a, b] = xinject(hi, lo);
        assert.equal(outWord(a), hi);
        const [a1, b1] = xstep(a, b);
        assert.equal(outWord(a1), lo);
        assert.ok(Number.isInteger(b1));
    }
});

// ---------- A1 ----------
T('A1 AliasTable n=2^20, even columns (prob 0.5): per-column accepts over their 4096 words', () => {
    const n = 2 ** 20;
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = (i & 1) ? 3 : 1;
    const t = new AliasTable(w);
    let worst = 0, minDev = Infinity, parity = 0;
    for (let e = 0; e < 256; e++) {
        const c = 2 * (e * 2048 + ((e * 37) % 2048)); // an even column, spread over the table
        assert.equal(t._prob[c], 0.5);
        const alias = t._alias[c];
        assert.notEqual(alias, c);
        let acc = 0;
        for (let k = 0; k < 4096; k++) {
            const x = c * 4096 + k; // floor(x / 2^32 * 2^20) === c
            t._s = word(lcgPre(A_MUL, x));
            const r = t.sample();
            if (r === c) acc++;
            if ((k & 63) === 5) { // replica parity (sampled): the generator's own formula on the injected word
                const acceptWord = NEW ? (Math.imul(x, G_ACC) >>> 0) : lcgNext(A_OLD, x);
                const want = acceptWord / M32 < 0.5 ? c : alias;
                assert.equal(r, want);
                assert.equal(t._s, word(NEW ? x : lcgNext(A_OLD, x)));
                parity++;
            }
        }
        const dev = Math.abs(acc - 2048);
        if (dev > worst) worst = dev;
        if (dev < minDev) minDev = dev;
    }
    assert.equal(parity, 256 * 64);
    console.log('# A1 ' + LABEL + ': max |accepts - 2048| = ' + worst + ' (min ' + minDev + ')');
    if (NEW) assert.ok(worst <= 8, 'After: max dev ' + worst + ' must be <= 8');
    else assert.ok(worst >= 200, 'Before: max dev ' + worst + ' must be >= 200');
});

// ---------- A2 ----------
T('A2 Reservoir k=64 at seen 2^33-1 and 2^36-1: slot coverage over the accept region', () => {
    const r = new Reservoir(64);
    const slotOf = () => { let hit = -1; for (let i = 0; i < 64; i++) if (r._store[i] === 1) { assert.equal(hit, -1); hit = i; } return hit; };
    for (const [bits, hiMax, perSlot] of [[33, 32, 128], [36, 4, 16]]) {
        const nn = 2 ** bits - 1, X = (nn + 1) / M32;
        const counts = new Int32Array(64);
        let points = 0;
        if (NEW) {
            for (let hi = 0; hi < hiMax; hi++) for (let i = 0; i < 256; i++) {
                const lo = i * 16777216 + 12345;
                const [a, b] = xinject(hi, lo);
                r._a = a; r._b = b; r._n = nn; r._store.fill(0);
                r.add(1);
                const j = Math.floor((hi + lo / M32) * X); // spec: j = floor((hi + lo / 2^32) * X)
                assert.equal(slotOf(), j);
                const [a2, b2] = xstep(...xstep(a, b)); // replica: two steps consumed
                assert.equal(r._a, a2); assert.equal(r._b, b2); assert.equal(r._n, nn + 1);
                counts[j]++; points++;
            }
            // boundary: hi * X === k is NOT accepted (no slot written, ONE step consumed)
            const [a, b] = xinject(hiMax, 0x40000000);
            r._a = a; r._b = b; r._n = nn; r._store.fill(0); r.add(1);
            assert.equal(slotOf(), -1);
            const [a1, b1] = xstep(a, b);
            assert.equal(r._a, a1); assert.equal(r._b, b1);
            for (let i = 0; i < 64; i++) assert.equal(counts[i], perSlot, 'slot ' + i);
            console.log('# A2 ' + LABEL + ' seen 2^' + bits + '-1: slots hit 64/64, counts all ' + perSlot + ' (' + points + ' points)');
        } else {
            const regionMax = bits === 33 ? 32 : 4; // old: j = floor(s / 2^32 * 2^bits) < 64 only for s < 64 / 2^(bits-32)
            for (let s = 0; s < regionMax; s++) {
                r._s = lcgPre(A_OLD, s); r._n = nn; r._store.fill(0); r.add(1);
                const j = Math.floor(s / M32 * (nn + 1));
                assert.equal(slotOf(), j);
                counts[j]++;
            }
            r._s = lcgPre(A_OLD, regionMax); r._n = nn; r._store.fill(0); r.add(1);
            assert.equal(slotOf(), -1); // first word outside the region
            let never = 0; for (let i = 0; i < 64; i++) if (counts[i] === 0) never++;
            console.log('# A2 ' + LABEL + ' seen 2^' + bits + '-1: slots never hit ' + never + '/64');
            assert.equal(never, bits === 33 ? 32 : 60);
        }
    }
});

// ---------- A3 ----------
const EQ100 = new Array(100).fill(1);
const eqFrac = (arr, n) => { let e = 0; for (let q = 0; q < n; q++) if (arr[q] === arr[q + 1]) e++; return e / n; };
const atFirst = (q) => new AliasTable(EQ100, q).sample();
const rsFirst = (q) => { const s = new RandomSet(100, 100, q); for (let i = 0; i < 100; i++) s.add(i); return s.sample(); };
const resFirst = (q) => { const r = new Reservoir(1, q); r.add(1); r.add(2); return r.get(0) === 2 ? 1 : 0; };
/** Fraction of equal picks x[i] vs y[i + L] for each lag in LAGS (the lane's check function). */
const LAGS = [-3, -2, -1, 0, 1, 2, 3];
function lagFractions(x, y) {
    const out = []; const m = x.length - 6;
    for (const L of LAGS) { let e = 0; for (let i = 3; i < x.length - 3; i++) if (x[i] === y[i + L]) e++; out.push(e / m); }
    return out;
}
const lagOk = (fr) => fr.every((v) => v <= 0.02);
const stream = (make, count) => { const o = new Array(count); for (let i = 0; i < count; i++) o[i] = make(); return o; };

T('A3 seeds q vs q+1 (4096 pairs): first draws of AliasTable / RandomSet / Reservoir, and AliasTable(q) vs RandomSet(q)', () => {
    const at = [], rs = [], rv = [];
    for (let q = 0; q <= 4096; q++) { at.push(atFirst(q)); rs.push(rsFirst(q)); rv.push(resFirst(q)); }
    const fAt = eqFrac(at, 4096), fRs = eqFrac(rs, 4096), fRv = eqFrac(rv, 4096);
    let cross = 0; for (let q = 0; q < 4096; q++) if (at[q] === rs[q]) cross++;
    const fCross = cross / 4096;
    console.log('# A3 ' + LABEL + ': AT q/q+1 ' + fAt.toFixed(4) + ' | RS q/q+1 ' + fRs.toFixed(4) + ' | Reservoir q/q+1 ' + fRv.toFixed(4) + ' | AT(q) vs RS(q) ' + fCross.toFixed(4));
    if (NEW) {
        assert.ok(fAt <= 0.02, 'AT ' + fAt); assert.ok(fRs <= 0.02, 'RS ' + fRs);
        assert.ok(fRv >= 0.46 && fRv <= 0.54, 'Reservoir ' + fRv); assert.ok(fCross <= 0.02, 'cross ' + fCross);
    } else { // Before: spec predictions >= 0.9 / >= 0.99 / 1.0 / (cross: same multiplier, same seed => same column word)
        assert.ok(fAt >= 0.9, 'AT ' + fAt); assert.ok(fRs >= 0.9, 'RS ' + fRs); // spec addendum C-8: n = 100 gives ~0.96, not >= 0.99
        assert.ok(fRv >= 0.99, 'Reservoir ' + fRv); assert.ok(fCross >= 0.99, 'cross ' + fCross);
    }
});

T('A3 default seed, 2e4 draws: AliasTable vs RandomSet at lags -3..3 and stride 2', () => {
    const at = new AliasTable(EQ100); const rs = new RandomSet(100); for (let i = 0; i < 100; i++) rs.add(i);
    const x = stream(() => at.sample(), 20000), y = stream(() => rs.sample(), 20000);
    const fr = lagFractions(x, y);
    let e = 0; for (let i = 0; i < 10000; i++) if (x[i] === y[2 * i]) e++;
    const stride2 = e / 10000;
    console.log('# A3 ' + LABEL + ' lags -3..3: ' + fr.map((v) => v.toFixed(4)).join(' ') + ' | stride 2: ' + stride2.toFixed(4));
    if (NEW) { assert.ok(lagOk(fr), 'a lag exceeds 0.02: ' + fr.join(',')); assert.ok(stride2 <= 0.02, 'stride 2 ' + stride2); }
    else assert.ok(stride2 >= 0.99, 'Before stride 2 ' + stride2); // old AliasTable draw i uses RandomSet word 2i
});

T('A3 foil (both adapters): two replicas sharing ONE constant -> lag 0 = 1.0 and the lane check rejects; distinct constants pass', () => {
    const mk = (C, q) => { let s = fmix((q ^ C) | 0) >>> 0; return () => { s = lcgNext(A_NEW, s); return Math.floor(s / M32 * 100); }; };
    for (const q of [0x9e3779b1, 0, 1, 77]) {
        const a = mk(C_ALIAS, q), b = mk(C_ALIAS, q);
        const fr = lagFractions(stream(a, 2000), stream(b, 2000));
        assert.equal(fr[3], 1); assert.equal(lagOk(fr), false);
    }
    const a = mk(C_ALIAS, 0x9e3779b1), b = mk(C_RSET, 0x9e3779b1);
    const fr = lagFractions(stream(a, 20000), stream(b, 20000));
    assert.equal(lagOk(fr), true);
});

T('R-4 / R-7 start words equal an independent fmix replica (RandomSet _s; AliasTable _s0 and _s)', () => {
    for (const q of [0x9e3779b1, 0, 1, -1, 0x80000000, C_RSET, C_ALIAS, 123456789]) {
        const rsWant = word(NEW ? fmix((q ^ C_RSET) | 0) : q);
        const atWant = word(NEW ? fmix((q ^ C_ALIAS) | 0) : q);
        assert.equal(new RandomSet(4, 4, q)._s, rsWant);
        const at = new AliasTable([1, 2], q);
        assert.equal(at._s, atWant);
        if (NEW) assert.equal(at._s0, atWant);
    }
});

// ---------- A4 ----------
T('A4 RandomSet 2^20 members: 256 members x 4096 words, follower index < 2^19', () => {
    const n = 2 ** 20;
    const rs = new RandomSet(n);
    for (let i = 0; i < n; i++) rs.add(i);
    let worst = 0, minDev = Infinity;
    for (let e = 0; e < 256; e++) {
        const j = e * 4093 + 5; // a member index in [0, 2^20)
        let c = 0;
        for (let k = 0; k < 4096; k++) {
            const x = j * 4096 + k;
            rs._s = word(lcgPre(A_MUL, x));
            const first = rs.sample();
            const follower = rs.sample();
            assert.equal(first, j);                                          // replica: floor(x / 2^32 * n) = j
            assert.equal(follower, Math.floor(lcgNext(A_MUL, x) / M32 * n)); // replica of the next word
            if (follower < 524288) c++;
        }
        const dev = Math.abs(c - 2048);
        if (dev > worst) worst = dev; if (dev < minDev) minDev = dev;
    }
    console.log('# A4 ' + LABEL + ': max |c - 2048| = ' + worst + ' (min ' + minDev + ')');
    if (NEW) assert.ok(worst <= 8, 'After: ' + worst); else assert.ok(worst >= 200, 'Before: ' + worst);
});

T('R-2 RandomSet.removeRandom uses the same advance as sample (injected word picks floor(x / 2^32 * n))', () => {
    for (let i = 0; i < 4096; i++) {
        const x = (i * 1048583 + 11) >>> 0;
        const s = new RandomSet(16); for (let k = 0; k < 16; k++) s.add(k);
        s._s = word(lcgPre(A_MUL, x));
        const key = s.removeRandom();
        assert.equal(key, Math.floor(x / M32 * 16));
        assert.equal(s._s, word(x));
        assert.equal(s.size, 15);
        assert.equal(s.has(key), false);
    }
});

// ---------- A6 behaviour ----------
T('A6 seed getters return the caller seed >>> 0 (-1 -> 0xffffffff), AliasTable and Reservoir', () => {
    assert.equal(new AliasTable([1, 2], -1).seed, 0xffffffff);
    assert.equal(new Reservoir(4, -1).seed, 0xffffffff);
    assert.equal(new AliasTable([1, 2], 0x9e3779b1).seed, 0x9e3779b1);
    assert.equal(new Reservoir(4).seed, 0x9e3779b1);
    assert.equal(new AliasTable([1, 2], 0).seed, 0);
    assert.equal(new Reservoir(4, 0).seed, 0);
});

T('A6 AliasTable.clear() replays 1000 draws exactly', () => {
    const t = new AliasTable([1, 2, 3, 4, 5, 0.5, 9], 123456);
    const a = stream(() => t.sample(), 1000);
    assert.ok(new Set(a).size > 3);
    assert.equal(t.clear(), t);
    const b = stream(() => t.sample(), 1000);
    assert.deepEqual(b, a);
    t.clear(); stream(() => t.sample(), 17); t.clear();
    assert.deepEqual(stream(() => t.sample(), 1000), a);
});

T('A6 Reservoir.reset() replays 1000 draws exactly (store checksum after every add)', () => {
    const r = new Reservoir(8, 987654321);
    // live prefix only: reset() leaves _store bytes as they were
    const run = () => { const o = []; for (let i = 0; i < 1000; i++) { r.add(i * 1.5 + 1); o.push(Array.from(r._store.subarray(0, r.size)).join(',')); } return o; };
    const a = run();
    r.reset();
    assert.equal(r.seen, 0);
    assert.deepEqual(run(), a);
});

T('A6 RandomSet.clear() continues the stream (equal to a twin that never cleared)', () => {
    const mk = () => { const s = new RandomSet(100, 100, 4242); for (let i = 0; i < 100; i++) s.add(i); return s; };
    const a = mk(), b = mk();
    for (let i = 0; i < 10; i++) assert.equal(a.sample(), b.sample());
    a.clear(); for (let i = 0; i < 100; i++) a.add(i);
    assert.deepEqual(stream(() => a.sample(), 1000), stream(() => b.sample(), 1000));
    const fresh = mk(); // not restarted: a fresh run differs from the continued stream
    const c = mk(); for (let i = 0; i < 10; i++) c.sample(); c.clear(); for (let i = 0; i < 100; i++) c.add(i);
    assert.notDeepEqual(stream(() => c.sample(), 200), stream(() => fresh.sample(), 200));
});

/** A model of the Reservoir generator for the build's adapter (stream never touched by clear). */
function modelReservoir(k, seed) {
    const M = { k, store: new Float64Array(k), n: 0 };
    if (NEW) {
        M.a = fmix((seed ^ C_RES1) | 0); M.b = fmix((seed ^ C_RES2) | 0);
        M.add = (v) => {
            const n = M.n;
            if (n < k) { M.store[n] = v; M.n = n + 1; return; }
            const hi = outWord(M.a), X = (n + 1) / M32;
            [M.a, M.b] = xstep(M.a, M.b);
            if (hi * X < k) { const j = Math.floor((hi + outWord(M.a) / M32) * X); [M.a, M.b] = xstep(M.a, M.b); if (j < k) M.store[j] = v; }
            M.n = n + 1;
        };
    } else {
        M.s = seed >>> 0;
        M.add = (v) => {
            const n = M.n;
            if (n < k) { M.store[n] = v; M.n = n + 1; return; }
            M.s = lcgNext(A_OLD, M.s); const j = Math.floor(M.s / M32 * (n + 1)); if (j < k) M.store[j] = v; M.n = n + 1;
        };
    }
    M.clear = () => { M.n = 0; };
    return M;
}

T('Reservoir replica parity: 5000 adds at several seeds equal the model, store for store', () => {
    for (const seed of [0x9e3779b1, 0, 1, -1, 0x52657376, 0x6a09e667, 123456789]) {
        const r = new Reservoir(16, seed), m = modelReservoir(16, seed);
        for (let i = 0; i < 5000; i++) { r.add(i); m.add(i); if ((i & 255) === 0) assert.deepEqual(Array.from(r._store), Array.from(m.store)); }
        assert.deepEqual(Array.from(r._store), Array.from(m.store));
    }
});

T('A6 Reservoir.clear() continues the stream (equal to the never-cleared model; not a restart)', () => {
    const r = new Reservoir(16, 777), m = modelReservoir(16, 777);
    for (let i = 0; i < 100; i++) { r.add(i); m.add(i); }
    r.clear(); m.clear();
    for (let i = 0; i < 100; i++) { r.add(1000 + i); m.add(1000 + i); }
    assert.deepEqual(Array.from(r._store), Array.from(m.store));
    const fresh = new Reservoir(16, 777); for (let i = 0; i < 100; i++) fresh.add(1000 + i);
    assert.notDeepEqual(Array.from(r._store), Array.from(fresh._store)); // a restart would equal the fresh run
});

// ---------- A8 (NEW adapter only) ----------
function a8Run(srcText, label) {
    const start = srcText.indexOf('export class Reservoir');
    assert.ok(start >= 0, 'no Reservoir class');
    assert.equal(srcText.indexOf('export class Reservoir', start + 1), -1);
    let end = srcText.indexOf('\nexport class ', start + 1); if (end < 0) end = srcText.length;
    const body = srcText.slice(start, end);
    const count = (hay, needle) => hay.split(needle).length - 1;
    assert.equal(count(body, '0x6a09e667'), 1, 'literal 0x6a09e667 must occur exactly once in the Reservoir class');
    const mut1 = srcText.slice(0, start) + body.replace('0x6a09e667', '0x52657376') + srcText.slice(end);
    const GUARD = "if ((a | b) === 0) throw new RangeError('[lite-o1] Reservoir seed mixing produced an all-zero state');";
    assert.equal(count(body, GUARD), 1, 'the all-zero guard line must occur exactly once in the Reservoir class');
    const body2 = body.replace('0x6a09e667', '0x52657376').replace(GUARD, '');
    assert.equal(count(body2, GUARD), 0);
    const mut2 = srcText.slice(0, start) + body2 + srcText.slice(end);
    return { mut1, mut2, label };
}

T('A8 R-8 mutants: C2 = C1 -> ctor throws [lite-o1]; guard deleted too -> the defect shows (control bites)', async (t) => {
    if (!NEW) { t.skip('A8 applies to the NEW build only (OLD build has no seed mixing); skipped on ' + LABEL); return; }
    const srcText = SELFTEST ? refReservoirSource() : SRC_TEXT;
    const { mut1, mut2 } = a8Run(srcText, LABEL);
    const f1 = join(TMP, 'Mut1.mjs'), f2 = join(TMP, 'Mut2.mjs');
    writeFileSync(f1, mut1); writeFileSync(f2, mut2);
    // control: the unmutated build constructs at the seed the mutant must reject
    assert.doesNotThrow(() => new Reservoir(1, C_RES1));
    const M1 = await importFile(f1, 'm1');
    assert.throws(() => new M1.Reservoir(1, C_RES1), (e) => e instanceof RangeError && /\[lite-o1\]/.test(e.message));
    const M2 = await importFile(f2, 'm2');
    let kept = 0;
    for (let trial = 0; trial < 1000; trial++) {
        const m = 2 + (trial % 40);
        const r = new M2.Reservoir(1, C_RES1);
        for (let v = 1; v <= m; v++) r.add(v);
        if (r.get(0) === m) kept++;
    }
    assert.equal(kept, 1000, 'double mutant keeps the LAST item every time (the defect)');
    // control bites: the real class with varied seeds does not keep the last item every time (chance ~ 1/m)
    let realKept = 0;
    for (let trial = 0; trial < 1000; trial++) {
        const m = 2 + (trial % 40);
        const r = new Reservoir(1, trial);
        for (let v = 1; v <= m; v++) r.add(v);
        if (r.get(0) === m) realKept++;
    }
    assert.ok(realKept < 300, 'real kept-last count ' + realKept);
    console.log('# A8 ' + LABEL + ': mutant 1 throws; mutant 2 kept-last 1000/1000; real kept-last ' + realKept + '/1000');
});
