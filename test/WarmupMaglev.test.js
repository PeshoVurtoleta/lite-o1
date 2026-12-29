/**
 * @zakkster/lite-o1 -- the 20 loops below, over eight classes, allocate nothing in V8's Maglev (mid-tier) code (node:test;
 * LEDGER B4, SPEC-maglev).
 *
 * Zero-GC is a claim about one engine and one code tier (LEDGER law 1). This file claims it for those loops only, in Maglev
 * code on Node 24 and 26 (no pointer compression), with the child flags in FLAGS below. Other loops still allocate there:
 * fractional WindowFold query() results, clocks past 2^31, EliasFano values of 2^31 and up, the wheel throw lanes, and
 * HierarchicalTimerWheel's ordinary drains and cascades (its change was taken back, LEDGER B4).
 * test/SamplerMaglev.test.js does the same for the samplers; the harness is a copy, on purpose (its revert proof is tied to
 * its own bytes). Three code shapes are guarded:
 *   cursor   a list cursor kept as uint32 that ends at 0xFFFFFFFF      BucketQueue, TimerWheel, CoarseTimerWheel
 *   word     a raw uint32 word of 2^31 or more passed to a helper      BitSet, RankSelect, EliasFano, CoarseTimerWheel
 *   fold     a combine function that takes and returns doubles         WindowFold, WindowFoldUint32
 *
 * The parent (under node --test) spawns this same file as FOUR children side by side: lane order forward / reverse x Maglev
 * inlining on / off. Reverse, because warm-up order changes what V8 inlines. Off, because a real call boxes what an inlined
 * one hides: on Node 24 the old RankSelect and EliasFano code read 0 with inlining on, so only the other arm has teeth there.
 * The two pinned inlining flags give every Node the limits its users get (--no-turbofan alone lifts them on Node 24).
 *
 * Each lane drives TWO objects in turn, chunk by chunk (one constant object can hide a heap number: V8 folds its fields):
 * a warm-up long enough to tier up, then TWO back-to-back windows of WIN calls. The child counts the GCs that start inside
 * each window and asks V8 for the tier of the lane function before and after them. A call counts only when its answer equals
 * a table from a naive oracle written here. After the LAST window every library lane runs one more chunk on a fresh,
 * instrumented object: the state the lane must reach is counted and pinned exactly (HITS). Counts only, no timing gate.
 *
 * Library-free controls in the same children, so a blind or non-Maglev run cannot pass:
 *   box                    one heap number per call                     >= 8 minor
 *   cur-u32  / cur-i32     the cursor shape / its int32 twin            >= 4 / <= 2
 *   word-u32 / word-i32    the word shape / `| 0` at the load           >= 4 / <= 2
 *   fold-call / fold-inl   the fold shape / the combine in place        >= 4 / <= 2 (fold-inl boxes in unoptimized code)
 *
 * Fail closed: spawn error, signal, timeout, non-zero exit, a missing / duplicate / unknown / misplaced line, a count that is
 * not an integer, a wrong call count, a wrong hit, a wrong build or arm, a missing DONE line fail every test here. A lane
 * function that is not Maglev code fails with "no Maglev code here", never a skip (Node 22 has no Maglev: it must fail).
 * Build under test: env LITE_O1_MAGLEV_BUILD=<path to an O1.js>, else ../O1.js.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FLAGS = ['--maglev', '--no-turbofan', '--min-semi-space-size=1', '--max-semi-space-size=1', '--no-concurrent-recompilation',
    '--max-maglev-inlined-bytecode-size=100', '--min-maglev-inlining-frequency=0.95', '--allow-natives-syntax'];
const NOINL = '--no-maglev-inlining';
const ARMS = [
    { id: 'fwd/inl', order: 'fwd', flags: [] },
    { id: 'rev/inl', order: 'rev', flags: [] },
    { id: 'fwd/noinl', order: 'fwd', flags: [NOINL] },
    { id: 'rev/noinl', order: 'rev', flags: [NOINL] },
];
const CHILD_ARG = '--maglev-child';
const TIMEOUT_MS = 180000;
const CHUNK = 1000;        // calls per loop-function call
const WARM_CHUNKS = 3000;  // warm-up chunks, both objects together
const WIN_CHUNKS = 1000;   // chunks per window
const WIN = CHUNK * WIN_CHUNKS;
const CALLS = CHUNK * (WARM_CHUNKS + 2 * WIN_CHUNKS); // calls per lane, counted by the lane itself
const LIMIT = 2;           // minor GCs per window: library lanes and the fixed twins
const BOX_MIN = 8;
const OLD_MIN = 4;         // the old shapes
const WINDOW = 48;         // live elements in the fold push lanes
const PEEKS = 3;           // peekNext() calls per call of the delay-100 lane, beside the one bitmap scan of advance()
const QWINDOW = 50;        // and in the query lane: even, so 50 masks XOR to less than 2^31; with 48 no query lands in the merge branch

const PAIRS = [['cur-u32', 'cur-i32'], ['word-u32', 'word-i32'], ['fold-call', 'fold-inl']]; // [old shape, fixed twin]
const CONTROLS = ['box', ...PAIRS.flat()];
const FOLD_OPS = ['SUM', 'MIN', 'MAX', 'PRODUCT'], U32_OPS = ['OR', 'AND', 'XOR'];
const LIBRARY = [
    'BucketQueue.extractMin', 'BucketQueue.peekMin',
    'TimerWheel.drainDue',
    'CoarseTimerWheel.drain', 'CoarseTimerWheel.delay-5', 'CoarseTimerWheel.delay-100',
    'BitSet.firstSet', 'BitSet.nextSet',
    'RankSelect.select1', 'RankSelect.rank1', 'EliasFano.access', 'EliasFano.nextGEQ',
    ...FOLD_OPS.map((op) => 'WindowFold.push-' + op), ...U32_OPS.map((op) => 'WindowFoldUint32.push-' + op),
    'WindowFoldUint32.query-XOR',
];
const LANES = [...CONTROLS, ...LIBRARY];

// Exact hits of one chunk of 1000 calls on a fresh object. A "word" is a column slot of 2^31 or more, counted once per call
// however often that call reads it (an old and a new body may re-read a word); in the two delay lanes once per bitmap scan.
const HITS = {
    'BucketQueue.extractMin': 7664,            // empty buckets crossed
    'BucketQueue.peekMin': 7616,
    'TimerWheel.drainDue': 1000,               // one-node lists drained
    'CoarseTimerWheel.drain': 1000,            // one-node lists drained
    'CoarseTimerWheel.delay-5': 155,           // words seen by _peekNextTick, one scan a call
    'CoarseTimerWheel.delay-100': 1616,        // 1 + PEEKS scans a call over the same bitmap: 4 x 404 (214 low, 190 high words)
    'BitSet.firstSet:s2': 668, 'BitSet.firstSet:s3': 999, 'BitSet.firstSet:top': 1332, // words, per summary path: 2, 3, 4 a call
    'BitSet.nextSet:s2': 668, 'BitSet.nextSet:s3': 999, 'BitSet.nextSet:top': 1332,
    'RankSelect.select1': 4136,                // words read
    'RankSelect.rank1': 4043,
    'EliasFano.access': 4647,                  // words read by select1
    'EliasFano.nextGEQ': 2765,
    'WindowFold.push-SUM:reverse': 985, 'WindowFold.push-SUM:merge': 499, // steps of the de-amortized flip
    'WindowFold.push-MIN:reverse': 985, 'WindowFold.push-MIN:merge': 499,
    'WindowFold.push-MAX:reverse': 985, 'WindowFold.push-MAX:merge': 499,
    'WindowFold.push-PRODUCT:reverse': 985, 'WindowFold.push-PRODUCT:merge': 499,
    'WindowFoldUint32.push-OR:reverse': 985, 'WindowFoldUint32.push-OR:merge': 499,
    'WindowFoldUint32.push-AND:reverse': 985, 'WindowFoldUint32.push-AND:merge': 499,
    'WindowFoldUint32.push-XOR:reverse': 985, 'WindowFoldUint32.push-XOR:merge': 499,
    'WindowFoldUint32.query-XOR:idle': 480, 'WindowFoldUint32.query-XOR:reverse': 480, 'WindowFoldUint32.query-XOR:merge': 40, // query branches
};

const ENV = process.env.LITE_O1_MAGLEV_BUILD;
const SRC = ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), ENV);
if (!existsSync(SRC)) throw new Error('[WarmupMaglev] build not found: ' + SRC); // fail closed
const SHA8 = createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 8);

if (process.argv.includes(CHILD_ARG)) await child(process.argv[process.argv.indexOf(CHILD_ARG) + 1]);
else await parent();

// ---------- child: one line per lane, `MAGLEV <lane> <tier before> <tier after> <minor1> <major1> <minor2> <major2> <calls>` ----------
async function child(order) {
    for (const f of FLAGS) if (!process.execArgv.includes(f)) throw new Error('[WarmupMaglev] child needs node flag ' + f);
    if (order !== 'fwd' && order !== 'rev') throw new Error('[WarmupMaglev] child needs a lane order, got ' + order);
    const { PerformanceObserver, performance } = await import('node:perf_hooks');
    const O1 = await import(pathToFileURL(SRC).href);
    // Natives syntax parses only under its flag, which the parent does not have: hence a string.
    const tierOf = new Function('f', 'return %ActiveTierIsMaglev(f) ? "maglev" : %ActiveTierIsTurbofan(f) ? "turbofan" : "low";');

    let x = 0x2545f491;
    const rnd = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x >>> 0; };
    const ints = (n, f) => Int32Array.from({ length: n }, (_, i) => f(i));
    const HIGH = 2147483648, NIL = 0xFFFFFFFF;

    // ----- inputs that sit in TAGGED arrays: the heap numbers exist before the loop runs -----
    const tagged = (f) => { const a = [{}]; for (let i = 0; i < CHUNK; i++) a[i] = f(i); return a; };
    const FRACTION = () => (rnd() % 1000000) / 8 + 0.0625; // multiples of 1/16: every sum is exact
    const INPUT = {
        SUM: FRACTION, MIN: FRACTION, MAX: FRACTION,
        PRODUCT: (i) => ((i & 1) === 0 ? (rnd() & 1 ? 1.5 : 0.75) : (rnd() & 1 ? 0.5 : 2)), // 24 factors of 3 a window: exact
        OR: () => (HIGH | (1 << (rnd() % 31))) >>> 0,
        AND: () => ~(1 << (rnd() % 31)) >>> 0,
        XOR: () => (HIGH | rnd()) >>> 0,
    };
    const NAIVE = {
        SUM: (a, b) => a + b, MIN: (a, b) => Math.min(a, b), MAX: (a, b) => Math.max(a, b), PRODUCT: (a, b) => a * b,
        OR: (a, b) => a | b, AND: (a, b) => a & b, XOR: (a, b) => a ^ b,
    };

    // ----- library-free controls: old shape and fixed twin -----
    const BOX = [{}]; // tagged elements: storing a double makes a heap number
    class CurU32 { // eight lists of 1..3 nodes; the cursor ends at 0xFFFFFFFF
        constructor(len) {
            this._head = new Uint32Array(8); this._next = new Uint32Array(24).fill(NIL); this._of = new Uint32Array(24);
            for (let s = 0; s < 8; s++) { this._head[s] = s * 3; for (let j = 1; j < len[s]; j++) this._next[s * 3 + j - 1] = s * 3 + j; }
        }
        walk(s) { let c = 0; for (let n = this._head[s]; n !== NIL; n = this._next[n]) { this._of[n] = s; c++; } return c; }
    }
    class CurI32 extends CurU32 { // the same lists, the cursor kept as int32
        walk(s) { let c = 0; for (let n = this._head[s] | 0; n !== -1; n = this._next[n >>> 0] | 0) { this._of[n >>> 0] = s; c++; } return c; }
    }
    // Two callees in turn: V8 inlines neither, so the word / the doubles cross a REAL call in every arm.
    const CTZ_U = [(v) => 31 - Math.clz32(v & -v), (v) => 31 - Math.clz32(-v & v)];
    const CTZ_I = [(v) => 31 - Math.clz32(v & -v), (v) => 31 - Math.clz32(-v & v)];
    class WordU32 { constructor(w) { this._w = w; } ctz(j) { return CTZ_U[j & 1](this._w[j]); } }
    class WordI32 { constructor(w) { this._w = w; } ctz(j) { return CTZ_I[j & 1](this._w[j] | 0); } }
    const CMB = [
        (op, a, b) => (op === 0 ? a + b : op === 1 ? (a < b ? a : b) : a * b),
        (op, a, b) => (op === 1 ? (a < b ? a : b) : op === 0 ? a + b : a * b),
    ];
    class FoldCall {
        constructor() { this._op = 0; this._a = new Float64Array(1); }
        add(v, i) { this._a[0] = CMB[i & 1](this._op, this._a[0], v); }
    }
    class FoldInl {
        constructor() { this._op = 0; this._a = new Float64Array(1); }
        add(v, i) { const op = this._op, a = this._a[0], b = v; this._a[0] = op === 0 ? a + b : op === 1 ? (a < b ? a : b) : a * b; }
    }
    const naiveCtz = (w) => { let n = 0; while (Math.floor(w / 2 ** n) % 2 === 0) n++; return n; };
    const cursorLane = (C) => ({
        make: () => { const len = ints(8, () => 1 + rnd() % 3); return { o: new C(len), a: len }; },
        loop: (k, n) => { const o = k.o, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (o.walk(i & 7) === a[i & 7]) ok++; return ok; },
    });
    const wordLane = (C) => ({
        make: () => { const w = Uint32Array.from({ length: 64 }, () => HIGH + (1 << (rnd() % 31))); return { o: new C(w), a: ints(64, (j) => naiveCtz(w[j])) }; },
        loop: (k, n) => { const o = k.o, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (o.ctz(i & 63) === a[i & 63]) ok++; return ok; },
    });
    const foldLane = (C) => ({
        make: () => { const v = tagged(FRACTION), a = new Float64Array(CHUNK); let s = 0; for (let i = 0; i < CHUNK; i++) { s += v[i]; a[i] = s; } return { o: new C(), v, a }; },
        loop: (k, n) => { const o = k.o, v = k.v, a = k.a, acc = o._a; let ok = 0; acc[0] = 0; for (let i = 0; i < n; i++) { o.add(v[i], i); if (acc[0] === a[i]) ok++; } return ok; },
    });

    // ----- the hit census: columns behind a Proxy, methods shadowed on ONE fresh object -----
    let armed = false, hit = null; // hit(column, slot, value) for each read while armed
    const spy = (o, col) => {
        o[col] = new Proxy(o[col], {
            get(t, p) { const v = t[p]; if (armed && typeof p === 'string' && p !== 'length') hit(col, p, v); return v; },
            set(t, p, v) { t[p] = v; return true; },
        });
    };
    const shadow = (o, name, around) => { const f = o[name]; o[name] = (...a) => around(() => f.apply(o, a), a); };
    const during = (o, name, before, after) => shadow(o, name, (call) => { before(); armed = true; const r = call(); armed = false; after(r); return r; });
    /** Slots of 2^31 and up read by o[name], each counted once per call. */
    const words = (o, name, cols, holder, done) => {
        const seen = new Set();
        for (const c of cols) spy(holder, c);
        hit = (c, p, v) => { if (v >= HIGH) seen.add(c + p); };
        during(o, name, () => seen.clear(), () => done(seen.size));
    };
    const drains = (k, add) => shadow(k.o, 'drainDue', (call, a) => { // lists of exactly one node
        const cb = a[0]; let n = 0;
        a[0] = (id, w) => { n++; cb(id, w); };
        call();
        if (n === 1) add('', 1);
    });
    const crossed = (name) => (k, add) => { // dead heads (0xFFFFFFFF) read on the way to the minimum
        spy(k.o, '_bHead');
        hit = (c, p, v) => { if (v === NIL) add('', 1); };
        during(k.o, name, () => {}, () => {});
    };
    const steps = (k, add) => { // a reverse step reads one raw value, a merge step one stored aggregate
        spy(k.o, '_val'); spy(k.o, '_agg');
        hit = (c) => add(c === '_val' ? ':reverse' : ':merge', 1);
        during(k.o, '_advance', () => {}, () => {});
    };
    const summaryPath = (name) => (k, add) => { // no _s3 word read: s2 climb; one: s3 climb; more: the top scan
        for (const b of k.b) {
            const seen = new Set(), top = new Set();
            for (const c of ['_w', '_s1', '_s2', '_s3']) spy(b, c);
            during(b, name, () => {
                seen.clear(); top.clear();
                hit = (c, p, v) => { if (c === '_s3') top.add(p); if (v >= HIGH) seen.add(c + p); };
            }, () => add(top.size === 0 ? ':s2' : top.size === 1 ? ':s3' : ':top', seen.size));
        }
    };

    // ----- library lanes: { make(z) -> state of object z, loop(state, n) -> calls answered right, census(state, add) } -----
    const bucketMake = (z) => { // 32 keys on 32 buckets, 15 empty ones between them; naive minimum by linear scan
        const b = z * 100, p = ints(32, (j) => ((j * (z === 0 ? 11 : 13)) & 31) * 16 + 7), left = Array.from(p, (prio, j) => ({ prio, key: b + j }));
        const a = ints(32, () => { let m = 0; for (let j = 1; j < left.length; j++) if (left[j].prio < left[m].prio) m = j; return left.splice(m, 1)[0].key; });
        return { o: new O1.BucketQueue(1024, 1023), b, p, a };
    };
    const SIGN = new Int32Array(1); // what one drain fired, in order
    const fired = (id) => { SIGN[0] = (Math.imul(SIGN[0], 31) + id + 1) | 0; };
    const fires = (b, due) => { // naive wheel: a list of timers, scanned at every tick; the third round is the steady state
        const a = new Int32Array(CHUNK); let live = [];
        for (let t = 0; t < 3 * CHUNK; t++) {
            live.push({ id: b + t % CHUNK, at: due(t) });
            SIGN[0] = 0;
            for (const e of live) if (e.at === t) fired(e.id);
            live = live.filter((e) => e.at > t);
            if (t >= 2 * CHUNK) a[t - 2 * CHUNK] = SIGN[0];
        }
        return a;
    };
    const coarseDue = (d) => (now) => { for (let g = 1; ; g *= 8) { const c = Math.ceil((now + d) / g); if (c - Math.floor(now / g) <= 63) return c * g; } };
    const wheelLane = (make, d, due, census) => {
        const loop = (k, n) => {
            const w = k.o, a = k.a, b = k.b; let ok = 0;
            for (let i = 0; i < n; i++) { SIGN[0] = 0; w.schedule(b + i, d); w.drainDue(fired); w.advance(1); if (SIGN[0] === a[i]) ok++; }
            return ok;
        };
        return { loop, census, make: (z) => { const k = { o: make(), b: z * 1000, a: fires(z * 1000, due) }; loop(k, CHUNK); return k; } }; // one chunk fills the wheel
    };
    const nearest = (due) => { // the same naive wheel: ticks from now to the nearest timer left after the drain
        const a = new Int32Array(CHUNK); let live = [];
        for (let t = 0; t < 3 * CHUNK; t++) {
            live.push(due(t));
            live = live.filter((at) => at > t);
            if (t >= 2 * CHUNK) a[t - 2 * CHUNK] = Math.min(...live) - t;
        }
        return a;
    };
    // The bitmap scan is the point of this lane. A scan sees a low word of 2^31 or more in 214 calls of 1000 and such a high word
    // in 190, so with the scan of advance() alone one raw word read 3 GCs, next to the limit; 1 + PEEKS scans read four times that.
    const peekLane = (make, d, due, census) => {
        const loop = (k, n) => {
            const w = k.o, a = k.a, near = k.near, now = k.now, b = k.b; let ok = 0;
            for (let i = 0; i < n; i++) {
                SIGN[0] = 0; w.schedule(b + i, d); w.drainDue(fired);
                const at = now[0] + near[i]; let right = 0; // the clock is counted here, not read from the wheel
                for (let j = 0; j < PEEKS; j++) if (w.peekNext() === at) right++;
                w.advance(1); now[0]++;
                if (right === PEEKS && SIGN[0] === a[i]) ok++;
            }
            return ok;
        };
        return { loop, census, make: (z) => { const k = { o: make(), b: z * 1000, a: fires(z * 1000, due), near: nearest(due), now: new Int32Array(1) }; loop(k, CHUNK); return k; } };
    };
    const peeked = (k, add) => words(k.o, '_peekNextTick', ['_bits'], k.o, (n) => add('', n)); // per scan: advance() and peekNext() both read the bitmap there

    // One bit cluster under level-1 word s: its two data words and the summary words over them reach 2^31, the answer is a low bit.
    const cluster = (s, z) => [((s * 32 + 2 + z) * 32) + 5 + z, ((s * 32 + 2 + z) * 32) + 31, ((s * 32 + 31) * 32) + 31];
    const pathS2 = (z) => cluster(5 + z, z);
    const pathS3 = (z) => [...cluster((7 + z) * 32 + 3, z), ...cluster((7 + z) * 32 + 31, z)];
    const pathTop = (z) => [...cluster((36 + z) * 32 + 3, z), ...cluster((36 + z) * 32 + 31, z), ...cluster(63 * 32 + 3, z)];
    const bitsetOf = (bits) => { const b = new O1.BitSet(1 << 21); for (const i of bits) b.set(i); return b; };

    const wordsOf = () => Uint32Array.from({ length: 2048 }, rnd);
    const bitAt = (w, i) => Math.floor(w[Math.floor(i / 32)] / 2 ** (i % 32)) % 2;
    const efMake = (query, answer) => () => { // gaps 1..32, every value far below 2^31
        const v = []; let s = 0;
        for (let i = 0; i < 2048; i++) { v.push(s); s += 1 + rnd() % 32; }
        const q = ints(CHUNK, () => query(v));
        return { o: new O1.EliasFano(v), q, a: ints(CHUNK, (i) => answer(v, q[i])) };
    };
    const inSelect1 = (k, add) => words(k.o._rs, 'select1', ['_w'], k.o._rs, (n) => add('', n));

    /** The naive fold of the inputs that end at i (cyclic, step apart), over `size` of them. */
    const windows = (v, op, i, step, size) => { let s = v[i]; for (let j = 1; j < size; j++) s = NAIVE[op](v[(i - j * step + CHUNK) % CHUNK], s); return s; };
    const pushLane = (C, op, table) => ({
        make: () => { const v = tagged(INPUT[op]); return { o: new C(64, op), v, a: table.from({ length: CHUNK }, (_, i) => windows(v, op, i, 1, WINDOW)) }; },
        loop: table === Float64Array
            // 125 pushes stand or fall with the query after them: a fractional query() result is one number a call (LEDGER B3)
            ? (k, n) => { const w = k.o, v = k.v, a = k.a; let ok = 0; for (let i = 0; i < n; i++) { if (w.size === WINDOW) w.evict(); w.push(v[i]); if (i % 125 === 124 && w.query() === a[i]) ok += 125; } return ok; }
            : (k, n) => { const w = k.o, v = k.v, a = k.a; let ok = 0; for (let i = 0; i < n; i++) { if (w.size === WINDOW) w.evict(); w.push(v[i]); if (i % 125 === 124 && (w.query() | 0) === a[i]) ok += 125; } return ok; },
        census: steps,
    });

    const LANE = {
        'box': { make: () => ({}), loop: (k, n) => { let ok = 0; for (let i = 0; i < n; i++) { BOX[0] = i + 0.5; if (BOX[0] > i) ok++; } return ok; } },
        'cur-u32': cursorLane(CurU32), 'cur-i32': cursorLane(CurI32),
        'word-u32': wordLane(WordU32), 'word-i32': wordLane(WordI32),
        'fold-call': foldLane(FoldCall), 'fold-inl': foldLane(FoldInl),

        'BucketQueue.extractMin': {
            make: bucketMake, census: crossed('extractMin'),
            loop: (k, n) => {
                const q = k.o, b = k.b, p = k.p, a = k.a; let ok = 0;
                for (let i = 0; i < n; i++) {
                    const j = i & 63;
                    if (j === 0) q.clear();
                    if (j < 32) { q.insert(b + j, p[j]); if (q.size === j + 1) ok++; } else if (q.extractMin() === a[j - 32]) ok++;
                }
                return ok;
            },
        },
        'BucketQueue.peekMin': { // peekMin crosses the empty buckets, extractMin then starts on the minimum
            make: bucketMake, census: crossed('peekMin'),
            loop: (k, n) => {
                const q = k.o, b = k.b, p = k.p, a = k.a; let ok = 0;
                for (let i = 0; i < n; i++) {
                    const j = i & 63;
                    if (j === 0) q.clear();
                    if (j < 32) { q.insert(b + j, p[j]); if (q.size === j + 1) ok++; } else {
                        const key = a[j - 32];
                        q.decreaseKey(key, p[key - b] - 3);
                        if (q.peekMin() === key && q.extractMin() === key) ok++;
                    }
                }
                return ok;
            },
        },
        'TimerWheel.drainDue': wheelLane(() => new O1.TimerWheel(2048, 512), 5, (t) => t + 5, drains),
        'CoarseTimerWheel.drain': { // delay 0, the clock stands still: no bitmap search in this lane
            make: (z) => ({ o: new O1.CoarseTimerWheel(2048), b: z * 1000, a: fires(z * 1000, (t) => t) }), census: drains,
            loop: (k, n) => {
                const w = k.o, a = k.a, b = k.b; let ok = 0;
                for (let i = 0; i < n; i++) { SIGN[0] = 0; w.schedule(b + i, 0); w.drainDue(fired); if (SIGN[0] === a[i]) ok++; }
                return ok;
            },
        },
        'CoarseTimerWheel.delay-5': wheelLane(() => new O1.CoarseTimerWheel(2048), 5, coarseDue(5), peeked),
        'CoarseTimerWheel.delay-100': peekLane(() => new O1.CoarseTimerWheel(2048), 100, coarseDue(100), peeked), // level 1: lists of eight, one tick in eight

        'BitSet.firstSet': {
            make: (z) => { const s = [pathS2(z), pathS3(z), pathTop(z)]; return { b: s.map(bitsetOf), a: ints(3, (i) => Math.min(...s[i])) }; },
            loop: (k, n) => { const b = k.b, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (b[i % 3].firstSet() === a[i % 3]) ok++; return ok; },
            census: summaryPath('firstSet'),
        },
        'BitSet.nextSet': { // `from` always sits in an empty word whose level-1 word is empty too: never a dense or sparse walk
            make: (z) => {
                const bits = [...pathS2(z), ...pathS3(z), ...pathTop(z)];
                const q = ints(CHUNK, (i) => (i % 3 === 0 ? rnd() % 5000 : i % 3 === 1 ? 8192 + rnd() % 23000 : 300000 + rnd() % 700000));
                return { b: [bitsetOf(bits)], q, a: ints(CHUNK, (i) => Math.min(...bits.filter((v) => v >= q[i]))) };
            },
            loop: (k, n) => { const b = k.b[0], q = k.q, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (b.nextSet(q[i]) === a[i]) ok++; return ok; },
            census: summaryPath('nextSet'),
        },
        'RankSelect.select1': {
            make: () => {
                const w = wordsOf(), pos = [];
                for (let i = 0; i < 65536; i++) if (bitAt(w, i) === 1) pos.push(i);
                const q = ints(CHUNK, () => rnd() % pos.length);
                return { o: new O1.RankSelect(w, 65536), q, a: ints(CHUNK, (i) => pos[q[i]]) };
            },
            loop: (k, n) => { const s = k.o, q = k.q, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (s.select1(q[i]) === a[i]) ok++; return ok; },
            census: (k, add) => words(k.o, 'select1', ['_w'], k.o, (n) => add('', n)),
        },
        'RankSelect.rank1': {
            make: () => {
                const w = wordsOf(), upTo = [0];
                for (let i = 0; i < 65536; i++) upTo.push(upTo[i] + bitAt(w, i));
                const q = ints(CHUNK, () => rnd() % 65537);
                return { o: new O1.RankSelect(w, 65536), q, a: ints(CHUNK, (i) => upTo[q[i]]) };
            },
            loop: (k, n) => { const s = k.o, q = k.q, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (s.rank1(q[i]) === a[i]) ok++; return ok; },
            census: (k, add) => words(k.o, 'rank1', ['_w'], k.o, (n) => add('', n)),
        },
        'EliasFano.access': {
            make: efMake(() => rnd() % 2048, (v, i) => v[i]), census: inSelect1,
            loop: (k, n) => { const e = k.o, q = k.q, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (e.access(q[i]) === a[i]) ok++; return ok; },
        },
        'EliasFano.nextGEQ': {
            make: efMake((v) => rnd() % v[2047], (v, y) => v.find((e) => e >= y)), census: inSelect1,
            loop: (k, n) => { const e = k.o, q = k.q, a = k.a; let ok = 0; for (let i = 0; i < n; i++) if (e.nextGEQ(q[i]) === a[i]) ok++; return ok; },
        },
        'WindowFoldUint32.query-XOR': { // one push per eight queries; a full window XORs 50 masks: every result is below 2^31
            make: () => {
                const v = tagged(INPUT.XOR), o = new O1.WindowFoldUint32(64, 'XOR');
                for (let i = CHUNK - 8 * QWINDOW; i < CHUNK; i += 8) o.push(v[i]); // the window the first chunk finds
                return { o, v, a: ints(CHUNK, (i) => windows(v, 'XOR', i - (i & 7), 8, QWINDOW)) };
            },
            loop: (k, n) => {
                const w = k.o, v = k.v, a = k.a; let ok = 0;
                for (let i = 0; i < n; i++) { if ((i & 7) === 0) { if (w.size === QWINDOW) w.evict(); w.push(v[i]); } if ((w.query() | 0) === a[i]) ok++; }
                return ok;
            },
            census: (k, add) => shadow(k.o, 'query', (call) => {
                const o = k.o, r = call();
                if (!(r < HIGH)) throw new Error('[WarmupMaglev] query-XOR result ' + r + ', want < 2^31');
                add(o._job === 1 ? ':reverse' : o._job === 2 && o._F === o._p ? ':merge' : ':idle', 1);
                return r;
            }),
        },
    };
    for (const op of FOLD_OPS) LANE['WindowFold.push-' + op] = pushLane(O1.WindowFold, op, Float64Array);
    for (const op of U32_OPS) LANE['WindowFoldUint32.push-' + op] = pushLane(O1.WindowFoldUint32, op, Int32Array);

    // ----- measure -----
    const gcAt = [], gcMinor = []; // filled by the observer task, outside every window
    const take = (list) => {
        for (const e of list) {
            const k = e.detail ? e.detail.kind : undefined;
            if (!Number.isInteger(k)) throw new Error('[WarmupMaglev] GC entry without a kind');
            gcAt.push(e.startTime); gcMinor.push(k === 1 || k === 2); // 1 scavenge, 2 minor mark-sweep; the rest is major
        }
    };
    const obs = new PerformanceObserver((l) => take(l.getEntries()));
    obs.observe({ entryTypes: ['gc'] });
    const settle = () => new Promise((r) => setTimeout(() => setImmediate(r), 50));
    const AT = new Float64Array(3); // window bounds
    const count = (w, minor) => {
        let n = 0;
        for (let j = 0; j < gcAt.length; j++) if (gcMinor[j] === minor && gcAt[j] >= AT[w] && gcAt[j] < AT[w + 1]) n++;
        return n;
    };

    // The objects of every lane stay alive until the last window is over. Maglev code holds the maps of the objects it has seen
    // weakly: once the objects of a lane are dead, a major GC may drop their maps and with them the code of every loop that met
    // them, also a loop body that a later lane shares. That lane then reads "low" at the tier check, on any build.
    const alive = [];
    const t0 = performance.now();
    process.stdout.write('MAGLEVBUILD ' + SHA8 + '\nMAGLEVARM ' + order + '/' + (process.execArgv.includes(NOINL) ? 'noinl' : 'inl') + '\n');
    for (const name of order === 'rev' ? [...LANES].reverse() : LANES) {
        const f = LANE[name].loop, k = [LANE[name].make(0), LANE[name].make(1)];
        alive.push(k);
        let ok = 0;
        for (let c = 0; c < WARM_CHUNKS; c++) ok += f(k[c & 1], CHUNK);
        await settle();
        const before = tierOf(f);
        AT[0] = performance.now();
        for (let c = 0; c < WIN_CHUNKS; c++) ok += f(k[c & 1], CHUNK);
        AT[1] = performance.now();
        for (let c = 0; c < WIN_CHUNKS; c++) ok += f(k[c & 1], CHUNK);
        AT[2] = performance.now();
        const after = tierOf(f);
        await settle();
        take(obs.takeRecords());
        process.stdout.write(['MAGLEV', name, before, after, count(0, true), count(0, false), count(1, true), count(1, false), ok].join(' ') + '\n');
    }
    obs.disconnect();
    if (alive.length !== LANES.length || !alive.every((k) => k.length === 2)) throw new Error('[WarmupMaglev] a lane object is gone');

    // The census comes after the LAST window: a Proxy in a column changes the type feedback of the measured code. The generator
    // restarts at one pinned word, so the hits do not depend on the lane order.
    for (const name of LIBRARY) {
        x = 0x1b873593;
        const k = LANE[name].make(0), n = new Map();
        for (const key of Object.keys(HITS)) if (key === name || key.startsWith(name + ':')) n.set(key, 0);
        LANE[name].census(k, (path, c) => {
            if (!n.has(name + path)) throw new Error('[WarmupMaglev] no pin for ' + name + path);
            n.set(name + path, n.get(name + path) + c);
        });
        const ok = LANE[name].loop(k, CHUNK);
        if (ok !== CHUNK) throw new Error('[WarmupMaglev] census of ' + name + ': ' + ok + ' of ' + CHUNK + ' calls answered');
        for (const [key, c] of n) process.stdout.write('MAGLEVHIT ' + key + ' ' + c + '\n');
    }
    process.stdout.write('MAGLEVDONE ' + Math.round(performance.now() - t0) + '\n');
}

