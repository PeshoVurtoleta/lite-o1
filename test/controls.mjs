/**
 * @zakkster/lite-o1 -- torture control driver (the must-fail proof).
 *
 *     node test/controls.mjs
 *     npm run torture:controls
 *
 * Every gate must be provably able to fail (ROADMAP.md section 8, F3). The perf
 * gate is already self-verifying (its 21 mustFail controls). This driver gives
 * the TORTURE gate the same teeth: it drives test/torture.mjs out-of-process and
 * asserts BOTH directions of the invariant --
 *
 *   - CLEAN  (`node --expose-gc test/torture.mjs`)                       exits 0
 *     and prints a GATE line ending in "ok";
 *   - ARMED  (`LITE_O1_TORTURE_BREAK=1 node --expose-gc test/torture.mjs`)
 *     injects a retained per-op allocation into the SparseSet phase-2a hot loop,
 *     so the 0-B/op gate rejects the window, the run exits NON-zero, and it never
 *     prints "ok".
 *   - ARMED uf-bad (`LITE_O1_TORTURE_BREAK=uf-bad ...`) injects a retained per-op
 *     allocation into the UnionFind bad-id lane ONLY (A2): the run must exit
 *     NON-zero, never print "ok", and name "UnionFind bad-id" on stderr -- proof
 *     that lane's own 0-B/op gate can fail.
 *
 *   - ARMED scav (`=scav`): a TRANSIENT non-retained {v} per op in the SparseSet step, the
 *     three added Reservoir.add steps ('fill', 'second word', 'seen 2^40') and the two MAGLEV
 *     steps ('BucketQueue empty buckets', 'WindowFoldUint32 >=2^31 mask').
 *     The retained-bytes lane stays blind (SparseSet alloc still 0 B/op on the GATE
 *     line) and the scavenge-count lane must catch it: non-zero exit, stderr names
 *     "scav SparseSet", "scav Reservoir add <step>" for each of the three steps, and
 *     "scav <lane>" for each of the two MAGLEV lanes.
 *   - ARMED null-bpc (`=null-bpc`): SparseSet's measurement is forged to
 *     {bytesPerCall: null, measuredBatches: 0}; null is not zero, so non-zero exit,
 *     no "| ok (", stderr names "SparseSet".
 *   - ARMED major (`=major`): one gc() inside the phase-2b window; maxMajor 0 -> non-zero.
 *   - ARMED pause (`=pause`): maxPauseMs forged to 50; the pause is REPORT-ONLY (D8),
 *     so this run must still EXIT 0.
 *   - ARMED d8 / d8-oldevict / d8-oldhash (`LITE_O1_TORTURE_BREAK=<arm> node test/d8/lane.mjs`,
 *     SPEC-cuckoo-pcbox C-4): the pointer-compressed d8 lane must exit non-zero, never print
 *     `D8 ok`, and the set of windows it names in its `D8 FAIL` lines must EQUAL the arm's:
 *       d8           one box per op in the cuckoo-pc window of o1-pc.mjs: that window, inlined run;
 *       d8-oldevict  the _evict of 1.13.3 in the two default natural runs: `evict`, both seeds;
 *       d8-oldhash   the hash of 1.13.3 in the two no-inlining natural runs: all four gated
 *                    windows, both seeds.
 *     Or exit 0 with a `D8 SKIP` line on stderr when no PC d8 exists (then this driver
 *     still prints ok but writes one SKIP note per arm to stderr; a SKIP is never a silent pass).
 *   - ARMED cuck-clear (`=cuck-clear`, SPEC-B1 T5): a retained per-op allocation in the two
 *     CuckooMap clear lanes ONLY ('CuckooMap clear' = the epoch bump, 'CuckooMap clear wrap' =
 *     the forced wrap refill): non-zero exit, no "| ok (", and stderr names BOTH lanes on their
 *     own alloc line -- proof that each lane's 0-B/op gate can fail.
 *   - ARMED wheel-throw (`=wheel-throw`, SPEC-B8 T7): the three wheel throw lanes ('TimerWheel
 *     throw', 'HierarchicalTimerWheel throw', 'CoarseTimerWheel throw') throw a FRESH Error per
 *     op instead of the hoisted sentinel -- a TRANSIENT allocation. Non-zero exit, no "| ok (",
 *     one "scav <Wheel> throw <n> minor GCs" line per wheel on stderr (and no other lane's), while
 *     the GATE line still shows all three lanes at 0 B/op: the measureAllocs retained-only trap,
 *     shown on purpose -- only the scavenge-count lane can see a thrown-and-dropped Error.
 *
 * A suite that always fails is as useless as one that never does; both arms are
 * required. CONVENTION (mirrors ../LiteLru/test/controls.mjs): this entry prints
 * exactly "ok" and exits 0 when EVERY control behaved as designed.
 *
 * PASS-THROUGH: if this driver is itself invoked with LITE_O1_TORTURE_BREAK=1 in
 * the environment, it runs the ARMED arm ONCE and exits with torture's own
 * (non-zero) status -- so `LITE_O1_TORTURE_BREAK=1 npm run torture:controls`
 * surfaces the failing run directly.
 *
 * @license MIT
 */

