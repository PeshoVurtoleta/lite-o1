/**
 * @zakkster/lite-o1 -- MinStack.push of a value that already is a number object allocates nothing on Node
 * (node:test; MINSTACK-PUSH SPEC task 6, assertions A1-A3, default tier flags).
 *
 * Lanes, one child process each:
 *   box       one heap number per operation (control)                                >= 8 minor
 *   push-min  push of number objects into two 'min' stacks in turn, clear() at 64   <= 2 minor, 0 major
 *   push-max  the same with two 'max' stacks                                        <= 2 minor, 0 major
 *   slot      8 pushBack of SLOT NUMBERS, drain with popFront, value from a column  <= 2 minor, 0 major
 *   plain     the same loop with the VALUES in the deque (control)                  >= 8 minor
 *
 * Values are read from an ordinary array that holds objects ([{}] first): 768 fractional and 256 whole beyond +/-5e9,
 * half of them negative. The push lanes read the running extreme from the harness-held `_ext` column: peek() and
 * extreme() return a double and may allocate themselves (LEDGER B3).
 *
 * The parent (under node --test) spawns this same file once per lane with --heapnum-child <lane>. The child warms up,
 * then runs TWO back-to-back windows of WIN_CHUNKS chunks and counts the GCs that start inside each, minor and major
 * apart. A library lane is gated on the larger window, a control on the smaller one. A 1 MB semi-space and no
 * concurrent compile; no tier flags. Counts only, no timing. Every chunk restarts its sum and compares it, and its hit
 * counts, with a naive table.
 * Resolution: about 0.13 heap numbers per operation; one made only on the replaced (5-8%) or empty-stack (2%) pushes
 * stays under the limit.
 *
 * Fail closed: spawn error, signal, timeout, non-zero exit, a wrong / duplicate / unknown line, a count that is not an
 * integer, a wrong chunk count, a wrong build or a missing DONE line fails every test that reads the children.
 * Build under test: env LITE_O1_HEAPNUM_BUILD=<path to an O1.js>, else ../O1.js.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FLAGS = ['--min-semi-space-size=1', '--max-semi-space-size=1', '--no-concurrent-recompilation'];
const CHILD_ARG = '--heapnum-child';
const TIMEOUT_MS = 300000;
const CHUNK = 1024;        // operations per loop-function call
const WARM_CHUNKS = 3000;  // warm-up chunks
const WIN_CHUNKS = 1000;   // chunks per window
const CHUNKS = WARM_CHUNKS + 2 * WIN_CHUNKS;
const LIMIT = 2;           // minor GCs per window, library lanes
const HIGH_MIN = 8;        // minor GCs per window, controls
const CAP = 64;            // MinStack and RingDeque capacity
const BASE_HITS = 16;      // pushes on an empty stack per chunk (A3)
const DEEP_HITS = 1008;    // pushes on a non-empty stack per chunk (A3)
// Pushes per chunk whose running extreme stays the previous one. Computed outside this file (a Python copy of the value
// table and a scan of every prefix); the child checks it again with the naive oracle below.
const KEPT = { 'push-min': 926, 'push-max': 952 };
const ENDS = 128;          // popFront() calls per chunk that return undefined (A3)
const LANES = ['box', 'push-min', 'push-max', 'slot', 'plain'];
const PLAIN_BLIND = 'V8 has changed: plain popFront() of fractional values no longer allocates here; the README text can be reviewed';

const ENV = process.env.LITE_O1_HEAPNUM_BUILD;
const SRC = ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), ENV);
if (!existsSync(SRC)) throw new Error('[HeapNumberAlloc] build not found: ' + SRC); // fail closed
const SHA8 = createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 8);

const AT_ARG = process.argv.indexOf(CHILD_ARG);
if (AT_ARG >= 0) await child(process.argv[AT_ARG + 1]);
else await parent();

// ---------- child: `HEAPNUM <lane> <minor1> <major1> <minor2> <major2> <right chunks>` ----------
async function child(name) {
    if (!LANES.includes(name)) throw new Error('[HeapNumberAlloc] unknown lane ' + name);
    for (const f of FLAGS) if (!process.execArgv.includes(f)) throw new Error('[HeapNumberAlloc] child needs node flag ' + f);
    const { PerformanceObserver, performance } = await import('node:perf_hooks');
    const { MinStack, RingDeque } = await import(pathToFileURL(SRC).href);

    const V = [{}];                     // tagged elements: the values already are number objects
    const VF = new Float64Array(CHUNK); // the same values, the slot lane's own column
    let x = 0x2545f491;
    const rnd = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x >>> 0; };
    for (let i = 0; i < CHUNK; i++) {
        const q = rnd(), sign = i & 8 ? -1 : 1, whole = ((i >>> 1) & 3) === 3;
        V[i] = sign * (whole ? 5e9 + (q % 1000000) : (q % 1000000) / 8 + 0.0625);
        VF[i] = V[i];
    }

    const F = new Float64Array(1);    // the sum of one chunk
    const WANT = new Float64Array(1); // the naive sum
    const C = new Int32Array(3);      // hits of one chunk
    const GOOD = new Int32Array(1);   // right chunks

    let loop;
    if (name === 'box') {
        const BOX = [{}];
        WANT[0] = CHUNK;
        loop = function box() {
            F[0] = 0;
            for (let i = 0; i < CHUNK; i++) { BOX[0] = i + 0.5; if (BOX[0] > 0) F[0] += 1; }
            if (F[0] === WANT[0]) GOOD[0]++;
        };
    } else if (name === 'push-min' || name === 'push-max') {
        const kind = name === 'push-min' ? 'min' : 'max';
        const pick = kind === 'min' ? Math.min : Math.max;
        // naive oracle: stack k takes V[k], V[k + 2], ... and is emptied every CAP pushes
        let sum = 0, kept = 0;
        for (let k = 0; k < 2; k++) {
            let live = [];
            for (let i = k; i < CHUNK; i += 2) {
                if (live.length === CAP) live = [];
                const before = live.length === 0 ? undefined : pick(...live);
                live.push(V[i]);
                const after = pick(...live);
                sum += after;
                if (before !== undefined && after === before) kept++;
            }
        }
        const want = KEPT[name];
        if (kept !== want) throw new Error('[HeapNumberAlloc] oracle: ' + kept + ' kept pushes, want ' + want);
        WANT[0] = sum;
        const A = new MinStack(CAP, kind), B = new MinStack(CAP, kind);
        const T = [A, B], X = [A._ext, B._ext];
        loop = function push() {
            F[0] = 0; C[0] = 0; C[1] = 0; C[2] = 0;
            for (let i = 0; i < CHUNK; i++) {
                const s = T[i & 1], e = X[i & 1];
                if (s.size === CAP) s.clear();
                const at = s.size;
                s.push(V[i]);
                F[0] += e[at];
                if (at === 0) C[0]++;
                else { C[1]++; if (e[at] === e[at - 1]) C[2]++; }
            }
            if (F[0] === WANT[0] && C[0] === BASE_HITS && C[1] === DEEP_HITS && C[2] === want) GOOD[0]++;
        };
    } else {
        let sum = 0;
        for (let i = 0; i < CHUNK; i++) sum += V[i];
        WANT[0] = sum;
        const Q = [new RingDeque(CAP), new RingDeque(CAP)];
        if (name === 'slot') {
            loop = function slot() {
                F[0] = 0; C[0] = 0; C[1] = 0;
                for (let g = 0; g < ENDS; g++) {
                    const q = Q[g & 1];
                    for (let k = 0; k < 8; k++) q.pushBack(g * 8 + k);
                    let v;
                    while ((v = q.popFront()) !== undefined) { F[0] += VF[v]; C[0]++; }
                    C[1]++;
                }
                if (F[0] === WANT[0] && C[0] === CHUNK && C[1] === ENDS) GOOD[0]++;
            };
        } else {
            loop = function plain() {
                F[0] = 0; C[0] = 0; C[1] = 0;
                for (let g = 0; g < ENDS; g++) {
                    const q = Q[g & 1];
                    for (let k = 0; k < 8; k++) q.pushBack(V[g * 8 + k]);
                    let v;
                    while ((v = q.popFront()) !== undefined) { F[0] += v; C[0]++; }
                    C[1]++;
                }
                if (F[0] === WANT[0] && C[0] === CHUNK && C[1] === ENDS) GOOD[0]++;
            };
        }
    }

    const gcAt = [], gcMinor = []; // filled by the observer, outside every window
    const take = (list) => {
        for (const e of list) {
            const k = e.detail ? e.detail.kind : undefined;
            if (!Number.isInteger(k)) throw new Error('[HeapNumberAlloc] GC entry without a kind');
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

    process.stdout.write('HEAPNUMBUILD ' + SHA8 + '\n');
    for (let c = 0; c < WARM_CHUNKS; c++) loop();
    await settle();
    AT[0] = performance.now();
    for (let c = 0; c < WIN_CHUNKS; c++) loop();
    AT[1] = performance.now();
    for (let c = 0; c < WIN_CHUNKS; c++) loop();
    AT[2] = performance.now();
    await settle();
    take(obs.takeRecords());
    obs.disconnect();
    process.stdout.write('HEAPNUM ' + name + ' ' + count(0, true) + ' ' + count(0, false) + ' ' + count(1, true) + ' ' + count(1, false) + ' ' + GOOD[0] + '\n');
    process.stdout.write('HEAPNUMDONE ' + name + '\n');
}

// ---------- parent ----------
/** One child's stdout -> { reading: { minor: [w1, w2], major: [w1, w2] } | undefined, problems }. */
function parse(out, sha8, name) {
    const problems = [];
    let reading, builds = 0, done = 0, rows = 0;
    for (const line of out.split('\n')) {
        if (line === '') continue;
        if (line === 'HEAPNUMDONE ' + name) { done++; continue; }
        if (line.startsWith('HEAPNUMBUILD ')) { builds++; if (line !== 'HEAPNUMBUILD ' + sha8) problems.push(name + ': build ' + line.slice(13) + ', want ' + sha8); continue; }
        const m = line.split(' ');
        if (done > 0 || m[0] !== 'HEAPNUM' || m.length !== 7 || m[1] !== name) { problems.push(name + ': unknown line ' + JSON.stringify(line)); continue; }
        rows++;
        if (!m.slice(2).every((x) => /^\d+$/.test(x))) { problems.push(name + ': a count is not an integer: ' + line); continue; }
        const c = m.slice(2).map(Number);
        if (c[4] !== CHUNKS) problems.push(name + ': ' + c[4] + ' right chunks, want ' + CHUNKS);
        reading = { minor: [c[0], c[2]], major: [c[1], c[3]] };
    }
    if (builds !== 1) problems.push(name + ': ' + builds + ' HEAPNUMBUILD lines, want 1');
    if (done !== 1) problems.push(name + ': ' + done + ' HEAPNUMDONE lines, want 1');
    if (rows !== 1) problems.push(name + ': ' + rows + ' reading lines, want 1');
    return { reading, problems };
}

