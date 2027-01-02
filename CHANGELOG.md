# Changelog

All notable changes to `@zakkster/lite-o1` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Patch: fewer heap numbers in warm-up, a `MinStack.push` that keeps the extreme no longer makes one, and a stack
overflow inside a wheel drain no longer loses timers without an error (see Fixed). Node 24 and 26 run a hot loop in a
middle compiler (Maglev) before V8's top compiler takes it over, and there some loops of eight classes made heap
numbers, seen as extra minor GCs while the loop warms up. Three code shapes behind that are gone. Some loops of these
classes still allocate there: see Known issues. The drains of the three timing wheels are also faster again: 1.13.3
had made them slower (see Changed; timed before the stack overflow fix was added; that fix makes `TimerWheel` about
4.5 % slower, and the two together were not timed). No method, type or export changes. Results change only after a
stack overflow that cuts a wheel. The roster stays at twenty-one.

### Fixed

**A stack overflow inside a wheel's drain stops the wheel; it no longer loses timers without an error.** Versions
affected: `TimerWheel` 0.9.0 to 1.14.1, `HierarchicalTimerWheel` 0.10.0 to 1.14.1, `CoarseTimerWheel` 1.6.0 to 1.14.1.

- What happened there: the due timers could be lost without an error or stay unfired. `HierarchicalTimerWheel` could
  also lose timers when the stack ended in an `advance()` that moved them down a level. On `CoarseTimerWheel` a later
  `drainDue()` could also run forever. A build of this release with the earlier drain changes (never released) had
  the endless drain on `TimerWheel` too. Shown with injected errors on 0.9.0, 0.10.0, 1.6.0, 1.13.2, 1.13.3,
  1.14.0 and 1.14.1 (Node 26.8.2, 2026-12-30; on 1.14.0 not the loss in `advance()`); no other version was run.
- What the wheel does now: after such a cut, every `drainDue()` and `advance()` throws a `RangeError` that starts
  `[lite-o1] <Class> is stopped`, until `clear()`. `has` / `cancel` / `size` / `forEach` / `schedule` still work, but a
  timer scheduled then does not fire until you clear and schedule it again. `CoarseTimerWheel.peekNext()` returns `now`
  (-1 when empty) and still never throws. A wheel can stop although nothing was lost.
- What to do: see "A stack overflow stops the wheel" in the README (TimerWheel section).
- Users of the versions above: after a "Maximum call stack size exceeded" out of `drainDue()` or `advance()`, call
  `clear()` before any other call. For `HierarchicalTimerWheel` 0.10.0 to 1.14.0 make a new wheel instead: `clear()`
  with timers pending has a defect of its own there (fixed in 1.14.1).
- `CoarseTimerWheel.clear()` now empties its bitmap first: a stack overflow at that call could leave old bits on an
  empty wheel (found by reading; shown with an injected error only).

**`MinStack.push` no longer makes a heap number when the new value leaves the minimum or maximum unchanged.** Who saw
it: users who push numbers read from an ordinary array that also holds an object, onto a stack whose minimum or maximum
is a fraction or outside V8's small-integer range and does not change. Each such push made one heap number, seen as
extra minor GCs. Results were correct. Measured on 1.14.0; 1.14.1 has the same
`MinStack` code. Earlier versions were not measured.

- `push` now chooses the extreme with the copy it reads back from its `Float64Array`.
- A number the caller computes fresh, at a call V8 does not inline, still becomes a heap number at the call.
- Speed, one run on one machine (2027-01-02, Node 26.8.2, Apple M4 Pro), two loops: no loss beyond the 5 % limit set
  before the run, but the loop of `push`, `extreme()` and `pop` where every push sets a new minimum read about 3 %
  slower, outside the 95 % interval of an equal copy of the build before the fix. The pushes that made the heap number
  were not timed. Figures: `LEDGER.md`, entry B9 (repository only).

In Node 24 and 26, before V8's top compiler takes the loop over:

- `BucketQueue`, `TimerWheel`, `CoarseTimerWheel`: `extractMin()` / `peekMin()` and `drainDue()` no longer make heap
  numbers from an internal list cursor. Also shown on pointer-compressed V8 (the d8 shell; the build type Chrome and
  Electron use).
- `BitSet` `firstSet()` / `nextSet()` no longer pass a word of 2^31 and up to a helper as a heap number; `firstSet()` is
  also shown on pointer-compressed d8. `RankSelect`, `EliasFano` and `CoarseTimerWheel` had the same shape; no gain is
  claimed for the first two on d8.
- `WindowFold` and `WindowFoldUint32`: `push()`, and `query()` of an XOR window whose results stay below 2^31, no
  longer box the combined value. No gain is claimed on d8, where the pushes already read 0.

With default flags, `WindowFoldUint32` `query()` for OR and AND read 1 to 2 minor GCs per 1e6 calls and reads 0 on Node
26 (3 runs, 2026-12-26). With V8's default flags, no loop we measured reads above 0 that read 0 before.

### Changed

`TimerWheel`, `HierarchicalTimerWheel`, `CoarseTimerWheel`: a tick (`drainDue()` + `advance()`) is faster again. The
1.13.3 fix added 87 bytes of bytecode to each drain, so V8 no longer inlined the node removal into a loop that drives a
wheel. The drain and the removal are now shorter: array fields are read once into locals, and the check for an unfinished
drain is one compare, with the full test in a new private method, `_drainLive`. No API or result change.

Speed of this change alone, timed before the stack overflow fix (see Fixed) was added, against the code before it:
median ratio of rates (above 1 is faster), one strict run of 50 rounds, 2026-12-29, Node 26.8.2, darwin-arm64, load
2.0 to 3.4:

| Wheel | Sizes (timers) | Ratio |
|---|---|---|
| `TimerWheel` | 1e4, 1e5 | 1.226, 1.277 |
| `HierarchicalTimerWheel` | 1e4, 1e5 | 1.174, 1.100 |
| `CoarseTimerWheel` | 1e5, 1e6 | 1.092, 1.094 |

- The target was the same old code without the 1.13.3 guard and `try` / `catch` (never shipped). Against it:
  `TimerWheel` 1.015 and 1.030, `CoarseTimerWheel` 0.994 and 0.993, `HierarchicalTimerWheel` 0.928 and 0.959.
- So `HierarchicalTimerWheel` gets only PART of the speed back: 10 to 17 % over the old code, still 4 to 7 % under the
  target. Why is not known.
- With 64 timers due per tick (8192 and 65536 timers) no loss showed against the old code: `TimerWheel` 1.329 and
  1.014, `HierarchicalTimerWheel` 0.996 and 1.007.
- `npm run witness` on the same code, also before the stack overflow fix, one strict run, 2026-12-30: all 21 classes
  pass. The `HierarchicalTimerWheel` table in the README now shows this run: 1.78x and 2.23x the heap at 1e4 and 1e5
  timers. It replaces a table from 0.10.0 (2.00x and 2.04x), so the two tables are not a before / after of this
  change.

Cost of the stack overflow fix, against the same code without it: median ratio of rates (below 1 is slower), one strict
run of 40 rounds, 2026-12-31, Node 26.8.2, darwin-arm64, load 1.0 to 3.0:

| Wheel | Sizes (timers) | Ratio | 64 timers due per tick (8192, 65536) |
|---|---|---|---|
| `TimerWheel` | 1e4, 1e5 | 0.956, 0.954 | 0.992, 1.000 |
| `HierarchicalTimerWheel` | 1e4, 1e5 | 1.073, 1.055 | 0.994, 1.000 |
| `CoarseTimerWheel` | 1e5, 1e6 | 0.989, 0.985 | not run |

- `TimerWheel` is about 4.5 % slower at these sizes; the cause was not looked for. At 1e3 timers the same run read
  0.856; that size was printed, not judged. With 64 timers due per tick no loss showed.
- The other two wheels pass the rule set before the run (95 % interval from 0.95 up). That rule cannot tell a 2 % loss
  from none: `CoarseTimerWheel` read 1.1 and 1.5 % slower. The higher `HierarchicalTimerWheel` readings are not claimed
  as a gain.
- The final code was not timed against 1.14.1.

### Documentation

- "Reading a number back can allocate" (README, `llms.txt`): which reads can make one heap number per call, why, and
  the slot pattern that avoids it. The allocation tables, class sections and type comments that called these reads
  zero-allocation now say when that holds.

### Tests

- New `test/WheelLoopBudget.test.js` (12 tests): the bytecode that V8 has to inline into one loop over each wheel stays
  within 920, with `drainDue` of `HierarchicalTimerWheel` below its `advance`, and `_drainLive` is not called by those
  loops. It is a needed condition, not proof of inlining. The sizes are judged on Node 26 only.
- New `test/WheelStackOverflow.test.js` (22 tests): what a drain that runs out of stack leaves behind, on all three
  wheels, with thrown points and with a real overflow. A cut that can leave the lists incomplete must be refused.
- New `test/WheelOverflowRecovery.test.js` (44 tests): the way back with `clear()`, the cascade, `peekNext()`, and no
  refusal without an overflow. Both overflow files fail on the code before the fix.
- The three files add 78 tests; with all test changes of this release the suite goes from 1290 (1.14.1) to 1423.
- New `test/HeapNumberAlloc.test.js` (8 tests): in child processes, `push()` of number objects into two `MinStack`s and
  the slot pattern, at most 2 minor GCs per window of 1,024,000 operations, with two controls that must allocate. The
  push lanes fail on the code before the fix. Node only.
- `test/MinStack.test.js` gains 3 tests: a signed-zero tie keeps the older zero (both kinds), and a rejected value on a
  stack that is not empty changes nothing.
- New `test/WarmupMaglev.test.js` (32 tests): 20 library loops and 7 library-free controls in child processes under
  `--no-turbofan`, in two lane orders and with Maglev inlining on and off; at most 2 minor GCs per 1e6 calls in each of
  two windows. All 20 loops fail on 1.14.1. It fails by design on Node 22, where it finds no Maglev code.
- New `test/WindowFoldEngineParity.test.js`: both fold classes against the 1.14.0 method bodies, step by step.
- The fold tests no longer call a private method. The combine bound now counts operand coercions and covers `query()`
  of both classes: at most 2 combines per `push()`, 1 per `evict()`, 2 per `query()`.
- `npm run torture`: two new lanes, `BucketQueue empty buckets` and `WindowFoldUint32 >=2^31 mask` (52 lanes, was 50).
  They hold these states at 0 with default flags; they also read 0 on 1.14.1.
- Bytecode budget (bytes): `BucketQueue.peekMin` 96 -> 85, `extractMin` 343 -> 338; `TimerWheel.drainDue` 322 -> 327;
  `CoarseTimerWheel._drainBucket` 340 -> 349, `_peekNextTick` 222 -> 228; `BitSet.firstSet` 53 -> 48, `nextSet`
  148 -> 143, `popcount` 53 -> 56, `_firstWordFrom` 427 -> 400, `_bitsetCtzAt` new, 38; `RankSelect.rank1` 293 -> 296,
  `select1` 467 -> 473, `forEach` 82 -> 85; `WindowFold.push` 149 -> 213, `_advance` 340 -> 382, `_cmb` (70) deleted;
  `WindowFoldUint32.push` 155 -> 192, `query` 251 -> 246, `_advance` 340 -> 355, `_cmb` (47) deleted. The "o1" stamp
  moves 6ea4a1c4 -> d5cc896d.
- Bytecode budget for the drain change, on top of the line above: `TimerWheel.drainDue` 327 -> 263, `_removeNode`
  288 -> 223; `HierarchicalTimerWheel.drainDue` 364 -> 301, `_removeNode` 307 -> 238; `CoarseTimerWheel._drainBucket`
  349 -> 290, `_removeNode` 368 -> 302. The new `_drainLive` of the three wheels is listed under `dropped` (not gated:
  it is cold). The "o1" stamp moves d5cc896d -> f66748f7.
- Bytecode budget for the stack overflow fix: `TimerWheel` `drainDue` 263 -> 300, `advance` 234 -> 250, `clear`
  12 -> 17; `HierarchicalTimerWheel` `drainDue` 301 -> 338, `advance` 350 -> 376, `clear` 12 -> 17; `CoarseTimerWheel`
  `_drainBucket` 290 -> 327, `advance` 138 -> 154, `clear` 29 -> 34, `peekNext` 10 -> 26. The new `_tornState` and
  `_peekTorn` are listed under `dropped`. Loop sums (limit 920): `TimerWheel` 801 -> 854, `HierarchicalTimerWheel`
  623 -> 660, `CoarseTimerWheel` 852 -> 889. The "o1" stamp moves f66748f7 -> 58302133.
- Bytecode budget for the `MinStack.push` fix: `MinStack.push` 159 -> 165; no other limit changes. The "o1" stamp moves
  58302133 -> 57c89bb2.

### Known issues

What was measured to still allocate in warm-up (other loops may too), minor GCs per 1e6 calls with TurboFan off
(`--no-turbofan`), 1 MB semi-space, darwin-arm64, Node v26.8.2 and d8 15.7.37, 2026-12-26 to 29 (the wheel readings are
from before the drain change under Changed):

- `HierarchicalTimerWheel` keeps its list cursor: drains Node 15-16, d8 11-12; cascades Node 8-16, d8 5-6. The list-cursor
  change is not made in this class, because it cost speed there (`LEDGER.md` A2, repository only).
- `query()` of `WindowFold` with fractional results and of `WindowFoldUint32` with results of 2^31 and up: Node 13-16
  (was 21-22 and 85), d8 10-12.
- With the clock past 2^31: `HierarchicalTimerWheel` Node 30-46, d8 22-35 (unchanged); `CoarseTimerWheel` Node 26
  67-69 (was 69-71), d8 51-52 (was 52-53). On d8 `CoarseTimerWheel` also reads 1 per window with mixed delays and
  with delay 5.
- The loops where a `drainDue` callback throws, per 2e5 calls: `TimerWheel` and `CoarseTimerWheel` 15-16 (was 24-25),
  `HierarchicalTimerWheel` 24-25 (unchanged).
- d8 only: `BitSet.nextSet` on a sparse set 4; `WindowFoldUint32` XOR `query()` 6-7; `RankSelect.select1` 11,
  `select0` 11-12; `EliasFano.access` 16-17, `nextGEQ` 44.
- With default flags too: `EliasFano.access` returning values of 2^31 and up read 15-16 on Node 26 on 1.14.0; on d8 it
  reads 0 in most runs with one object in the loop, and 11-12 with two in turn (2027-01-01). This change does not
  address it (`LEDGER.md` B3, repository only).

## [1.14.1] - 2026-12-26

Patch: two timing-wheel defects around `clear()`. `HierarchicalTimerWheel` could hang or lose a timer after `clear()`
with timers still pending, and `CoarseTimerWheel` could fire a timer too early after `clear()` inside a `drainDue`
callback. No method, type or export is added or removed. The roster stays at twenty-one.

### Fixed

- `HierarchicalTimerWheel`: after `clear()` with timers still pending, a timer scheduled later that moves to a finer
  level (a cascade; only timers scheduled 256 or more ticks ahead do) could be linked to itself. `drainDue()` then
  never returned, or timers never fired and stayed in `size`, shorter ones in the same slot too. Rarely, a timer fired
  too early. A small case: `schedule(0, 44)`, `clear()`, `schedule(0, 300)`, then drain and advance to tick 300.
  - Affected: every version from 0.10.0, which added the class, to 1.14.0. The two methods involved are the same in
    all of them; the failure was run on 1.14.0.
  - Not affected: a wheel that is never cleared, or cleared only when empty. `TimerWheel` and `CoarseTimerWheel` do
    not have this defect.
  - In older versions: create a new wheel instead of calling `clear()`, or `cancel()` every pending timer before it.
    Copy the ids first: `for (const id of [...wheel]) wheel.cancel(id)`; a `cancel()` inside `forEach` skips timers.
  - Cause: `_linkTail` labelled the node before it tested whether the stored list tail was live. `clear()` leaves old
    tails in place, and when the old tail was the node being moved, the node's own new label made it look live. The
    label is now written last. See `LEDGER.md` B5 and ADR 0015 (both repository only).
- `CoarseTimerWheel`: when a `drainDue` callback called `clear()` and then scheduled a timer, that timer could fire in
  the same drain instead of after its delay. Example: at tick 64, `clear()` and `schedule(2, 64)` in the callback fired
  timer 2 at once.
  - Affected: every version from 1.6.0, which added the class, to 1.14.0, by reading; the failure was run on the 1.14.0
    code. It needs a drain at a tick where a coarser level is due too (a multiple of 8), and a new timer that lands in
    that level's due bucket: 1402 of the 1126400 pairs of old tick 1 to 1024 and new delay 1 to 1100.
  - In older versions: after a callback has called `clear()`, schedule nothing until `drainDue` has returned.
  - Cause: `drainDue` kept using the tick it read at the start. It now stops when a callback has reset the clock. See
    `LEDGER.md` B6 and ADR 0022 (both repository only).

### Tests

- New `test/HierarchicalTimerWheelClear.test.js`: the case above and two larger ones, `clear()` inside a drain
  callback, one case for each of the six ways a timer can move down a level, and a seeded random run against a plain
  `Map` model. Every case runs in a child process with a time limit, so a hang is a failure. The old order of the two
  steps is a must-fail control.
- `npm run torture`: new lane `HierarchicalTimerWheel clear-cascade` (50 lanes, was 49). It pins how many moved timers
  met their own stale tail, and fails on the old code at its first step.
- New `test/CoarseTimerWheelClear.test.js`: directed cases, the full grid of the pairs above, and a seeded random run
  against a plain `Map` model, with the old code as a must-fail control.
- Bytecode budget: `CoarseTimerWheel.drainDue` 148 -> 163 (the new check). `HierarchicalTimerWheel._linkTail` stays at
  147, and no other limit changes. The "o1" stamp moves 7fd5aa10 -> 6ea4a1c4.

## [1.14.0] - 2026-12-26

Minor: new generators in `RandomSet`, `AliasTable` and `Reservoir` (a given seed draws a different sequence than in
1.13.x; engine 910a369), and the `CuckooMap` heap-number fix listed under Fixed, with the limits listed under Known
issues (engine 56424b2). No method, type or export is added or removed. The roster stays at twenty-one. The released
`O1.js` differs from the gated build b4b1161 (sha256/8 86cbccd3) only in the `VERSION` string and in comments (now
7fd5aa10).

### Changed

- Seeded sequences of `RandomSet`, `AliasTable` and `Reservoir` differ from 1.13.x for the same seed, also when no
  seed is passed. Pin `~1.13` to keep the old ones. `AliasTable.seed` and `Reservoir.seed` still return the caller's
  seed (uint32).
- Each of the three mixes its seed once in the constructor (fmix32 with a constant of its own). `RandomSet` and
  `AliasTable` advance a 32-bit LCG once per draw with a new multiplier; `Reservoir` uses xoroshiro64* (Blackman and
  Vigna).
- Bytecode budget (`test/budget/limits.json`, bytes): `RandomSet.sample` 83 -> 90 and `removeRandom` 135 -> 142,
  `Reservoir.add` 181 -> 347 and `reset` 15 -> 23 (the new generators); `CuckooMap._h1` and `_h2` 22 -> 216, `_evict`
  245 -> 484, `_cuHash` (103) gone (the hash is written out). Every other limit is unchanged. The "o1" stamp moves
  047d36ab -> 4555bcfb -> 86cbccd3 -> 7fd5aa10; the last step is the version string and comments.

### Fixed

- `AliasTable` and `RandomSet`: consecutive generator words were correlated. In 1.13.3 the worst `AliasTable` accept
  error (absolute, any column and threshold) is about 15% at 2^20 outcomes (a count on the old multiplier), and about
  60% at 2^22 and 98% at 2^26 (computed once).
- `Reservoir`: in a long stream some slots could never be overwritten.
- All three: seeds q and q + 1 gave mostly the same first draw. With one seed and one size, `RandomSet` and `AliasTable`
  picked the same first index, and each later `AliasTable` column was every second `RandomSet` draw.

  Counts, 1.13.3 (047d36ab) -> new build, from `.handoff/archive/1.14.0/sampler-1140/h1/` (repository owner only; the
  new values were logged on d6457164, and the landed build draws the same):

  - worst deviation from an expected 2048 of 4096 words, 533 -> 2: `AliasTable` accepts at accept probability 0.5, and
    `RandomSet` next draws landing in the lower half (2^20 entries, 256 columns / members checked each);
  - `Reservoir` with k = 64, slots that a new item could never overwrite: 32 of 64 at 2^33 items seen and 60 of 64 at
    2^36 -> 0;
  - equal first draws for seeds q and q + 1: `AliasTable` 0.9612 -> 0.0083, `RandomSet` 0.9612 -> 0.0100, `Reservoir`
    0.9993 -> 0.4890; `AliasTable(q)` against `RandomSet(q)`: 1.0 -> 0.0083. By pure chance: 0.01 for the 100-entry
    classes, 0.5 for the `Reservoir` lane.

  `test/SamplerGates.test.js` gates the deviations (<= 8) and the shares of equal first draws (<= 0.02; 0.46 to 0.54) by
  threshold, and the `Reservoir` slots exactly.
- `CuckooMap` made heap numbers in optimised code, on Node and on pointer-compressed V8 (the build type Chrome and
  Electron use). Published 1.13.3 has this defect; it is fixed in this release. Results were correct. Earlier
  versions were not measured. A large number here is one outside [-2^31, 2^31) on 64-bit Node, or outside
  [-2^30, 2^30) on pointer-compressed V8. In 1.13.3 these cases allocate:
  - on both: `get`, `has`, `set` and `delete` of a large negative key, on every call;
  - on both: a `set` that moves other entries (an eviction), when a moved key is large or a moved value is
    fractional;
  - on pointer-compressed V8 only: a loop of `delete` + `set`, with small keys too.

  The hash is now written out in `_h1`, `_h2` and `_evict`, so only a bucket index is returned, and four unary `+`
  keep the key, the moved key and the moved value as plain doubles. Results, public API, slot layout and seeds are
  unchanged. `_cuHash` is gone. Speed was not compared. See `LEDGER.md` B1 (repository only) and ADR 0017.

### Tests

- New `test/CuckooMapAlloc.test.js`: on Node, large negative keys and evictions with fractional values make at most 2
  minor GCs per window of 1e6, with a box control and a 1.13.3-hash control.
- New `test/CuckooMapHashQa.test.js`: every edge key (0, -0, the neighbours of 2^31 and 2^32, 2^53 - 1, both signs) is
  moved by an eviction in both directions, then found, updated and deleted, against a `Map` and a BigInt hash model.
  A forced re-seed keeps -0, infinities and fractions.
