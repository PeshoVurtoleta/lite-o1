/**
 * @zakkster/lite-o1 -- CuckooMap allocates nothing for large and negative keys in optimised (TurboFan) code on Node
 * (node:test; SPEC-cuckoo-pcbox C-6, LEDGER B1).
 *
 * What it covers: two loops on keys outside +/-2^32, half of them negative. `neg` is delete + set + set + get + has.
 * `evict` is delete + set of fractional values with 1650 live keys in a capacity-1700 map, so entries move (`_evict`).
 * It guards against a moved key or value, and a negated key, turning into a heap number.
 * NOT covered: cause 1 of LEDGER B1 (the int32 hash RETURN on a pointer-compressed V8) is NOT visible on Node,
 * where a Smi is 32 bits. That one is test/d8/'s job.
 *
 * Keys and values are read from arrays that hold objects ([{}] first). A Float64Array or a PACKED_DOUBLE array would
 * make the harness itself box on every read (LEDGER D2).
 *
 * The parent (under node --test) spawns this same file ONCE with --cuckoo-child and reads one line per lane. Each lane has
 * its own loop function: a warm-up, then TWO back-to-back windows of WIN operations. The child counts the GCs that start
 * inside each window, minor and major apart. A library lane is gated on the larger window, a control on the smaller one.
 * A 1 MB semi-space and no concurrent compile (tier-up follows call counts, not time). Counts only, no timing.
 *
 * Controls in the same child, so a blind run cannot pass:
 *   box      one heap number per operation                                  >= 8 minor
 *   old-neg  `neg` with the hash of 1.13.3 patched onto the prototype, LAST  >= 8 minor
 *
 * Fail closed: spawn error, signal, timeout, non-zero exit, a missing / duplicate / unknown lane, a count that is not an
 * integer, a wrong answer count, a wrong `_evict` count, a whole-number value in the evict lane, a wrong build or a
 * missing DONE line fails every test here that reads the child.
 * Build under test: env LITE_O1_CUCKOO_BUILD=<path to an O1.js>, else ../O1.js.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FLAGS = ['--min-semi-space-size=1', '--max-semi-space-size=1', '--no-concurrent-recompilation'];
const CHILD_ARG = '--cuckoo-child';
const TIMEOUT_MS = 300000;
const CHUNK = 1000;        // operations per loop-function call
const WARM_CHUNKS = 3000;  // warm-up chunks
const WIN_CHUNKS = 1000;   // chunks per window
const WIN = CHUNK * WIN_CHUNKS;
const OPS = CHUNK * (WARM_CHUNKS + 2 * WIN_CHUNKS); // operations per lane
const LIMIT = 2;           // minor GCs per window, library lanes
const HIGH_MIN = 8;        // minor GCs per window, controls
const LIVE = 1650;         // live keys of the evict lane
const LANES = ['neg', 'evict', 'box', 'old-neg'];
// What each lane must report as answered: neg answers two questions per operation (get and has), evict reads back every
// live key once after its windows, box reads its slot once per operation.
const ANSWERS = { 'neg': 2 * OPS, 'evict': LIVE, 'box': OPS, 'old-neg': 2 * OPS };

const ENV = process.env.LITE_O1_CUCKOO_BUILD;
const SRC = ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), ENV);
if (!existsSync(SRC)) throw new Error('[CuckooMapAlloc] build not found: ' + SRC); // fail closed
const SHA8 = createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 8);

if (process.argv.includes(CHILD_ARG)) await child();
else await parent();

// ---------- child: one line per lane, `CUCKOO <lane> <minor1> <major1> <minor2> <major2> <answers>` ----------
async function child() {
    for (const f of FLAGS) if (!process.execArgv.includes(f)) throw new Error('[CuckooMapAlloc] child needs node flag ' + f);
    const { PerformanceObserver, performance } = await import('node:perf_hooks');
    const { CuckooMap } = await import(pathToFileURL(SRC).href);
    const bad = (why) => { throw new Error('[CuckooMapAlloc] wrong answer: ' + why); };

    const SEED = 0x40000001;
    const SINK = new Int32Array(3); // 0 neg, 1 box, 2 old-neg
    const BOX = [{}];
    const NK = [{}];
    for (let i = 0; i < 2048; i++) NK[i] = (i & 1 ? 1 : -1) * (i + 1) * 4294967311; // all outside +/-2^32, half negative
    const PK = [{}], FV = [{}];
    for (let i = 0; i < 8192; i++) {
        const z = (Math.imul(i + 1, 0x9e3779b1) >>> 0) * 1048576 + 5;
        PK[i] = i & 1 ? z : -z;
        FV[i] = i / 8 + 0.0625;
    }
    let head = 0;
    // The loop bodies of windows `neg` and `evict` of .handoff/archive/1.14.0/pcbox/gate/nat-pc5.mjs.
    function neg(m, n) { for (let i = 0; i < n; i++) { const k = NK[i & 2047]; m.delete(k); m.set(k, i); m.set(k, i & 7); SINK[0] = (SINK[0] + (m.get(k) === (i & 7) ? 1 : 0) + (m.has(k) ? 1 : 0)) | 0; } }
    function evict(m, n) { for (let i = 0; i < n; i++) { m.delete(PK[head]); m.set(PK[(head + LIVE) & 8191], FV[head]); head = (head + 1) & 8191; } }
    function box(m, n) { for (let i = 0; i < n; i++) { BOX[0] = i + 0.5; SINK[1] = (SINK[1] + (BOX[0] > 0 ? 1 : 0)) | 0; } }
    function oldNeg(m, n) { for (let i = 0; i < n; i++) { const k = NK[i & 2047]; m.delete(k); m.set(k, i); m.set(k, i & 7); SINK[2] = (SINK[2] + (m.get(k) === (i & 7) ? 1 : 0) + (m.has(k) ? 1 : 0)) | 0; } }

    const negMap = () => { const g = new CuckooMap(4096, SEED); for (let i = 0; i < 2048; i++) g.set(NK[i], i); return g; };
    const seeds = (m) => m._seed + '/' + m._seed2;
    const checkNeg = (g, was) => {
        if (g.size !== 2048) bad('neg size ' + g.size);
        if (g.seed !== SEED || seeds(g) !== was) bad('neg seed moved');
        for (let i = 0; i < 2048; i++) if (!g.has(NK[i])) bad('neg lost key ' + i);
    };
    // The 1.13.3 hash: one function that returns the int32 hash, two finalizer calls.
    const patchOldHash = () => {
        const mix = (h) => { h = h | 0; h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return h | 0; };
        const hash = (key, seed) => {
            let neg1 = 0, a = key;
            if (a < 0) { a = -a; neg1 = 1; }
            const lo = a >>> 0, hi = (a - lo) / 4294967296;
            let h = mix((seed ^ lo) | 0);
            h = (h ^ Math.imul(hi | 0, 0x9e3779b1)) ^ neg1;
            return mix(h | 0);
        };
        CuckooMap.prototype._h1 = function (k) { return hash(k, this._seed) & this._mask; };
        CuckooMap.prototype._h2 = function (k) { return hash(k, this._seed2) & this._mask; };
    };

    const gcAt = [], gcMinor = []; // filled by the observer, outside every window
    const take = (list) => {
        for (const e of list) {
            const k = e.detail ? e.detail.kind : undefined;
            if (!Number.isInteger(k)) throw new Error('[CuckooMapAlloc] GC entry without a kind');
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
    const measure = async (f, m) => {
        for (let c = 0; c < WARM_CHUNKS; c++) f(m, CHUNK);
        await settle();
        AT[0] = performance.now();
        for (let c = 0; c < WIN_CHUNKS; c++) f(m, CHUNK);
        AT[1] = performance.now();
        for (let c = 0; c < WIN_CHUNKS; c++) f(m, CHUNK);
        AT[2] = performance.now();
        await settle();
        take(obs.takeRecords());
        return count(0, true) + ' ' + count(0, false) + ' ' + count(1, true) + ' ' + count(1, false);
    };
    const line = (name, counts, answers) => process.stdout.write('CUCKOO ' + name + ' ' + counts + ' ' + answers + '\n');

    process.stdout.write('CUCKOOBUILD ' + SHA8 + '\n');

    const g = negMap(), gWas = seeds(g);
    const negCounts = await measure(neg, g);
    checkNeg(g, gWas);
    line('neg', negCounts, SINK[0]);

    const e = new CuckooMap(1700, SEED);
    for (let i = 0; i < LIVE; i++) e.set(PK[i], FV[i]);
    const eWas = seeds(e);
    const evictCounts = await measure(evict, e);
    if (e.size !== LIVE) bad('evict size ' + e.size);
    if (e.seed !== SEED || seeds(e) !== eWas) bad('evict seed moved');
    // every live key was re-inserted at least once, with the value FV[(x - LIVE) & 8191]
    let back = 0;
    for (let j = 0; j < LIVE; j++) { const x = (head + j) & 8191; if (e.get(PK[x]) === FV[(x - LIVE) & 8191]) back++; }
    // the lane must really move entries: _evict calls in 8192 more steps, exact, the same for every correct build
    let evicts = 0;
    const realEvict = e._evict;
    e._evict = function (k, v, b1, b2) { evicts++; return realEvict.call(this, k, v, b1, b2); };
    evict(e, 8192);
    if (evicts !== 2003) bad('evict: ' + evicts + ' _evict calls in 8192 steps, want 2003');
    if (!FV.every((v) => !Number.isInteger(v))) bad('evict: a value is a whole number');
    line('evict', evictCounts, back);

    const boxCounts = await measure(box, null);
    line('box', boxCounts, SINK[1]);

    patchOldHash();
    const o = negMap(), oWas = seeds(o);
    const oldCounts = await measure(oldNeg, o);
    checkNeg(o, oWas);
    line('old-neg', oldCounts, SINK[2]);

    obs.disconnect();
    process.stdout.write('CUCKOODONE\n');
}

// ---------- parent ----------
/** Child stdout -> { lanes: Map(name -> { minor: [w1, w2], major: [w1, w2] }), problems }. Anything unverified is a problem. */
function parse(out, sha8) {
    const lanes = new Map(), problems = [];
    let builds = 0, done = 0;
    for (const line of out.split('\n')) {
        if (line === '') continue;
        if (line === 'CUCKOODONE') { done++; continue; }
        if (line.startsWith('CUCKOOBUILD ')) { builds++; if (line !== 'CUCKOOBUILD ' + sha8) problems.push('build ' + line.slice(12) + ', want ' + sha8); continue; }
        const m = line.split(' ');
        if (done > 0 || m[0] !== 'CUCKOO' || m.length !== 7 || !LANES.includes(m[1])) { problems.push('unknown line ' + JSON.stringify(line)); continue; }
        if (lanes.has(m[1])) problems.push('lane ' + m[1] + ' printed twice');
        if (!m.slice(2).every((x) => /^\d+$/.test(x))) { problems.push('lane ' + m[1] + ': a count is not an integer: ' + line); continue; }
        const c = m.slice(2).map(Number);
        if (c[4] !== ANSWERS[m[1]]) problems.push('lane ' + m[1] + ': ' + c[4] + ' right answers, want ' + ANSWERS[m[1]]);
        lanes.set(m[1], { minor: [c[0], c[2]], major: [c[1], c[3]] });
    }
    if (builds !== 1) problems.push(builds + ' CUCKOOBUILD lines, want 1');
    if (done !== 1) problems.push(done + ' CUCKOODONE lines, want 1');
    for (const l of LANES) if (!lanes.has(l)) problems.push('lane ' + l + ' missing');
    return { lanes, problems };
}