import { spawnSync } from 'node:child_process';

const ENTRY = new URL('./torture.mjs', import.meta.url).pathname;

/** Run the torture entry with an optional BREAK mode ('1' | 'uf-bad' | 'scav' | ...; null = clean). */
function runWith(mode) {
    const env = Object.assign({}, process.env);
    if (mode) env.LITE_O1_TORTURE_BREAK = mode;
    else delete env.LITE_O1_TORTURE_BREAK;
    const res = spawnSync(process.execPath, ['--expose-gc', ENTRY], { env, encoding: 'utf8' });
    return { code: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

const D8_LANE = new URL('./d8/lane.mjs', import.meta.url).pathname;

/**
 * Run the d8 lane armed with `mode`. It must exit non-zero, never print "D8 ok", and the windows named
 * by its "D8 FAIL <run> <window> window: ..." lines must be exactly `want` ('<run> <window>' each).
 * No pointer-compressed d8: exit 0 with a "D8 SKIP" line -> one NOTE here, the arm is not proven.
 */
function d8Arm(mode, want) {
    const env = Object.assign({}, process.env, { LITE_O1_TORTURE_BREAK: mode });
    const res = spawnSync(process.execPath, [D8_LANE], { env, encoding: 'utf8' });
    const code = res.status, stdout = res.stdout || '', stderr = res.stderr || '';
    if (code === 0) {
        if (!/^D8 SKIP /m.test(stderr)) fail('LITE_O1_TORTURE_BREAK=' + mode + ' lane exited 0 without a "D8 SKIP" line on stderr -- the d8 gate is decorative\n' + stderr);
        process.stderr.write('controls: NOTE -- ' + mode + ' arm SKIPPED (no pointer-compressed d8); not proven here\n');
        return;
    }
    if (/^D8 ok$/m.test(stdout)) fail('LITE_O1_TORTURE_BREAK=' + mode + ' printed an ok verdict on a failing run');
    const got = [];
    for (const line of stderr.split('\n')) {
        if (!line.startsWith('D8 FAIL ')) continue;
        const m = /^D8 FAIL (.+?) window: \d+ scavenges per /.exec(line);
        if (m === null || !want.includes(m[1]) || got.includes(m[1])) fail(mode + ' arm also failed for an unrelated reason: ' + line + '\n' + stderr);
        got.push(m[1]);
    }
    for (const w of want) if (!got.includes(w)) fail(mode + ' arm failed without the "' + w + '" window gate firing\n' + stderr);
}

function fail(msg) {
    process.stderr.write('controls: FAIL -- ' + msg + '\n');
    process.exit(1);
}

// Pass-through: an ambient LITE_O1_TORTURE_BREAK=1 surfaces the armed (failing)
// run directly, so the arm can be exercised from the shell.
if (process.env.LITE_O1_TORTURE_BREAK === '1') {
    const r = runWith('1');
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=1 armed torture still exited 0 -- the alloc gate is decorative');
    process.exit(r.code || 1);
}

// 1. The clean run must pass. If it does not, the ARMED arm is meaningless.
{
    const r = runWith(null);
    if (r.code !== 0) fail('clean torture exited ' + r.code + ' (expected 0)\n' + r.stderr);
    if (!/\bok\b/.test(r.stdout)) fail('clean torture did not print an "ok" GATE line\n' + r.stdout);
}

// 2. The armed run must exit non-zero and must NOT print an "ok" verdict.
{
    const r = runWith('1');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=1 still exited 0 -- the torture alloc gate is decorative');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=1 printed an "ok" verdict on a failing run');
}

// 3. The uf-bad arm (A2): only the UnionFind bad-id lane is armed. It must exit
//    non-zero, must NOT print an "ok" verdict, and must name its own lane.
{
    const r = runWith('uf-bad');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=uf-bad still exited 0 -- the UnionFind bad-id alloc gate is decorative');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=uf-bad printed an "ok" verdict on a failing run');
    if (!/UnionFind bad-id/.test(r.stderr)) fail('LITE_O1_TORTURE_BREAK=uf-bad failed without naming "UnionFind bad-id" on stderr\n' + r.stderr);
}

// 4. scav (A2): the transient allocation is invisible to the retained-bytes lane
//    (SparseSet still 0 B/op on the GATE line) and must be caught by the scav lane.
{
    const r = runWith('scav');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=scav still exited 0 -- the scavenge-count lane is decorative');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=scav printed an "ok" verdict on a failing run');
    if (!/scav SparseSet \d+ minor GCs/.test(r.stderr)) fail('scav arm failed without a "scav SparseSet <n> minor GCs" line on stderr\n' + r.stderr);
    for (const l of ['fill', 'second word', 'seen 2^40']) if (!r.stderr.includes('scav Reservoir add ' + l + ' ')) fail('scav arm failed without a "scav Reservoir add ' + l + ' <n> minor GCs" line on stderr\n' + r.stderr);
    for (const l of ['BucketQueue empty buckets', 'WindowFoldUint32 >=2^31 mask']) if (!r.stderr.includes('scav ' + l + ' ')) fail('scav arm failed without a "scav ' + l + ' <n> minor GCs" line on stderr\n' + r.stderr);
    if (!/alloc=\s*0\s*B\/op\s*\(SparseSet\)/.test(r.stdout)) fail('scav arm: GATE does not show SparseSet at 0 B/op (the retained lane must be blind to a transient)\n' + r.stdout);
}