- New `test/D8LaneNatural.test.js`: checks the natural-tier part of the d8 lane with a fake d8.
- `npm run torture:d8`: the CuckooMap Smi-seed inlined window is replaced by four natural tier-up runs of the new
  `test/d8/cuckoo-nat.mjs` (default flags and inlining off, each with a Smi and a non-Smi seed: delset, rest, neg,
  evict).
- `npm run torture:controls`: two new must-fail arms, `d8-oldevict` and `d8-oldhash`.

- `npm run budget` (repo tooling): the `o1` stamp in `test/budget/limits.json` is now checked against the `O1.js`
  the tool measures. A stale stamp fails `--gate-only` (exit 1) and is a `WARN` on the full run and under
  `--report` (exit code unchanged); a missing or malformed stamp is `NO-VERDICT` (exit 2), and `--gate-only` with
  `--report` is refused (exit 2). README and llms.txt describe it. No `O1.js` change.
- New `test/UnionFindDepthBound.test.js`: every sampled tree depth stays <= floor(log2 n) under seeded random
  unions, with and without interleaved finds, and the binomial build reaches depth k exactly at n = 2^k for k = 1..20.
- New `test/WindowFoldCombineBound.test.js`: at most 2 combines per `push` and 1 per `evict` (`WindowFold`,
  `WindowFoldUint32`), and 2 per `WindowFoldUint32.query`; each maximum is reached, never exceeded.
- New `test/BucketQueueDialBound.test.js`: Dial on `BucketQueue` equals a naive Dijkstra, and 0-1 BFS on
  `RingDeque` for weights {0, 1}; with every insert within k of the cursor, an `extractMin` examines at most
  k + 1 buckets, and a path graph reaches k + 1.
- New `test/SamplerGates.test.js`: accept counts, dead `Reservoir` slots, neighbouring seeds, the next draw in the
  lower half, and the mixed start words, on the landed classes against independent replicas.
- New `test/SamplerMaglev.test.js`: under `node --no-turbofan`, `RandomSet`, `AliasTable` and `Reservoir` draws make no
  heap numbers, with a box control and a uint32-state control.
- New `test/SamplerDocNumbers.test.js`: pins the sampler figures the docs print as gated or as a formula.
- `test/Reservoir.test.js` and the d8 sampler windows replay the new generators; `test/d8/seeds.mjs` picks seeds by the
  mixed state word.
- Torture: 49 lanes (was 46); the three new ones are `Reservoir.add` fill, second word and a seen count of 2^40.
- Smaller test edits: `BitSet` type and out-of-range assertions, a field-name guard in the WindowFold parity tests, the
  last `CuckooMap` stamp slot, and wheel throw lanes that fail when a callback error is swallowed.
- `npm test`: 1250 / 1250 (was 1153 at 1.13.3).

### Docs

- Samplers: the `AliasTable` accept error is now stated (about 0.090% at 2^20 outcomes and 0.32% at 2^22; about 4.2% at
  the 2^26 cap, computed, not gated), and the index bias (between two members at most 1 / floor(2^32 / n): about 0.023%
  at 1e6, about 1.6% just under 2^26).
- Samplers: seed advice rewritten for mixed seeds. Withdrawn: "exact uniform" for `Reservoir`, and "negligible" for the
  `RandomSet` index bias (by the formula it is 100% for most sizes above 2^31).
- Credits and references: Walker's alias method with Vose's O(n) build; Algorithm R by Alan Waterman, described by
  Vitter (1985); Lemire (interval map), Briggs and Torczon (`SparseSet`), Tarjan and van Leeuwen (`UnionFind`).
- ADR 0011, 0020 and 0026 carry dated amendments; ADR 0001 and 0007 gain a reference line.
- UnionFind: a single `find` is worst-case O(log n), at most 31 links (README, llms.txt, GUIDE.md, ADR 0007
  amendment; was "O(depth)"). The amortized alpha(n) guarantee is unchanged.
- BucketQueue: the Dial scan bound (at most k + 1 buckets per `extractMin` when every insert is within k of the
  cursor) is stated in llms.txt, GUIDE.md and an ADR 0013 amendment.
- README: the `o1` budget stamp names the `O1.js` the limits apply to.
- GUIDE.md (repository only): member sections for CoarseTimerWheel, WindowFold, RankSelect, EliasFano,
  Reservoir and WindowFoldUint32; the bench highlights table is marked as a snapshot of an earlier ten-member
  run, and the cell count reads 168.
- README and llms.txt: the `forEach` / `drainDue` zeros assume a hoisted callback that V8 inlines.
- README: `npm run bench` runs 168 cells (was "112"); the D3 / D5 / D6 tables are named as the ten-member snapshot; the
  0 B/op sentence under D6 names Node.
- llms.txt: the `torture:controls` line says the pause control must still pass, and the CoarseTimerWheel witness
  entry gives the sweep (1e4 to 1e6) and gate window (from 1e5) that `test/witness.mjs` uses.
- GUIDE.md (repository only), not recorded before: a Recipes section (deadline on read versus a wheel;
  `TimedFlags`, `TimedOwnerFlags`, `TimedBitSet`, `TimedPool`; expiring reactive values with lite-signal), and
  the SlotPool roadmap placeholder is gone (ADR 0021).

### Known issues

- `RandomSet.sample`: with more than 2^31 members it can allocate (1.13.3 does too).
- Reading a fractional number back can allocate one number per call (`CuckooMap.get`, `RingDeque.popFront`,
  `MinStack.pop`, `RingLog.newest`, `SparseTable.query`, `Reservoir.get` were seen to; `LEDGER.md` B3). Of these, only
  `CuckooMap.get` was measured with whole numbers outside the small-integer range; it allocates there too.
- `CuckooMap`, with the fix above, can still allocate. On both engines:
  - `get` of a value outside the small-integer range (a fraction, a large number, `-0`, an infinity), one number per
    call in the loops measured (`LEDGER.md` B3, cause unknown);
  - a large key, or a large or fractional value, that the calling loop computes or reads from a `Float64Array`;
  - `forEach` with a callback V8 does not inline.

  Also: warm-up (Maglev) code still allocates for large negative keys and for evictions that move large keys or
  fractional values, and the re-seed allocates its snapshot arrays by design. Not run inside Chrome or Electron.

  An earlier text of this entry, in the repository but in no release, said that Node is not affected by the 1.13.3
  defect. That was wrong.

## [1.13.3] - 2026-12-10

Patch: the three timing wheels' `drainDue` throw contract and nested-drain guard (engine 06fadbb; tests 775b6be and
bf5dccb; budget 08314b6; docs 83d615f). No public API change (no new method, type or export). The roster stays at
twenty-one. The released `O1.js` differs from the reviewed and gated build of that change (bf5dccb, sha256/8
69c53ea5) only in the `VERSION` string and the version in its header comment (now 047d36ab).

### Fixed

- `TimerWheel`, `HierarchicalTimerWheel`, `CoarseTimerWheel`: `drainDue(fn)` throw contract. When a callback
  throws, the error propagates unchanged (same identity), the throwing timer counts as fired, and the due timers
  the drain had not reached yet are restored, in front, so the next `drainDue` fires them; nothing stays stranded
  and `size` stays exact (1000 throw / recover cycles leave `size === 0`). Until that re-drain, `advance()` throws
  `[lite-o1]` (the restored timers are still due). Previously the rest of that drain's due timers were left unfired.
  `CoarseTimerWheel`: "first" means first in its own due list -- a restored coarse remainder fires after a new
  level-0 timer of the same tick (finest-first, unchanged).
- Nested-drain guard, all three wheels: a `drainDue` called from inside a `drainDue` callback throws `RangeError`
  (`[lite-o1] <Wheel> drainDue() while an earlier drain is unfinished`) when it finds a timer due while the outer
  drain still has un-fired timers (e.g. `schedule(id, 0)` in any callback but the last; on `CoarseTimerWheel` also a
  coarser bucket due at the same tick that the outer drain has not reached, while the bucket being fired still has un-fired timers -- from that bucket's last callback the coarser bucket drains normally); when that error leaves the callback,
  the outer drain's remainder is restored, so the next `drainDue` fires it plus the new timer. A nested `drainDue`
  that finds nothing due is a no-op, and one called from the last pending timer's callback drains normally.

### Changed

- Bytecode budget (`test/budget/limits.json`): `TimerWheel.drainDue` 235 -> 322, `HierarchicalTimerWheel.drainDue`
  277 -> 364, `CoarseTimerWheel._drainBucket` 253 -> 340. Reason: the entry guard and the try / catch restore.
  All three stay below 460; the hot inlining edges are kept (same edges before and after on all three drivers).
  Every other method's budget is unchanged. `npm run budget`: 21 / 21 members within, 0 over, 43 / 43 controls
  held (each limit minus 1 reads OVER, so every limit equals the measured length).
- `test/budget/limits.json` "o1" stamp b13750d4 -> 047d36ab. 08314b6 measured the three limits above on the
  06fadbb build (69c53ea5) but left the stamp at b13750d4; the release stamps the build it ships (69c53ea5 plus the
  version lines = 047d36ab). No member limit moves after 08314b6.
- No speed claim: the drainDue cost of the guard and the try / catch is not measured (statistical tier; no timing
  A/B was run).
- Docs (README, GUIDE, llms.txt, O1.d.ts, ADR 0014 amendment, ADR 0015, ADR 0022): the throw contract and the
  nested-drain guard; the earlier statements that a throw abandons the rest of the drain are corrected.

### Tests

- New `test/WheelDrainThrow.test.js`: 31 tests (10 per wheel: throw on first / last, delay-0 reschedule, clear +
  repopulate, nested drain, nested no-op, retention (1000 cycles), a seeded fuzz with throws over 200 seeds x 300
  ops, a no-throw parity digest against the pre-change golden; plus the CoarseTimerWheel cross-level case).
- +5 wheel tests (`TimerWheel.test.js` +1, `HierarchicalTimerWheel.test.js` +2, `CoarseTimerWheel.test.js` +2):
  clear() + refill inside a drain callback, throwing and non-throwing.
- New `test/WheelDrainNestedQa.test.js`: 9 tests, the nested-drain boundary suite. `TimerWheel` and
  `HierarchicalTimerWheel` (2 each): a nested `RangeError` caught inside a callback lets the outer drain go on;
  a nested drain from the last callback drains normally. `CoarseTimerWheel` (5, a tick with level-0 and level-1
  timers due): the nested guard from a level-0 and from a level-1 callback, a nested drain from the last level-0
  callback (the level-1 bucket drains inside it), a level-1 no-op, and a level-1 throw after a delay-0 schedule.
  `npm test`: 1153 / 1153 pass, 0 fail (was 1108 at 1.13.2).
- `npm run torture`: 43 -> 46 lanes, all 0 B/op (new: 'TimerWheel throw', 'HierarchicalTimerWheel throw',
  'CoarseTimerWheel throw'; scavenge lanes 0, 0 minor GCs per window of 200000 calls each); leak size 0/0,
  findings 0, gc major 0.
- `npm run torture:controls`: new wheel-throw arm (`LITE_O1_TORTURE_BREAK=wheel-throw`, a fresh Error per op in
  the three throw lanes) must fail the gate; controls print `ok`.

## [1.13.2] - 2026-12-09

Patch: `CuckooMap.clear()` is an epoch bump (O(1), with one O(capacity) refill per 65535 clears; engine commits 81be17b
and 38e26e4). No public API change (types, results, iteration order, seeds, re-seed behaviour and errors are
unchanged). The roster stays at twenty-one. The released `O1.js` differs from the reviewed and gated build of that
change (a6414f3, sha256/8 c461f320) only in the `VERSION` string and the version in its header comment (now b13750d4).

### Changed

- `CuckooMap` storage: the `Uint8Array` occupancy column is replaced by a `Uint16Array` stamp column (private
  `_stamp`) and a private `_epoch` (starts at 1). A slot is live iff `_stamp[i] === _epoch`; an insert writes the
  epoch, `delete` writes the dead stamp 0 (no tombstone). Emptiness is still never a 0 key or value (key 0 stays
  legal). The two `Float64Array` columns are unchanged. Bytes per slot 17 -> 18 (1 + 8 + 8 -> 2 + 8 + 8);
  DETERMINISTIC: `test/CacheTier.test.js` pins the size model (touched bytes 10 x slots at n = 2^10; allocated
  bytes equal the typed-array byte sum, 18 x slots).
- `CuckooMap.clear()` bumps the epoch and resets the size; no slot is written, and the key / value
  columns stay as they are (unreachable: every read compares the stamp first). The epoch stays in [1, 65535]: the
  clear that would pass the bound refills the stamp column with 0 and restarts at 1. clear() is an O(1) epoch bump;
  one O(capacity) stamp refill per 65535 clears, reachable through the public API. Both branches allocate 0 bytes (the
  refill is in place). The re-seed is unchanged: still the only allocating `set` path and still O(capacity).
  DETERMINISTIC: gated in `npm test` by `test/CuckooMapStamp.test.js` (a non-wrap `clear()` leaves the stamp, key and
  value columns element-equal, so zero slots are written, and moves the epoch by exactly 1; the forced wrap leaves no
  stale entry) and in `npm run torture` by the lanes 'CuckooMap clear' (it crosses the wrap: 12 refills fall inside the
  measured windows) and 'CuckooMap clear wrap' (0 B/op, exact hit pins). CuckooMap is not in the clear()-invariance
  witness set of the benchmark kit (`CLEAR_WITNESS` in `benchmark/Matrix.mjs`, asserted by `test/Bench.test.mjs`), and
  `npm run witness` has no CuckooMap `clear()` lane; its epoch-bump clear is gated by those tests, not witnessed.
- No speed claim. The lookup cost of the stamp compare against the old byte test is not measured. It is a
  STATISTICAL claim and waits for the hosted A/B gate (`@zakkster/lite-ab-gate`, not adopted yet).
- Docs: README and llms.txt now describe the stamp column and the epoch-bump `clear()` (was: an occupancy byte
  and an O(capacity) fill), and their torture lane count (41 -> 43), test count and script lists are corrected.
  GUIDE.md: the emptiness sentence now names the stamp (GUIDE states no `clear()` cost).
  `O1.d.ts`: two comments only, no type changed. ADR 0017 gains two dated addenda (2026-12-08, 2026-12-09) and corrects
  its storage sentence. ROADMAP section 9: the heading tag, the P1 row and the P1 section record the landing and what
  each proposed gate became.

### Gates

- `npm run budget` limits raised on purpose (DETERMINISTIC; node v26.8.2). Bytes of bytecode, old -> new: `has`
  292 -> 353, `delete` 198 -> 217, `clear` 24 -> 57, `forEach` 68 -> 77, `_evict` 231 -> 245. Reason: the stamp
  compare plus one `_epoch` load; `clear` gains the wrap branch. `_h1`, `_h2`, `_cuHash` and `_cuFmix32` measure
  equal (22, 22, 103, 70).
- `test/budget/limits.json` "o1" stamp 464b2d47 -> 4ddffd20 (81be17b) -> c461f320 (38e26e4) -> b13750d4 (the version
  lines); no member limit moves after 81be17b.
- `npm run torture`: 43 lanes (was 41), all 0 B/op: new 'CuckooMap clear' and 'CuckooMap clear wrap'.
  `npm run torture:controls` gains step 9: `LITE_O1_TORTURE_BREAK=cuck-clear` arms the two lanes and the run must exit
  non-zero.
- New tests (DETERMINISTIC): `test/CuckooMapStamp.test.js` (18 cases), `test/CuckooMapStampParity.test.js` (9 cases:
  48 traces x 4000 steps = 192,000 ops against the pre-change class copied verbatim, plus a public-wrap trace),
  `test/CuckooMapStampQa.test.js` (27 cases, the boundary suite) and `test/CuckooMapStampU16Qa.test.js` (16 cases,
  the Uint16 wrap suite). `npm test`: 1108 tests (was 1037 at 1.13.1).
- `benchmark/CacheTier.mjs` (repo-only): the CuckooMap size model is now touched bytes per slot 9 -> 10 and
  allocated bytes per slot 17 -> 18, for future runs. The published cache-tier table measured the 1.13.0 build and
  stays a run record: no cell and no run-record text is edited.
- `benchmark/Matrix.mjs` (repo-only): the recorded reason CuckooMap is outside `CLEAR_WITNESS` now reads "clear() is
  an O(1) epoch bump with one O(capacity) refill per 65535 clears, not a pure counter reset on every call" (was: "an
  O(capacity) occupancy fill"). The set stays at four members.

### Tooling

- devDependency `@zakkster/lite-utils` `^1.4.1` (was `^1.1.2`).
- Repo-only code that reads CuckooMap's private columns follows the rename `_occ` -> `_stamp` / `_epoch`:
  the demo (`demo/index.html` and `demo/kernels.mjs` treat a slot as live iff its stamp equals the epoch;
  `demo/Demo.test.mjs` gains a case that fails on a stamp-truthiness read), `benchmark/Dimensions.mjs` and
  `test/perf/PerfGate.test.mjs` (byte counters).
- `npm run audit:import` (repo-only tooling, not in the published package): runs `import-audit` on `O1.js` and
  checks the `"sideEffects": false` claim, with four must-fail controls (see ROADMAP section 3.6 and the header of
  `test/audit/import.mjs`). DETERMINISTIC; its own script, NOT part of `npm test` or `npm run verify`.

## [1.13.1] - 2026-12-08

Patch: documentation and repo-only tooling. No public API change; the only `O1.js` changes since 1.13.0 are the
`VERSION` string and the version in its header comment. The roster stays at twenty-one.

### Added

- `npm run bench:tiers` (repo-only `benchmark/CacheTier.mjs`; not in the published package, not part of `npm test`
  or `npm run verify`). It reports a sequential lane and a random lane for SparseSet `has`, UnionFind `find`,
  CuckooMap `has`, BitSet `test` and RankSelect `rank1` over a fixed x4 ladder of working-set size targets (16 KiB to
  256 MiB, `--deep` adds 1 GiB and runs 2^21 ops per rep), median of 9 reps of 2^20 ops with min / max / first rep, each point labelled
  L1 / L2 / L3 / DRAM from cache sizes read from the host (`unknown` when unreadable). REPORTED tier: it gates
  nothing and has no threshold.
- `test/CacheTier.test.js`: gates the deterministic properties only (the key stream, the tier labeller against
  supplied cache sizes, no scavenge over two 2^20-op windows and no retained bytes in the timed kernels, the
  structural row fields against an injected clock, the package.json script pins). No timing threshold.
  `npm test`: 1037 tests (expected by count: 969 + 68).
- README ("What the witness does not show: memory tiers") and llms.txt: one measured cache-tier table from the
  reference host -- per member and working-set size, sequential and random lane, both curves of the run printed
  side by side (nothing averaged), with reading notes. Measured 2026-12-08T00:17Z on an Apple M4 Pro (performance
  class L1d 128 KiB, L2 16 MiB per 4 cores; efficiency class L1d 64 KiB, L2 4 MiB; no L3), Node v26.8.2,
  `benchmark/CacheTier.mjs` sha256 prefix `c5f14d96`, 2 curves in one lock hold, median of 9 reps of 2^20 ops per
  point, 1-minute load 2.00 at the start against an idle baseline of 1.34 (the host lock judged the host QUIET at
  the start; curve 1's own start check listed one other node process at 16.7% CPU; taken without the lock's
  `--strict` mode). On that run the random-lane median grew 13.3x to 13.6x (SparseSet `has`) and about 7x
  (UnionFind `find`) from the 16 KiB row to the 256 MiB row (ratios from the unrounded medians) while the
  sequential lane stayed level. REPORTED tier: a measurement on that host, gating nothing.

### Changed

- README and llms.txt: a disclosure that the O(1) witness checks the constant in operation count, not equal wall
  time per op at every size, with the memory-tier tool described. The wording "witnesses its constant" is
  unchanged and is now scoped by that disclosure.
- GUIDE.md: the same disclosure under "The one question every member answers", and the `npm run bench:tiers` line
  in its script list.
- `O1.d.ts` (comments only; no type changed): the `BitSet` class comment and the comments of `and` / `or` / `xor`
  / `andNot` and of the seven two-set methods now state or point to the exception documented in 1.13.0: when
  `other` is not a BitSet and `String(other)` itself throws, that error is thrown instead of the `[lite-o1]`
  RangeError (a Proxy that throws during the check propagates its error the same way). The four bulk-op comments
  now name the non-BitSet case too.
- README and llms.txt, the reading notes under the cache-tier table: the CuckooMap note now says the run does not
  separate the last two of the three named lane differences (the tool's key-generation lanes measure the first
  one alone), and the curve-to-curve and smallest-to-largest ratios are marked as computed from the unrounded
  medians. No table cell and no run-record text changed.
- llms.txt "Memory tiers": two sentences the README already had -- the relation to benchmark dimension D4
  (NOMINAL cache bands from fixed byte thresholds) and that the tool's output is marked PRELIMINARY unless the
  caller passes `--host-quiet` or sets `LITE_O1_HOST_QUIET=1`.

## [1.13.0] - 2026-12-07

Nine new `BitSet` methods (relations, counts, reverse cursor). Public API otherwise unchanged; the roster stays at
twenty-one. Minor (additive).

### Added

- Seven two-set methods on `BitSet`, all read-only and 0 B/op (DETERMINISTIC: torture lanes, below):
  `intersects(other)` (some bit set in both), `isSubsetOf(other)` (every bit set here is set in `other`),
  `equals(other)` (exactly the same bits), `intersectionSize(other)` (|this AND other|), `unionSize(other)`
  (|this OR other|), `differenceSize(other)` (|this AND NOT other|) and `symmetricDifferenceSize(other)`
  (|this XOR other|, the Hamming distance). The three relations are summary-guided with early exit (they descend
  the summary levels only where the summaries allow and stop at the first deciding word); the four counts are one
  flat popcount pass over the data words with no temporary set. Worst case is O(words): these are part of the
  disclosed O(words) co-headline, not of the per-bit O(1) claim. A non-BitSet or a capacity mismatch throws
  RangeError `[lite-o1]` through the same check as `and` / `or` / `xor` / `andNot`, before anything is read.
- `BitSet.lastSet()` / `BitSet.prevSet(from)`: the mirror of `firstSet` / `nextSet`, worst-case O(1) via the
  summary. `from` is inclusive; a bad `from` (including `from >= capacity`) returns -1 and never throws.
- `O1.d.ts` declares the nine methods.
- Documented (no code change): when `other` is not a BitSet, the error message is built with `String(other)`; if
  that conversion itself throws (`Object.create(null)` gives a TypeError, an object whose `toString` throws gives
  the caller's own error), that error is thrown instead of RangeError `[lite-o1]`. It is pre-existing and covers
  the seven two-set methods and the four bulk ops (`and` / `or` / `xor` / `andNot`). A Proxy that throws during the
  check (a throwing trap, or a revoked Proxy) propagates its error the same way. Still fail closed: no answer is
  returned and nothing is written.

### Tests

All figures: node v26.8.2 darwin-arm64, 2026-12-07.

- New `test/BitSetB6a.test.js` (30) and `test/BitSetB6aQa.test.js` (34). DETERMINISTIC. The first: a differential
  against a naive Uint8Array reference (9 sizes x 8 x 8 operand kinds = 576 pairs x 7 methods = 4,032 checks, plus
  504 self-alias checks, 0 mismatches), exhaustive `prevSet` at every `from` for n <= 32769, 14 bad `from` values
  returning -1, element-read bounds through counting Proxies (`prevSet` <= 3 / 5 / 7 / 38 and `lastSet` <= 4 / 5 /
  5 / 37 reads at n = 1025 / 32769 / 2^20+1 / 2^25; at 2^20+1 `intersects`, `isSubsetOf` and `equals` on a one-bit
  set (against a one-bit or a full set) read <= 16 elements where a flat body reads 65,538) and must-fail controls;
  26 of its 30 tests fail on the 1.12.2 `O1.js`. The second (qa): structured sets at 2^25 that catch an ascending
  `_lastWordTo` top scan (it passed the 30 tests, the torture lanes and the d8 window) and the "equal summaries,
  one differing data word" case; 0 of its 34 tests pass on the 1.12.2 `O1.js`. `npm test`: 969 tests, 969 pass (was
  905; +30, +34).
- torture: 41 lanes (was 30), all 0 B/op (DETERMINISTIC). The 11 new BitSet lanes: the seven two-set methods on
  data words >= 2^31, "prevSet 2^16 walk", "lastSet 2^16 widths", "prevSet/lastSet 2^20+1" and
  "prevSet/lastSet 2^21 raw summary bit 31". New answer pin (b6Hit=7326000, b6Miss=0) and a reverse-cursor
  retention gate (2e6 `lastSet` / `prevSet` calls, heap growth < 1 MiB). The B6a calls also run inside the phase-2b
  maxMajor-0 window. GATE line `gc major=0 minor=0`.
  A review mutant dropping the six summary-level `| 0` survives Node's default-flag torture child by design (the
  helpers inline there); it shows only in a scav child run with inlining off (REPORTED review probe: 14-15 and
  91-92 scavenges vs 0), which is not a committed gate.