async function parent() {
    const { default: test } = await import('node:test');
    const env = { ...process.env };
    delete env.NODE_OPTIONS;      // no foreign V8 flags in the measured process
    delete env.NODE_TEST_CONTEXT; // the child is a plain script, not a test file
    delete env.NODE_V8_COVERAGE;
    const r = spawnSync(process.execPath, [...FLAGS, fileURLToPath(import.meta.url), CHILD_ARG], { encoding: 'utf8', env, timeout: TIMEOUT_MS });
    const { lanes, problems } = parse(r.stdout || '', SHA8);
    if (r.error) problems.unshift('spawn error: ' + r.error.message);
    if (r.signal) problems.unshift('killed by ' + r.signal);
    else if (r.status !== 0) problems.unshift('exit ' + r.status + ': ' + String(r.stderr).trim().slice(-600));
    const lane = (name) => { assert.deepEqual(problems, [], 'the child is not verified'); return lanes.get(name); };
    const show = (name) => { const l = lanes.get(name); return name + ' ' + (l ? l.minor.join('/') + ' minor ' + l.major.join('/') + ' major' : 'no reading'); };
    const T = (name, fn) => test('[' + SHA8 + ' cuckoo-alloc] ' + name, fn);

    T('the child ran clean: every lane once, integer counts, every answer right', () => {
        console.log('# cuckoo-alloc ' + SHA8 + ' node ' + process.version + ', GCs in window 1/2 of ' + WIN + ' ops: ' + LANES.map(show).join(' | '));
        assert.deepEqual(problems, []);
    });

    T('controls: box and the 1.13.3 hash allocate', () => {
        const box = lane('box'), old = lane('old-neg');
        assert.ok(Math.min(...box.minor) >= HIGH_MIN, 'the GC counter is blind: ' + show('box') + ' (want >= ' + HIGH_MIN + ')');
        assert.ok(Math.min(...old.minor) >= HIGH_MIN, 'the old hash is not visible here: ' + show('old-neg') + ' (want >= ' + HIGH_MIN + ')');
    });

    for (const name of ['neg', 'evict']) {
        T(name + ' allocates nothing', () => {
            const l = lane(name);
            assert.ok(Math.max(...l.minor) <= LIMIT, show(name) + ' (want <= ' + LIMIT + ' minor per window)');
            assert.deepEqual(l.major, [0, 0], show(name) + ' (want 0 major)');
        });
    }

    T('the parser fails closed (must-fail controls)', () => {
        const row = (l, c) => 'CUCKOO ' + l + ' ' + (c || '0 0 0 0') + ' ' + ANSWERS[l];
        const good = ['CUCKOOBUILD ' + SHA8, ...LANES.map((l) => row(l)), 'CUCKOODONE', ''];
        const problemsOf = (lines) => parse(lines.join('\n'), SHA8).problems.length;
        const swap = (i, line) => good.map((x, j) => (j === i ? line : x));
        assert.equal(problemsOf(good), 0);
        const bad = {
            'empty output': [],
            'missing lane': good.filter((x, j) => j !== 2),
            'duplicate lane': [...good.slice(0, 2), ...good.slice(1)],
            'unknown lane': swap(2, 'CUCKOO other 0 0 0 0 ' + ANSWERS.evict),
            'non-integer count': swap(2, row('evict', '0 0 NaN 0')),
            'missing count': swap(2, row('evict', '0 0 0')),
            'wrong answer count': swap(2, 'CUCKOO evict 0 0 0 0 ' + (ANSWERS.evict - 1)),
            'stray line': ['warning', ...good],
            'missing DONE': good.filter((x) => x !== 'CUCKOODONE'),
            'lane after DONE': [...good.slice(0, 4), 'CUCKOODONE', good[4]],
            'wrong build': swap(0, 'CUCKOOBUILD 00000000'),
            'missing build': good.slice(1),
        };
        for (const [what, lines] of Object.entries(bad)) assert.ok(problemsOf(lines) > 0, what + ' was accepted');
    });
}
