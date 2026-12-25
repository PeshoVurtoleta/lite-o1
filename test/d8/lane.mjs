// test/d8/lane.mjs -- `npm run torture:d8` (SPEC-A4 S5 + S7, A-3, A-6; SPEC-cuckoo-pcbox
// C-3): the pointer-compressed d8 allocation lane. Node release builds are NOT pointer-
// compressed (Smi = 32 bits), so a value in [2^30, 2^31) that boxes on Chrome /
// Electron (Smi = 31 bits) is invisible to test/torture.mjs. This lane runs two scripts
// on a pointer-compressed d8 and COUNTS `Scavenge` lines between their MARK print()s
// (port of LiteFastBit32 test/torture/t6-alloc.mjs d8Lane + fb64D8Lane).
//
// d8: env LITE_O1_D8, else ~/.jsvu/engines/v8/d8; it must be a pointer-compressed
// build (v8_build_config.json beside the binary says pointer_compression: true).
// No such d8 -> `D8 SKIP <reason>` on stderr, nothing on stdout, exit 0 -- never
// "ok". It is its own script, not part of torture.mjs: torture's verdict stays
// independent of host binaries.
//
// 1. o1-pc.mjs, FORCED compile, twice, under
//   --allow-natives-syntax --expose-gc --trace-gc --trace-opt --trace-deopt
//   --min-semi-space-size=1 --max-semi-space-size=1 [--no-turbo-inlining]
// INLINED run (default flags), GATED: cuckoo-pc, randomset, alias, reservoir and
//   bitset each <= 2 scavenges per 1e6 ops; box >= 2 per 5e5; RESULT ok=true (every
//   answer, field band, RNG band visit and tier check of o1-pc.mjs).
// --no-turbo-inlining run, REPORTED: window counts printed, not gated (by design, S6).
//   Harness must be clean: box >= 2, RESULT ok=true.
//   ONE exception, GATED (SPEC-B6a T7 blindness floor): the bitset window must read
//   >= BOX_MIN here -- its int32 helper arguments in [2^30, 2^31) are HeapNumbers once
//   _bitsetCtz32 / _bitsetMsb32 / _bitsetPopcount32 stay real calls, so a low count means
//   the window never reached the band (the inlined <= GATE reading would be vacuous).
//   A reading < BOX_MIN is a FAIL needing a maintainer ruling -- never loosen it.
// opt / deopt events inside each window (--trace-opt / --trace-deopt) are REPORTED.
//
// 2. cuckoo-nat.mjs, NATURAL tier-up, four runs: {default, no-inlining} x {seed=smi, seed=pc},
//   under --trace-gc --min-semi-space-size=1 --max-semi-space-size=1, plus
//   --no-turbo-inlining --no-maglev-inlining for no-inlining. NEVER --trace-opt,
//   --trace-deopt or --allow-natives-syntax here: tracing can change what V8 inlines.
//   A forced compile can hide an allocation that natural tier-up shows; hence this child.
//   Each run is judged ALONE, nothing is merged. GATED in every run: delset, rest, neg
//   (1e6 iterations) and evict (4e6 iterations) each <= 2 scavenges; box >= 2; the RESULT
//   line equal to the expected one, whole. The call control (an int32 returned from a real
//   call) must read >= 2 in no-inlining and is REPORTED in default, where V8 may inline it.
//   Both flag sets are needed: default is what users have, and only no-inlining catches a
//   build that is clean just because V8 happened to inline a call.
//
// Any run: a missing / duplicated / unclosed / out-of-order window, a non-integer count,
// not exactly one RESULT line, a d8 exit != 0, a signal or a timeout = FAIL (fail closed).
// Resolution: <= 2 per 1e6 on a 1 MB semi-space catches one 12 B box per op (11-12 measured, the armed control) down to one per 5 ops (3 measured); one per 6 ops reads 2 and passes -- a sparser box can hide.
//
// Must-fail arms (LITE_O1_TORTURE_BREAK); the runs an arm does not name stay clean:
//   d8          o1-pc.mjs arm=cuckoo-pc, both runs: one HeapNumber per op -> exit 1, inlined cuckoo-pc.
//   d8-oldevict the two default natural runs: _evict of 1.13.3 -> exit 1, evict x 2 seeds.
//   d8-oldhash  the two no-inlining natural runs: the hash of 1.13.3 -> exit 1, all four windows x 2 seeds.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const GATE = 2;     // max scavenges per gated window
const BOX_MIN = 2;  // min scavenges per control window (o1-pc box 5e5 boxes, natural box / call 1e6)
const PC_WINDOWS = ['cuckoo-pc', 'randomset', 'alias', 'reservoir', 'bitset', 'box'];
const GATED = ['cuckoo-pc', 'randomset', 'alias', 'reservoir', 'bitset'];
const BLIND_FLOOR = ['bitset']; // --no-turbo-inlining run: each must read >= BOX_MIN
const NAT_WINDOWS = ['delset', 'rest', 'neg', 'evict', 'call', 'box'];
const NAT_GATED = ['delset', 'rest', 'neg', 'evict'];
const NAT_OPS = { delset: '1e6', rest: '1e6', neg: '1e6', evict: '4e6', call: '1e6', box: '1e6' };
const BREAK = process.env.LITE_O1_TORTURE_BREAK;
const ARMED = BREAK === 'd8';
const PC_SCRIPT = fileURLToPath(new URL('./o1-pc.mjs', import.meta.url));
const NAT_SCRIPT = fileURLToPath(new URL('./cuckoo-nat.mjs', import.meta.url));
const SEMI = ['--min-semi-space-size=1', '--max-semi-space-size=1'];
const PC_FLAGS = ['--allow-natives-syntax', '--expose-gc', '--trace-gc', '--trace-opt', '--trace-deopt', ...SEMI];
const NAT_FLAGS = ['--trace-gc', ...SEMI];
const NAT_SETS = [
  { name: 'default', extra: [], arm: BREAK === 'd8-oldevict' ? 'oldevict' : '' },
  { name: 'no-inlining', extra: ['--no-turbo-inlining', '--no-maglev-inlining'], arm: BREAK === 'd8-oldhash' ? 'oldhash' : '' },
];
const OPT_RE = /completed (optimizing|compiling)|\[optimizing|marking .* for optimization/;
const DEOPT_RE = /deoptimiz|bailout/i;

function skipReason(bin) {
  if (!existsSync(bin)) return 'no d8 on this host (' + bin + '; set LITE_O1_D8 or install jsvu v8)';
  let pc = null;
  try { pc = JSON.parse(readFileSync(join(dirname(bin), 'v8_build_config.json'), 'utf8')).pointer_compression; } catch (e) { return 'd8 at ' + bin + ': v8_build_config.json missing / unreadable -- pointer compression unverified'; }
  if (pc === undefined) return 'd8 at ' + bin + ': v8_build_config.json has no pointer_compression key -- pointer compression unverified';
  if (pc !== true) return 'd8 at ' + bin + ' is not a pointer-compressed build (v8_build_config.json pointer_compression=' + pc + ')';
  return null;
}

// One d8 run of `script`; `want` = its windows in order. { counts, opt, deopt, result, problems, tail }
// (`result` = the one RESULT line, null when there is not exactly one).
function run(bin, script, flags, args, want) {
  const r = spawnSync(bin, [...flags, script, '--', ...args], { encoding: 'utf8', timeout: 300000, maxBuffer: 256 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  const counts = {}, opt = {}, deopt = {}, problems = [], results = [];
  let cur = null;
  for (const line of out.split('\n')) {
    const mb = /^MARK begin (\S+)$/.exec(line);
    if (mb) {
      if (cur !== null) problems.push('window ' + cur + ' never closed');
      if (Object.prototype.hasOwnProperty.call(counts, mb[1])) problems.push('window ' + mb[1] + ' opened twice');
      cur = mb[1]; counts[cur] = 0; opt[cur] = 0; deopt[cur] = 0;
      continue;
    }
    if (line === 'MARK end') {
      if (cur === null) problems.push('MARK end with no open window');
      cur = null;
      continue;
    }
    if (line.startsWith('RESULT ')) results.push(line);
    if (cur === null) continue;
    if (line.includes('Scavenge')) counts[cur]++;
    if (OPT_RE.test(line)) opt[cur]++;
    if (DEOPT_RE.test(line)) deopt[cur]++;
  }
  if (cur !== null) problems.push('window ' + cur + ' never closed');
  if (r.error) problems.push('d8 spawn error: ' + r.error.message);
  if (r.signal) problems.push('d8 killed by ' + r.signal);
  else if (r.status !== 0) problems.push('d8 exit ' + r.status);
  const got = Object.keys(counts);
  if (got.length !== want.length || want.some((w, i) => got[i] !== w)) problems.push('windows [' + got.join(',') + '] != [' + want.join(',') + ']');
  for (const w of want) if (!(Number.isInteger(counts[w]) && counts[w] >= 0)) problems.push('window ' + w + ' count ' + counts[w] + ' is not a count');
  if (results.length !== 1) problems.push(results.length + ' RESULT lines (want 1)');
  const result = results.length === 1 ? results[0] : null;
  const tail = out.split('\n').filter((l) => l && !l.includes('Scavenge') && !l.startsWith('[')).slice(-4).join(' | ');
  return { counts, opt, deopt, result, problems, tail };
}

const fmt = (s, ws) => ws.map((w) => w + '=' + s.counts[w]).join(' ');
const fmtTier = (s) => GATED.map((w) => w + ' ' + s.opt[w] + '/' + s.deopt[w]).join(', ');

const bin = process.env.LITE_O1_D8 || join(homedir(), '.jsvu', 'engines', 'v8', 'd8');
const skip = skipReason(bin);
if (skip !== null) {
  process.stderr.write('D8 SKIP ' + skip + '\n');
  process.exit(0);
}

const fails = [];
const lines = ['D8 ' + bin + ' (pointer-compressed)'];

// ---- 1. o1-pc.mjs, forced compile ------------------------------------------------
const pcArgs = ARMED ? ['arm=cuckoo-pc'] : [];
const inl = run(bin, PC_SCRIPT, PC_FLAGS, pcArgs, PC_WINDOWS);
const noinl = run(bin, PC_SCRIPT, [...PC_FLAGS, '--no-turbo-inlining'], pcArgs, PC_WINDOWS);
for (const p of inl.problems) fails.push('inlined run: ' + p + ' -- fail closed');
for (const p of noinl.problems) fails.push('--no-turbo-inlining run: ' + p + ' -- fail closed');
for (const w of GATED) {
  if (!(inl.counts[w] <= GATE)) fails.push('inlined ' + w + ' window: ' + inl.counts[w] + ' scavenges per 1e6 ops (gate <= ' + GATE + ')' + (ARMED && w === 'cuckoo-pc' ? ' [LITE_O1_TORTURE_BREAK=d8 armed: one HeapNumber per op]' : ''));
}
for (const w of BLIND_FLOOR) {
  if (!(noinl.counts[w] >= BOX_MIN)) fails.push('--no-turbo-inlining ' + w + ' window: ' + noinl.counts[w] + ' scavenges per 1e6 ops (blindness floor >= ' + BOX_MIN + ': the non-inlined helpers must box its [2^30, 2^31) arguments) -- the window is blind; needs a maintainer ruling, never a looser floor');
}
for (const [label, s] of [['inlined', inl], ['--no-turbo-inlining', noinl]]) {
  if (!(s.counts.box >= BOX_MIN)) fails.push(label + ' box control: ' + s.counts.box + ' scavenges per 5e5 boxes (expected >= ' + BOX_MIN + ') -- the counter is blind');
  if (s.result === null || !/^RESULT ok=true\b/.test(s.result)) fails.push(label + ' RESULT not ok -- ' + s.tail);
}
lines.push('D8 inlined ' + fmt(inl, PC_WINDOWS) + ' (GATED: each <= ' + GATE + ' per 1e6 ops, box >= ' + BOX_MIN + ' per 5e5) | opt/deopt in window: ' + fmtTier(inl) + ' (REPORTED)');
lines.push('D8 no-inlining ' + fmt(noinl, PC_WINDOWS) + ' (window counts REPORTED except ' + BLIND_FLOOR.join(',') + ' >= ' + BOX_MIN + ' GATED; box >= ' + BOX_MIN + ' + RESULT gated) | opt/deopt in window: ' + fmtTier(noinl));

// ---- 2. cuckoo-nat.mjs, natural tier-up: four runs, each judged alone ----------------
for (const set of NAT_SETS) {
  for (const seed of ['smi', 'pc']) {
    const label = 'natural ' + set.name + ' seed=' + seed;
    const s = run(bin, NAT_SCRIPT, [...NAT_FLAGS, ...set.extra], ['seed=' + seed, ...(set.arm ? ['arm=' + set.arm] : [])], NAT_WINDOWS);
    const armed = set.arm ? ' [LITE_O1_TORTURE_BREAK=d8-' + set.arm + ' armed]' : '';
    const callGated = set.name === 'no-inlining';
    for (const p of s.problems) fails.push(label + ' run: ' + p + ' -- fail closed');
    for (const w of NAT_GATED) {
      if (!(s.counts[w] <= GATE)) fails.push(label + ' ' + w + ' window: ' + s.counts[w] + ' scavenges per ' + NAT_OPS[w] + ' ops (gate <= ' + GATE + ')' + armed);
    }
    for (const w of callGated ? ['call', 'box'] : ['box']) {
      if (!(s.counts[w] >= BOX_MIN)) fails.push(label + ' ' + w + ' window: ' + s.counts[w] + ' scavenges per ' + NAT_OPS[w] + ' ops (control >= ' + BOX_MIN + ') -- the counter is blind');
    }
    const wantResult = 'RESULT ok=true seed=' + seed + ' arm=' + (set.arm || '-');
    if (s.result !== wantResult) fails.push(label + ' RESULT not ' + JSON.stringify(wantResult) + ' -- ' + s.tail);
    lines.push('D8 ' + label + ' ' + fmt(s, NAT_WINDOWS) + ' (GATED: delset, rest, neg <= ' + GATE + ' per 1e6, evict <= ' + GATE + ' per 4e6, box >= ' + BOX_MIN +
      (callGated ? ', call >= ' + BOX_MIN : '; call REPORTED') + ')' + armed);
  }
}

process.stdout.write(lines.join('\n') + '\n');
if (fails.length > 0) {
  for (const f of fails) process.stderr.write('D8 FAIL ' + f + '\n');
  process.exit(1);
}
process.stdout.write('D8 ok\n');