- torture harness fix (phase 2b; `test/torture.mjs` only). Before it, the maxMajor-0 window failed about 1 run in
  30 with `gc major=1` (also on the 1.12.2 files): the harness's closure accumulator `SINK` left int32 and boxed a
  HeapNumber per `+=`, 10-20 scavenges inside the window. Three changes: `SINK` stays int32 at 14 sites,
  `Math.imul` for 6 in-window scramble products, and `gc()` plus a 50 ms awaited settle before
  `GcProfiler.start()`. After: 60 of 60 traced runs exit 0 with no major GC and 0 scavenges inside the window
  (host load1 1.40-5.12, shared host, REPORTED); undoing the `SINK` change brings 9 scavenges back; the `major`
  control arm still exits 1. The GATE line's `sink=` now prints 414925722 (was a value past int32). Residue
  (REPORTED, mechanism INFERRED, accepted by the maintainer, not gated): three window blocks still allocate
  one-time young garbage (BucketQueue 0.46 MB, HierarchicalTimerWheel 0.62-0.65 MB, CoarseTimerWheel 0.52-0.54 MB;
  whole window about 2.8 MB vs about 50 MB before), from inside `O1.js` methods during their first, unoptimized
  calls; doubling the cycle counts does not grow it. Inferred cause: `Uint32Array` loads of the 0xFFFFFFFF NIL
  sentinels boxing below the optimizing tiers. `minor > 0` on the GATE line is the harness-regression signal.
- `npm run budget` (DETERMINISTIC, outside `npm test` / `verify`): 11 new BitSet limits, each the measured
  bytecode length with no headroom; the 17 existing BitSet limits are unchanged; `O1.js` stamp acbfe0be; BUDGET
  ok, controls 43 of 43 held. The reasons:
  - `intersects` 271 B: three nested ctz32 loops over `_s3` / `_s2` / `_s1` plus the data AND, early exit.
  - `isSubsetOf` 319 B: a `m & ~other` reject at every level before descending.
  - `equals` 296 B: an int32 summary-word compare at every level, then the data word compare.
  - `intersectionSize` 77 B, `unionSize` 77 B, `symmetricDifferenceSize` 77 B: one flat pass, popcount of
    `x & y` / `x | y` / `x ^ y`.
  - `differenceSize` 79 B: one flat pass, popcount of `x & ~y` (the extra NOT is +2 B).
  - `lastSet` 67 B: `_lastWordTo(words - 1)` plus the msb of the int32-aliased word.
  - `prevSet` 157 B: `nextSet`'s guard line, an inclusive from-word mask and the `_lastWordTo` fallback.
  - `_lastWordTo` 446 B: the reverse summary descent (s1 mask, s2 climb, s3 climb, <= 31-word top scan); mirrors
    `_firstWordFrom` (427 B) plus the `| 0` int32 aliasing and the `b !== 0` strictly-below guards.
  - `_bitsetMsb32` 21 B: `31 - Math.clz32(x)`, within every inlining limit (TurboFan small <= 30, Maglev
    small <= 27).
- `npm run torture:d8` (pointer-compressed d8, DETERMINISTIC): a new 'bitset' window feeds band-valued (>= 2^30)
  helper arguments at every summary level. Inlined it reads 0 scavenges per 1e6 ops (gate <= 2); with
  `--no-turbo-inlining` it reads 2561 (blindness floor >= 2: the window can see a box). Review mutants read 66, 137
  and 354 in the inlined window and each fails the gate.
- type tests: 9 positives and 19 `@ts-expect-error` teeth for the new methods.

## [1.12.2] - 2026-12-06

Patch: `WindowFold.push` no longer boxes the kept accumulator (A7-WFP; the only `O1.js` code change
since 1.12.1). Public API unchanged; the roster stays at twenty-one.

### Fixed

- `WindowFold.push` no longer boxes a HeapNumber per push when MIN / MAX KEEPS the accumulator (A7-WFP). `push` now
  re-reads `v` from its Float64Array slot before `_cmb`, so the select stays Float64; before, the select joined a
  Float64 field with the tagged parameter `v`, the phi went Tagged and the kept arm boxed a HeapNumber, 16 B on
  Node (data-dependent: MIN on ascending data and MAX on descending data, not MIN-specific), and every non-Smi SUM
  / PRODUCT result also boxed when `push`'s code was shared across ops. `push` bytecode is unchanged at 149 B
  (budget limit unchanged). Public API and results are unchanged. alloc-per-op (lite-utils 1.1.2, node v26.8.2
  darwin-arm64, 2026-11-26, 1 run, shared-feedback bench, PRELIMINARY host, REPORTED): push MIN fractional 15.98 ->
  0.01 B/op, MAX descending 15.98 -> 0.00, SUM fractional 8.01 -> 0.00. Residual: a fractional value the caller
  computes fresh and passes to a `push` that V8 does not inline is boxed by the caller at the call.

### Tests

- New `test/WindowFoldPushParity.test.js` (5): live `push` vs the HEAD (pre-A7) push body over 4 ops x 64 traces x
  3000 steps (subnormals included), the 2^53 position ceiling, and must-fail controls M1-M3.
- New `test/WindowFoldPushBoundary.test.js` (7, qa): position-wrap matrix at 2^30 / 2^31 / 2^32 / 2^53 - 2^13,
  ceiling crossing with evicts, a value matrix (Smi edges, subnormals, +/-0, +/-MAX_VALUE, +/-Infinity, bad values),
  capacity N-1 / N / N+1, kept-accumulator windows checked against a closed-form answer, re-entrancy from forEach,
  and coercion traps (Number objects, valueOf / toString, Proxy) rejected with state untouched.
- torture scavenge lane: new gated lane WindowFoldMinFracPre (MIN over pre-boxed fractional values) reads 0 and 0
  in 3 of 3 runs (15-16 before A7-WFP, so it has teeth). WindowFoldMinFrac stays REPORTED, relabeled KNOWN
  CALL-BOUNDARY: 30-31 -> 15-16 minor GCs per 1e6 calls; what remains is the harness step's own fresh fractional
  double boxed at the real (non-inlined) `push` call. 30 lanes (was 29). Host: node v26.8.2 darwin-arm64,
  2026-11-26, 3 runs each, PRELIMINARY (shared host), REPORTED tier. `npm test`: 905 tests.
- devDependency `@zakkster/lite-utils` `^1.1.2` (was `^1.0.0`); `dependencies` stays empty.

## [1.12.1] - 2026-11-18

Patch: `WindowFold.query()` no longer boxes a HeapNumber per call (the only `O1.js` code change since 1.12.0).
It carries the test and tooling work since 1.12.0: the BitSet differential lane and gap pins, the torture
scavenge lane and d8 lane, and the `npm run budget` bytecode gate. Public API unchanged; the roster stays at
twenty-one.

### Fixed

- `WindowFold.query()` no longer boxes a HeapNumber per call (A6). The rare-branch `this._cmb(...)` calls
  (reverse and merge jobs) sit below V8's min_inlining_frequency, stay real calls and return a boxed double;
  that merged with the idle path at `query()`'s return, so the idle result boxed too. The combine is now inlined
  in `query()` only (`_cmb` stays for `push` / `_advance`). Measured on node v26.8.2: the SUM lane read 2 and 15
  minor GCs per 1e6 calls (two windows) before, 0 and 0 in 3 of 3 round-2 torture runs after, and the burst-close
  verify scav max read 0. Public API and results are unchanged: the new parity test compares 768,000
  queries against the pre-A6 reference body (8a710fdb) with 0 mismatches. Residual: a `query()` that is not
  inlined into its caller boxes its non-Smi return once per call.

### Tooling

- devDependency added: `@zakkster/lite-utils` `^1.0.0` (`dependencies` stays empty; `files[]` unchanged). New
  `npm run budget` (not in `verify`): a bytecode-length gate per member that runs `bytecode-budget` on 21 drivers
  (`test/budget/`) against the maxima in `test/budget/limits.json`. The maxima were measured on node v26.8.2
  with no headroom; any other node gives `NO-VERDICT` (exit 2), which never counts as a pass. Must-fail controls:
  a one-statement mutant per member reads OVER, every limit minus one byte reads OVER, and a wrong node version
  reads `NO-VERDICT`. Methods named `get` / `set` are not gated (node compiles same-name functions itself), and
  each one is listed in `limits.json` `dropped`. New `test/Budget.test.js` (24, canned tool output, no spawn) pins
  the fail-closed classifier, the runner exit code, the control predicates and the mutant inserter.
- `test/budget/limits.json` `WindowFold.query` raised 242 -> 305 bytes on purpose (the inlined combine, +63 B); a
  304 limit reads OVER (must-fail check). `npm test`: 893 tests (was 853 before the budget tests, 877 before the
  A6 parity tests, 880 before the A6 qa tests).

### Tests

- `npm test`: 835 tests (was 800); the A3 BitSet work is test-only (no `O1.js` change). New
  `test/BitSetCidf.test.js` (27) is the CIDF differential lane: a plain Uint8Array reference oracle vs BitSet at 17
  sizes {1, 2, 31, 32, 33, 63, 64, 65, 100, 255, 256, 257, 1023, 1024, 1025, 32769, 1048577} over 49,780 seeded ops
  (key and op from independent seeded streams), single-bit edits, setAll / clear and the four bulk ops in one
  stream incl. self-aliased bulk ops, with FastBit1024 (`@zakkster/lite-fastbit32`) as a second implementation at n
  in {1, 31, 32, 33, 1023, 1024}, reloaded from the reference after each bulk op on A. Reference-only sizes 1025 /
  32769 / 2^20+1 reach the `_s2` / `_s3` / top-loop summary climbs (asserted coverage floors). 9 must-fail controls
  (7 BitSet subclass mutants M1-M7 + 2 FastBit1024-side F1-F2); the summary-level mutants are pinned to the first
  size that can reach them and clean one size below.
- New `test/BitSetGaps.test.js` (8) pins the RESEARCH section 15 gaps against an independent boolean-Array oracle:
  self-aliasing `a.and(a)` / `a.or(a)` / `a.xor(a)` / `a.andNot(a)`, `nextSet` from every point (n <= 1025;
  every word boundary +/- 1 at 32769), the partly used last word inside an op stream, and bulk op then single-bit
  edits; 4 must-fail subclass controls (H1-H4).
- devDependency added: `@zakkster/lite-fastbit32` `^1.6.1` (`dependencies` stays empty; `files[]` unchanged).
- torture allocation gate (A4): the `allocLane` verdict fails closed. A lane is ok only if `bytesPerCall` is
  non-null AND finite, the measurement settled, and at least 2 of the 8 batches measured (and the round result
  is `<= 0`); a null / non-finite `bytesPerCall`, an unsettled run, or fewer than 2 measured batches fails the
  run, and the failing lane prints its `measuredBatches`.
- torture `--scav-child` scavenge lane: a child process with a 1 MB semi-space counts minor GCs; the gate is the
  MAX over TWO back-to-back windows `<= 2` minor GCs, with a box control that must read `>= 2`. It catches
  transient per-op allocation that the retained-bytes term cannot see. WindowFold (SUM) is gated; the new lane
  WindowFoldMinFrac (MIN, fractional values) is REPORTED (KNOWN A7-WFP: 30-31 minor GCs per 1e6 calls on the
  new build, 45-46 on the before build, because `push()` stays a real call in that driver and boxes; an open
  engine item). 29 lanes (was 28). The child runs with `--no-concurrent-recompilation` (5 of 202 after-build probe
  processes read non-zero under concurrent TurboFan at load1 >= 12).
  Teeth: the new torture.mjs against the before-A6 `O1.js` exits 1 naming WindowFold.
- New `test/WindowFoldQueryParity.test.js` (3): live `query()` vs the pre-A6 reference body (8a710fdb),
  `Object.is` on every step, 768,000 queries, 0 mismatches; digests and branch counts pinned to the before
  build; 3 must-fail mutants.
- New `test/WindowFoldA6Qa.test.js` (13, written by qa from the A6 assertions): position counters started just
  below 2^30 / 2^31-1 / 2^31 / 2^32-1 / 2^32 and run across them, checked against an unshifted twin and the pre-A6
  query body; the 2^53 position ceiling; fill and MIN / MAX integer-value boundaries against a left-fold oracle, -0
  sequences and SUM / PRODUCT integer values against the pre-A6 body; clear and re-entrant push + query inside
  `forEach`; one megamorphic call site over 6 receiver classes; lite-leak tracker `size()` back to 0 after the
  WindowFold cycles and at run end, with a must-fail control.
- torture: `maxPauseMs` is REPORTED, not gated (maintainer ruling 2026-11-18: a wall-clock pause on a shared
  host is a timing); `maxMajor: 0` stays gated. New control arms for `LITE_O1_TORTURE_BREAK`: `scav`,
  `null-bpc`, `major` and `d8` must fail; `pause` must still exit 0 (a forged 50 ms pause does NOT fail the run).
- New `npm run torture:d8` (`test/d8/`, run in `verify` after `torture:controls`): inlined windows are gated
  `<= 2` scavenges per 1e6 calls (d8 15.7.37, pointer-compressed), with a per-op box control;
  `--no-turbo-inlining` windows are REPORTED only. With no pointer-compressed d8 it prints `D8 SKIP <reason>` and
  exits 0 (`LITE_O1_D8` overrides the d8 path).
- PerfGate: the BucketQueue extract-drain scenario warms `hot()` in setup (F1b: a cold first window boxed
  >= 64 KB in 4/5 fresh processes at gate flags, A4 probe 2026-11-18); the CoarseTimerWheel forEach-drain comment is scoped to a monomorphic hoisted callback.