// ---------- parent ----------
/** Child stdout -> { lanes: Map(name -> { tier: [t1, t2], minor: [w1, w2], major: [w1, w2] }), ms, problems }. Anything unverified is a problem. */
function parse(out, sha8, arm) {
    const lanes = new Map(), hits = new Set(), problems = [];
    const want = arm.order === 'rev' ? [...LANES].reverse() : LANES;
    let builds = 0, arms = 0, done = 0, ms = -1;
    for (const line of out.split('\n')) {
        if (line === '') continue;
        const m = line.split(' ');
        if (done === 0 && /^MAGLEVDONE \d+$/.test(line)) { done++; ms = Number(m[1]); continue; }
        if (done === 0 && m[0] === 'MAGLEVBUILD') { builds++; if (line !== 'MAGLEVBUILD ' + sha8) problems.push('build ' + line.slice(12) + ', want ' + sha8); continue; }
        if (done === 0 && m[0] === 'MAGLEVARM') { arms++; if (line !== 'MAGLEVARM ' + arm.id) problems.push('arm ' + line.slice(10) + ', want ' + arm.id); continue; }
        if (done === 0 && m[0] === 'MAGLEVHIT' && m.length === 3 && Object.hasOwn(HITS, m[1])) {
            if (hits.has(m[1])) problems.push('hit ' + m[1] + ' printed twice');
            if (m[2] !== String(HITS[m[1]])) problems.push('hit ' + m[1] + ': ' + m[2] + ', want ' + HITS[m[1]]);
            hits.add(m[1]);
            continue;
        }
        if (done > 0 || m[0] !== 'MAGLEV' || m.length !== 9 || !LANES.includes(m[1])) { problems.push('unknown line ' + JSON.stringify(line)); continue; }
        if (lanes.has(m[1])) problems.push('lane ' + m[1] + ' printed twice');
        else if (want[lanes.size] !== m[1]) problems.push('lane ' + m[1] + ' out of order, want ' + want[lanes.size]);
        if (!m.slice(4).every((c) => /^\d+$/.test(c))) { problems.push('lane ' + m[1] + ': a count is not an integer: ' + line); continue; }
        const c = m.slice(4).map(Number);
        if (c[4] !== CALLS) problems.push('lane ' + m[1] + ': ' + c[4] + ' calls answered, want ' + CALLS);
        lanes.set(m[1], { tier: [m[2], m[3]], minor: [c[0], c[2]], major: [c[1], c[3]] });
    }
    if (builds !== 1) problems.push(builds + ' MAGLEVBUILD lines, want 1');
    if (arms !== 1) problems.push(arms + ' MAGLEVARM lines, want 1');
    if (done !== 1) problems.push(done + ' MAGLEVDONE lines, want 1');
    for (const l of LANES) if (!lanes.has(l)) problems.push('lane ' + l + ' missing');
    for (const h of Object.keys(HITS)) if (!hits.has(h)) problems.push('hit ' + h + ' missing');
    return { lanes, ms, problems };
}

