/**
 * @zakkster/lite-o1 -- test/d8/lane.mjs judges its natural CuckooMap runs (node:test; SPEC-cuckoo-pcbox C-3, T3).
 *
 * No real d8 is needed. LITE_O1_D8 points at a fake: a shell stub that runs a Node script printing canned lane output,
 * beside a v8_build_config.json saying pointer_compression true. This checks the lane's parsing and gating only; it says
 * nothing about allocation. Every expected line and limit is from the spec.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LANE = fileURLToPath(new URL('./d8/lane.mjs', import.meta.url));
const SETS = ['default', 'no-inlining'];
const SEEDS = ['smi', 'pc'];
const NAT_WINDOWS = ['delset', 'rest', 'neg', 'evict', 'call', 'box'];

// ---------- the fake d8 ----------
const FAKE = String.raw`
const fs = require('node:fs');
const argv = process.argv.slice(2);
const at = argv.findIndex((a) => /\.mjs$/.test(a));
if (at < 0) process.exit(4);
const flags = argv.slice(0, at), script = argv[at].split('/').pop(), args = argv.slice(at + 1).filter((a) => a !== '--');
if (process.env.FAKE_D8_LOG) fs.appendFileSync(process.env.FAKE_D8_LOG, JSON.stringify({ flags, script, args }) + '\n');
const noinl = flags.includes('--no-turbo-inlining');
const out = [];
const win = (name, n) => { out.push('MARK begin ' + name); for (let i = 0; i < n; i++) out.push('[1:0x0] 1 ms: Scavenge 1.0 -> 1.0 MB'); out.push('MARK end'); };
let code = 0, kill = false;
if (script === 'o1-pc.mjs') {
    for (const w of ['cuckoo-pc', 'randomset', 'alias', 'reservoir']) win(w, 0);
    win('bitset', noinl ? 10 : 0);
    win('box', 6);
    out.push('RESULT ok=true');
} else if (script === 'cuckoo-nat.mjs') {
    if (flags.some((f) => /trace[-_]opt|trace[-_]deopt|natives/.test(f))) process.exit(3);
    const seedArg = args.find((a) => a.startsWith('seed='));
    if (!seedArg) process.exit(4);
    const seed = seedArg.slice(5);
    const c = JSON.parse(process.env.FAKE_D8_CASE || 'null');
    const hit = c !== null && c.seed === seed && c.set === (noinl ? 'no-inlining' : 'default');
    const m = hit ? c.mut : {};
    // good values sit on the limits: gated windows at 2, box at 2, call at 2 with inlining off and 0 (REPORTED) otherwise
    const counts = Object.assign({ delset: 2, rest: 2, neg: 2, evict: 2, call: noinl ? 2 : 0, box: 2 }, m.counts);
    let order = ['delset', 'rest', 'neg', 'evict', 'call', 'box'];
    if (m.drop) order = order.filter((w) => w !== m.drop);
    if (m.swap) { const i = order.indexOf(m.swap); const t = order[i]; order[i] = order[i + 1]; order[i + 1] = t; }
    for (const w of order) {
        win(w, counts[w]);
        if (m.twice === w) win(w, counts[w]);
        if (m.unclosed === w) out.splice(out.lastIndexOf('MARK end'), 1);
    }
    const result = 'RESULT ok=' + (m.ok === undefined ? 'true' : m.ok) + ' seed=' + (m.echo || seed) + ' arm=' + (m.arm || '-');
    if (!m.noResult) out.push(result);
    if (m.twoResults) out.push(result);
    code = m.exit || 0;
    kill = !!m.kill;
} else process.exit(4);
fs.writeSync(1, out.join('\n') + '\n');
if (kill) process.kill(process.pid, 'SIGKILL');
process.exitCode = code;
`;

const DIR = mkdtempSync(join(tmpdir(), 'o1-fake-d8-'));
after(() => rmSync(DIR, { recursive: true, force: true }));
const BIN = join(DIR, 'd8');
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
writeFileSync(join(DIR, 'fake.cjs'), FAKE);
writeFileSync(BIN, '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(join(DIR, 'fake.cjs')) + ' "$@"\n');
chmodSync(BIN, 0o755);
writeFileSync(join(DIR, 'v8_build_config.json'), JSON.stringify({ pointer_compression: true }));

function baseEnv() {
    const env = { ...process.env, LITE_O1_D8: BIN };
    for (const k of ['NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE', 'LITE_O1_TORTURE_BREAK', 'FAKE_D8_CASE', 'FAKE_D8_LOG']) delete env[k];
    return env;
}

function lane(fault, log) {
    const env = baseEnv();
    if (fault) env.FAKE_D8_CASE = JSON.stringify(fault);
    if (log) env.FAKE_D8_LOG = log;
    const r = spawnSync(process.execPath, [LANE], { encoding: 'utf8', env, timeout: 120000 });
    assert.equal(r.error, undefined);
    assert.equal(r.signal, null);
    const stdout = r.stdout.split('\n').filter((l) => l !== '');
    const fails = r.stderr.split('\n').filter((l) => l.startsWith('D8 FAIL '));
    return { status: r.status, stdout, fails, all: r.stdout + r.stderr };
}

test('the fake itself exits 3 when a natural child is given a trace or natives flag', () => {
    for (const flag of ['--trace-opt', '--trace-deopt', '--allow-natives-syntax', '--trace_opt']) {
        const r = spawnSync(BIN, [flag, 'cuckoo-nat.mjs', '--', 'seed=smi'], { env: baseEnv(), encoding: 'utf8' });
        assert.equal(r.status, 3, flag);
    }
    assert.equal(spawnSync(BIN, ['--trace-gc', 'cuckoo-nat.mjs', '--', 'seed=smi'], { env: baseEnv() }).status, 0);
});

test('good output: exit 0, one line per natural run, last line D8 ok', () => {
    const r = lane(null);
    assert.equal(r.status, 0, r.all);
    assert.deepEqual(r.fails, [], r.all);
    assert.equal(r.stdout.at(-1), 'D8 ok', r.all);
    for (const set of SETS) {
        for (const seed of SEEDS) {
            const call = set === 'default' ? 0 : 2;
            const head = 'D8 natural ' + set + ' seed=' + seed + ' delset=2 rest=2 neg=2 evict=2 call=' + call + ' box=2';
            assert.equal(r.stdout.filter((l) => l === head || l.startsWith(head + ' ')).length, 1, head + '\n' + r.all);
        }
    }
});

test('the runs: o1-pc twice with its flags, four natural runs without trace-opt, trace-deopt or natives', () => {
    const log = join(DIR, 'runs.log');
    const r = lane(null, log);
    assert.equal(r.status, 0, r.all);
    const runs = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const key = (x) => [x.script, ...[...x.flags].sort(), ...x.args].join(' ');
    const semi = ['--min-semi-space-size=1', '--max-semi-space-size=1'];
    const pc = ['--allow-natives-syntax', '--expose-gc', '--trace-gc', '--trace-opt', '--trace-deopt', ...semi];
    const nat = ['--trace-gc', ...semi];
    const want = [
        { script: 'o1-pc.mjs', flags: pc, args: [] },
        { script: 'o1-pc.mjs', flags: [...pc, '--no-turbo-inlining'], args: [] },
    ];
    for (const flags of [nat, [...nat, '--no-turbo-inlining', '--no-maglev-inlining']]) {
        for (const seed of SEEDS) want.push({ script: 'cuckoo-nat.mjs', flags, args: ['seed=' + seed] });
    }
    assert.deepEqual(runs.map(key).sort(), want.map(key).sort());
});

// ---------- bad output: one fault in one natural run ----------
const only = (r, prefix) => {
    assert.equal(r.status, 1, r.all);
    assert.ok(!r.stdout.includes('D8 ok'), r.all);
    assert.equal(r.fails.length, 1, r.all);
    assert.ok(r.fails[0] === prefix || r.fails[0].startsWith(prefix + ' '), 'want ' + prefix + '\n' + r.all);
};

test('evict=3 in one run only: exactly that run and window, with the 4e6 label', () => {
    for (const set of SETS) {
        for (const seed of SEEDS) {
            const r = lane({ set, seed, mut: { counts: { evict: 3 } } });
            only(r, 'D8 FAIL natural ' + set + ' seed=' + seed + ' evict window: 3 scavenges per 4e6 ops (gate <= 2)');
        }
    }
});

test('delset, rest and neg over 2 fail with the 1e6 label', () => {
    for (const w of ['delset', 'rest', 'neg']) {
        const r = lane({ set: 'default', seed: 'pc', mut: { counts: { [w]: 3 } } });
        only(r, 'D8 FAIL natural default seed=pc ' + w + ' window: 3 scavenges per 1e6 ops (gate <= 2)');
    }
});

test('call=1 with inlining off: the run is blind', () => {
    const r = lane({ set: 'no-inlining', seed: 'smi', mut: { counts: { call: 1 } } });
    only(r, 'D8 FAIL natural no-inlining seed=smi call window: 1 scavenges per 1e6 ops');
});

test('call=1 on default flags is REPORTED, not gated (regression pin of the rule)', () => {
    const r = lane({ set: 'default', seed: 'smi', mut: { counts: { call: 1 } } });
    assert.equal(r.status, 0, r.all);
    assert.equal(r.stdout.at(-1), 'D8 ok', r.all);
});

test('box=1: the counter is blind, in either flag set', () => {
    for (const set of SETS) {
        const r = lane({ set, seed: 'pc', mut: { counts: { box: 1 } } });
        only(r, 'D8 FAIL natural ' + set + ' seed=pc box window: 1 scavenges per 1e6 ops');
    }
});

// Protocol faults: the spec fixes no wording, only that a FAIL line names the run (and the window, where one is at fault).
const PROTOCOL = [
    ['missing window', { drop: 'neg' }, 'neg'],
    ['swapped order', { swap: 'neg' }, 'neg'],
    ['duplicate window', { twice: 'rest' }, 'rest'],
    ['unclosed window', { unclosed: 'evict' }, 'evict'],
    ['wrong seed echo', { echo: 'smi' }, null],
    ['wrong arm echo', { arm: 'oldevict' }, null],
    ['RESULT ok=false', { ok: 'false' }, null],
    ['no RESULT', { noResult: true }, null],
    ['two RESULT lines', { twoResults: true }, null],
    ['exit 1', { exit: 1 }, null],
    ['killed by a signal', { kill: true }, null],
];

for (const [what, mut, window] of PROTOCOL) {
    test(what + ' in one natural run: exit 1, the FAIL line names it', () => {
        const r = lane({ set: 'no-inlining', seed: 'pc', mut });
        assert.equal(r.status, 1, r.all);
        assert.ok(!r.stdout.includes('D8 ok'), r.all);
        assert.ok(r.fails.length >= 1, r.all);
        const run = 'D8 FAIL natural no-inlining seed=pc';
        assert.ok(r.fails.every((f) => f.startsWith(run)), 'only the faulted run may fail\n' + r.all);
        if (window !== null) {
            assert.ok(NAT_WINDOWS.includes(window));
            assert.ok(r.fails.some((f) => new RegExp('\\b' + window + '\\b').test(f.slice(run.length))), 'the FAIL line must name ' + window + '\n' + r.all);
        }
    });
}