- torture drivers for WindowFold / WindowFoldUint32: two harness boxes the new scavenge lane caught in the
  drivers themselves are removed (a closure-captured double sink moved to a Float64Array slot; the
  WindowFoldUint32 driver's value counter `wfuv` went from `>>> 0` to `| 0`, same low 32 bits). The values passed
  to O1.js and the sink results are unchanged.
- New `test/D8Seeds.test.js` (5): checks the d8 lane's seed choice on Node -- the CuckooMap PC seed `0x40000001`
  stores `_seed` / `_seed2` outside the pointer-compressed Smi band [-2^30, 2^30), the SMI seed `0` inside it, the
  RandomSet / AliasTable / Reservoir seeds in [2^30, 2^31), plus a must-fail control on the band predicate. New
  `test/A4Gates.test.js` (13): the forged `measuredBatches: 1` lane fails, the d8 SKIP / fail-closed matrix
  (missing binary, non-pointer-compressed / missing / malformed config, a fake binary that never prints a real
  RESULT), and the BucketQueue extract-drain warm-up leaves an empty queue (with a one-op-short must-fail
  control). `npm test`: 853 tests (was 835).

## [1.12.0] - 2026-11-18

Minor: UnionFind's three queries return sentinels on a bad element instead of throwing. `union` and
every valid-element result are unchanged; the roster stays at twenty-one.

### Changed

- **UnionFind: the three queries no longer throw on a bad element (MINOR).**
  `find(x)` returns `-1`, `componentSize(x)` returns `0`, and `connected(a, b)` returns `false` if either
  element is bad (two bad elements are never connected). This follows the sibling convention (booleans -> `false`;
  id / position numbers where `0` is legal -> `-1`; counts -> `0`). A bad element is anything that is not a
  uint32 below `n`: `-1`, `1.5`, `NaN`, `+/-Infinity`, `null`, `undefined`, strings, objects, booleans, a Symbol,
  a BigInt, or `>= n`. `union(a, b)` still throws the `[lite-o1]` `RangeError` "node out of range [0, n): ..."
  on a bad element, before any write, message unchanged. Valid-element behavior is byte-identical to 1.11.3
  (`-0` is still element `0`). Code that caught the old throw from `find` / `connected` / `componentSize`
  must now test the sentinel. See ADR 0007 (amendment) and ADR 0028 point 5.

### Tests

- `npm test`: 800 tests (was 782): the rewritten bad-element cases in `test/UnionFind.test.js` /
  `test/QaAudit.test.js`, plus `test/UnionFindSentinel.test.js` (8) and `test/UnionFindQa.test.js` (10:
  integer-wrap ids, spy / Proxy args with 0 coercions, a seeded mixed stream vs a naive oracle). torture gained a "UnionFind bad-id" 0 B/op lane (19 bad values incl. a
  Symbol, a BigInt and a `valueOf` object; hit/miss counted; fails closed on an unmeasured run) with a
  must-fail control arm `LITE_O1_TORTURE_BREAK=uf-bad`. A seeded parity harness compared 300000 valid ops over
  n in {1, 2, 3, 10, 257, 4096} plus 16830 replayed bad calls against the 1.11.3 build: 0 mismatches.

## [1.11.3] - 2026-10-20

Patch: documentation truth for CoarseTimerWheel's relative fire-error bound. No code change
(O1.js differs from 1.11.2 only in comments and the VERSION const); the roster stays at twenty-one.

### Fixed
- **CoarseTimerWheel relative fire error was documented as `<= 12.5%`; the true bound is
  `< 8/62 = 4/31 (~12.9%)`.** `schedule()` picks the finest level n whose granule-delta
  `ceil(deadline / g_n) - floor(now / g_n)` is `<= 63`, so level n >= 1 is entered by delays as
  small as `62 x g_{n-1} + 2`, not `64 x g_{n-1}`. Worst case per level: `now = 2 x g_{n-1} - 1`,
  `delay = 62 x g_{n-1} + 2` fires exactly `g_n - 1` late, e.g. 12.8715% at L3 (now 127, delay
  3970, late 511) and 12.9032% at L8. A 12.5% bound would need a delta of 64-65 on 64 buckets
  (aliasing the current or next bucket, which could fire up to 64 granules early), so the code
  is unchanged and the docs are corrected: O1.js, O1.d.ts, README, llms.txt, GUIDE, ADR 0022
  (amended). The absolute bound `now + delay <= fire <= now + delay + gran(level) - 1` (never
  early, delays < 64 always exact) was already correct. The old approximation test's sparse
  delay list never hit a worst case, which is why it passed with `<= 0.125`. New tests: an
  exhaustive `(now, delay)` sweep (now in [0, 1024), delay in [1, 33000)), a deterministic
  200,000-pair sample over every level, the analytic worst case at every level 1..8 (tight), and
  a doc-truth check that no shipped doc (package.json `files[]` + GUIDE) still claims 12.5%.

### Internal

- **Perf-gate warm-up flake fixed (test-only, repo-only file).** `test/perf/PerfGate.test.mjs`
  flaked 102/103 (WindowFoldUint32 query-read: 1 scavenge at 8N). Cause: lite-perf-gate warms
  only `hot(state, min(iters, 20000))`. `hot()` is OSR'd mid-loop, the post-loop code deopts for
  missing type feedback, and `gc2()` drops the OSR code, so the measured window started
  unoptimized and boxed ~0.1-0.6 MB. A new `warmHot()` helper runs 1280 short `hot()` calls of
  1024 ops each inside the `setup()` of 13 state-safe scenarios. Those windows went from
  0.2-0.6 MB to 0.0 MB (`--trace-gc`, 3 runs each, before and after). No gate threshold, `N`,
  `k`, `hot()` body or must-fail control changed. Injected per-op allocations in
  `WindowFoldUint32.query`, `MinStack.extreme`, `HierarchicalTimerWheel.advance` and
  `MinStack.pop` are still caught.

## [1.11.2] - 2026-10-19

Patch: RankSelect select bound. No API change; the roster stays at twenty-one; `indexBytes`
unchanged, still 0 B/op.

### Fixed
- **RankSelect `select1` / `select0` worst case was O(nbits/512), not O(1).** The documented
  "worst-case O(1)" select advanced basic-block by basic-block from the sample, and that forward
  scan is bounded only by the GAP between samples. Measured on 1.11.1, in directory reads (L1 +
  L2 entries read per call; deterministic counts): `select1(1)` on a 2^25-bit vector with only
  bits 0 and 2^25-1 set read 131,072 (66 on a 50%-density vector); `EliasFano.nextGEQ` read 8,238
  over a ~2^22 zero-run. `select1` / `select0` are now
  worst-case O(log(nbits/2048)): the select samples bracket a search over the L1 directory -- a
  forward linear scan when the bracket spans <= RANKSELECT_LINEAR_T lower blocks (16, nominal),
  else a binary search (<= 14 iterations at the 2^25 cap); <= 16 L1 reads + <= 3 L2 steps + the
  same <= 16-word in-block scan. Results are bit-identical, `indexBytes` is unchanged, still 0 B/op.
  Measured 2026-10-19 (PRELIMINARY: host load ~3.8, Node v26.8.2, darwin arm64, K=21 interleaved
  rounds). Directory reads on the 2^25 gappy vector: 131,072 -> 16 (select1(1) and select0(1)).
  Worst on a 50%-density vector (stride 997): 66 -> 10. EliasFano clustered (n = 2^22: values
  0..2^21-1 then 2^30..2^30+2^21-1, an 8,396,800-bit upper bitvector; worst over the probed
  indices / targets): nextGEQ 8,238 -> 22 directory reads, access 36 -> 13. Parity: 86,936,691 select calls
  bit-identical to 1.11.1, including invalid k. Timing, REPORTED tier only (PRELIMINARY): gappy
  select1 52,286 -> ~28 ns/op, gappy select0 65,104 -> ~32 ns/op; 1.4x-1.8x faster on the dense select1 cells than
  1.11.1 (d=0.5 select1 85.9 -> 48.1 ns/op). The A/B over T in {0, 8, 16, 32} was inconclusive
  within a ~7% noise floor; T=16 is nominal, re-run on a quiet host.
  `EliasFano.access` (select1) and `nextGEQ` (select0 seek) inherit the bound. `rank1` / `rank0`
  / `RankSelect.access` stay worst-case O(1).
- Docs relabelled honestly: select is worst-case O(log n) bounded; `EliasFano.access` is
  O(1)-typical / worst-case O(log n) and no longer joins the strict worst-case-O(1) cohort
  (README, llms.txt, GUIDE, O1.d.ts, DEMO, benchmark/witness comments). ADR 0024 call #4 is
  amended (superseded) and ADR 0025 notes the access label; regression test
  `test/RankSelectBound.test.js`.

## [1.11.1] - 2026-09-23

Post-close hardening (M22) -- the close-out of a 2026-09-23 adversarial zero-GC audit
(verdict: APPROVED, no hot-path allocation / retention / fail-open / contract break).
The twenty-one-member roster is UNCHANGED and CLOSED; there is NO public API or
hot-path source change (`O1.js` member code is byte-identical). This release makes the
zero-GC claims fully witnessed and the harness self-verifying.

### Changed

- **Documentation drift fixed (F1).** The `README.md` blockquote tagline and the "What
  this is not" note still described **v1.6.0 / sixteen members**; both now describe
  **v1.11.1 / twenty-one members** (the machine-readable version sites were already
  correct). Corrected a stale `GUIDE.md` `AliasTable (v1.6.0)` header to `v1.5.0`.

### Added

- **CuckooMap re-seed allocation is now GATED (F2).** `_reseed` (the disclosed
  max-single-op rebuild, the map's sole allocator) is reachable from `set()` only on an
  astronomically rare MaxLoop stall that no zero-GC gate previously exercised. A new
  torture control deterministically FORCES a re-seed and WITNESSES its bounded byte
  count (measured `58960 B <= 2 x (cap+1) x 8`), turning the disclosure into a proven
  number. The allocation itself is unchanged (kept, not eliminated).
- **`torture:controls` -- the torture gate is now self-verifying (F3).** A new
  `LITE_O1_TORTURE_BREAK=1` mode arms a deliberately-allocating step so the torture run
  MUST exit non-zero; `test/controls.mjs` drives both arms and is wired into `verify`
  (matching the perf gate, which already ships its controls).
- **Two perf-gate `mustFail` controls added (N1).** `RingDeque` and `CoarseTimerWheel`
  now carry a positive allocation control, so all twenty-one members have one.

## [1.11.0] - 2026-09-23

### Added

- **`WindowFoldUint32` -- the twenty-first (and closing) member: the BITWISE / MASKING sliding-window
  engine.** A zero-GC, WORST-CASE O(1) general FIFO sliding-window fold over a frozen BITWISE operator
  (`OR` / `AND` / `XOR`) on 32-bit MASKS, over TWO `Uint32Array` columns -- the same DABA-Lite
  de-amortized six-cursor core as `WindowFold`, at Uint32 width. It is its OWN class, NOT a `WindowFold`
  operator flag: a `Float64` aggregate lane cannot honestly carry 32-bit `& | ^` (they coerce to 32-bit;
  AND's all-ones identity has no clean Float64 form), so register width -- not taste -- forces a separate
  typed member (data type dictates structure). `push(mask)` / `evict()` / `query()` are each worst-case
  O(1) (<= 2 combines, a single ALU `|`/`&`/`^`, no flip spike, NO max-single-op line); `query()` is a
  single ALU op with zero FP. Three associative bitwise monoids: `OR` (identity `0`, union), `AND`
  (identity `0xFFFFFFFF`, intersection), `XOR` (identity `0`, parity); the operator is frozen at
  construction (a ctor-cached int drives a switch-free combine). `query()` on an empty window returns the
  operator identity as an UNSIGNED uint32, never undefined. **The mask arg is a STRICT uint32** --
  `typeof mask === 'number' && (mask >>> 0) === mask`, an integer in `[0, 2^32)`: a float / negative /
  `>= 2^32` / NaN / Symbol / BigInt throws `[lite-o1]` typeof-first (byte-identical no-op). It is NEVER
  coerced -- a 53-bit compound integer would silently strip its top bits under `>>> 0` and corrupt the
  aggregate, so it fails closed instead (the HierarchicalTimerWheel / Reservoir precedent); `-1` is NOT
  accepted as all-ones (pass `0xFFFFFFFF`). Fixed capacity (rounds up to a power of two), fail closed on
  a full push. The bitwise sibling of `WindowFold`'s numeric SUM/MIN/MAX/PRODUCT aggregator. See
  [`decisions/0027`](./decisions/0027-windowfolduint32.md).
- **`test/WindowFoldUint32.test.js`** -- full behavioral suite: all three ops vs a naive O(W) full-window
  refold oracle (union / intersection / parity, incl. the AND all-ones + XOR parity edges); identity on
  empty; the Uint32 round-trip (`0xFFFFFFFF` reads back as `4294967295`, not `-1`); the STRICT fail-closed
  value matrix (float / negative / `>= 2^32` compound / NaN / Symbol / BigInt all throw, `-1` rejected,
  `0xFFFFFFFF` accepted, `-0` -> `0`); constructor + full-window fail-closed; clear + reuse.
- Gate coverage extended for the twenty-first member: `test/torture.mjs` (retention -> `size() = 0` plus a
  `0 B/op` hot-path phase on `push` / `evict` / `query`), `test/witness.mjs` (a flat query line vs a naive
  O(W) bitwise-refold foil that collapses, NO max-single-op line), `test/perf/PerfGate.test.mjs`
  (push-evict-query / query-read / evict-refill scenarios + an allocating-iterator teeth case), and
  `benchmark/` (`SUBJECTS` -> 21; a MUTABLE sliding-window member, IN the churn workload).

### Changed

- Roster is now TWENTY-ONE members and lite-o1 is CLOSED at twenty-one; `O1.js` header member-count +
  roster list + `VERSION` bumped to `1.11.0`, with `package.json` (version + description + keywords) and
  `llms.txt` in sync. `O1.js` is a PURE APPEND -- the prior twenty member classes are byte-identical (only
  the header comment, the `VERSION` const, and the `WindowFold` deferral note changed). The `WindowFold`
  doc note now records that its deferred bitwise trio SHIPS here (renamed from the provisional
  "WindowFoldInt32" to `WindowFoldUint32`, ADR 0027 supersedes the ADR 0023 deferral). README + GUIDE
  document the bitwise/masking window leaf.

## [1.10.0] - 2026-09-23

### Added

- **`Reservoir` -- the twentieth member: a zero-GC, WORST-CASE O(1)-per-item exact uniform k-sampler
  over an UNBOUNDED stream (Vitter's Algorithm R).** Keep a uniform-random sample of `capacity` (k)
  items drawn from a stream of unknown, unbounded length in FIXED memory over ONE `Float64Array` of k
  slots. `add(v)` stores the first k items, then for the i-th item (1-indexed) retains it with
  probability `k/i` by overwriting a uniformly chosen slot -- one per-instance NR-LCG advance + one
  compare + a conditional store, never a run, so `add` is WORST-CASE O(1) and prints NO max-single-op
  line (the MinStack / RandomSet / TimerWheel worst-case cohort). The reservoir IS the sample: read it
  with `get(i)` / `forEach` / iterate (there is deliberately NO `sample()`). Getters `size`
  (= min(seen, k)) / `seen` (the stream counter) / `capacity` (= k) / `seed`. `clear()` empties without
  reseeding (the RNG stream continues); `reset()` empties AND restores the construction seed (the draw
  sequence replays exactly). The high-bits multiply index (`floor(s / 2^32 * (n+1))`, not `s % (n+1)`)
  carries a residual bias `<= n / 2^32` -- DISCLOSED, not coded around (rejection sampling would break
  the worst-case O(1)); sampling is statistical, not cryptographic. `k` is fixed and EXACT (not
  power-of-two rounded). Fail closed at construction (a bad `k` / seed throws `[lite-o1]` typeof-first
  BEFORE any allocation), on a non-clean value (typeof-first, byte-identical no-op), and at the `2^53`
  seen-count ceiling (a `>=` guard -- past it `k/i` and the index draw stop being integer-exact);
  `get()` never throws (a bad `i` -> undefined). The STREAMING uniform sampler completing the trio:
  RandomSet draws uniformly from a MATERIALIZED live set, AliasTable is the STATIC WEIGHTED draw,
  Reservoir samples uniformly from an UNBOUNDED stream storing NOTHING but the sample. See
  [`decisions/0026`](./decisions/0026-reservoir.md).
- **`test/Reservoir.test.js`** -- full behavioral suite: the fill phase (first k stored verbatim) and
  the sampling phase (retained iff the draw < k); determinism per seed (same-seed reservoirs fed the
  same stream are `get()`-identical, distinct seeds decorrelate); `clear()` vs `reset()` divergence;
  the value-contract matrix (NaN / null / string / Symbol / BigInt / object throw; +/-Infinity and -0
  accepted); `get()` never throws on a bad index; fail-closed constructor; the `2^53` ceiling throw
  primed at the boundary (proving `>=` not `>`); a seeded uniformity smoke test.
- Gate coverage extended for the twentieth member: `test/torture.mjs` (retention -> `size() = 0` plus a
  `0 B/op` hot-path phase on `add` and `get`), `test/witness.mjs` (a flat `add` line vs a naive
  from-scratch-resample O(n) foil that collapses, NO max-single-op line), `test/perf/PerfGate.test.mjs`
  (add-stream / get / clear-refill scenarios + an allocating-iterator teeth case), and `benchmark/`
  (`SUBJECTS` -> 20; a MUTABLE streaming member, IN the churn workload).

### Changed

- Roster is now TWENTY members; `O1.js` header member-count + roster list + `VERSION` bumped to
  `1.10.0`, with `package.json` (version + description + keywords) and `llms.txt` in sync. `O1.js` is a
  PURE APPEND -- the prior nineteen member classes are byte-identical (only the header comment and the
  `VERSION` const changed). README + GUIDE document the streaming-uniform-sampler leaf.

## [1.9.0] - 2026-09-23

### Added

- **`EliasFano` -- the nineteenth member: a zero-GC, succinct STATIC encoding of a monotone
  non-decreasing integer sequence (quasi-succinct, ~2 + ceil(log2(U/n)) bits/element).** Build once
  from a SORTED numeric Array / TypedArray (U inferred as `max + 1`, the values ENCODED not
  referenced); the low `L = floor(log2(U/n))` bits are bit-packed and the upper bits are a unary-gap
  bitvector indexed by a COMPOSED `RankSelect` (reuse, never a fork). `access(i)` returns the i-th
  value in WORST-CASE O(1) (`(select1(i) - i) << L | low(i)`) -- it joins the worst-case cohort with
  NO max-single-op line. `nextGEQ(x)` (successor-or-equal) is the family's first DATA-DEPENDENT op:
  **O(1) typical on well-distributed keys, O(log n) worst-case on clustered keys** (an in-bucket
  binary search after an O(1) `select0` seek) -- labeled as such, never as a clean "expected O(1)"
  nor as worst-case O(1) (ADR 0025). The O(n) build + the succinct space are DISCLOSED co-headlines
  (the SparseTable / RankSelect static-member contract). Getters `length` / `size` (= n) / `universe`
  (= U) / `bitsPerElement` / `sizeBytes`; `forEach` / iterator decode ascending. Build-once,
  query-only: NO mutators. Fail closed at construction (an unsorted / negative / non-integer / NaN /
  BigInt value, or n / U past the ceiling, throws `[lite-o1]` typeof-first BEFORE any allocation -- it
  does NOT sort internally); queries never throw (`access` bad i -> undefined; `nextGEQ` x > max or
  bad x -> -1). HOME: lite-o1 (static sub-family), NOT `@zakkster/lite-loglogn` (a DYNAMIC
  predecessor family that does not fit a static codec); sub-logarithmic successor is that package's
  domain, arbitrary-index range queries are `@zakkster/lite-logn`'s. See
  [`decisions/0025`](./decisions/0025-eliasfano.md).
- **`test/EliasFano.test.js`** -- full behavioral suite with O(n) oracles: `access(i)` equals the
  source value for every i; `nextGEQ(x)` equals a naive lower-bound oracle over random x (incl.
  below-min / above-max / exact hits); fail-closed construction (unsorted / out-of-range, before any
  alloc); the queries-never-throw contract; the empty-sequence edge.
- Gate coverage extended for the nineteenth member: `test/torture.mjs` (retention -> `size() = 0`
  plus a `0 B/op` hot-path phase on `access` and `nextGEQ`), `test/witness.mjs` (a flat `access` line
  vs a foil, NO max-single-op line; `nextGEQ` flat on uniform keys with the clustered-key degradation
  disclosed), `test/perf/PerfGate.test.mjs`, and `benchmark/` (`SUBJECTS` -> 19; a STATIC member,
  excluded from the churn workload alongside SparseTable / AliasTable / RankSelect).

### Changed

- Roster is now NINETEEN members; `O1.js` header member-count + roster list + `VERSION` bumped to
  `1.9.0`, with `package.json` (version + description + keywords) and `llms.txt` in sync. `O1.js` is
  a PURE APPEND -- the prior eighteen member classes are byte-identical (only the header comment and
  the `VERSION` const changed). README + GUIDE document the succinct monotone-sequence codec leaf.

## [1.8.0] - 2026-09-22

### Added

- **`RankSelect` -- the eighteenth member: a zero-GC, WORST-CASE O(1) STATIC rank/select bitvector
  (cs-poppy class).** `BitSet` has `popcount` O(words) and `firstSet` / `nextSet`, but NOT O(1)
  `rank1(i)` (set bits in `[0, i)`) nor O(1) `select1(k)` (position of the k-th set bit). `RankSelect`
  is a build-once popcount-directory INDEX over an immutable bitvector: `rank1` / `rank0` / `select1`
  / `select0` / `access` are all worst-case O(1), zero-alloc, via a cs-poppy 512-bit-basic-block
  4-level directory plus a genuine O(1) select sampling layer (not rank + binary search) -- ~3-6%
  index overhead, the disclosed co-headline (the ADR 0018 static-member honesty contract, alongside
  `SparseTable` / `AliasTable`). It prints NO max-single-op line (the O(n) build is a one-time
  construction cost, not a per-op spike). The source is a raw word array (`Array` | numeric
  `TypedArray`) plus an explicit `nbits`, COPIED into a private `Uint32Array` (immutable, no
  mutators, rebuild to change) -- NOT a `BitSet` instance, so it stays decoupled from the mutable
  member; it reuses `BitSet`'s popcount / `clz32` idiom by DESIGN-PARITY only (no cross-class call,
  no dep). Fail closed at construction (a bad `nbits` throws `[lite-o1]` typeof-first, before any
  typed array is allocated); queries never throw (a bad index -> `0` / `-1` / `undefined`). ROUTING
  (ADR 0024): built here as pure worst-case O(1); `@zakkster/lite-loglogn` RE-ADOPTS it as substrate
  (never forks). Elias-Fano (O(1) access on top of this select) is a DEFERRED follow-on, not this
  member. See [`decisions/0024`](./decisions/0024-rankselect.md).
- **`test/RankSelect.test.js`** -- full behavioral suite: `rank1` equals a naive prefix-popcount for
  every index over random bitvectors (nbits `1` / `511` / `512` / `513` / `1e6`); `rank1(0) = 0`,
  `rank1(nbits) = size`; `select1(k)` = the k-th set bit and `-1` past `size`; `rank1(select1(k))`
  round-trips (and the `rank0` / `select0` complements); fail-closed construction before any alloc;
  the queries-never-throw contract.
- Gate coverage extended for the eighteenth member: `test/torture.mjs` (retention -> `size() = 0`
  plus a `0 B/op` hot-path phase on `rank` / `select`), `test/witness.mjs` (a flat `RankSelect`
  `rank` line vs an O(words)-popcount-scan foil that decays, NO max-single-op line),
  `test/perf/PerfGate.test.mjs` (zero-alloc `rank` / `select` / `forEach-drain` scenarios), and
  `benchmark/` (`SUBJECTS` -> 18; a STATIC member, excluded from the churn workload alongside
  `SparseTable` / `AliasTable`).

### Changed

- Roster is now EIGHTEEN members; `O1.js` header member-count + roster list + `VERSION` bumped to
  `1.8.0`, with `package.json` (version + description + keywords) and `llms.txt` in sync. `O1.js` is
  a PURE APPEND -- the prior seventeen member classes are byte-identical (only the header comment and
  the `VERSION` const changed). README + GUIDE document the succinct rank/select positional-index
  leaf.

## [1.7.0] - 2026-09-22

### Added

- **`WindowFold` -- the seventeenth member: a zero-GC, WORST-CASE O(1) general sliding-window
  aggregator (DABA-Lite).** Where `MonoDeque` keeps a sliding-window min / max in AMORTIZED O(1)
  via a monotonic deque, `WindowFold` aggregates over ANY of four frozen associative operators in
  TRUE worst-case O(1) -- the De-Amortized Banker's Aggregator (Tangwongsan / Hirzel, IBM
  Research). `push(v)` / `evict()` / `query()` each do a bounded number of combines (no
  window-size branch, no cascade, no closure on the hot path), so it prints NO max-single-op line
  (the worst-case cohort, alongside `MinStack` / `RandomSet` / `RingLog` / `SparseTable` /
  `AliasTable` / `CoarseTimerWheel`). The operator is a FROZEN enum selected at construction
  (`SUM` / `MIN` / `MAX` / `PRODUCT`, identities `0` / `+Infinity` / `-Infinity` / `1`), driving a
  ctor-cached `_op` int -- the `MonoDeque` frozen-`kind` discipline, since a caller lambda would
  break the 0 B/op law. `query()` on an EMPTY window returns the operator's IDENTITY, never
  `undefined`. Substrate is a numeric-only SoA ring (a `Float64Array` value lane + an aggregate
  lane, head + count). It is a caller-driven PRIMITIVE, not a fixed-width policy (the `MonoDeque`
  model: the deque owns the aggregate, the caller owns the window). Fail closed at construction and
  on `push` (bad capacity / op, a non-clean value, or a FULL ring throws `[lite-o1]` typeof-first,
  byte-identical no-op); queries never throw. Non-overlap: `MonoDeque` stays the min / max
  amortized member; `WindowFold` is the general worst-case one (and also does min / max
  worst-case). The bitwise associative operators (`AND` / `OR` / `XOR`) are DEFERRED to a future
  int32-lane sibling, `WindowFoldInt32` -- a `Float64` value lane cannot honestly carry 32-bit
  ops. See [`decisions/0023`](./decisions/0023-windowfold.md).
- **`test/WindowFold.test.js`** -- full behavioral suite: a per-operator oracle (`query()` equals a
  naive O(W) full window refold, EXACT, over large random `push` / `evict` traces), the
  empty-window-returns-identity contract, fail-closed construction + `push`, and the queries-never-
  throw contract.
- Gate coverage extended for the seventeenth member: `test/torture.mjs` (retention -> `size() = 0`
  plus a `0 B/op` hot-path phase on `push` / `evict` / `query`), `test/witness.mjs` (a flat
  `WindowFold` query line vs a naive O(W)-window-refold foil that collapses -- flatness `1.04`,
  foil `0.10`, ratio `>= 1810x`, NO max-single-op line), `test/perf/PerfGate.test.mjs` (four
  zero-alloc scenarios + a MUST-allocate iterator-spread catch), and `benchmark/` (`SUBJECTS` -> 17,
  a churn workload).

### Changed

- Roster is now SEVENTEEN members; `O1.js` header member-count + roster list + `VERSION` bumped to
  `1.7.0`, with `package.json` (version + description + keywords) and `llms.txt` in sync. `O1.js` is
  a PURE APPEND -- the prior sixteen member classes are byte-identical (only the header comment and
  the `VERSION` const changed). README + GUIDE document the general-associative-window aggregation
  leaf.

## [1.6.0] - 2026-09-22

### Added

- **`CoarseTimerWheel` -- the sixteenth member: a zero-GC, WORST-CASE O(1), NON-CASCADING,
  near-unbounded timing wheel.** The suite's THIRD timing wheel, modeled on the Linux 4.8
  timer-wheel rework (Gleixner, 2016): a far-future timer sits in a COARSE bucket and fires IN
  PLACE -- never cascaded, never re-filed -- so `schedule` / `cancel` / `advance` / `drainDue` /
  `peekNext` / `fireTimeOf` are worst-case O(1) with NO max-single-op line (the honest difference
  from `HierarchicalTimerWheel`'s cascade spike). The trade is PRECISION, not complexity: a fire
  time is APPROXIMATE, bounded ONE-SIDED-LATE (`now + delay <= fire < now + delay + granularity`,
  never early; worst-case relative error `< 12.5%`, level 0 exact) -- the disclosed co-headline.
  Geometry: 9 levels x 64 buckets, per-level clock shift `3n` (granularity `8^n`), an 18-word
  `Uint32Array` non-empty-bucket bitmap driving find-first-set for `advance` / `drainDue` /
  `peekNext`. Horizon `COARSEWHEEL_MAX_DELAY = 62 x 2^24 = 0x3E000000` (~0.97 x 2^30) -- the Linux
  `WHEEL_TIMEOUT_MAX` phase margin: a full top-level rotation cannot be placed never-early (the
  coarsest level has nowhere to escalate), so the horizon subtracts a coarse granule. The classic
  hashed-with-rounds wheel (Netty) was REJECTED -- its per-tick drain scans a slot decrementing a
  rounds counter, so it is EXPECTED O(1) but WORST-CASE O(n); unbounded + EXACT deadlines route to
  a `@zakkster/lite-logn` heap instead. ids ride SparseSet's dense/sparse cross-check (O(1)
  `clear()`); the DRAIN-BEFORE-ADVANCE + SNAPSHOT-drain contracts carry over from `TimerWheel`.
  Fail closed at construction and on `schedule` (bad id/delay, delay `>= MAX_DELAY`, or a new id
  past capacity throws `[lite-o1]` typeof-first, byte-identical no-op); queries never throw. Strict
  never-early via a round-up-then-verify level select. See
  [`decisions/0022`](./decisions/0022-coarsetimerwheel.md).
- **`test/CoarseTimerWheel.test.js`** -- full behavioral suite: the approximation bound (a swept
  `now` x many delays fires in `[now+delay, now+delay + 8^level)`, never early, `delay < 64` fires
  EXACT, worst-case relative error `<= 12.5%`, with a tolerance-0 control that MUST fail), the
  no-cascade worst-case-O(1) bound, the family contract (bad id / `delay >= MAX_DELAY` / full /
  undrained-advance / mid-drain throw; `cancel` / `has` / `drainDue` / `peekNext` / `fireTimeOf`
  on an absent id are safe), FIFO within a bucket, finest-first across levels, and `clear()`.
- Gate coverage extended for the sixteenth member: `test/torture.mjs` (retention -> `size() = 0`
  plus a `0 B/op` hot-path phase on `schedule` / `cancel` / `advance` / `drainDue`),
  `test/witness.mjs` (a flat `CoarseTimerWheel` tick line vs a 4-ary min-heap timer-queue foil --
  flatness `1.00`, ratio `>= 1.71x`, NO max-single-op line), `test/perf/PerfGate.test.mjs` (five
  zero-alloc scenarios), and `benchmark/` (`SUBJECTS` -> 16, a churn workload, `16 x 8 = 128` cells).

### Changed

- Roster is now SIXTEEN members; `O1.js` header member-count + roster list + `VERSION` bumped to
  `1.6.0`, with `package.json` (version + description + keywords) and `llms.txt` in sync. `O1.js` is
  a PURE APPEND -- the prior fifteen member classes are byte-identical (only the header comment and
  the `VERSION` const changed). README + GUIDE document the approximate-fire bound as a headline.
- **`SlotPool` is REJECTED as a member** (see [`decisions/0021`](./decisions/0021-slotpool-rejected.md)):
  the generational-handle free-list is owned by `@zakkster/lite-arena` (a component-free `Arena`
  is exactly that pool); a lite-o1 SlotPool would fork it. Closes ADR 0003's open deferral.

## [1.5.0] - 2026-09-22

### Added

- **`AliasTable` -- the fifteenth member: a zero-GC, WORST-CASE O(1) STATIC Vose weighted sampler.**
  Build a table from a fixed weight vector ONCE (an O(n) precompute), then `sample()` draws an
  outcome index in `[0, n)` by WEIGHT in worst-case O(1) -- two per-instance LCG advances + one
  `Float64` compare + one `Uint32` read, INDEPENDENT of n and of the weight distribution. The
  WEIGHTED complement to RandomSet's uniform draw (loot tables, weighted load-balancing,
  Monte-Carlo, procedural generation), and the suite's SECOND static build-once / immutable member
  (after `SparseTable`, riding the ADR 0018 static-member precedent). `weightOf(i)` returns the
  original input weight (0 for a bad index, never throws); `clear()` resets the seeded PRNG so the
  stream restarts exactly (reproducibility); `forEach(fn)` scans the weights alloc-free; `size` /
  `seed` getters. The O(n) Vose build (small/large worklists over one pre-allocated `Int32Array`
  scratch) and the `2n` `Float64`/`Uint32` table space are a DISCLOSED co-headline, paid once at
  construction and excluded from the per-op claim -- so, like `SparseTable` / `BitSet`, there is NO
  max-single-op line. Layout is a flat pointer-free SoA: `_prob` (per-column accept probability),
  `_alias` (per-column fallback outcome), and `_w` (an owned copy of the caller's weights, so a
  later mutation of the caller's array can never change an already-built table -- copy-not-reference).
  The PRNG is a Numerical-Recipes LCG DUPLICATED inline (RandomSet's idiom) so there is no shared
  mutable module state and tree-shaking stays intact. `ALIASTABLE_MAX_N = 2^26` (SMI-safe index
  ceiling). Fail closed at construction: a non-array / empty / bad-length weights, a NaN /
  `+/-Infinity` / negative / non-numeric weight, or an all-zero vector throws `[lite-o1]`
  typeof-first, before any table is allocated. `sample()` / `weightOf()` never throw. Build-once,
  sample-only: NO mutators (no reweight -- an O(n) rebuild, disclosed future work) and NO
  `[Symbol.iterator]`. See [`decisions/0020`](./decisions/0020-aliastable.md).
- **`test/AliasTable.test.js`** -- full behavioral suite: constructor validation (a non-array /
  empty / bad-length weights, a NaN / Infinity / negative / non-numeric weight, and an all-zero
  vector all throw before allocation), the Vose distribution (a large seeded sample converges to
  each normalized weight within tolerance; a degenerate all-on-one control samples only that
  outcome), determinism (same seed + weights reproduce the sequence; `clear()` restarts it),
  copy-not-reference (mutating the caller's weights array after build changes nothing), and the
  `sample()`-only-returns-`[0, n)` / `weightOf` never-throw contracts.
- **Gate extensions for `AliasTable`:** the torture gate (retention + a `sample` 0-B/op hot-path
  phase), the witness (`sample` flatness vs a naive O(n) cumulative-scan foil that collapses), the
  perf gate (a zero-alloc `sample` scenario + a `forEach`-into-fresh-array MUST-allocate control),
  and the benchmark matrix.

### Changed

- **Pure append.** The prior fourteen member classes are byte-identical; `AliasTable` is a new
  `export class` appended to `O1.js`, plus the header member-count word (`fourteen` -> `fifteen`),
  the roster comment, and the three-place version sync (`package.json` / the `VERSION` const /
  `llms.txt`) to 1.5.0. README / GUIDE / llms.txt gain the `AliasTable` section and now describe the
  roster as "fifteen members"; the benchmark grid is `15 x 8 = 120` cells.

## [1.4.1] - 2026-09-22

### Fixed

- **`BitSet.firstSet()` no longer leaks.** A debugging probe injected during the 1.4.0 cycle to
  verify a torture gate could fail was left in `O1.js` and shipped in 1.4.0: a module-level
  `_bitsetLeakSink` array plus, in `firstSet()`, a `if (raw >= 2147483648) { _bitsetLeakSink.push(String(raw)); }`
  that ran whenever the first non-empty word's value had bit 31 set (`_w[j] >= 2^31`). Each such
  `firstSet` call pushed a string into a never-drained array -- a hot-path allocation with unbounded
  memory retention. Both lines are reverted; `firstSet()` is again a pure bounded read (0 B/op, no
  retention). Anyone on 1.4.0 who calls `firstSet` on a bitset whose lowest set bit lands on a word's
  top bit should upgrade.

### Changed

- **`test/torture.mjs` gains a `firstSet` RETENTION gate** that closes the blind spot which let the
  1.4.0 probe pass the release gate. The existing bytes/op gates missed it because `String(raw)` ran
  on a constant `raw` (`0x80000000`), so V8 interned the string and the growing array amortized to a
  sub-byte per-call figure that rounded to 0 B/op. The new gate hammers `firstSet` 2e6 times on a
  bit-31 bitset and asserts live-heap growth across a full GC stays under 1 MiB (a leak retains
  > 16 MB); its teeth are verified (re-injecting the probe makes it fail at ~24 MB while every
  bytes/op gate still reads 0). No API or behavioral change to any member.

## [1.4.0] - 2026-09-22

### Added

- **`BitSet` -- the fourteenth member: a zero-GC, WORST-CASE O(1), fixed-capacity multi-word
  DENSE bitset over MANY `Uint32` words (N >> 32), with a 3-level popcount summary that keeps
  `firstSet` / `nextSet` worst-case O(1).** The canonical membership / flag structure the roster
  lacked -- visited sets, dirty masks, replay windows, permission bitmaps at scale. `test` / `set`
  / `unset` / `toggle` are one word load + one mask op (worst-case O(1), 0 B/op). `firstSet` /
  `nextSet` are worst-case O(1) via the summary: a 3-level, fan-out-32 popcount hierarchy over the
  data words, so find-first is a bounded descent (a `<= 32`-word top scan + a 3-hop `clz32` /
  `ctz32` walk), NEVER an O(words) scan -- that boundedness is the differentiator over a raw
  `Uint32Array`. `BITSET_MAX_BITS = 2^25` (33,554,432 bits): the derivation ([`decisions/0019`](./decisions/0019-bitset.md))
  is that at 2^25 the 3-level summary's top is `<= 32` words and every index (bit 2^25-1, word 2^20,
  summary 2^15) stays a tagged SMI under 2^31 -- no boxing on any path (the SPARSETABLE_MAX_LEN
  precedent). Fixed-capacity, fail-closed: a bad `nbits` throws `[lite-o1]` at construction before
  any store is allocated. Value contract matches the family: mutators (`set` / `unset` / `toggle`)
  throw `[lite-o1]` on an out-of-range index; queries (`test` / `firstSet` / `nextSet`) never throw
  (a bad index is absent -> `false` / `-1`). In-place bulk set-algebra `and` / `or` / `xor` /
  `andNot` between two same-capacity bitsets is O(words) -- a DISCLOSED co-headline, NOT part of the
  per-bit claim -- and still 0 B/op (writes into existing words and rebuilds the summary in place;
  the gate proves summary coherence after every bulk write). `popcount` / `setAll` / `clear` are
  O(words); `forEach` / `[Symbol.iterator]` yield ascending set-bit indices (the iterator is the one
  allocator, by protocol). WORST-CASE cohort -> NO max-single-op line. NON-OVERLAP: BitSet is the
  MULTI-WORD, arbitrary-N structure; `@zakkster/lite-fastbit32` stays the single 32-flag word and
  `@zakkster/lite-scheduler`'s `FastBitScheduler` the bit-bucket scheduler -- BitSet reuses
  fastbit32's branchless word-op idiom by DESIGN-PARITY only, with ZERO runtime dependency (the
  SlotPool / NodePool precedent). See the settled calls in [`decisions/0019`](./decisions/0019-bitset.md).
- **`test/BitSet.test.js`** -- full behavioral suite: constructor validation (bad `nbits`: 0, -1,
  2.5, NaN, `> 2^25` all throw before allocation), word-boundary round-trips (bits 31 / 32 / 33 /
  `cap-1`, `test(cap)` false, `set(cap)` throws), `-0` aliases bit 0, the value contract (mutators
  throw on a Symbol / BigInt / out-of-range index; queries never throw), `firstSet` / `nextSet`
  ascending walk to `-1`, the worst-case-O(1) find-first proof (a lone high bit at `cap-1` on a
  large capacity), bulk `and` / `or` / `xor` / `andNot` vs a bit-by-bit reference with summary
  coherence checked after each, capacity-mismatch throw, iterator ascending + alloc-free, and a
  1e5-op differential fuzz against a `Set` oracle.
- **The witness, torture, and perf gates extended to BitSet** -- witness `test` flatness ~1.02
  (gate `>= 0.70`) against a cache-degrading `Set<number>` foil (~0.78), min ratio ~3.9x (gate
  `>= 1.5x`), plus a `firstSet` single-high-bit flatness control (~0.99) that a scanning
  implementation would fail; torture 0 B/op on the per-bit ops AND the bulk `or`, leak tracker back
  at `size() = 0`; six new perf-gate zero-alloc scenarios (test-hit / set / unset / firstSet /
  nextSet / bulk-or) plus the iterator-spread must-allocate control, all under `--max-semi-space-size=4`.

### Changed

- **`O1.js` grows by exactly the appended `BitSet` class** (+ its `BITSET_MAX_BITS` const and two
  module-level word helpers) plus the header member-count word ("thirteen" -> "fourteen") and the
  `VERSION` bump. The prior thirteen member classes are BYTE-IDENTICAL (a pure append -- verified
  `git diff -U0 O1.js` shows only the header/VERSION hunks and the trailing append).
- **README `<details>` restructure**: each member section now collapses behind a one-line
  `<summary>` so the page reads as a scannable index that expands on demand; the BitSet section, TOC
  entries, the test-count (`599`), and the benchmark grid count (fourteen members x 8 = 112 cells)
  are added / refreshed. Three-place version sync (`O1.js` / `package.json` / `llms.txt`) to 1.4.0.

## [1.3.1] - 2026-09-19

Documentation / wording patch. No runtime-code logic change: `O1.js` hot bodies are
byte-stable (only the `VERSION` const bump + three comment-wording changes), the
torture gate stays 0 B/op x13, and the thirteen-member public API is unchanged.

### Changed

- **Honesty-of-language: timing/complexity/constant-factor claims now read "witness"
  / "empirical" / "we observe", not "proven".** The O(1)-flatness and constant-factor
  claims are EMPIRICALLY WITNESSED on a host, not deductively proven, so their wording
  is softened across `README.md`, `llms.txt`, and the `O1.js` header/MonoDeque
  comments. Three claim classes are distinguished, not blanket-replaced: `alloc` (the
  deterministic 0-B/op torture-gate claim KEEPS "proven"), `timing` (softened), and
  `cited` (the fmix32 finalizer's "proven non-colliding-in-practice" KEEPS "proven",
  it is a citation, not a host measurement). The classification lives in
  `benchmark/Matrix.mjs` (`CLAIM_CLASS` / `classifyClaim`) and a doc gate enforces it.

### Added (repo-only benchmark infra; not shipped in the package)

- **`clear()` invariance witness** for exactly the four container members
  (`SparseSet`, `RingDeque`, `RandomSet`, `RingLog`): post-clear size 0, backing store
  retained (zero-alloc across many fill/clear cycles), reusable -- surfaced in the
  report with an EXCLUDED-with-reasons table for the other nine members
  (`Matrix.CLEAR_WITNESS` + `Dimensions.clearWitness`).
- **Per-op honesty class table** (`Matrix.OP_CLASS`): each `(member x {insert, delete,
  iterate})` carries its OWN class (`worst-case-O(1)` / `amortized-O(1)` /
  `O(n)-per-call` / `n/a`) instead of one aggregate O(1) claim -- iterate is
  O(n)-work-per-call, not per-call O(1); the static `SparseTable` row is `n/a`.
- **Report layout**: the corroborating D6 (GC pressure / allocation-rate curve) and
  D8 (workload) dimensions now render ADJACENT to the D2 amortized/flatness witness
  plot, alongside the clear() + per-op witnesses.

## [1.3.0] - 2026-09-16

### Added

- **`SparseTable` -- the thirteenth member: a zero-GC, WORST-CASE O(1)-QUERY STATIC
  range-minimum / range-maximum table (the idempotent-operation sparse table / "StaticRMQ").**
  The suite's FIRST static build-once / immutable member. Build the table ONCE from a numeric
  array, then answer "the min (or max) over any inclusive range `[l, r]`" in true worst-case O(1)
  -- a floor-log2 (via `Math.clz32`) picks a level, and two overlapping `2^k`-wide precomputed
  windows cover `[l, r]` exactly (the idempotent-overlap trick). THE HONESTY CONTRACT (the
  load-bearing decision, [`decisions/0018`](./decisions/0018-sparsetable.md)): the QUERY is the hot
  op and it is true worst-case O(1), zero-alloc (two table reads + one compare, independent of the
  range width); the O(n log n) BUILD and O(n log n) table SPACE are a DISCLOSED co-headline (the
  same shape as BucketQueue's O(ceiling) space or TimerWheel's O(slots)) paid once at construction
  and EXCLUDED from the per-op claim. Because the query is worst-case O(1) (not amortized), there is
  NO max-single-op line -- SparseTable joins the worst-case cohort. `kind` (`'min'` | `'max'`) is
  frozen at construction (a ctor-cached boolean drives the hot compare; run two instances for both,
  like MinStack / MonoDeque). The source (a real `Array` of numbers or any numeric `TypedArray`) is
  COPIED element-by-element into an internal `Float64Array` at build, so a later mutation of the
  caller's array can NEVER invalidate a query (genuinely immutable + self-contained). Flat SoA
  layout: ONE source copy + ONE flat `Float64Array` of length `n*(K+1)` (`K = floor(log2 n)`),
  indexed manually as `table[level*n + i]`. EXACT space co-headline: `n*(floor(log2 n)+1)` table
  cells + `n` source cells = `n*(floor(log2 n)+2)` Float64 slots. Build-once, query-only: there are
  deliberately NO mutators (no `set` / `update` / `push`) and NO `clear()` (immutable -- rebuild a
  new instance to change the data). Fail closed at CONSTRUCTION (a non-array / empty / bad-length
  source, a bad kind, or a non-numeric / NaN element throws `[lite-o1]` typeof-first, a
  byte-identical no-op thrown BEFORE any table is allocated -- nothing half-built escapes);
  NEVER-throw QUERY (`query` / `at` with a bad `l` / `r` / `i` return `undefined`). The only
  allocators are the constructor and the per-protocol `[Symbol.iterator]`; `query` / `at` / `forEach`
  allocate ZERO bytes. Surface: `query(l, r) -> number|undefined`, `at(i) -> number|undefined`,
  `forEach(fn)` (alloc-free, `(value, index, table)`), `[Symbol.iterator]`, and getters `length` /
  `kind`. See the settled calls in [`decisions/0018`](./decisions/0018-sparsetable.md).
- **`test/SparseTable.test.js`** -- full behavioral suite: constructor acceptance (a real Array +
  every numeric TypedArray, copied), the `length` / `kind` getters, exact correctness for BOTH kinds
  across power-of-two AND non-power-of-two lengths (`K = floor(log2 n)`, every `[l, r]` cross-checked
  against a brute-force scan), the query boundary matrix (singleton `l==r`, the full range, `l > r`
  -> `undefined`, out-of-range -> `undefined`, `+/-Infinity` accepted), never-throw queries (a
  Symbol / BigInt / NaN / object / non-int index -> `undefined`, 0 throws), the coercion footgun (a
  Symbol / BigInt / object-with-`valueOf` / boxed Number / NaN element throws at CONSTRUCTION
  typeof-first, a valueOf-spy proving no coercion, a byte-identical no-op), IMMUTABILITY (mutating
  the caller's Array / TypedArray after build does NOT change any query), `at` / `forEach` /
  `[Symbol.iterator]` order, and a **>= 1e5-op differential fuzz** over random arrays (`n` up to
  4096) for BOTH kinds vs a brute-force range-scan oracle (0 divergences). QaAudit gains a matching
  SparseTable boundary block.
- SparseTable wired into the gates: a `sparseTable` lane in `test/torture.mjs` (build once outside
  the measured window, a repeated wide-range `query` + `at` hot loop at 0 B/op + a retention cycle),
  three scenarios (`stQuery` / `stAtRead` / `stForEachDrain`) + a `stGrows` 0-delta canary + a
  `[Symbol.iterator]` must-fail in `test/perf/PerfGate.test.mjs`, and a `buildSparseTable` witness vs
  an alloc-free O(len) naive range-scan foil (collapses) gated over WIDE ranges, with NO
  max-single-op line (the query is worst-case O(1); the build is the disclosed co-headline).

### Changed

- Version bumped **1.2.0 -> 1.3.0** (additive, backward-compatible -- the prior twelve members are
  byte-identical; the sole `O1.js` edits are the header member-count, the `VERSION` string, and the
  appended `SparseTable` class + its one `SPARSETABLE_MAX_LEN` const). `VERSION` const /
  `package.json` / `llms.txt` in lockstep, enforced by the version-trinity test. New keywords
  (sparse-table, static-rmq, range-minimum-query, range-maximum-query, rmq, idempotent, immutable,
  build-once, o1-query).

### Docs

- `GUIDE.md` gains a SparseTable flowchart leaf, a picker-table row, a `### SparseTable (v1.3.0)`
  per-member section (reach-for / avoid / measure-it, incl. the static-vs-mutable + idempotent-vs-sum
  boundaries), the budget-rule "eight `(wc)` members" update, and the intro count/version -> thirteen
  / v1.3.0; SparseTable removed from the roadmap.
- `README.md` integrates SparseTable across the spine (positioning + what-you-get, a runnable
  quick-start, a Zero-GC design allocation table, an API reference + constants-table rows, a
  reach-for / avoid section with the SparseTable-vs-segment-tree contrast, testing prose); the
  repo-only benchmark matrix + its 80-cell numbers are unchanged (SparseTable stays out of the bench,
  like RingLog / CuckooMap).
- `llms.txt` -> Version 1.3.0, thirteen members, `VERSION -- '1.3.0'`, a `## SparseTable` surface
  section + a design-bounds entry + the witness-gate note, and a roadmap that lists only SlotPool as
  remaining post-1.0 work.
- `decisions/0018-sparsetable.md` -- the static-member honesty contract (the boundary call + why the
  query is a legit O(1) family member), the frozen-kind / source-copy-for-immutability / flat-SoA
  calls, and the rejected alternatives (a jagged table; a reference-not-copy source; a general
  combiner instead of a frozen kind).

## [1.2.0] - 2026-09-16

### Added

- **`CuckooMap` -- the twelfth member: a zero-GC, bounded-probe exact map from GENERAL
  INTEGER keys to numbers.** The suite's first general-key dictionary -- keys are ANY safe
  integer (`|k| <= 2^53`, `Number.isSafeInteger` range), NOT a dense `[0, universe)` like
  SparseSet, so it costs O(capacity) space over a sparse / large integer key domain rather
  than SparseSet's O(universe). Values are any finite number plus `+/-Infinity` (a Float64
  column); keys and values are numbers ONLY (the zero-GC law forbids reference storage).
  Algorithm: BUCKETIZED cuckoo hashing, 2 tables x 4 slots -- `get` / `has` / `delete` probe
  AT MOST 8 slots, HARD bounded-probe WORST-CASE O(1); `set` is AMORTIZED O(1) (an eviction
  chain bounded by `MaxLoop = 8*log2(cap)`, then ONE in-place O(capacity) RE-SEED that
  WEARS the max-single-op line -- the thematic sibling of HierarchicalTimerWheel's cascade
  spike). Fixed capacity, fail closed: the constructor rounds the bucket count up (power of
  two) so the requested capacity fits under a 0.90 load ceiling (the `capacity` getter
  reports the usable capacity); a `set` past the ceiling, or one the eviction chain + re-seed
  cannot place, throws `[lite-o1]` (the load-ceiling reject is a byte-identical no-op). Hash
  is an inline murmur-style integer finalizer over the 53-bit key with two per-instance
  seeds, all int32 math (no coercion, no heap double, ASCII hex constants). `0` is a LEGAL
  key and any finite number a legal value -- emptiness is signalled ONLY by a `Uint8Array`
  occupancy column, never by a 0 key / value ("null is not zero"). `set` typeof-guards BOTH
  the key and value FIRST; `get` / `has` / `delete` never throw. The only allocators are the
  constructor, the per-protocol `[Symbol.iterator]`, and the rare O(capacity) re-seed.
  Surface: `set(k,v) -> this`, `get(k) -> number|undefined`, `has(k) -> boolean`,
  `delete(k) -> boolean`, `clear()`, `forEach(fn)` (alloc-free), `[Symbol.iterator]`, and
  getters `size` / `capacity` / `seed` / `load`. See the settled calls in
  [`decisions/0017`](./decisions/0017-cuckoomap.md).
- **`test/CuckooMap.test.js`** -- full behavioral suite: constructor rounding + RangeError
  cases (bad capacity / bad optional seed, typeof-first), 0-is-a-legal-key round-trip (`0`
  and `-0` alias; a `0` value is a real value), general negative + 2^53 key ranges,
  update-in-place (overwrite, size unchanged, no spurious eviction), the typeof-guard
  adversarial for BOTH key and value (`null` / `undefined` / string / Symbol / BigInt /
  object-with-`valueOf` / NaN / non-safe-integer throw a byte-identical no-op and never
  coerce; `get` / `has` / `delete` return `undefined` / `false` / `false`), `+/-Infinity`
  accepted, the load-ceiling fail-closed throw proven byte-identical (occ + both columns
  unchanged), an eviction-chain white-box + an in-place re-seed white-box (force `MaxLoop`
  via 9 fully-colliding keys, assert every key survives + size intact + the seed rotated), a
  bounded-probe assertion (a replicated `<= 8`-slot model cross-checked against `get` over
  `>= 1e6` lookups), forEach + iterator order, clear-then-reuse, and a **>= 1e5-op
  differential fuzz** vs a native `Map` oracle (mixed set / get / delete / has over random
  integer keys incl. `0` + negatives, 0 divergences, non-vacuous).
- CuckooMap wired into the gates: a `cuck` lane in `test/torture.mjs` (a moderate-load
  delete + re-insert hot loop at 0 B/op + a fill/clear retention cycle), five scenarios +
  a `cuckGrows` 0-delta canary + a `[Symbol.iterator]` must-fail in
  `test/perf/PerfGate.test.mjs`, and a `buildCuckooMap` witness vs a naive O(n) linear-scan
  map foil (collapses) with the in-place re-seed max-single-op spike in `test/witness.mjs`.

### Changed

- Version bumped **1.1.0 -> 1.2.0** (additive, backward-compatible -- the prior eleven
  members are byte-identical; the sole `O1.js` edits are the header member-count, the
  `VERSION` string, and the appended `CuckooMap` class). `VERSION` const / `package.json` /
  `llms.txt` in lockstep, enforced by the version-trinity test. New keywords (cuckoo,
  cuckoo-hashing, hash-map, hashmap, dictionary, exact-map, open-addressing, bounded-probe,
  integer-map).

### Docs

- `GUIDE.md` gains a CuckooMap flowchart leaf, a picker-table row, a `### CuckooMap (v1.2.0)`
  per-member section, and a SparseSet-vs-CuckooMap contrast (O(universe) dense integer set
  vs O(capacity) exact map over sparse / large integer keys) plus an approximate lite-filter
  contrast; intro count/version -> twelve / v1.2.0.
- `README.md` integrates CuckooMap across the spine (positioning + what-you-get, a Zero-GC
  design allocation table, API reference + a constants note, GOOD-FOR / NOT-FOR bullets incl.
  the SparseSet-vs-CuckooMap contrast, testing count); the repo-only benchmark matrix + its
  80-cell numbers are unchanged (CuckooMap stays out of the bench, like RingLog).
- `llms.txt` -> Version 1.2.0, twelve members, `VERSION -- '1.2.0'`, a `## CuckooMap` surface
  section + a design-bounds entry, the witness-gate note, and a roadmap that lists only
  SparseTable / StaticRMQ (1.3.0) as remaining post-1.0 work.

## [1.1.0] - 2026-09-16

### Added

- **`RingLog` -- the eleventh member: a zero-GC, WORST-CASE O(1) fixed-capacity LOSSY
  overwrite-oldest ring log ("keep the last N").** It mirrors `RingDeque`'s substrate
  exactly (ONE `Float64Array`, `_head` + `_count`, power-of-two capacity, branchless
  `& MASK` wrap) but INVERTS its full-push policy: `push(v)` never blocks and never
  throws on full -- it OVERWRITES the oldest entry and RETURNS it (`undefined` until the
  log first fills), the signature feature (a rolling-aggregate hook: subtract-evicted,
  add-new). Because a full push is a single read + overwrite + head advance (never a
  run), push is WORST-CASE O(1) -- RingLog joins the worst-case cohort with NO amortized
  spike and NO max-single-op line. Read-only snapshot surface: `get(i)` (oldest-relative,
  `undefined` out of range / non-int, never throws), `oldest()` / `newest()` (`undefined`
  on empty), `forEach` (alloc-free, oldest -> newest), `[Symbol.iterator]` (allocates per
  protocol), and getters `size` / `capacity` (rounded) / `isFull`. Deliberately NO
  popOldest / drain -- reach for `RingDeque` to consume / fail closed; the two are an
  honest teaching pair (lossy-overwrite vs fail-closed-at-capacity). Fail closed on the
  VALUE only (a non-number or NaN throws `[lite-o1]` a byte-identical no-op; `+/-Infinity`
  accepted; `null` never coerced), never on capacity. Realizes the overwrite-oldest preset
  deferred in [`decisions/0005`](./decisions/0005-ring-capacity-fail-closed.md); see the
  settled calls in [`decisions/0016`](./decisions/0016-ringlog.md).
- **`test/RingLog.test.js`** -- full behavioral suite: constructor rounding + RangeError
  cases, push-returns-`undefined`-while-filling / push-returns-exact-evicted-when-full,
  the full -> overwrite transition + the `& MASK` wrap boundary (white-box: push
  `2*cap+3` values, `_head` / oldest / newest / `get(i)` all asserted), the typeof-guard
  (Symbol / BigInt / object-with-valueOf / string / null / NaN throw a byte-identical
  no-op; `+/-Infinity` accepted), reads-on-empty + get-out-of-range -> `undefined`,
  forEach / iterator order, a byte-identical `clear()` proof, and a **>= 1e5-op
  differential fuzz** vs an Array-based lossy-ring oracle (return value + size / oldest /
  newest / `get(i)` / snapshot parity every step, non-vacuous).
- RingLog wired into the gates: a `ringLog` lane in `test/torture.mjs` (steady-full
  overwrite hot loop at 0 B/op + a fill/clear retention cycle), four scenarios +
  a `ringLogGrows` 0-delta canary + a `[Symbol.iterator]` must-fail in
  `test/perf/PerfGate.test.mjs`, and a `buildRingLog` witness vs a naive Array
  bounded-log foil (O(n) `shift`, collapses) in `test/witness.mjs`.

### Changed

- Version bumped **1.0.0 -> 1.1.0** (additive, backward-compatible -- the prior ten
  members are byte-identical; the sole `O1.js` edits are the header member-count, the
  `VERSION` string, and the appended `RingLog` class). `VERSION` const / `package.json` /
  `llms.txt` in lockstep, enforced by the version-trinity test. New keywords (ring-log,
  overwrite-oldest, lossy-ring, event-log, audit-log, telemetry, recent-n, circular-log).

### Docs

- `GUIDE.md` gains a RingLog flowchart leaf (no dead branch), a picker-table row, a
  `### RingLog (v1.1.0)` per-member section, and a RingDeque-vs-RingLog note (fail-closed
  vs lossy-overwrite); intro count/version -> eleven / v1.1.0.
- `README.md` integrates RingLog across the spine (positioning + what-you-get, a
  Zero-GC-design allocation table, API reference + a constants note, GOOD-FOR / NOT-FOR
  bullets incl. the RingDeque-vs-RingLog distinction, testing count); the repo-only
  benchmark matrix + its 80-cell numbers are unchanged (RingLog stays out of the bench).
- `llms.txt` -> Version 1.1.0, eleven members, `VERSION -- '1.1.0'`, a RingLog surface
  section, and a roadmap that no longer lists RingLog as planned.

## [1.0.0] - 2026-09-16

### Added

- **`GUIDE.md` decision layer above the per-member sections.** An ASCII decision
  flowchart routes on the discriminating questions (set vs queue/stack vs
  sliding-window vs grouping vs priority vs timer; integer-bounded key; worst-case vs
  amortized budget; sampling / frequency / min-max need; narrow vs wide bounded delay
  horizon), every leaf resolving to one of the ten members. A one-glance PICKER TABLE
  gives exactly one row per member ("if you need X -> Member, worst-case | amortized
  O(1)", with a one-line discriminator).

### Docs

- `README.md` polished and made uniform across all ten members: the Zero-GC design
  notes deep-dive now carries an allocation table + a gated-numbers paragraph for
  `BucketQueue`, `TimerWheel`, and `HierarchicalTimerWheel` (previously it stopped at
  `FreqO1`); the Testing section adds the `HierarchicalTimerWheel` coverage sentence.
- Benchmark section refreshed to the re-measured Bench v2 run: **ten members x 8
  dimensions = 80 cells** (was 72). D5 all-member bundle ~5.0 KB gzip (5085 B), with
  each lone import < 40% of all ten (`HierarchicalTimerWheel` closest at ~0.31). D6:
  0 major GC across all ten (torture + perf gates hold 0 B/op steady-state; the D6
  heap-delta sampler reads a 0-2 B/op wobble for `RingDeque` / `TimerWheel` /
  `HierarchicalTimerWheel`, and HTW carries the largest minor-GC pause). D3 memory +
  D1 latency tables extended to `HierarchicalTimerWheel` (the fourth amortized member
  with a real per-op tail). Bench v2 rigor documented: strong baselines, bootstrap
  confidence intervals, Mann-Whitney U significance, overhead subtraction, D7
  load-factor curve, `benchmark/METHODOLOGY.md` + `benchmark/Template.mjs`.
- `llms.txt` version + roadmap refreshed: SlotPool and the post-1.0 roster (RingLog,
  CuckooMap / Hopscotch, SparseTable / StaticRMQ) named as planned-not-shipped; test
  count 478.
- `GUIDE.md` benchmark section re-measured (80 cells; D1/D3/D5/D6 corrected for ten
  members) and its framing moved from "living skeleton" to a v1.0.0 stable-but-open
  guide; roadmap members list SlotPool + the post-1.0 roster honestly.

### Changed

- Version bumped **0.10.0 -> 1.0.0**; the public API is declared STABLE at its ten
  members (`VERSION` const / `package.json` / `llms.txt` in lockstep, enforced by the
  version-trinity test). No hot-path logic changed -- the sole `O1.js` edits are the
  `VERSION` string and the header version stamp; torture / witness / perf gates stay
  green.

## [0.10.0] - 2026-09-16

### Added

- **`HierarchicalTimerWheel` -- the tenth (capstone) member: a zero-GC, AMORTIZED O(1)
  CASCADING multi-level timing wheel.** The cascading sibling of `TimerWheel`: four nested
  levels in the Linux `tvec` shape (1x256 + 3x64, total delay range 2^26) let it schedule a
  far larger BOUNDED delay horizon (`delay` in `[0, 2^26)`) with the SAME zero-alloc
  substrate as the simple wheel -- one node per timer, moved between intrusive lists BY
  INDEX ONLY. As the clock advances, coarse timers CASCADE down to finer levels: a level-0
  wrap (every 256 ticks) re-files the next level's due bucket down (nested for levels 2/3),
  all by pointer surgery, ZERO allocation even on a cascade tick. `schedule` / `cancel` /
  `advance(1)` / `has` are amortized O(1); `drainDue` is O(due); a level-wrap tick runs the
  O(bucket) cascade -- the teaching MAX-single-op SPIKE (the witness gates it at >= 8x the
  typical tick), amortized O(1) over a timer's life. It shares no mutable module state with
  the other nine, so a bundler that imports one drops the rest (tree-shakeable). Getters:
  `size` / `capacity` / `universe` / `now` / `maxDelay` (2^26 - 1).
- Fail closed, mirroring `TimerWheel`: a bad id, a `delay >= 2^26`, or a NEW id past
  capacity throw a `[lite-o1]` `RangeError` as a BYTE-IDENTICAL no-op (every guard precedes
  the first write). DRAIN-BEFORE-CASCADE: `advance()` throws if a level-0 slot left behind
  is undrained. RE-ENTRANCY: `schedule` / `cancel` / `clear` from inside a fired `drainDue`
  callback are LEGAL; a re-entrant `advance()` (nested, or from inside a callback -- guarded
  by a `_busy` flag) THROWS `[lite-o1]`. `has` / `cancel` never throw (a bad / absent id is
  absent / false). The `now` ceiling is 2^53 (a `>=` guard keeps `now` + the stored Float64
  `expiry` integer-exact).
- **Benchmark suite (repo-only): `HierarchicalTimerWheel` added as the tenth subject.** Its
  primary foil is a FAIR one -- an alloc-free 4-ary min-heap (O(log n) per fired timer)
  driven by the same tick trace -- so `STRONG_BASELINE` is NA and `RATIONALE` records a
  FAIR-ALREADY verdict. Wired into every `Matrix.mjs` / `Dimensions.mjs` dispatch helper
  (each still throws `[bench] unhandled member` for an unknown member); `theoreticalMinPerLive`
  = 24 B/live (4 Uint32 columns + a Float64 expiry). The witness adds a
  `HierarchicalTimerWheel` section (amortized-flat vs the 4-ary heap + the gated cascade
  spike); `torture.mjs` and the `test:perf` gate add cascade-crossing zero-alloc scenarios.

### Docs

- `README.md`, `llms.txt`, `O1.d.ts`, and this changelog document the tenth member. New ADR
  [`0015`](./decisions/0015-hierarchical-timerwheel.md) records the settled design calls
  (the hybrid 1x256 + 3x64 geometry + why, the fail-closed `delay >= 2^26` `RangeError`,
  the re-entrancy contract where `advance()` throws, and the fair 4-ary-heap foil).

### Internal

- Version trinity bumped 0.9.0 -> 0.10.0 (`package.json` / `O1.js` `VERSION` / `llms.txt`),
  byte-identical. `O1.js` / `O1.d.ts` remain ASCII-only; `files[]` unchanged (the new member
  ships inside the existing single main file).
- **8-dimension benchmark suite (`benchmark/`, repo-only -- NOT part of the
  published surface).** The ecosystem MVP of RESEARCH.md section 3:
  it profiles the shipped members against the JS built-ins across eight axes -- D1 latency
  distribution (p50/p90/p99/p99.9/max, with + without forced GC), D2 amortized drift over long
  mixed traces, D3 memory footprint + stability, D4 cache behaviour (a labelled
  PORTABLE PROXY: dense-iteration vs random-lookup + a working-set stride sweep; no
  native perf counters), D5 bundle size + tree-shaking (esbuild min + gzip), D6 GC
  pressure + allocation-rate CURVE (the 0 B/op gate turned into a measured line over
  n=1e3..1e6), D7 scalability across key types + load factors, and D8 workload
  micro-benches (ECS / cache-hot-subset / churn). Run via `npm run bench` and
  `npm run bench:report` (a self-contained, zero-dep HTML report with hand-rolled
  inline SVG charts -> `benchmark/report.html`); NOT in `verify` (too slow). An
  applicability matrix emits the string `n/a` -- never 0 -- for cells that do not
  apply (fail closed; null is not zero). `esbuild` added as a DEV dependency only
  (the D5 bundler); zero RUNTIME deps preserved. `O1.js` / `O1.d.ts` / `files[]`
  unchanged by the suite. See ADR [`0009`](./decisions/0009-benchmark-suite.md).
- **`test/Bench.test.mjs`** -- the suite gate (in `npm test`): ANTI-VACUITY (every
  dimension returns positive, non-degenerate numbers; an empty array or an
  impossible 0 fails) + FIXED-SEED DETERMINISM (two runs at seed `0x9e3779b1`
  produce byte-identical workload trace hashes, using the repo's own Numerical
  Recipes LCG -- no new PRNG introduced).
- **Benchmark rigor additions (repo-only).** D1 gains a true
  per-op tail (`p99` / `max` via `process.hrtime.bigint()`, calibrated empty-call
  overhead subtracted and clamped >= 0) for the AMORTIZED members --
  `n/a` (never 0) for the worst-case-O(1) members. New
  `Harness.stats()` (median / mean / cv / stable, fail-closed on empty / zero-mean),
  bootstrap confidence intervals + a Mann-Whitney significance flag (seeded by the repo
  LCG, so determinism holds), uniform overhead-subtraction, a p99.99 tail, and a D3
  bytes/live load-factor curve; STRONG second baselines for the strawman foils with a
  per-member FAIR/STRAWMAN `RATIONALE` verdict; a package-agnostic `benchmark/Template.mjs`
  + `benchmark/METHODOLOGY.md` blueprint. A post-run drift sentinel (re-times SparseSet/D1
  and DISCLOSES thermal / turbo drift > 10% -- a warning, not a hard failure). CPU model +
  count recorded in the report meta. Every dispatch site is an explicit per-member branch
  ending in a loud `throw` (an unknown member fails closed, never silently defaulting). See
  ADR [`0009`](./decisions/0009-benchmark-suite.md).

## [0.9.0] - 2026-09-16

The ninth member of the O(1) family: a WORST-CASE O(1) BOUNDED "simple" timing wheel
(Varghese-Lauck's single-wheel variant, NOT the hashed / hierarchical one) -- the
standalone primitive behind O(1) timer scheduling. Tree-shakeable alongside SparseSet,
RingDeque, UnionFind, MonoDeque, MinStack, RandomSet, FreqO1, and BucketQueue (the nine
share no mutable module state).

### Added

- **`TimerWheel(universe, slots, capacity = universe)`** -- a zero-GC, WORST-CASE O(1)
  bounded "simple" timing wheel over PRIVATE `Uint32Array` id columns and a STATIC
  per-slot FIFO ring (NO public SlotPool; ADR 0003's SlotPool deferral STANDS --
  TimerWheel owns its own columns and stays self-contained + tree-shakeable):
  - Layout: IDS ride SparseSet's dense + sparse cross-check (the dense index is the
    stable node id), so `clear()` is O(1). Per NODE: which slot it is in (`_slotOf`) and
    an intrusive DOUBLY-linked FIFO list within a slot. Per SLOT (a STATIC array indexed
    0..slots-1, NO free-list): FIFO head/tail nodes. `slots` ROUNDS UP to the next power
    of two (MASK = slots-1); the `slots` getter reports the rounded value. A stale static
    slot head (left by a prior generation after `clear()`) is voided by the SAME
    `i < _size` cross-check that voids stale sparse entries (a slot s is non-empty iff
    `_sHead[s] < _size && _slotOf[_sHead[s]] === s`), so `clear()` needs no per-slot reset.
  - `schedule(id, delay) -> this` -- file id into slot `(now + delay) & MASK`. IDEMPOTENT
    no-op if id is already present (reschedule = cancel then schedule; the delay arg is
    still validated fail-closed). delay in [0, slots-1] -- the bounded delay range.
  - `cancel(id) -> boolean` -- unlink id from its slot FIFO (fixing head/tail via
    `_slotOf`) + swap-remove. true iff scheduled; a bad / absent id returns false, NEVER
    throws.
  - `drainDue(fn) -> void` -- fire + remove EXACTLY the timers present in the due slot
    (`slot[now & MASK]`) at ENTRY, calling fn(id, wheel) in FIFO order. O(due). SNAPSHOT
    semantics: a timer (re)scheduled during fn DEFERS to a later drainDue (a
    self-reschedule-at-0 fires once this drain then defers -> always terminates; periodic
    idiom = reschedule at delay >= 1), and a timer canceled during fn before it fires does
    NOT fire. Re-entrant schedule / cancel / clear from inside fn are supported; re-entrant
    ADVANCE throws (see advance). Mechanism (zero-alloc, O(due)): the due list is moved into
    a reserved DRAINING identity (`_sHead`/`_sTail` sized slots + 1) at entry so the real
    slot empties (schedules defer there), then head-drained (each step re-reads the head and
    breaks on `i >= _size || _slotOf[i] !== draining`, surviving a re-entrant cancel of any
    not-yet-fired node AND a re-entrant clear()/clear+repopulate). fn is user code (the one
    alloc exception).
  - `advance(ticks = 1) -> this` -- FAIL-CLOSED drain-before-advance: every slot left
    behind must be EMPTY (drained), else it throws `[lite-o1]` as a byte-identical no-op
    (the scan precedes the `now` mutation). ALSO throws if called from INSIDE a drainDue
    callback (an in-flight drain -- advancing would strand the un-fired due timers relabeled
    DRAINING, invisible to the real-slot scan). advance(1) is worst-case O(1) (one check +
    a counter add); advance(k) is O(k) checks. `ticks` in [0, 2^32-1]; `now` capped at 2^53
    via a `>=` guard (advance past it throws -- no precision loss).
  - `has(id) -> boolean` -- membership; a bad id is ABSENT, never throws.
  - `size` / `capacity` / `universe` / `slots` / `now` getters. `clear()` is O(1): resets
    the live count + the tick clock to 0, touches NO store.
  - `forEach(fn)` -- an O(size) alloc-free scan in DENSE STORAGE order (NOT time order;
    fn is (id, slot, wheel)), re-reading `size` each step so a re-entrant `cancel`
    self-terminates. `[Symbol.iterator]` -- an O(size) scan in the same order that
    ALLOCATES per protocol, kept out of the zero-alloc claims.
  - DRAIN-BEFORE-ADVANCE contract (what buys the worst-case O(1) with NO max-single-op
    line): `slot[now & MASK]` IS the due set, and `advance` refuses to lap over an
    undrained slot -- so a slot always holds exactly one rotation's timers, and there is
    NO cursor, NO absolute-deadline column, and NO O(gap) worst case (unlike BucketQueue).
    Space is O(capacity + slots) -- the O(slots) delay-range term is the documented
    co-headline; slots in [1, 2^31] is a TYPE bound. Fail closed: a bad id / delay throws
    `[lite-o1]` on the MUTATORS schedule / advance (typeof-guarded BEFORE the coercing
    `>>>` on BOTH the id and the delay/ticks arg, so a Symbol / BigInt never triggers a
    raw `TypeError`; `null` is not zero), but is ABSENT for the QUERIES has / cancel
    (never throw). A NEW id past capacity throws a byte-identical no-op. Pool sizing: at
    most `capacity` ids are live, one capacity-sized node slot per id, so the
    `size === capacity` guard makes over-allocation impossible; the static slots have no
    free-list to exhaust.
- **`TimerWheel` type surface** in `O1.d.ts` (constructor + five getters + the five
  methods + forEach + iterator), exercised by `test/types/o1.test-d.ts`.
- **`test/TimerWheel.test.js`** -- contract (every method, return types) + boundary
  (universe=1, slots=1, capacity=1, empty, full, id at 0 and universe-1, delay 0 and
  delay slots-1, slots power-of-two rounding) + WHITE-BOX priming of the `<` delay guard
  (delay===slots-1 ok, delay===slots throws) and the `>=` MAX_TICK ceiling guard (`_now`
  forced to 2^53-1, advance throws -- proving the guard is not dead code) as byte-identical
  no-ops + the drain-before-advance FAIL-CLOSED throw (advance over an undrained slot
  throws byte-identical) + FIFO drain order + clear/reuse (stale static slot heads voided)
  + re-entrant cancel / schedule from inside drainDue and forEach + a multi-tick wrap
  proof + a >= 3e5-op interleaved schedule / cancel / advance+drain differential fuzz vs a
  brute-force per-slot FIFO ORACLE over a wrapping clock, 0 divergences.

### Proof

- **Torture** (`node --expose-gc test/torture.mjs`): TimerWheel added to every phase --
  0 B/op on the hot path (a rolling drainDue + advance churn re-arming each fired timer),
  `maxMajor` 0, `maxPauseMs <= 2`, arrayBuffers delta <= 0, `tracker.size()` back to 0
  after the retention churn. The run proves 0 B/op across ALL NINE members.
- **Witness** (`node test/witness.mjs`): a TimerWheel single TICK (`drainDue` + `advance`,
  with slots >= n so ~1 timer is due per tick) stays FLAT from size 1e3 to 1e5 vs a
  NAIVE-SCAN scheduler that scans all n pending deadlines each tick (O(n)/tick). Measured
  flatness ~0.85 (steady window size >= 1e4), naive foil ~0.10 (a TRUE O(n) foil, so it
  hits the standard <= 0.55 collapse -- unlike BucketQueue's O(log n) heap),
  TimerWheel/naive ratio ~615x (gate >= 1.5x). NO MAX-single-op line: every hot op is
  worst-case O(1).
- **Perf gate** (`npm run test:perf`): five new zero-alloc scenarios (schedule-churn,
  drainDue-drain, cancel-churn, advance-tick, forEach-drain), with a `twGrows` 0-delta
  canary on ALL backing `Uint32Array` columns (the id substrate + node columns + the
  static slot head/tail arrays), plus an iterator-into-fresh-array `mustFail` teeth case.

### Changed

- `VERSION` -> `'0.9.0'`; `package.json` version + description + keywords
  (`timing-wheel`, `timer-wheel`, `timer`, `scheduler`, `event-scheduling`,
  `delayed-execution`). The three version sites (`package.json` / `VERSION` / `llms.txt`)
  move together. The prior EIGHT class bodies (SparseSet / RingDeque / UnionFind /
  MonoDeque / MinStack / RandomSet / FreqO1 / BucketQueue) are BYTE-IDENTICAL -- only the
  `O1.js` header comment, the `VERSION` const, the appended `TW_NIL` + `class TimerWheel`,
  and the prior members' `VERSION` test assertions changed.

### ADR

- [`0014`](./decisions/0014-timerwheel.md) -- the bounded-simple-wheel decision (and why
  a hierarchical / hashed wheel is a deferred future member), the drain-before-advance
  contract (and why it buys worst-case O(1) / no max-single-op line, vs the amortized
  cursor alternative), the O(slots) bounded-delay space co-headline, the naming honesty
  (simple not hashed), the private-columns / static-slots / no-free-list decision (ADR
  0003's SlotPool deferral stands), the O(1)-clear-over-static-slots cross-check, the FIFO
  within-slot order + SNAPSHOT drain re-entrancy (move-to-DRAINING + head-drain), the
  idempotent-schedule / fail-closed decisions, and the O(n) naive-scan witness-foil rationale.

## [0.8.0] - 2026-09-16

The eighth member of the O(1) family: an AMORTIZED O(1) MONOTONE integer priority
queue ("Dial" / bucket queue) -- the standalone primitive behind Dial's algorithm
(Dijkstra over small integer priorities). Tree-shakeable alongside SparseSet,
RingDeque, UnionFind, MonoDeque, MinStack, RandomSet, and FreqO1 (the eight share no
mutable module state).

### Added

- **`BucketQueue(universe, ceiling, capacity = universe)`** -- a zero-GC, AMORTIZED
  O(1) monotone integer priority queue over PRIVATE `Uint32Array` key columns and a
  STATIC per-priority bucket array (NO public SlotPool; ADR 0003's SlotPool deferral
  STANDS -- BucketQueue owns its own columns and stays self-contained + tree-shakeable):
  - Layout: KEYS ride SparseSet's dense + sparse cross-check (the dense index is the
    stable node id), so `clear()` is O(1). Per KEY: its priority (== its bucket index)
    and an intrusive DOUBLY-linked FIFO list within a bucket. Per BUCKET (a STATIC array
    indexed by priority 0..ceiling, NO free-list): FIFO head/tail key nodes. A scalar
    cursor is the monotone frontier; extractMin / peekMin advance it FORWARD over
    emptied buckets to the min non-empty bucket. A stale static bucket head (left by a
    prior generation after `clear()`) is voided by the SAME `i < _n` cross-check that
    voids stale sparse entries (a bucket p is non-empty iff `_bHead[p] < _n &&
    _prio[_bHead[p]] === p`), so `clear()` needs no per-bucket reset.
  - `insert(k, p) -> this` -- insert k at priority p. IDEMPOTENT no-op if k is already
    present (use decreaseKey to lower it).
  - `decreaseKey(k, newPrio) -> this` -- lower k's priority. An ABSENT key, or a newPrio
    that is not a strict decrease, is a documented no-op (the conventional relaxation
    semantics -- decreaseKey only ever lowers).
  - `extractMin() -> number|undefined` -- remove + return the min-priority key (FIFO
    tie-break); advances the cursor FORWARD only. `undefined` on empty, NEVER throws.
  - `peekMin() -> number|undefined` -- the min-priority key without removing it.
  - `priorityOf(k) -> number` -- k's priority, or **-1 if absent / bad** key. NEVER
    throws (-1 is the unambiguous "not tracked" sentinel; every real priority is a
    non-negative integer in [0, ceiling]).
  - `has(k) -> boolean` -- membership; a bad key is ABSENT, never throws.
  - `size` / `capacity` / `universe` / `ceiling` / `cursor` getters. `clear()` is O(1):
    resets the live count + the cursor to 0, touches NO store.
  - `forEach(fn)` -- an O(size) alloc-free scan in DENSE STORAGE order (NOT priority
    order; fn is (key, priority, queue)), re-reading `size` each step so a re-entrant
    `extractMin` self-terminates. `[Symbol.iterator]` -- an O(size) scan in the same
    order that ALLOCATES per protocol, kept out of the zero-alloc claims.
  - MONOTONE contract (what buys the amortized O(1)): the extract order is
    non-decreasing and the cursor NEVER rewinds -- an insert below the cursor, or a
    decreaseKey to a priority below the cursor, throws `[lite-o1]` fail-closed (a
    byte-identical no-op). The cursor's total travel across a full drain is <= ceiling+1,
    so extractMin amortizes to O(1) even though a single extractMin is O(gap) worst-case.
    Space is O(ceiling) -- a documented co-headline (the static bucket arrays are length
    ceiling+1); ceiling in [0, 2^31-1] is a TYPE bound, not a practical size. Fail
    closed: a bad key / priority throws `[lite-o1]` on the MUTATORS insert / decreaseKey
    (typeof-guarded BEFORE the coercing `>>>`, so a Symbol / BigInt never triggers a raw
    `TypeError`; `null` is not zero), but is ABSENT for the QUERIES has / priorityOf
    (never throw). A NEW key past capacity throws a byte-identical no-op. Pool sizing: at
    most `capacity` keys are live, one capacity-sized node slot per key, so the
    `n === capacity` guard makes over-allocation impossible; the static buckets have no
    free-list to exhaust.
- **`BucketQueue` type surface** in `O1.d.ts` (constructor + five getters + the six
  methods + forEach + iterator), exercised by `test/types/o1.test-d.ts`.
- **`test/BucketQueue.test.js`** -- contract (every method, return types) + boundary
  (universe=1, ceiling=0, capacity=1, empty, full, key at 0 and universe-1, priority at
  0 and ceiling) + WHITE-BOX priming of the `>=` ceiling guard (prio===ceiling ok,
  prio>ceiling throws) and the rewind guard (extract to advance the cursor, then insert
  / decreaseKey below it throws) as byte-identical no-ops + FIFO tie-break + clear/reuse
  (stale static buckets voided) + re-entrant forEach / for-of + a large monotone-drain
  vs an independent oracle + a >= 3e5-op interleaved insert / decreaseKey / peekMin /
  extractMin differential fuzz vs a brute-force ORACLE (a `Map` of key -> {prio, tick} +
  a min-scan), 0 divergences.
- **`test/QaAudit.test.js`** -- a BucketQueue adversarial block: Symbol / BigInt /
  object-with-valueOf / boxed Number / NaN / null / -1 / 1.5 / >= universe / > ceiling
  keys AND priorities rejected typeof-first on the mutators with a byte-identical no-op
  state; has / priorityOf never throw (priorityOf returns -1); the rewind guard as a
  byte-identical no-op; -0 aliasing key 0 and priority 0; re-entrant extractMin from
  inside forEach; the O(1) clear() voiding stale static buckets across a lower-priority
  second generation.

### Proof

- **Torture** (`node --expose-gc test/torture.mjs`): BucketQueue added to every phase --
  0 B/op on the hot path (a rolling extractMin + insert churn), `maxMajor` 0,
  `maxPauseMs <= 2`, arrayBuffers delta <= 0, `tracker.size()` back to 0 after the
  retention churn. The run proves 0 B/op across ALL EIGHT members.
- **Witness** (`node test/witness.mjs`): BucketQueue `extractMin` stays FLAT from size
  1e3 to 1e5 (a steady-state monotone churn) vs an ALLOC-FREE binary MIN-HEAP driven by
  the SAME trace (O(log n)/op). Flatness >= 0.70 (steady window size >= 1e4),
  BucketQueue/heap ratio >= 1.5x. The O(log n) heap foil decays only gently (it cannot
  reach the O(n) foils' 0.55 collapse over a steady window), so it is REPORTED and
  asserted merely to be LESS flat than the bucket queue -- the evidence is the sustained
  throughput lead, not a foil collapse. Prints the MAX single-op time (an O(gap) cursor
  jump) beside a typical O(1) extractMin -- the amortized-honesty bar (reported, NOT
  gated), like MonoDeque.
- **Perf gate** (`npm run test:perf`): three new zero-alloc scenarios (insert-churn,
  extract-drain, decreaseKey-churn) plus a forEach-drain, with a `bucketGrows` 0-delta
  canary on ALL backing `Uint32Array` columns (the key substrate + node columns + the
  static bucket head/tail arrays), plus an iterator-into-fresh-array `mustFail` teeth case.

### Changed

- `VERSION` -> `'0.8.0'`; `package.json` version + description + keywords
  (`priority-queue`, `bucket-queue`, `dial`, `dijkstra`, `monotone-priority-queue`). The
  three version sites (`package.json` / `VERSION` / `llms.txt`) move together. The
  SparseSet / RingDeque / UnionFind / MonoDeque / MinStack / RandomSet / FreqO1 class
  bodies are BYTE-IDENTICAL -- only the `O1.js` header comment, the `VERSION` const, and
  their `VERSION` test assertions changed.

### ADR

- [`0013`](./decisions/0013-bucketqueue-dial.md) -- the monotone-cursor invariant (and
  why it buys amortized O(1)), the conditional-on-C + amortized honesty, the O(ceiling)
  space co-headline, the static-buckets-no-free-list decision (and why ADR 0003's
  SlotPool deferral stands), the O(1)-clear-over-static-buckets cross-check, the FIFO
  within-bucket tie-break, the lean surface, the priorityOf(absent) = -1 rationale, the
  insert-present / decreaseKey-absent / non-strict-decrease no-op decisions, the
  pool-sizing / exhaustion-impossible-under-contract proof, and the binary-heap-foil
  witness (and why an O(log n) foil is gated differently from an O(n) foil).

[0.8.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.8.0

## [0.7.0] - 2026-09-16

The seventh member of the O(1) family: a WORST-CASE O(1) frequency structure -- the
standalone primitive behind O(1) LFU eviction. Tree-shakeable alongside SparseSet,
RingDeque, UnionFind, MonoDeque, MinStack, and RandomSet (the seven share no mutable
module state).

### Added

- **`FreqO1(universe, capacity = universe, maxFreq = 2**32 - 2)`** -- a zero-GC,
  WORST-CASE O(1) frequency structure over PRIVATE `Uint32Array` node + bucket pools
  (NO public SlotPool export; ADR 0003's SlotPool deferral STANDS -- FreqO1 owns its
  own pool and stays self-contained + tree-shakeable):
  - Layout: KEYS ride SparseSet's dense + sparse cross-check (the dense index is the
    stable node id), so `clear()` is O(1). Per KEY: frequency, bucket-of, and an
    intrusive DOUBLY-linked FIFO list within a bucket. Per BUCKET (a 1-based bump +
    free-stack pool): the frequency it represents, prev/next in a list sorted
    ASCENDING by frequency, and FIFO head/tail nodes; the list head is the
    min-frequency bucket, so `peekMin` / `popMin` are O(1).
  - `add(k) -> this` -- ensure k is tracked at frequency 1 if absent; IDEMPOTENT
    no-op if already present (does NOT bump).
  - `increment(k) -> this` -- record one access: insert at frequency 1 if absent,
    else frequency += 1. O(1) WORST-CASE.
  - `frequencyOf(k) -> number` -- k's frequency, or 0 if absent / bad key. NEVER
    throws (0 = not tracked is the correct frequency semantics).
  - `has(k) -> boolean` -- membership; a bad key is ABSENT, never throws.
  - `peekMin() -> number|undefined` / `popMin() -> number|undefined` -- read / remove
    the least-frequently-used key (lowest frequency; FIFO / insertion-order tie-break
    -- the earliest-inserted key in that frequency bucket). `undefined` on empty,
    NEVER throw. O(1) WORST-CASE.
  - `size` / `capacity` / `universe` / `maxFrequency` getters. `clear()` is O(1):
    resets the live count + the bucket-list head + the bucket pool (bump + free stack)
    -- four scalars, touches NO store.
  - `forEach(fn)` -- an O(size) alloc-free scan in DENSE STORAGE order (NOT frequency
    order; fn is (key, frequency, freq)), re-reading `size` each step so a re-entrant
    `popMin` self-terminates. `[Symbol.iterator]` -- an O(size) scan in the same order
    that ALLOCATES per protocol, kept out of the zero-alloc claims.
  - Lean LFU surface: NO decrement, NO peekMax, NO delete(k). `MAX_FREQ = 2**32 - 2`
    (counts live in a Uint32 slot, so the ceiling leaves room for the `freq + 1`
    write); an increment past `maxFrequency` throws `[lite-o1]` rather than wrap.
    Fail closed: a bad key throws `[lite-o1]` on the MUTATORS add / increment
    (typeof-guarded BEFORE the coercing `>>>`, so a Symbol / BigInt never triggers a
    raw `TypeError`; `null` is not zero), but is ABSENT for the QUERIES has /
    frequencyOf (never throw). A NEW key past capacity, or a bump past maxFrequency,
    throws a byte-identical no-op. Bucket-pool sizing: non-empty buckets partition the
    live keys, so at rest there are <= size <= capacity of them; a single increment
    transiently peaks at size + 1 <= capacity + 1, so the pool holds capacity + 1
    usable buckets and exhaustion CANNOT occur under the contract (the
    `_poolExhausted` throw is a fail-closed guard, never reached).
- **`FreqO1` type surface** in `O1.d.ts` (constructor + four getters + the six methods
  + forEach + iterator), exercised by `test/types/o1.test-d.ts`.
- **`test/FreqO1.test.js`** -- contract (every method, return types) + boundary
  (universe=1, capacity=1, empty, full, single key, key at 0 and universe-1,
  all-same-frequency, deep-frequency chains, the maxFreq / maxFreq=1 ceilings,
  fanned-out distinct frequencies) + a >= 1e6-op interleaved
  add / increment / frequencyOf / peekMin / popMin differential fuzz vs a
  brute-force ORACLE (a Map of key -> {freq, tick} + a min-scan), 0 divergences,
  asserting popMin returns lowest-freq / earliest-arrival on ties throughout.
- **`test/QaAudit.test.js`** -- a FreqO1 adversarial block: Symbol / BigInt /
  object-with-valueOf / boxed Number / NaN / null / -1 / 1.5 / >= universe rejected
  typeof-first on the mutators with a byte-identical no-op state; frequencyOf / has /
  peekMin / popMin never throw on bad / empty; re-entrant increment / popMin from
  inside forEach and a for-of walk stay memory-safe; the maxFreq ceiling throw primed
  exactly at the boundary; -0 aliasing key 0.

### Proof

- **Torture** (`node --expose-gc test/torture.mjs`): FreqO1 added to every phase --
  0 B/op on the hot path (increment + popMin churn -- a `freqBpc` metric),
  `maxMajor` 0, `maxPauseMs <= 2`, arrayBuffers delta <= 0, `tracker.size()` back to
  0 after the retention churn. The run proves 0 B/op across ALL SEVEN members.
- **Witness** (`node test/witness.mjs`): FreqO1 `increment` + `peekMin` stays FLAT
  from size 1e3 to 1e5 vs a naive frequency table that linearly scans all n counts to
  find the LFU key (O(n)/query). Flatness >= 0.70 (steady window size >= 1e4), foil
  flatness <= 0.55, ratio >= 1.5x. NO MAX-single-op line (worst-case O(1)).
- **Perf gate** (`npm run test:perf`): three new zero-alloc scenarios
  (increment-churn, popMin-drain, forEach-drain) with a `freqGrows` 0-delta canary on
  ALL backing `Uint32Array` columns (the key substrate + node columns + bucket pool),
  plus an iterator-into-fresh-array `mustFail` teeth case.

### Changed

- `VERSION` -> `'0.7.0'`; `package.json` version + description + keywords (`lfu`,
  `lfu-cache`, `frequency`, `frequency-counter`). The three version sites
  (`package.json` / `VERSION` / `llms.txt`) move together. The SparseSet / RingDeque /
  UnionFind / MonoDeque / MinStack / RandomSet class bodies are BYTE-IDENTICAL -- only
  the `O1.js` header comment, the `VERSION` const, and their `VERSION` test assertions
  changed.

### ADR

- [`0012`](./decisions/0012-freqo1.md) -- the private-node-pool decision (and why
  ADR 0003's SlotPool deferral stands), the FIFO tie-break, the lean LFU surface, the
  `MAX_FREQ = 2**32 - 2` ceiling, the bucket-pool sizing proof (exhaustion cannot
  occur under the contract), and the memory-cost note.

[0.7.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.7.0

## [0.6.0] - 2026-09-16

The sixth member of the O(1) family: an integer set that ALSO samples a
uniform-random live member in WORST-CASE O(1). Tree-shakeable alongside SparseSet,
RingDeque, UnionFind, MonoDeque, and MinStack (the six share no mutable module state).

### Added

- **`RandomSet(universe, capacity = universe, seed = 0x9e3779b1)`** -- a zero-GC
  O(1) integer set (a dense + sparse `Uint32Array` pair) that adds WORST-CASE O(1)
  uniform sampling on top of SparseSet's substrate:
  - It DUPLICATES SparseSet's cross-check substrate verbatim -- `add(k) -> this`,
    `has(k) -> boolean`, `delete(k) -> boolean` (swap-last), `clear()` (O(1), zeroes
    no store), `forEach(fn)` (alloc-free, insertion order), `[Symbol.iterator]`,
    `size` / `capacity` getters -- with the SAME fail-closed + never-throw-query +
    null-is-not-zero + `-0`-aliases-0 contract. SparseSet's own class body is left
    BYTE-IDENTICAL.
  - `sample() -> number|undefined` -- a uniform-random live member WITHOUT removing
    it (a pure peek of the SET; it DOES advance the RNG word). WORST-CASE O(1),
    zero-alloc, `undefined` on empty, NEVER throws.
  - `removeRandom() -> number|undefined` -- remove AND return a uniform-random live
    member via the same swap-last delete uses (the sparse/dense cross-check stays
    exact). WORST-CASE O(1), zero-alloc, `undefined` on empty, NEVER throws.
  - The RNG is a per-instance Numerical Recipes LCG
    (`s = (s * 1664525 + 1013904223) >>> 0`) mapped to an index by the HIGH bits
    (`idx = floor(s / 2^32 * n)`), NOT `s % n` (the LCG's low bits are weak). NO
    rejection sampling (it would break worst-case O(1)); the residual multiply-bias
    (`<= n / 2^32`) is DISCLOSED, not coded around. Uniformity is statistical, not
    cryptographic.
  - The seed is a POSITIONAL 3rd ctor arg stored per-instance (NEVER module-level
    state), validated fail-closed at the ctor door (a non-integer / non-number
    throws `[lite-o1]`, typeof-guarded before coercion; any integer is folded into
    the uint32 domain via `>>> 0`). Two DEFAULT-seeded instances holding the same
    members therefore produce IDENTICAL sequences -- pass distinct seeds to
    decorrelate.
- **`RandomSet` type surface** in `O1.d.ts` (constructor + getters + the SparseSet
  methods + `sample` / `removeRandom`), exercised by `test/types/o1.test-d.ts`.
- **`test/RandomSet.test.js`** -- contract + boundary + fuzz-vs-Set-oracle +
  UNIFORMITY (100 members x 1e6 `sample()` draws at seed `0x9e3779b1`: every bucket
  in [9400, 10600] AND chi-square < 148.23 [99.9%, 99 df], deterministic across runs)
  + DETERMINISM (two same-seed instances give identical 1e5-draw sequences; distinct
  seeds diverge within 10 draws) + a 10000-member `removeRandom()` drain returning
  every key exactly once with the cross-check intact throughout.

### Changed

- `VERSION` -> `'0.6.0'`; `package.json` version + description + keywords
  (`random-set`, `reservoir-sampling`, `uniform-sampling`, `random-sampling`,
  `getrandom`). The three version sites (`package.json` / `VERSION` / `llms.txt`)
  move together.

### Proof

- **Torture** (`node --expose-gc test/torture.mjs`): RandomSet added to every phase
  -- 0 B/op on the hot path (sample + removeRandom churn), `maxMajor` 0,
  `maxPauseMs <= 2`, arrayBuffers delta <= 0, `tracker.size()` back to 0 after the
  retention churn. The prior five members stay 0 B/op.
- **Witness** (`node test/witness.mjs`): RandomSet `sample()` stays FLAT from size
  1e3 to 1e5 vs a native Set that iterates-to-the-k-th to pick uniformly (O(n)/pick,
  walked alloc-free with `Set.forEach` -- an honest SPEED foil, NOT
  `Array.from(set)[k]`). Flatness >= 0.70 (steady window size >= 1e4), foil flatness
  <= 0.55, ratio >= 1.5x. NO MAX-single-op line (worst-case O(1)).
- **Perf gate** (`npm run test:perf`): four new zero-alloc scenarios (sample-read,
  removeRandom-drain, add-churn, forEach-scan) with a `randGrows` 0-delta counter on
  both `Uint32Array` columns, plus an iterator-teeth `mustFail`.

### ADR

- [`0011`](./decisions/0011-randomset.md) -- the distinct-class-reusing-substrate
  choice, the per-instance positional seed, the high-bits index map with the
  residual-multiply-bias + LCG-weak-low-bits disclosure, `sample()` + `removeRandom()`,
  the naive-Set-pick foil, and the identical-default-seed-sequences note.

## [0.5.0] - 2026-09-16

The fifth member of the O(1) family: a fixed-capacity numeric stack that reports
the current minimum OR maximum of every live element in WORST-CASE O(1) (no
amortization asterisk). Tree-shakeable alongside SparseSet, RingDeque, UnionFind,
and MonoDeque (the five share no mutable module state).

### Added

- **`MinStack(capacity, kind)`** -- a zero-GC, WORST-CASE O(1) fixed-capacity
  numeric stack that also reports the running min / max, over TWO parallel
  `Float64Array` columns (value + a running-extreme prefix):
  - `push(v) -> this` -- push v onto the top, carrying the running extreme forward
    in ONE compare (`ext[n] = (n===0) ? v : min-or-max(v, ext[n-1])`). WORST-CASE
    O(1) -- it never pops a run, so there is no amortized spike.
  - `pop() -> number|undefined` / `peek() -> number|undefined` -- remove / read the
    TOP value. O(1); `undefined` on empty, NEVER throw. `pop` just decrements the
    top pointer (the prefix below is already correct -- no recompute).
  - `extreme() -> number|undefined` -- the current min / max (per the frozen kind)
    of every live element, a single running-extreme prefix read. O(1) WORST-CASE;
    `undefined` on empty. Named `extreme()` (it parallels `MonoDeque.value()`).
  - `kind` getter (frozen 'min' | 'max'), `size` getter (live elements), `capacity`
    getter. `clear()` is O(1): resets the top pointer, touches NO store.
  - Capacity is EXACT -- NO power-of-two rounding (a stack has a linear top pointer,
    no `& MASK` wrap): `new MinStack(1000, 'min').capacity === 1000`. This is a
    deliberate departure from RingDeque / MonoDeque.
  - `forEach(fn)` -- an O(k) alloc-free scan TOP -> BOTTOM (pop order; fn is
    (value, index, stack)), the documented exception excluded from the
    zero-alloc-per-op claims. `[Symbol.iterator]` -- an O(k) TOP -> BOTTOM scan that
    ALLOCATES a `{value, done}` per step by protocol, kept out of the zero-alloc claims.
  - Ceiling: capacity in `[1, 2^31]`. HONEST NOTE: the `ext[]` column DOUBLES the
    backing memory, so a 2^31 MinStack is ~32 GiB -- the ceiling is a TYPE bound
    (a legal index fits a Float64 slot), not a size any host allocates. Fail closed:
    a non-clean value (non-number or NaN; `+/-Infinity` accepted) throws `[lite-o1]`
    (typeof-guarded FIRST, so a Symbol / BigInt never triggers a raw `TypeError`);
    a FULL stack push throws a byte-identical no-op; a bad capacity / kind throws
    `[lite-o1]`. `null` is not zero.
- **`O1.d.ts`** -- MinStack ambient types added.
- **The O(1) Witness** (`test/witness.mjs`) -- a MinStack `extreme()` depth-sweep
  `[1e3, 1e4, 1e5]` on a strictly-DECREASING feed (every push rewrites `ext` -- the
  worst case) vs a NAIVE plain-array stack that RESCANS all live elements each query
  (O(depth)); MinStack flatness `>= 0.70`, naive foil `<= 0.55`, ratio `>= 1.5x`.
  Gated over the steady window depth `>= 1e4` (the 1e3 point is a pure-L1 micro-case
  that turbo-spikes as the flatness denominator -- shown, not gated; the 0.70 floor
  is unchanged, only the DOMAIN is pinned, mirroring the ADR-0004 amendment). There
  is NO MAX-single-op line (unlike MonoDeque): push is worst-case O(1), so there is
  no amortized pop-storm to expose -- the flat line IS the worst-case claim.
- **Torture gate** -- MinStack push / pop / peek / extreme cycles at 0 B/op (a
  `minBpc` metric alongside the four prior per-op figures), 0 major GC, tracker size
  0, arrayBuffers delta 0. The run proves 0 B/op across ALL FIVE members.
- **Perf gate** (`test/perf/PerfGate.test.mjs`) -- MinStack push-churn, pop-drain
  (bulk fill then drain), and extreme + peek read scenarios at 0 scavenges / 0
  old-gen / 0 arrayBuffers and a 0-delta `minGrows` counter on BOTH `Float64Array`
  columns, plus a `[Symbol.iterator]`-into-fresh-array must-fail teeth case.
- **MinStack `node:test` cases** -- contract + boundary (reject Symbol / BigInt /
  object-with-valueOf / NaN / non-number / null / undefined; ctor rejects a bad
  capacity + a bad kind; capacity is EXACT, not rounded) + empty-undefined edges + a
  byte-identical full-throw no-op + a byte-identical `clear()` (same buffer identity)
  + a >= 1e6-op interleaved push / pop differential fuzz (both 'min' and 'max')
  against a brute-force `Math.min` / `Math.max` oracle over the live array (0
  divergences), proving after each pop that `extreme()` equals the pre-push extreme
  exactly.
- ADR [`0010`](./decisions/0010-minstack.md) (the worst-case-O(1) running-extreme
  substrate, the exact-capacity-no-rounding departure, the REJECTED compressed
  second-stack alternative, and the 2^31 / memory honesty note).

### Changed

- `VERSION` bumped to `'0.5.0'` (synced across `package.json`, the `VERSION` const
  in `O1.js`, and `llms.txt`). New keywords: min-stack, min-max-stack, stack,
  running-minimum. The SparseSet / RingDeque / UnionFind / MonoDeque class bodies
  are BYTE-IDENTICAL -- only the O1.js header comment, the `VERSION` const, and their
  `VERSION` test assertions changed.

[0.5.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.5.0

## [0.4.0] - 2026-09-15

The fourth member of the O(1) family: a monotonic deque for O(1)-amortized
sliding-window minimum / maximum. Tree-shakeable alongside SparseSet, RingDeque,
and UnionFind (the four share no mutable module state).

### Added

- **`MonoDeque(capacity, kind)`** -- a zero-GC, O(1)-amortized monotonic deque for
  sliding-window min / max, over TWO parallel `Float64Array` columns (value +
  monotonic seq) inside a head + count power-of-two ring (`& MASK` wrap, capacity
  rounded UP to the next power of two):
  - `push(v) -> seq` -- assign the next monotonic seq, pop all DOMINATED back
    entries (min: `back.value >= v`; max: `back.value <= v`), then append; returns
    the assigned seq. O(1)-AMORTIZED (each element pushed and popped at most once).
  - `evictOlderThan(seq) -> void` -- drop front entries whose stored seq <= the
    given seq (the caller's window slide). O(1)-amortized.
  - `value() -> number|undefined` / `frontSeq() -> number|undefined` -- the current
    window extreme and its seq (front reads). O(1) worst-case; `undefined` on
    empty, NEVER throw.
  - `kind` getter (frozen 'min' | 'max'), `size` getter (live entries), `capacity`
    getter (power-of-two, rounded up). `clear()` is O(1): resets head + count + the
    seq counter, touches NO store (numbers retain no references; seq restarts at 0).
  - The window is CALLER-DRIVEN (a primitive, not a policy): push appends,
    evictOlderThan drops what the caller slid past -- one instance serves any
    windowing rule (count / time / event based).
  - `forEach(fn)` -- an O(k) alloc-free scan front -> back (fn is (value, seq,
    deque)), the documented exception excluded from the zero-alloc-per-op claims.
    `[Symbol.iterator]` -- an O(k) scan that ALLOCATES a `[value, seq]` tuple per
    step by protocol, kept out of the zero-alloc claims.
  - Ceilings: capacity in `[1, 2^31]`; `MAX_SEQ = 2^53` (seqs live in a Float64
    slot -- a push past 2^53 throws rather than lose integer precision; `clear()` to
    reuse). Fail closed: a non-clean value (non-number or NaN; `+/-Infinity`
    accepted) throws `[lite-o1]` (typeof-guarded FIRST, so a Symbol / BigInt never
    triggers a raw `TypeError`); a FULL ring push throws a byte-identical no-op; a
    bad capacity / kind / evict-seq throws `[lite-o1]`. `null` is not zero.
- **`O1.d.ts`** -- MonoDeque ambient types added.
- **The O(1) Witness** (`test/witness.mjs`) -- a MonoDeque amortized-push W-sweep
  `[1e3, 1e4, 1e5]` vs a NAIVE window-min foil that RESCANS the whole window each
  step (O(W)/element); MonoDeque flatness `>= 0.70`, naive foil `<= 0.55`, ratio
  `>= 1.5x`. Also prints the MAX single-op time (an O(W) pop-storm) beside a
  typical O(1) push -- the amortized-honesty bar (measured ~0.04 ms vs ~0.0002 ms
  at W=1e5).
- **Torture gate** -- MonoDeque push / evict / value cycles at 0 B/op (a `monoBpc`
  metric alongside the three prior per-op figures), 0 major GC, tracker size 0,
  arrayBuffers delta 0. The run proves 0 B/op across ALL FOUR members.
- **Perf gate** (`test/perf/PerfGate.test.mjs`) -- MonoDeque push-churn,
  evict-heavy (bulk front drop), and value + frontSeq read scenarios at 0
  scavenges / 0 old-gen / 0 arrayBuffers and a 0-delta `monoGrows` counter on BOTH
  `Float64Array` columns, plus a `[Symbol.iterator]`-into-fresh-array must-fail
  teeth case.
- **MonoDeque `node:test` cases** -- contract + boundary (reject Symbol / BigInt /
  object-with-valueOf / NaN / non-number / null / undefined; ctor rejects a bad
  capacity + a bad kind) + empty-undefined edges + a byte-identical full-throw
  no-op + a >= 1e6-op push / evictOlderThan / value differential fuzz (both 'min'
  and 'max') against a brute-force sliding-window-extreme oracle (0 divergences),
  proving the monotone invariant and the amortized bound (total pops <= total
  pushes) in one trace.
- ADR [`0008`](./decisions/0008-monodeque-monotonic-amortized.md) (monotonic
  invariant, amortized-honesty hook, caller-driven windowing, the two-column
  numeric ring substrate, and the MAX_SEQ 2^53 ceiling).

### Changed

- `VERSION` bumped to `'0.4.0'` (synced across `package.json`, the `VERSION` const
  in `O1.js`, and `llms.txt`). New keywords: monotonic-deque, monotonic-queue,
  sliding-window, min, max. The SparseSet / RingDeque / UnionFind class bodies are
  BYTE-IDENTICAL -- only the O1.js header comment, the `VERSION` const, and their
  `VERSION` test assertions changed.

[0.4.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.4.0

## [0.3.0] - 2026-09-15

The third member of the O(1) family: a disjoint-set forest with near-O(1)
amortized find / union -- the family's amortized-honesty member. Tree-shakeable
alongside SparseSet and RingDeque (the three share no mutable module state).

### Added

- **`UnionFind(n)`** -- a zero-GC near-O(1) (amortized alpha(n)) disjoint-set
  forest over TWO flat `Uint32Array` columns (parent + subtree size), fixed
  element count `n` (elements are `[0, n)`):
  - `find(x)` / `union(a, b)` / `connected(a, b)` / `componentSize(x)` -- all
    O(1)-AMORTIZED, zero allocation after construction. `count` getter (live
    component count, maintained in O(1) -- never scanned) and `capacity` getter
    (the fixed universe `n`; there is deliberately NO `size` getter).
  - PATH HALVING on `find` (iterative, no recursion / no stack array -- the tree
    flattens as a side effect of querying it) + UNION BY SIZE (smaller root
    attached under larger). `count` decrements EXACTLY once per real merge.
  - `reset()` -- the HONEST O(n) exception: re-singleton every element in a single
    bulk pass over the existing arrays (allocates nothing, but is O(n), NOT a
    zero-alloc-per-op hot path; named `reset()`, not `clear()`, to flag the cost).
  - `forEachRoots(fn)` -- an O(n) alloc-free full scan of the current roots
    (documented exception, excluded from the zero-alloc-per-op claims). `roots()`
    -- a convenience generator that ALLOCATES per protocol (like
    `[Symbol.iterator]`), kept out of the zero-alloc claims.
  - Ceiling: `n` in `[1, 2^32-1]`. Fail closed: a non-integer / out-of-range /
    non-number `n` throws a `[lite-o1]` `RangeError`; a bad element to any op
    throws `[lite-o1]` (typeof-guarded BEFORE the coercing `>>>`, so a Symbol /
    BigInt never triggers a raw `TypeError`). `null` is not zero.
- **`O1.d.ts`** -- UnionFind ambient types added.
- **The O(1) Witness** (`test/witness.mjs`) -- a UnionFind amortized-find sweep
  `[1e3, 1e4, 1e5]` vs a NAIVE disjoint-set foil (no path compression, no
  union-by-size -> a degenerate chain, O(n) find); UnionFind flatness `>= 0.70`,
  naive foil `<= 0.55`, ratio `>= 1.5x`.
- **Torture gate** -- UnionFind find / union / connected / componentSize cycles at
  0 B/op, 0 major GC, tracker size 0, arrayBuffers delta 0 (a `ufBpc` metric
  alongside the SparseSet / RingDeque per-op figures).
- **Perf gate** (`test/perf/PerfGate.test.mjs`) -- UnionFind find-heavy,
  union-churn (real merges), connected, and componentSize scenarios at 0
  scavenges / 0 old-gen / 0 arrayBuffers and a 0-delta grows-counter on the two
  `Uint32Array` columns, plus a `roots()`-into-fresh-array must-fail teeth case.
- **UnionFind `node:test` cases** -- contract + boundary (reject Symbol / BigInt /
  NaN / null / undefined / -1 / n / 1.5; ctor rejects a bad n) + a path-halving
  depth-shrink proof (test-only `_parent` peek) + a >= 1e5-op mixed
  union/find/connected differential fuzz against a trivial no-compression /
  no-union-by-size oracle (0 divergences; count exact once per true merge).
- ADR [`0007`](./decisions/0007-unionfind-path-halving-union-by-size.md)
  (path halving + union by size, the O(n) reset / forEachRoots honesty exception,
  and the 2^32-1 ceiling).

### Changed

- `VERSION` bumped to `'0.3.0'` (synced across `package.json`, the `VERSION` const
  in `O1.js`, and `llms.txt`).
- **Witness gate hardened (internal, `test/witness.mjs` -- not part of the
  published surface).** The SparseSet flatness gate flaked ~15-20% of fresh runs;
  the cause was the flatness DENOMINATOR `n=1e3`, a pure-L1 micro-case that
  turbo-spikes (40% spread), not any O(1) violation. Fix: the full `[1e3..1e7]`
  sweep is still DISPLAYED (both the `1e3` micro-case and the `1e7` memory wall
  tagged), but the flatness + ratio gates are now computed over the steady,
  cache-resident window `1e4 <= n <= 1e6`; measurement stiffened to two warm-ups +
  median of 9. The `0.70` / `0.55` / `1.5x` thresholds are UNCHANGED (domain, not
  floor). 30 consecutive fresh runs, 0 failures (min flatness 0.90). See the
  amendment to ADR [`0004`](./decisions/0004-witness-flatness-gate.md).

[0.3.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.3.0

## [0.2.0] - 2026-09-15

The second member of the O(1) family: a fixed-capacity double-ended queue that
kills the `Array.prototype.shift` O(n) trap. Tree-shakeable alongside SparseSet
(the two share no mutable module state).

### Added

- **`RingDeque(capacity)`** -- a zero-GC O(1) fixed-capacity double-ended queue
  over ONE `Float64Array` (numeric values only), head + count representation:
  - `pushFront(v)` / `pushBack(v)` / `popFront()` / `popBack()` / `peekFront()` /
    `peekBack()` / `clear()` / `forEach(fn)` / `[Symbol.iterator]` -- all O(1)
    worst-case, zero allocation after construction. `size` and `capacity` getters.
  - Capacity ROUNDS UP to the next power of two (`>= requested`); the ring wraps
    by a single `& (capacity - 1)`. The `capacity` getter reports the rounded
    value. Ceiling: 2^31 elements (a 16 GiB `Float64Array`).
  - `clear()` is O(1): resets head + count and zeroes NO store (numbers retain no
    references, so there is nothing to reclaim).
  - Fail closed: push on a FULL ring throws a `[lite-o1]` error as a
    byte-identical no-op; a non-clean value (non-number or NaN; `+/-Infinity`
    accepted) throws `[lite-o1]` (typeof-guarded before any coercion, so a Symbol
    / BigInt never triggers a raw `TypeError`). `pop*` / `peek*` on an EMPTY ring
    return `undefined` and never throw.
- **`O1.d.ts`** -- RingDeque ambient types added.
- **The O(1) Witness** (`test/witness.mjs`) -- a RingDeque FIFO-churn sweep
  `[1e3, 1e4, 1e5]` vs an `Array.prototype.shift` foil (O(n)); RingDeque flatness
  `>= 0.70`, shift foil `<= 0.55`, ratio `>= 1.5x`.
- **Torture gate** -- RingDeque fill/drain + both-ends interleave cycles at 0 B/op,
  0 major GC, tracker size 0, arrayBuffers delta 0.
- **Perf gate** (`test/perf/PerfGate.test.mjs`) -- RingDeque FIFO, LIFO, and
  both-ends interleave scenarios at 0 scavenges / 0 old-gen / 0 arrayBuffers and a
  0-delta grows-counter on the `Float64Array` backing.
- **RingDeque `node:test` cases** -- contract + boundary + a 1,000,000-op
  differential fuzz at both ends against a plain-`Array` reference deque (0
  divergences; the full-throw and empty-undefined edges both exercised).
- ADRs [`0005`](./decisions/0005-ring-capacity-fail-closed.md) (fixed power-of-two
  capacity, fail closed on full) and
  [`0006`](./decisions/0006-numeric-ring-substrate.md) (numeric Float64Array
  substrate, undefined-on-empty, clear-untouched).

### Changed

- `VERSION` bumped to `'0.2.0'` (synced across `package.json`, the `VERSION` const
  in `O1.js`, and `llms.txt`).

[0.2.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.2.0

## [0.1.0] - 2026-09-15

Initial release. The headline member of the O(1) family, plus the analytical
anchor that proves the constant.

### Added

- **`SparseSet(universe, capacity = universe)`** -- a zero-GC O(1) integer set
  over `[0, universe)` (a dense + sparse `Uint32Array` pair):
  - `add(k)` / `has(k)` / `delete(k)` / `clear()` / `forEach(fn)` /
    `[Symbol.iterator]` -- all O(1) worst-case, zero allocation after
    construction. `size` and `capacity` getters.
  - `clear()` is O(1): resets the live count and zeroes NEITHER backing array.
    The cross-checked membership invariant `sparse[k] < n && dense[sparse[k]] === k`
    rejects stale sparse pointers.
  - Fail closed: the constructor and `add` throw a `[lite-o1]`-tagged `RangeError`
    on a non-integer / out-of-range key or when full; `has` / `delete` never throw
    (a bad key is absent). `null` is not zero.
- **`VERSION`** const (`'0.1.0'`).
- **`O1.d.ts`** -- hand-written ambient types mirroring the runtime surface.
- **The O(1) Witness** (`test/witness.mjs`, `npm run witness`) -- throughput
  invariance across an n-sweep `[1e3..1e7]` (batch 1e6, warm-up + median of 5)
  with a native `Set` foil and a gated flatness floor (SparseSet `>= 0.70`,
  foil `<= 0.55`, ratio `>= 1.5x`).
- **Torture gate** (`test/torture.mjs`, `npm run torture`) -- `@zakkster/lite-leak`
  + `@zakkster/lite-gc-profiler`: 0 B/op on the hot path, 0 major GCs, leak-free
  fill/clear cycles.
- **19 `node:test` cases** including a byte-identical `clear()` proof and a
  1,000,000-op differential fuzz against a `Set` oracle.

[0.1.0]: https://www.npmjs.com/package/@zakkster/lite-o1/v/0.1.0