// 5. null-bpc: a null bytesPerCall is not zero -- must fail and name SparseSet.
{
    const r = runWith('null-bpc');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=null-bpc still exited 0 -- null is being read as zero');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=null-bpc printed an "ok" verdict on a failing run');
    if (!/SparseSet/.test(r.stderr)) fail('null-bpc arm failed without naming "SparseSet" on stderr\n' + r.stderr);
}

// 6. major: a major GC inside the 2b window must fail (maxMajor 0).
{
    const r = runWith('major');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=major still exited 0 -- the maxMajor gate is decorative');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=major printed an "ok" verdict on a failing run');
}

// 7. pause: maxPauseMs is REPORT-ONLY (D8); a forged 50 ms pause must still exit 0.
{
    const r = runWith('pause');
    if (r.code !== 0) fail('LITE_O1_TORTURE_BREAK=pause exited ' + r.code + ' (expected 0: maxPauseMs is report-only)\n' + r.stderr);
}

// 8. d8 lane arms (SPEC-cuckoo-pcbox C-4): each fails with exactly its own window set, or SKIPs
//    (no pointer-compressed d8) with a stderr line.
d8Arm('d8', ['inlined cuckoo-pc']);
d8Arm('d8-oldevict', ['smi', 'pc'].map((s) => 'natural default seed=' + s + ' evict'));
d8Arm('d8-oldhash', ['smi', 'pc'].flatMap((s) => ['delset', 'rest', 'neg', 'evict'].map((w) => 'natural no-inlining seed=' + s + ' ' + w)));

// 9. cuck-clear (SPEC-B1 T5): only the two CuckooMap clear lanes are armed. The run must exit
//    non-zero, must NOT print an "ok" verdict, and must name each lane on its own alloc line
//    (the wrap lane's name contains the other's, so the two are matched up to the " -- ").
{
    const r = runWith('cuck-clear');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=cuck-clear still exited 0 -- the CuckooMap clear alloc gates are decorative');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=cuck-clear printed an "ok" verdict on a failing run');
    if (!/^ {2}alloc \d+ B\/op CuckooMap clear -- allocates on the hot path/m.test(r.stderr)) fail('LITE_O1_TORTURE_BREAK=cuck-clear failed without an "alloc <n> B/op CuckooMap clear -- allocates on the hot path" line on stderr\n' + r.stderr);
    if (!/^ {2}alloc \d+ B\/op CuckooMap clear wrap -- allocates on the hot path/m.test(r.stderr)) fail('LITE_O1_TORTURE_BREAK=cuck-clear failed without an "alloc <n> B/op CuckooMap clear wrap -- allocates on the hot path" line on stderr\n' + r.stderr);
}

// 10. wheel-throw (SPEC-B8 T7): only the three wheel throw lanes are armed (a fresh Error per op,
//     transient). The run must exit non-zero, must NOT print an "ok" verdict, must name EACH wheel
//     on its own scav line (and no other lane), and the GATE must still show the three lanes at
//     0 B/op with no alloc failure line: the retained-bytes lane is blind to a transient by design.
{
    const r = runWith('wheel-throw');
    if (r.code === 0) fail('LITE_O1_TORTURE_BREAK=wheel-throw still exited 0 -- the wheel throw scavenge lanes are decorative');
    if (/\| ok \(/.test(r.stdout)) fail('LITE_O1_TORTURE_BREAK=wheel-throw printed an "ok" verdict on a failing run');
    for (const w of ['TimerWheel', 'HierarchicalTimerWheel', 'CoarseTimerWheel']) {
        if (!new RegExp('^ {2}scav ' + w + ' throw \\d+ minor GCs', 'm').test(r.stderr)) fail('wheel-throw arm failed without a "scav ' + w + ' throw <n> minor GCs" line on stderr\n' + r.stderr);
        if (!new RegExp('(^|\\s)0 B/op \\(' + w + ' throw\\)').test(r.stdout)) fail('wheel-throw arm: GATE does not show ' + w + ' throw at 0 B/op (the retained lane must be blind to a transient)\n' + r.stdout);
    }
    const other = /^ {2}scav (?!(?:TimerWheel|HierarchicalTimerWheel|CoarseTimerWheel) throw \d)(.+?) \d+ minor GCs in window \d \(windows /m.exec(r.stderr); // gated scavFail lines only (not the REPORTED KNOWN lines)
    if (other) fail('wheel-throw arm also tripped an unarmed scav lane: ' + other[1] + '\n' + r.stderr);
    if (/^ {2}alloc /m.test(r.stderr)) fail('wheel-throw arm tripped a retained-bytes alloc lane (a transient must read 0 B/op there)\n' + r.stderr);
}

process.stdout.write('ok\n');
