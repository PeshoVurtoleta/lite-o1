/**
 * @zakkster/lite-o1 -- the samplers allocate nothing in Maglev code (node:test; LEDGER B2, SPEC-sampler-1140 C-10).
 *
 * Zero-GC is a claim about one engine and one code tier (LEDGER law 1). This file claims it for V8's Maglev (mid-tier)
 * code on Node (no pointer compression), with the child flags in FLAGS below: TurboFan off, a pinned 1 MB semi-space, no
 * concurrent compile. TurboFan code is test/torture.mjs's job, a pointer-compressed V8 is test/d8/'s. The defect it guards
 * against is LEDGER B2: an RNG state word kept as uint32 and passed to Math.imul becomes a heap number in Maglev code.
 *
 * The parent (under node --test) spawns this same file ONCE with --maglev-child and reads one line per lane. Each lane has
 * its own loop function: a warm-up long enough to tier up, then TWO back-to-back windows of WIN calls. The child counts
 * the GCs that start inside each window, minor and major apart. The larger window is gated; for a control that must read
 * high, the smaller one. Counts only, no timing.
 *
 * Controls in the same child, so a blind or non-Maglev run cannot pass:
 *   box      one heap number per call          >= 8 minor  (the counter sees a box)
 *   gen-u32  the B2 defect, written here       >= 4 minor  (the window sees THIS box)
 *   gen-i32  the same generator, int32 state   <= 2 minor  (high = the loop is not optimized: no Maglev on this host)
 *
 * Fail closed: spawn error, signal, timeout, non-zero exit, a missing / duplicate / unknown lane, a count that is not an
 * integer, a wrong call count, a wrong build or a missing DONE line fails every test here.
 * Build under test: env LITE_O1_MAGLEV_BUILD=<path to an O1.js>, else ../O1.js.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FLAGS = ['--maglev', '--no-turbofan', '--min-semi-space-size=1', '--max-semi-space-size=1', '--no-concurrent-recompilation'];
const CHILD_ARG = '--maglev-child';
const TIMEOUT_MS = 180000;
const CHUNK = 1000;        // calls per loop-function call
const WARM_CHUNKS = 3000;  // warm-up chunks
const WIN_CHUNKS = 1000;   // chunks per window
const WIN = CHUNK * WIN_CHUNKS;
const CALLS = CHUNK * (WARM_CHUNKS + 2 * WIN_CHUNKS); // calls per lane, counted by the lane itself
const LIMIT = 2;           // minor GCs per window, library lanes and gen-i32
const BOX_MIN = 8;
const U32_MIN = 4;
const LIBRARY = ['RandomSet.sample', 'RandomSet.removeRandom', 'AliasTable.sample', 'Reservoir.add'];
const LANES = ['box', 'gen-u32', 'gen-i32', ...LIBRARY];

const ENV = process.env.LITE_O1_MAGLEV_BUILD;
const SRC = ENV === undefined ? fileURLToPath(new URL('../O1.js', import.meta.url)) : resolve(process.cwd(), ENV);
if (!existsSync(SRC)) throw new Error('[SamplerMaglev] build not found: ' + SRC); // fail closed
const SHA8 = createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 8);

if (process.argv.includes(CHILD_ARG)) await child();
else await parent();

// ---------- child: one line per lane, `MAGLEV <lane> <minor1> <major1> <minor2> <major2> <calls>` ----------
async function child() {
    for (const f of FLAGS) if (!process.execArgv.includes(f)) throw new Error('[SamplerMaglev] child needs node flag ' + f);
    const { PerformanceObserver, performance } = await import('node:perf_hooks');
    const { RandomSet, AliasTable, Reservoir } = await import(pathToFileURL(SRC).href);

    const SEED = 0x9e3779b1;
    const SINK = new Int32Array(LANES.length); // calls answered in range, one slot per lane
    const BOX = [{}];                          // tagged elements: storing a double makes a heap number

    class GenU32 { // LEDGER B2: uint32 state into Math.imul
        constructor(n, seed) { this._n = n; this._s = seed >>> 0; }
        sample() {
            const s = (Math.imul(this._s, 1812433253) + 1013904223) >>> 0;
            this._s = s;
            return Math.floor(s / 4294967296 * this._n);
        }
    }
    class GenI32 { // the same words, kept as int32
        constructor(n, seed) { this._n = n; this._s = seed | 0; }
        sample() {
            const s = (Math.imul(this._s, 1812433253) + 1013904223) | 0;
            this._s = s;
            return Math.floor((s >>> 0) / 4294967296 * this._n);
        }
    }
    const gu = new GenU32(64, SEED), gi = new GenI32(64, SEED);
    const rs = new RandomSet(4096, 4096, SEED), rr = new RandomSet(4096, 4096, SEED);
    for (let k = 0; k < 4096; k++) { rs.add(k); rr.add(k); }
    const at = new AliasTable([1, 2, 3, 4, 5, 6, 7, 8], SEED);
    const rv = new Reservoir(64, SEED);
    for (let k = 0; k < 64; k++) rv.add(k);

    const hot = {
        'box': (n) => { for (let i = 0; i < n; i++) { BOX[0] = i + 0.5; SINK[0] = (SINK[0] + (BOX[0] > 0 ? 1 : 0)) | 0; } },
        'gen-u32': (n) => { for (let i = 0; i < n; i++) { const v = gu.sample(); SINK[1] = (SINK[1] + (v >= 0 && v < 64 ? 1 : 0)) | 0; } },
        'gen-i32': (n) => { for (let i = 0; i < n; i++) { const v = gi.sample(); SINK[2] = (SINK[2] + (v >= 0 && v < 64 ? 1 : 0)) | 0; } },
        'RandomSet.sample': (n) => { for (let i = 0; i < n; i++) { const v = rs.sample(); SINK[3] = (SINK[3] + (v >= 0 && v < 4096 ? 1 : 0)) | 0; } },
        'RandomSet.removeRandom': (n) => { for (let i = 0; i < n; i++) { const k = rr.removeRandom(); rr.add(k); SINK[4] = (SINK[4] + (k >= 0 && k < 4096 ? 1 : 0)) | 0; } },
        'AliasTable.sample': (n) => { for (let i = 0; i < n; i++) { const v = at.sample(); SINK[5] = (SINK[5] + (v >= 0 && v < 8 ? 1 : 0)) | 0; } },
        'Reservoir.add': (n) => { for (let i = 0; i < n; i++) { rv.add(i); SINK[6] = (SINK[6] + 1) | 0; } },
    };

    const gcAt = [], gcMinor = []; // filled by the observer task, outside every window
    const take = (list) => {
        for (const e of list) {
            const k = e.detail ? e.detail.kind : undefined;
            if (!Number.isInteger(k)) throw new Error('[SamplerMaglev] GC entry without a kind');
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

    process.stdout.write('MAGLEVBUILD ' + SHA8 + '\n');
    for (let l = 0; l < LANES.length; l++) {
        const f = hot[LANES[l]];
        for (let c = 0; c < WARM_CHUNKS; c++) f(CHUNK);
        await settle();
        AT[0] = performance.now();
        for (let c = 0; c < WIN_CHUNKS; c++) f(CHUNK);
        AT[1] = performance.now();
        for (let c = 0; c < WIN_CHUNKS; c++) f(CHUNK);
        AT[2] = performance.now();
        await settle();
        take(obs.takeRecords());
        process.stdout.write('MAGLEV ' + LANES[l] + ' ' + count(0, true) + ' ' + count(0, false) + ' ' + count(1, true) + ' ' + count(1, false) + ' ' + SINK[l] + '\n');
    }
    if (rv.seen !== 64 + CALLS) throw new Error('[SamplerMaglev] Reservoir.seen ' + rv.seen);
    obs.disconnect();
    process.stdout.write('MAGLEVDONE\n');
}

// ---------- parent ----------
/** Child stdout -> { lanes: Map(name -> { minor: [w1, w2], major: [w1, w2] }), problems }. Anything unverified is a problem. */
function parse(out, sha8) {
    const lanes = new Map(), problems = [];
    let builds = 0, done = 0;
    for (const line of out.split('\n')) {
        if (line === '') continue;
        if (line === 'MAGLEVDONE') { done++; continue; }
        if (line.startsWith('MAGLEVBUILD ')) { builds++; if (line !== 'MAGLEVBUILD ' + sha8) problems.push('build ' + line.slice(12) + ', want ' + sha8); continue; }
        const m = line.split(' ');
        if (done > 0 || m[0] !== 'MAGLEV' || m.length !== 7 || !LANES.includes(m[1])) { problems.push('unknown line ' + JSON.stringify(line)); continue; }
        if (lanes.has(m[1])) problems.push('lane ' + m[1] + ' printed twice');
        if (!m.slice(2).every((x) => /^\d+$/.test(x))) { problems.push('lane ' + m[1] + ': a count is not an integer: ' + line); continue; }
        const c = m.slice(2).map(Number);
        if (c[4] !== CALLS) problems.push('lane ' + m[1] + ': ' + c[4] + ' calls answered, want ' + CALLS);
        lanes.set(m[1], { minor: [c[0], c[2]], major: [c[1], c[3]] });
    }
    if (builds !== 1) problems.push(builds + ' MAGLEVBUILD lines, want 1');
    if (done !== 1) problems.push(done + ' MAGLEVDONE lines, want 1');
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
    else if (r.status !== 0) problems.unshift('exit ' + r.status + ' (a node without these V8 flags cannot run this gate): ' + String(r.stderr).trim().slice(-600));
    const lane = (name) => { assert.deepEqual(problems, [], 'the Maglev child is not verified'); return lanes.get(name); };
    const show = (name) => { const l = lanes.get(name); return name + ' ' + (l ? l.minor.join('/') + ' minor ' + l.major.join('/') + ' major' : 'no reading'); };
    const T = (name, fn) => test('[' + SHA8 + ' maglev] ' + name, fn);

    T('the child ran clean: every lane once, integer counts, every call answered', () => {
        console.log('# maglev ' + SHA8 + ' node ' + process.version + ', GCs in window 1/2 of ' + WIN + ' calls: ' + LANES.map(show).join(' | '));
        assert.deepEqual(problems, []);
    });

    T('controls: box and the uint32 generator allocate, the int32 generator does not', () => {
        const box = lane('box'), u32 = lane('gen-u32'), i32 = lane('gen-i32');
        assert.ok(Math.min(...box.minor) >= BOX_MIN, 'the GC counter is blind: ' + show('box') + ' (want >= ' + BOX_MIN + ')');
        assert.ok(Math.max(...i32.minor) <= LIMIT, 'the window did not run Maglev code (no Maglev in this node, or no tier-up): ' + show('gen-i32') + ' (want <= ' + LIMIT + '); the library lanes prove nothing here');
        assert.ok(Math.min(...u32.minor) >= U32_MIN, 'the LEDGER B2 defect is not visible here: ' + show('gen-u32') + ' (want >= ' + U32_MIN + ')');
    });

    for (const name of LIBRARY) {
        T(name + ' allocates nothing in Maglev code', () => {
            const l = lane(name);
            assert.ok(Math.max(...l.minor) <= LIMIT, show(name) + ' (want <= ' + LIMIT + ' minor per window)');
            assert.deepEqual(l.major, [0, 0], show(name) + ' (want 0 major)');
        });
    }

    T('the parser fails closed (must-fail controls)', () => {
        const good = ['MAGLEVBUILD ' + SHA8, ...LANES.map((l) => 'MAGLEV ' + l + ' 0 0 0 0 ' + CALLS), 'MAGLEVDONE', ''];
        const problemsOf = (lines) => parse(lines.join('\n'), SHA8).problems.length;
        const swap = (i, line) => good.map((x, j) => (j === i ? line : x));
        assert.equal(problemsOf(good), 0);
        const bad = {
            'empty output': [],
            'missing lane': good.filter((x, j) => j !== 4),
            'duplicate lane': [...good.slice(0, 2), ...good.slice(1)],
            'unknown lane': swap(4, 'MAGLEV Other.sample 0 0 0 0 ' + CALLS),
            'non-integer count': swap(4, 'MAGLEV ' + LANES[3] + ' 0 0 NaN 0 ' + CALLS),
            'missing count': swap(4, 'MAGLEV ' + LANES[3] + ' 0 0 0 ' + CALLS),
            'wrong call count': swap(4, 'MAGLEV ' + LANES[3] + ' 0 0 0 0 ' + (CALLS - 1)),
            'stray line': ['warning', ...good],
            'missing DONE': good.filter((x) => x !== 'MAGLEVDONE'),
            'lane after DONE': [...good.slice(0, 7), 'MAGLEVDONE', good[7]],
            'wrong build': swap(0, 'MAGLEVBUILD 00000000'),
            'missing build': good.slice(1),
        };
        for (const [what, lines] of Object.entries(bad)) assert.ok(problemsOf(lines) > 0, what + ' was accepted');
    });
}