/** Pure. Map(lane -> reading) -> { lane: null (pass) | why it fails }. `box` is judged first: below HIGH_MIN nothing counts. */
function judge(lanes) {
    const show = (name) => { const l = lanes.get(name); return name + ' ' + l.minor.join('/') + ' minor ' + l.major.join('/') + ' major'; };
    const all = (why) => Object.fromEntries(LANES.map((n) => [n, why]));
    for (const n of LANES) if (!lanes.has(n)) return all('lane ' + n + ' has no reading');
    if (!(Math.min(...lanes.get('box').minor) >= HIGH_MIN)) return all('the GC counter is blind: ' + show('box') + ' (want >= ' + HIGH_MIN + ')');
    const out = { box: null };
    for (const n of ['push-min', 'push-max', 'slot']) {
        const l = lanes.get(n);
        out[n] = Math.max(...l.minor) <= LIMIT && Math.max(...l.major) === 0 ? null
            : show(n) + ' (want <= ' + LIMIT + ' minor and 0 major per window)';
    }
    out.plain = Math.min(...lanes.get('plain').minor) >= HIGH_MIN ? null : PLAIN_BLIND + ' (' + show('plain') + ', want >= ' + HIGH_MIN + ')';
    return out;
}

async function parent() {
    const { default: test } = await import('node:test');
    const env = { ...process.env };
    delete env.NODE_OPTIONS;      // no foreign V8 flags in the measured process
    delete env.NODE_TEST_CONTEXT; // the child is a plain script, not a test file
    delete env.NODE_V8_COVERAGE;
    const lanes = new Map(), problems = [];
    for (const name of LANES) { // one at a time
        const r = spawnSync(process.execPath, [...FLAGS, fileURLToPath(import.meta.url), CHILD_ARG, name], { encoding: 'utf8', env, timeout: TIMEOUT_MS });
        const p = parse(r.stdout || '', SHA8, name);
        if (r.error) problems.push(name + ': spawn error: ' + r.error.message);
        if (r.signal) problems.push(name + ': killed by ' + r.signal);
        else if (r.status !== 0) problems.push(name + ': exit ' + r.status + ': ' + String(r.stderr).trim().slice(-600));
        problems.push(...p.problems);
        if (p.reading) lanes.set(name, p.reading);
    }
    const verdict = judge(lanes);
    const show = (name) => { const l = lanes.get(name); return name + ' ' + (l ? l.minor.join('/') + ' minor ' + l.major.join('/') + ' major' : 'no reading'); };
    const T = (name, fn) => test('[' + SHA8 + ' heapnum-alloc] ' + name, fn);
    const lane = (name) => T(name === 'box' ? 'control box: the GC counter sees one heap number per operation'
        : name === 'plain' ? 'control plain: popFront() of number values allocates'
            : name + ' allocates nothing', () => {
        assert.deepEqual(problems, [], 'the children are not verified');
        assert.equal(verdict[name], null, String(verdict[name]));
    });

    T('the children ran clean: every lane once, integer counts, every chunk right', () => {
        console.log('# heapnum-alloc ' + SHA8 + ' node ' + process.version + ', GCs in window 1/2 of ' + (CHUNK * WIN_CHUNKS) + ' ops: ' + LANES.map(show).join(' | '));
        assert.deepEqual(problems, []);
    });

    for (const name of LANES) lane(name);

    T('judge() fails closed on canned rows, box first (must-fail controls)', () => {
        const row = (m1, m2, a1 = 0, a2 = 0) => ({ minor: [m1, m2], major: [a1, a2] });
        const rows = (over) => new Map(Object.entries({ 'box': row(8, 8), 'push-min': row(2, 2), 'push-max': row(0, 2), 'slot': row(0, 0), 'plain': row(8, 9), ...over }));
        const red = (over) => { const v = judge(rows(over)); return LANES.filter((n) => v[n] !== null); };
        assert.deepEqual(red({}), []);
        assert.deepEqual(red({ 'push-min': row(3, 0) }), ['push-min']);
        assert.deepEqual(red({ 'push-min': row(0, 3) }), ['push-min']);
        assert.deepEqual(red({ 'push-max': row(0, 0, 0, 1) }), ['push-max']);
        assert.deepEqual(red({ 'slot': row(8, 8) }), ['slot']);
        assert.deepEqual(red({ 'plain': row(8, 7) }), ['plain']);
        assert.ok(judge(rows({ 'plain': row(0, 0) })).plain.startsWith(PLAIN_BLIND));
        // a blind counter fails every lane, whatever the other rows say
        const blind = judge(rows({ 'box': row(8, 7) }));
        for (const n of LANES) assert.match(String(blind[n]), /^the GC counter is blind/);
        const short = rows({});
        short.delete('slot');
        for (const n of LANES) assert.match(String(judge(short)[n]), /slot has no reading/);
    });

    T('the parser fails closed (must-fail controls)', () => {
        const good = ['HEAPNUMBUILD ' + SHA8, 'HEAPNUM slot 0 0 0 0 ' + CHUNKS, 'HEAPNUMDONE slot', ''];
        const problemsOf = (lines) => parse(lines.join('\n'), SHA8, 'slot').problems.length;
        const swap = (i, line) => good.map((x, j) => (j === i ? line : x));
        assert.equal(problemsOf(good), 0);
        const bad = {
            'empty output': [],
            'missing reading': good.filter((x, j) => j !== 1),
            'duplicate reading': [good[0], good[1], good[1], good[2]],
            'another lane': swap(1, 'HEAPNUM plain 0 0 0 0 ' + CHUNKS),
            'non-integer count': swap(1, 'HEAPNUM slot 0 0 NaN 0 ' + CHUNKS),
            'missing count': swap(1, 'HEAPNUM slot 0 0 0 ' + CHUNKS),
            'wrong chunk count': swap(1, 'HEAPNUM slot 0 0 0 0 ' + (CHUNKS - 1)),
            'stray line': ['warning', ...good],
            'missing DONE': good.filter((x) => x !== 'HEAPNUMDONE slot'),
            'reading after DONE': [good[0], good[2], good[1]],
            'wrong build': swap(0, 'HEAPNUMBUILD 00000000'),
            'missing build': good.slice(1),
        };
        for (const [what, lines] of Object.entries(bad)) assert.ok(problemsOf(lines) > 0, what + ' was accepted');
    });
}