async function parent() {
    const { default: test } = await import('node:test');
    const env = { ...process.env };
    delete env.NODE_OPTIONS;      // no foreign V8 flags in the measured process
    delete env.NODE_TEST_CONTEXT; // the child is a plain script, not a test file
    delete env.NODE_V8_COVERAGE;
    const run = (arm) => new Promise((done) => {
        let out = '', err = '', error = null;
        const c = spawn(process.execPath, [...FLAGS, ...arm.flags, fileURLToPath(import.meta.url), CHILD_ARG, arm.order],
            { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
        const end = (status, signal) => {
            const r = parse(out, SHA8, arm);
            if (error) r.problems.unshift('spawn error: ' + error.message);
            else if (signal) r.problems.unshift('killed by ' + signal + ' (limit ' + TIMEOUT_MS + ' ms): ' + err.trim().slice(-600));
            else if (status !== 0) r.problems.unshift('exit ' + status + ' (a node without these V8 flags has no Maglev code here): ' + err.trim().slice(-600));
            done({ ...arm, ...r });
        };
        c.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
        c.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
        c.on('error', (e) => { error = e; end(null, null); });
        c.on('close', end);
    });
    const arms = await Promise.all(ARMS.map(run)); // side by side
    const show = (arm, name) => { const l = arm.lanes.get(name); return arm.id + ' ' + name + ' ' + (l ? l.minor.join('/') + ' minor ' + l.major.join('/') + ' major, tier ' + l.tier.join('/') : 'no reading'); };
    const T = (name, fn) => test('[' + SHA8 + ' maglev] ' + name, fn);
    /** Every arm is verified, ran Maglev code in this lane, and `fits(lane)`. Lists each arm that does not. */
    const every = (name, want, fits) => {
        const bad = [];
        for (const arm of arms) {
            const l = arm.lanes.get(name);
            if (l && (l.tier[0] !== 'maglev' || l.tier[1] !== 'maglev')) bad.push('no Maglev code here: ' + show(arm, name));
            else if (arm.problems.length > 0) bad.push('the ' + arm.id + ' child is not verified: ' + arm.problems[0]);
            else if (!fits(l)) bad.push(show(arm, name) + ' (want ' + want + ')');
        }
        assert.deepEqual(bad, []);
    };
    const low = (name) => every(name, '<= ' + LIMIT + ' minor and 0 major per window', (l) => Math.max(...l.minor) <= LIMIT && Math.max(...l.major) === 0);
    const high = (name, min) => every(name, '>= ' + min + ' minor per window', (l) => Math.min(...l.minor) >= min);

    for (const arm of arms) {
        T('the ' + arm.id + ' child ran clean: every lane once and in order, every call answered, every hit pin met', () => {
            console.log('# maglev ' + SHA8 + ' node ' + process.version + ' ' + arm.id + ' ' + arm.ms + ' ms, minor GCs in window 1/2 of ' + WIN + ' calls (tier and major when not maglev, 0): ' +
                LANES.map((n) => { const l = arm.lanes.get(n); return n + ' ' + (l ? l.minor.join('/') + (l.tier.join() === 'maglev,maglev' ? '' : ' ' + l.tier.join('/')) + (Math.max(...l.major) === 0 ? '' : ' major ' + l.major.join('/')) : '-'); }).join(' | '));
            assert.deepEqual(arm.problems, []);
        });
    }

    T('control: one heap number per call is seen', () => high('box', BOX_MIN));
    for (const [old, twin] of PAIRS) {
        T('control: ' + old + ' allocates', () => high(old, OLD_MIN));
        T('control: ' + twin + ' does not', () => low(twin));
    }
    for (const name of LIBRARY) T(name + ' allocates nothing in Maglev code', () => low(name));

    T('the parser fails closed (must-fail controls)', () => {
        const arm = ARMS[0], F = 2, H = F + LANES.length; // first lane line, first hit line
        const good = ['MAGLEVBUILD ' + SHA8, 'MAGLEVARM ' + arm.id, ...LANES.map((l) => 'MAGLEV ' + l + ' maglev maglev 0 0 0 0 ' + CALLS),
            ...Object.entries(HITS).map(([h, n]) => 'MAGLEVHIT ' + h + ' ' + n), 'MAGLEVDONE 1', ''];
        const problemsOf = (lines, a = arm) => parse(lines.join('\n'), SHA8, a).problems.length;
        const swap = (i, line) => good.map((l, j) => (j === i ? line : l));
        const drop = (i) => good.filter((l, j) => j !== i);
        const [h0, n0] = Object.entries(HITS)[0];
        assert.equal(problemsOf(good), 0);
        const bad = {
            'empty output': [],
            'missing lane': drop(F + 3),
            'duplicate lane': [...good.slice(0, F + 1), ...good.slice(F)],
            'unknown lane': swap(F + 3, 'MAGLEV Other.walk maglev maglev 0 0 0 0 ' + CALLS),
            'two lanes swapped': good.map((l, j) => (j === F ? good[F + 1] : j === F + 1 ? good[F] : l)),
            'non-integer count': swap(F, 'MAGLEV ' + LANES[0] + ' maglev maglev 0 0 NaN 0 ' + CALLS),
            'missing count': swap(F, 'MAGLEV ' + LANES[0] + ' maglev maglev 0 0 0 ' + CALLS),
            'missing tier': swap(F, 'MAGLEV ' + LANES[0] + ' maglev 0 0 0 0 ' + CALLS),
            'wrong call count': swap(F, 'MAGLEV ' + LANES[0] + ' maglev maglev 0 0 0 0 ' + (CALLS - 1)),
            'missing hit': drop(H),
            'duplicate hit': [...good.slice(0, H + 1), ...good.slice(H)],
            'unknown hit': swap(H, 'MAGLEVHIT Other.walk 1'),
            'wrong hit': swap(H, 'MAGLEVHIT ' + h0 + ' ' + (n0 - 1)),
            'non-integer hit': swap(H, 'MAGLEVHIT ' + h0 + ' NaN'),
            'stray line': ['warning', ...good],
            'missing DONE': good.filter((l) => !l.startsWith('MAGLEVDONE')),
            'duplicate DONE': [...good, 'MAGLEVDONE 1'],
            'lane after DONE': [...drop(F), good[F]],
            'hit after DONE': [...drop(H), good[H]],
            'wrong build': swap(0, 'MAGLEVBUILD 00000000'),
            'missing build': drop(0),
            'wrong arm': swap(1, 'MAGLEVARM ' + ARMS[2].id),
            'missing arm': drop(1),
        };
        for (const [what, lines] of Object.entries(bad)) assert.ok(problemsOf(lines) > 0, what + ' was accepted');
        assert.ok(problemsOf(good, ARMS[1]) > 0, 'forward lanes were accepted as the reverse arm');
    });
}
