/**
 * @zakkster/lite-o1 -- the three timer wheels stay inside V8's per-loop inlining budget (node:test).
 *
 * V8 inlines into one optimized loop until in-so-far + int(1.2 * (size of the next callee and
 * what it already holds)) would pass 920 bytecodes, and never a callee over 460. In the witness
 * loop (drainDue + advance with a re-arming callback) _removeNode is the last callee, so the
 * other methods plus the scaled _removeNode must stay within 920.
 *
 * This is a NEEDED condition, not proof of inlining: the order V8 picks and its other limits
 * are not checked here.
 *
 * Sizes are measured live with node_modules/.bin/bytecode-budget on this process's node, in a
 * temp driver built from the builder functions of test/witness.mjs. Judged on V8 14.6 only.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reportVerdict, insertMutant } from './budget/verdict.mjs';
import * as O1 from '../O1.js';

const LIVE = fileURLToPath(new URL('../O1.js', import.meta.url));
const WITNESS = fileURLToPath(new URL('./witness.mjs', import.meta.url));
const TOOL = fileURLToPath(new URL('../node_modules/.bin/bytecode-budget', import.meta.url));

const LOOP_MAX = 920;
const CALLEE_MAX = 460;
const OPS = 4096;
const N = 1024;

const V8 = process.versions.v8.split('.').slice(0, 2).join('.');
const JUDGED = V8 === '14.6';
const UNJUDGED = V8 === '12.4' || V8 === '13.6';   // Node 22 and 24

const WHEELS = {
    TW: { cls: 'TimerWheel', build: 'buildTimerWheel', fns: ['drainDue', 'advance', '_removeNode'] },
    HTW: { cls: 'HierarchicalTimerWheel', build: 'buildHierWheel', fns: ['drainDue', 'advance', '_removeNode'] },
    CTW: {
        cls: 'CoarseTimerWheel', build: 'buildCoarseTimerWheel',
        fns: ['drainDue', '_drainBucket', 'advance', '_removeNode'],
    },
};

const tmp = mkdtempSync(join(tmpdir(), 'lite-o1-loop-budget-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

// The text of one builder function of the witness, found exactly once.
function builderText(name) {
    const src = readFileSync(WITNESS, 'utf8');
    const head = '\nfunction ' + name + '(n) {\n';
    assert.equal(src.split(head).length - 1, 1, 'witness.mjs: expected exactly one ' + name);
    const from = src.indexOf(head);
    const to = src.indexOf('\n}\n', from);
    assert.ok(to > from, 'witness.mjs: no end of ' + name);
    return src.slice(from, to + 3);
}

// Bytecode lengths of the wheel's methods and of the witness callback, for one O1 build.
let runs = 0;
function measure(key, build) {
    const { cls, build: builder, fns } = WHEELS[key];
    const driver = join(tmp, key + '-' + (runs++) + '.mjs');
    writeFileSync(driver,
        'import { ' + cls + ' } from ' + JSON.stringify(pathToFileURL(build).href) + ';\n' +
        'let SINK = 0;\n' + builderText(builder) +
        'const w = ' + builder + '(' + N + ');\n' +
        'for (let i = 0; i < ' + OPS + '; i++) w.op();\n' +
        "if (SINK === -1) throw new Error('unreachable');\n");
    const names = [...fns, 'rearm'];
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(TOOL, ['--node', process.execPath, '--fn', names.join(','), driver],
        { env, encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' });
    const v = reportVerdict(r.status, r.stdout, names);
    assert.ok(v.ok, key + ': bytecode-budget did not report exactly one match per name (exit ' + r.status +
        ', matches ' + JSON.stringify(v.matches) + ') ' + (r.stderr || r.error || ''));
    return v.lengths;
}

const cache = {};
const sizes = (key) => (cache[key] ??= measure(key, LIVE));

const scaled = (n) => Math.floor(n * 12 / 10);

// The loop sum with drainDue (and _drainBucket) taken before advance.
function loopSum(key, s) {
    const rest = key === 'TW' ? s.advance + s.drainDue : key === 'HTW' ? s.drainDue : s.drainDue + s._drainBucket;
    return rest + s.rearm + scaled(s._removeNode);
}

// Every reason the sizes break the rule at this budget; empty = pass.
function judge(key, s, budget = LOOP_MAX) {
    const bad = [];
    const sum = loopSum(key, s);
    if (!(sum <= budget)) bad.push('loop sum ' + sum + ' > ' + budget);
    for (const [fn, n] of Object.entries(s)) if (!(n <= CALLEE_MAX)) bad.push(fn + ' ' + n + ' > ' + CALLEE_MAX);
    // HTW: advance must not be taken first, so drainDue has to be the smaller one.
    if (key === 'HTW' && !(s.drainDue < s.advance)) bad.push('drainDue ' + s.drainDue + ' is not under advance ' + s.advance);
    return bad;
}

function describeSizes(key, s) {
    let line = key + ' ' + JSON.stringify(s) + ' sum ' + loopSum(key, s);
    if (key === 'HTW') line += ' (drainDue ' + s.drainDue + ' vs advance ' + s.advance + ')';
    if (key === 'CTW') line += ' (advance taken first: ' + (loopSum(key, s) + s.advance) + ')';
    return line;
}

// Engine rule: only V8 14.6 gives a verdict.
function gate(t, line) {
    if (line !== undefined) t.diagnostic(line);
    if (JUDGED) return true;
    assert.ok(UNJUDGED, 'rule not checked on this V8 (' + process.versions.v8 + ')');
    t.skip('NO VERDICT on V8 ' + V8);
    return false;
}

for (const key of Object.keys(WHEELS)) {
    test(key + ': the witness loop fits the inlining budget', (t) => {
        const s = sizes(key);
        if (!gate(t, describeSizes(key, s))) return;
        assert.equal(s.rearm, 37, 'the witness callback changed, re-read the sums');
        assert.deepEqual(judge(key, s), []);
    });

    test(key + ': control, a budget of the own sum passes and one less fails', () => {
        const s = sizes(key);
        const sum = loopSum(key, s);
        const over = (b) => judge(key, s, b).filter((m) => m.startsWith('loop sum'));
        assert.deepEqual(over(sum), []);
        assert.equal(over(sum - 1).length, 1);
    });
}

test('control: 920 passes and 921 fails', () => {
    // 100 + 0 + int(1.2 * 400) = 580, the rest makes up the sum.
    const at = (sum) => ({ advance: sum - 480 - 100, drainDue: 100, rearm: 0, _removeNode: 400 });
    assert.equal(loopSum('TW', at(920)), 920);
    assert.deepEqual(judge('TW', at(920)), []);
    assert.deepEqual(judge('TW', at(921)), ['loop sum 921 > 920']);
});

test('control: the sizes of the earlier wheel code fail on all three wheels', () => {
    const before = {
        TW: { drainDue: 327, advance: 234, _removeNode: 288, rearm: 37 },
        HTW: { drainDue: 364, advance: 350, _removeNode: 307, rearm: 37 },
        CTW: { drainDue: 163, _drainBucket: 349, advance: 138, _removeNode: 368, rearm: 37 },
    };
    // TW 234+327+37+int(345.6), CTW 163+349+37+int(441.6); HTW fails on the order.
    assert.deepEqual(judge('TW', before.TW), ['loop sum 943 > 920']);
    assert.deepEqual(judge('HTW', before.HTW), ['drainDue 364 is not under advance 350']);
    assert.deepEqual(judge('CTW', before.CTW), ['loop sum 990 > 920']);
});

test('control: 20 extra statements in TimerWheel._removeNode measure over the budget', (t) => {
    let src = readFileSync(LIVE, 'utf8');
    for (let i = 0; i < 20; i++) {
        const m = insertMutant(src, 'TimerWheel', '_removeNode');
        assert.ok(m.ok, m.reason);
        src = m.src;
    }
    const file = join(tmp, 'O1-mutant.mjs');
    writeFileSync(file, src);
    const s = measure('TW', file);
    if (!gate(t, 'mutant ' + describeSizes('TW', s))) return;
    assert.ok(s._removeNode > sizes('TW')._removeNode, 'the mutant did not grow _removeNode');
    assert.ok(loopSum('TW', s) > LOOP_MAX, 'mutant sum ' + loopSum('TW', s));
});

// _drainLive is the cold full test: the witness loop must never reach it.
for (const [key, { cls, build }] of Object.entries(WHEELS)) {
    test(key + ': _drainLive is not called by the witness ops; a refused nested drain calls it once', () => {
        const W = O1[cls];
        const inner = W.prototype._drainLive;
        assert.equal(typeof inner, 'function', cls + '._drainLive is missing');
        let calls = 0;
        W.prototype._drainLive = function () { calls++; return inner.call(this); };
        try {
            const make = new Function(cls, 'let SINK = 0;' + builderText(build) + 'return ' + build + ';')(W);
            const w = make(N);
            for (let i = 0; i < OPS; i++) w.op();
            assert.equal(calls, 0);

            const x = key === 'TW' ? new W(16, 16) : new W(16);
            x.schedule(0, 0).schedule(1, 0);
            assert.throws(() => x.drainDue(() => {
                x.schedule(9, 0);
                x.drainDue(() => {});
            }), /\[lite-o1\] .*drainDue\(\) while an earlier drain is unfinished/);
            assert.equal(calls, 1);
        } finally {
            W.prototype._drainLive = inner;
        }
    });
}
