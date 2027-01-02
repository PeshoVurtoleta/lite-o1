# lite-o1 -- the ledger

*Defects found, gates that had to be given teeth, measurement traps, and the law each one produced. Nothing here is
re-litigated without the new evidence its entry names.*

Scope: `@zakkster/lite-o1`. Started 2026-12-23 with five entries. Earlier lessons are in `RESEARCH.md`, `ROADMAP.md`
and `decisions/`; they are not copied here.

## How to read this file

- Entries: `A<n>` refused or parked designs, `B<n>` defects, `C<n>` gates that had to be given teeth, `D<n>`
  measurement traps.
- `.handoff/` is gitignored: those evidence paths exist only in the maintainer's checkout.
- `O1.js` builds are named by the first 8 hex digits of their sha256. 047d36ab is published 1.13.3. d6457164 is a
  build of the 1.14.0 sampler change (SAMPLER-1140); it was never committed or published. 4555bcfb is the build of that
  change with B2 fixed. 8c4ee075, also never committed, is the same code with one comment paragraph less. 86cbccd3 is the
  build with the B1 fix; 39837121 is the same code with other comments. 7fd5aa10 is 1.14.0: the code of 86cbccd3 with the
  new `VERSION` string and other comments. 6ea4a1c4 is 1.14.1. d5cc896d is the B4 change for shapes 1 to 3 (Unreleased).
  df750cc1 (never committed) is that build with the same change in `HierarchicalTimerWheel` too (A2).
  The B4 and D4 readings also name probe builds V (b351f454), G (fc5cab32), H (2d9a3519), H2 (81f0e9e5) and K
  (6c415c2e): research builds in `.handoff/maglev/`, never committed. V and b53070b8 (also never committed) have the
  same code as df750cc1 without the comments. f66748f7 is d5cc896d with the B7 change (Unreleased);
  f2f366ad (the build that was timed and that the overflow count in B8 ran on), never committed, has its code with other
  comments. 58302133 is f66748f7 with the B8 change (Unreleased); f448f87f (reviewed, never committed) is that build with
  two comments different. 45b97852 (never committed) is 58302133 with
  the B9 change; 57c89bb2 (Unreleased) is the same code with one comment different.
- Unless an entry says otherwise, counts here are garbage-collection counts, not timings. Hosts: node v26.8.2 and d8
  (V8's shell) 15.7.37 with pointer compression, darwin-arm64, 2026-12-23. The B1 fix was measured on 2026-12-25, also
  on node v22.23.5 and v24.22.3.

## How to add an entry

1. Take the next free number in the section. Never renumber.
2. One title line, then: **What happened**, **Root cause**, **Evidence**, **Law**, **Gate**, **Reopen only with**.
3. A measurement enters only from a run log, with run count, host and engine version.
4. What was not shown is said in the entry.

## 0. The laws

1. Zero-GC is a claim about one engine and one code tier. Name both, and test each tier separately. (A1, B1, B2, B3, B4)
2. Keep a generator state word that is passed to `Math.imul` as int32 (`| 0`). (B2)
3. Two seeds giving different output does not prove the seed is mixed. Pin the stored start words. (C1)
4. A count that flips between two exact values is two compile states, not noise. (D1)
5. A zero-GC probe needs a control that reads above zero before any of its numbers count. (D2)
6. A zero-GC test needs large positive, large negative and fractional numbers, passed in and read back. With
   small whole numbers only, it cannot see a key or a value that becomes a heap number. (B1, B3, B9)
7. A lane for a rare branch counts how often it reached that branch and pins the count exactly. (C2)
8. A before / after probe prints, for each build, how many calls reached the state it measures. 0 hits = no verdict. (D3)
9. Test whether a stored index is live before writing anything that test reads. After an O(1) `clear()` the stored
   index can be the very node being written. (B5)
10. After a user callback returns, re-read any state it can change, or test that it did not change. `clear()` is legal in a
    drain callback. (B6)
11. A zero-GC lane drives two objects in turn. With one constant object V8 folds its fields, which can hide a heap
    number. (B3, B4, B9)
12. Time a hot-path change in the process of the gate that judges it. A loop timed alone in a fresh process can hide a
    loss. (A2, D5)
13. Per-method limits do not protect a loop: add up what V8 has to inline into it. (B7)
14. A mark that says work is unfinished is set before the work and cleared by finished work, never by unwinding.
    (A3, B8)

## A. Refused or parked designs

### A1. CuckooMap candidate G, the fix without the hash copy in `_evict` (DECLINED)

- **What happened:** for B1, candidate G kept the written-out hash in `_h1` and `_h2` and the unary `+` on the moved key
  and value, but left `_evict` calling `_h1` / `_h2`. It is smaller: `_evict` 249 bytes of bytecode against 484. It was
  declined for the form that also writes the hash out in `_evict`.
- **Root cause:** G is clean only when V8 inlines `_h1` and `_h2` into `_evict`. In G they return only a bucket index, so
  this is not B1 cause 1. The moved key is a plain double there; the likely cause is that passing a large one to a call
  V8 did not inline makes a heap number, on Node too. With inlining off, evictions of small keys read 0, and of keys
  above 2^32 7 to 8 on d8 and 10 on Node, per 1e6 (5 runs each, `.handoff/archive/1.14.0/pcbox/raw/r13.log`). Which call
  allocates was not shown.
- **Evidence:** `.handoff/archive/1.14.0/cuckoo-fix/runs/h4.out`, d8 15.7.37 with pointer compression, 2026-12-25, build
  265f2ce6, 10 runs per cell, scavenges per window (evict per 4e6). Default flags: 0 in all four windows, 10 of 10 pass
  for each of the two seeds. Inlining off: 0 of 10 pass for each seed; `evict` reads 30 to 31, the other three
  windows 0. The earlier research also saw single runs over the limit of 2 on default flags (d8 4 in 1 of 10, Node 10
  in 1 of 5; `.handoff/archive/1.14.0/pcbox/PROPOSAL-cuckoo-pcbox.md`).
- **Law:** 1. Do not rest a zero-GC claim on an inlining decision.
- **Gate:** the no-inlining runs of `npm run torture:d8` fail a build that keeps a hash call in `_evict`.
- **Reopen only with:** its own review, and a run where this form reads 0 with inlining off.

### A2. HierarchicalTimerWheel list walks that end at the stored tail (TAKEN BACK before release)

- **What happened:** the shape 1 change of B4 was also made in this class (build df750cc1): the drain relabel, the
  restore after a throwing callback and `_cascade` ended at the stored list tail instead of at NIL. Its drain and cascade
  lanes in the Maglev gate then read 0 (5 runs on Node 26, 3 on Node 24, `.handoff/maglev/code/g1/logs/run.log`), where
  1.14.1 reads 15-16; with the clock past 2^31 and in the throw lane it still allocated. `npm run witness` was then red
  in 2 of 2 strict runs (2026-12-27 and 28, Node v26.8.2, `.handoff/evidence/MAGLEV/witness-strict/`): the 4-ary heap
  was flatter than the wheel. The class went back to its 1.14.1 text; the other classes keep the change.
- **Root cause:** not known. The edit is the cause (next line); which of the three walks costs it, and why, was not
  looked for.
- **Evidence:** `.handoff/maglev/code/wit-ab/verdict.txt`, 2026-12-28, Node v26.8.2, darwin-arm64, quiet host, one run
  of 40 rounds, rule fixed first. Each reading is a fresh process that runs `test/witness.mjs` up to this class's verdict.
  Median ratio of ticks per ms to 1.14.1 at 1e5 timers, with its 95 % interval: 1.14.1 again 0.999 [0.972, 1.039];
  df750cc1 0.877 [0.856, 0.897]; df750cc1 with only this class put back (d5cc896d) 1.004 [0.976, 1.022]; a control made
  15 % slower 0.865 [0.833, 0.901]. The heap was the flatter one in 22 of 40 readings of df750cc1, 1 of 80 of 1.14.1 and
  0 of 40 of d5cc896d. At 1e4 timers no loss showed (1.029 [0.987, 1.075]).
- **Law:** 12.
- **Gate:** the `HierarchicalTimerWheel` section of `npm run witness`. One run catches this loss about half the time.
- **Reopen only with:** a form that reads 0 in Maglev code in the drain and cascade loops and shows no loss at 1e5
  timers in an A/B of the whole witness process.

### A3. Other forms of the wheel drain change (REFUSED before landing)

- **What happened:** for B7 several shorter drains were built from d5cc896d and checked without timing. These were not
  taken, and none of them was timed.
- **Root cause:**
  - `trim`, `busy`, `oneM`, `oneN`: their entry guard tests `_busy` instead of the DRAINING list. After a drain runs out
    of stack, timers can sit in that list with `_busy` already false, and the next drain goes over them
    (`HierarchicalTimerWheel`, `CoarseTimerWheel`). `oneN` also loses timers without an error on `TimerWheel`.
  - `one`: tests `head === tail`. It breaks no contract, but three committed must-fail controls in
    `test/HierarchicalTimerWheelClear.test.js` stop hanging with it.
  - `lazy`: repairs in the next drain. Fuzz seed 317 fires a timer one drain too early; the cause was not traced.
  - `split`: the walk in its own method. It loses timers in the relabel walk (B8) more often, `TimerWheel` 25 of 1250,
    and `_removeNode` was not in the `TimerWheel` loop in 5 traces.
- **Evidence:** `.handoff/wheel-1133/`: `PROPOSAL-wheel-speed.md` section 3, `logs/overflow.log` (`trim`, `oneM`),
  `review/all2.log` (`busy`), `review/all3.log` (`oneN`, `split`), 2026-12-29, Node v26.8.2. On `HierarchicalTimerWheel`
  and `CoarseTimerWheel`, `trim` leaves 5 or 6 timers that never fire in 400 of 400 start depths, `oneM` 5 to 7. `oneN`
  loses in 787 of 1250 runs on `TimerWheel`. The oracle and the fuzz cannot see this case.
- **Law:** read the list itself, never a flag, to know if a drain is unfinished.
- **Gate (until 2026-12-30, replaced below):** `test/WheelStackOverflow.test.js`: a guard that does not read the list had
  to fail.
- **Reopen only with:** a form that passes that file and the clear() controls, with a timing run of its own.
- **Amendment 2026-12-30 (maintainer ruling, B8):** the law above now reads: to know if a drain is unfinished, never
  use a flag that unwinding resets. `trim`, `busy`, `oneM` and `oneN` tested `_busy`, which the overflow's own
  unwinding had already reset. A flag that is set before the work and cleared only by finished work or `clear()` is
  allowed (law 14).
- **Gate (2026-12-30):** `test/WheelStackOverflow.test.js` and `test/WheelOverflowRecovery.test.js`. Their controls
  remove the set before a walk, the set in the `catch` and the tests in `drainDue` / `advance`, and each must fail.

### A4. Relabel last, without a flag (DECLINED)

- **What happened:** the first idea for B8 was to link the list and store its head and tail first, and to write the
  labels last, so that no flag was needed. It was built as `variants/idea` and run with injected cuts.
- **Root cause:** `cancel()` after the cut moves the DRAINING head onto a node that is not relabeled yet. The list
  then looks finished while it still holds timers.
- **Evidence:** `.handoff/overflow-loss/variants/idea/`, `.handoff/overflow-loss/logs/run5/`, 2026-12-30, Node
  v26.8.2, one run per build. Drains cut at every point, then random `cancel()` / `schedule()` calls. Lost, fired at a
  wrong tick or endless (of which endless):
  - this form: `TimerWheel` 399 (34) of 16944, `HierarchicalTimerWheel` 359 (0) of 18384, `CoarseTimerWheel` 936 (179)
    of 37536;
  - f66748f7 in the same runs: 9521, 13075 and 6283; the landed form 58302133: 0, 0 and 0.
- **Law:** 14.
- **Gate:** `test/WheelStackOverflow.test.js`: a cut that can leave the lists incomplete must be refused.
- **Reopen only with:** a form that passes both overflow test files with `cancel()` and `schedule()` calls after the
  cut.

## B. Defects

### B1. CuckooMap allocates, on pointer-compressed V8 and on Node (FIXED in 1.14.0)

- **What happened:** with default flags, published 1.13.3 makes heap numbers in three cases (a fourth, `get` of a
  fractional value, is B3). Results are correct. A "large" number here is a whole number outside the engine's
  small-integer range: outside [-2^31, 2^31) on 64-bit Node, outside [-2^30, 2^30) with pointer compression, the V8
  build type Chrome and Electron use.
  1. Pointer-compressed V8 only: a loop of `delete` + `set` allocates about 12 bytes per iteration (the size of one
     number), with small keys too. `get` and `has` of keys that are not large and negative read 0, but with inlining
     turned off both allocate too.
  2. Both engines: an eviction that moves a large key or a fractional value.
  3. Both engines: `get`, `has`, `set` and `delete` of a large negative key, on every call. `get` and `has` make one
     number, `set` makes two. `delete` was measured only together with `set`: 46 on Node, against 30 to 31 for `set`
     alone.
- **Correction (2026-12-25):** until now this entry said "Node is not affected" and gave case 1 as the only cause.
  Both were wrong. The Node runs behind it (exp8 below) used small and very large positive keys in a map with a
  quarter of its slots in use, whole-number values and no negative keys. They could not show case 3 and did not show
  case 2.
- **Root cause:** three.
  1. The hash return. `_cuHash` returns an int32. With pointer compression a small integer has 31 bits, so a value
     outside [-2^30, 2^30) returned from a call that V8 did not inline becomes a heap number. Which call site stays a
     real call was not seen: turning on the inlining trace changes the outcome.
  2. The moved key and value in `_evict`. Both live in variables that start as the caller's untyped arguments and are
     then loaded again from a Float64 column. V8 keeps such a variable as a tagged value, so a moved number that is
     large or fractional becomes a heap number.
  3. Negating the key. The hash copies the key into a variable and negates it there when it is negative. That variable
     also starts as an untyped argument, so the negated value becomes a heap number when it is large.

  Causes 2 and 3 were shown by changing only that code in research builds: see Evidence.
- **Evidence, all three causes** (2026-12-23, minor GCs per 1e6 operations, 1 MB semi-space, default flags, keys and
  values from arrays that also hold an object). One heap number per operation reads 11 to 12 on d8 and 15 to 16 on Node.
  Lowest and highest window on 047d36ab; d8: 3 seeds, 10 runs each; Node: 1 seed, 5 runs; two windows per run
  (`.handoff/archive/1.14.0/pcbox/raw/r13.log`):

  | operation | d8, small keys | d8, > 2^32 | d8, < -2^32 | Node, small keys | Node, > 2^32 | Node, < -2^32 |
  |---|---|---|---|---|---|---|
  | `get`; `has` | 0 | 0 | 11-12 | 0 | 0 | 15-16 |
  | `set`, new key or update | 0 | 0 | 22-23 | 0 | 0 | 30-31 |
  | `delete` + `set` | 11-12 | 0-12 | 45-46 | 0 | 0 | 46 |
  | `delete` + `set` with evictions | 0-15 | 7-23 | 62-63 | 0 | 10 | 65 |
  | the same, fractional values | 8-23 | 15-30 | 55-72 | 10 | 20-21 | 76 |

  - Closer to the limits, Node: evictions read 0 with keys from 2^30 to 2^31 and 10 to 11 from 2^31 to 2^32 (5 runs,
    `.handoff/archive/1.14.0/pcbox/review-r1/r1.log`). `get` and `has` read 0 with keys from -2^31 to -2^30 and 15 to 16
    from -2^32 to -2^31 (3 runs, `.handoff/archive/1.14.0/pcbox/review-r2/r1.log`). On d8 keys from -2^31 to -2^30
    already read 11 to 12 there. The exact edge values, and moved values that are large whole numbers, were not measured
    on 1.13.3.
  - Cause 2: two research builds that differ only in a unary `+` on the moved key and value (Node, 5 runs,
    `review-r1/r1.log`). Without it evictions read 10 to 11 with keys above 2^32, and 20 to 21 with such keys and
    fractional values; with it both read 0. (Keys below -2^32 still read 54 with it in `review-r1/r1.log` and 53 to 54
    in `review-r1/r3.log`: that is cause 3.)
  - Cause 3: two research builds that differ only in a unary `+` on the copied key, in both hash functions (5 runs,
    `review-r1/r3.log`, keys below -2^32). Without it `get` reads 11 to 12 on d8 and 15 to 16 on Node; with it 0 on
    both.
  - Maglev code, Node (`--no-turbofan`, 5 runs, r13.log): the same cases allocate. Evictions read 20 to 21 with keys
    above 2^32 and 87 below -2^32.
  - Keys read from a Float64Array or computed in the loop give other counts. On Node, with keys below -2^32, single
    `get`, `has` and updating `set` calls read 0, but `delete` + `set` reads 46 from the array and 30 to 61 when
    computed. With keys above 2^32 from the array and fractional values it reads 15 (3 runs each, `review-r2/r1.log`).
    A plain function that V8 does not inline also reads 11 to 12 on d8 and 15 to 16 on Node with such keys (3 runs,
    `review-r2/r2.log`), so a call V8 does not inline can explain part of it. Which call that is in `CuckooMap` was
    not shown.
- **Evidence, cause 1:** `.handoff/archive/1.14.0/sampler-1140/flake/` exp2 and exp3. With no forced compile, 12 and 11
  scavenges per 1e6 iterations (1 MB semi-space) in 25 of 25 runs on 047d36ab and on d6457164. With default flags,
  builds whose hash return is always a small integer read 0; with `--no-turbo-inlining` and seed 0 two of the three read
  52 again, the same as 047d36ab, and with the other seed all three allocate (46, 120 and 120; 047d36ab 120). A loop
  that also calls `get` and `has` reads 6 and 6 (25 of 25 runs); why it costs half was not shown. Node (exp8, 3 runs
  each, small and very large positive keys, see the correction): `delete` + `set` and `get` read 0 and `has` 0 or 1
  minor GCs per 1.02e6 calls, in TurboFan and in Maglev code; a one-number-per-call control reads 16. Below Maglev
  047d36ab allocates on Node with small keys too, as RandomSet does in B2 (exp7, 3 runs each: `delete` + `set` 163,
  `get` 102, `has` 71).
- **Fix** (86cbccd3, released in 1.14.0; published 1.13.3 has the defect, earlier versions were not measured): `_cuHash`
  is gone. The hash is written out in `_h1`, in `_h2` and in the loop of `_evict`, so only a masked bucket index is
  returned (cause 1). Unary `+` on the moved key and value in `_evict` (cause 2) and on the copied key in `_h1` and
  `_h2` (cause 3) keeps them plain doubles. Results, public API, slot layout and seeds are identical: 1,980,000
  hashes, 900,000 operations, 17,416 evictions and 632 re-seeds give the same digest as before
  (`.handoff/archive/1.14.0/cuckoo-fix/runs/h5b.out`). `_evict` is now 484 bytes of bytecode (was 245), `_h1` and `_h2`
  216 (were 22). Details: ADR 0017, addendum 2026-12-25.
- **Evidence of the fix, d8:** 15.7.37 with pointer compression, no forced compile, 40 runs per cell, two seeds,
  1 MB semi-space, 2026-12-25 (`.handoff/archive/1.14.0/cuckoo-fix/runs/h4.out`). Scavenges per 1e6 iterations; evict
  per 4e6. Before is 4555bcfb, which has the same `CuckooMap` code as 1.13.3; new is 39837121. New reads 0 in all four
  windows in 160 of 160 runs. Before is over the limit in 160 of 160 runs. A control with one number per iteration reads
  11 to
  12. Before:

  | flags, seed | delset | rest | neg | evict |
  |---|---|---|---|---|
  | default, small integer | 11-12 | 0-12 | 46 | 140-198 |
  | default, other | 34-35 | 34-35 | 57-58 | 314-315 |
  | inlining off, small integer | 52 | 69 | 159-160 | 538 |
  | inlining off, other | 120 | 160 | 320-321 | 730-731 |

- **Evidence of the fix, Node:** `test/CuckooMapAlloc.test.js`, two windows of 1e6, minor GCs. New reads 0 and 0 for
  large negative keys and for evictions with fractional values: 10 of 10 runs on v26.8.2 and one run each on v22.23.5
  and v24.22.3 (`runs/h5b.out`). Before reads 53 to 55 and 47 to 48, one run on each of the three
  (`.handoff/archive/1.14.0/cuckoo-fix/helper/run1.log`). The box control reads 15 to 16.
- **Can still allocate:** `get` of a value outside the small-integer range (B3); a large key, or a large or fractional
  value, that the loop computes or reads from a `Float64Array`; `forEach` with a callback V8 does not inline; Maglev
  code for large negative keys and for evictions that move large keys or fractional values (B4); the re-seed's
  snapshot arrays, by design. Evidence, minor GCs per 1e6: `.handoff/archive/1.14.0/review/CUCKOO-PCBOX/s2.out`
  (39837121, default flags, 2 runs per cell; d8, then Node): large keys and values computed or from a `Float64Array`
  read 0 with one call site, 10 to 12 and 13 to 15 with eight; `get` of such values 11 to 12 and 15 to 16; `forEach` 0
  with one callback, 7 and 10 with six. Maglev: `.handoff/archive/1.14.0/pcbox/raw/r13.log` (research build 02565033,
  same `CuckooMap` code, 5 runs): `get` of keys below -2^32 reads 11 to 12 and 15 to 16, evictions of keys above 2^32
  read 7 to 8 and 10 to 11.
- **Not measured:** speed (not compared), Chrome or Electron themselves, versions before 1.13.3.
- **Law:** 1 and 6. The old d8 lane compiled its loop by force, and that state hid the allocation in 9 of 40 runs. An
  allocation gate also needs natural tier-up, with default flags and with inlining off.
- **Gate:** `npm run torture:d8` runs `test/d8/cuckoo-nat.mjs` four times ({default flags, inlining off} x {small
  integer seed, other seed}): windows delset, rest, neg and evict, each `<= 2`, with a `box` control and, with inlining
  off, a `call` control, each `>= 2`. Must-fail arms in `torture:controls`: `d8-oldevict` (the 1.13.3 `_evict`; fails
  `evict` with default flags) and `d8-oldhash` (the 1.13.3 hash; fails all four windows with inlining off). Without a
  pointer-compressed d8 the lane prints `D8 SKIP`. `test/CuckooMapAlloc.test.js` (`npm test`) covers causes 2 and 3 on
  Node and cannot see cause 1. No gate sees keys or values computed in the loop or read from a `Float64Array`, `get` of
  a fractional value, Maglev code, or `forEach` with a callback that is not inlined. An allocation on fewer than about
  one in six operations can also pass.
- **Reopen only with:** a run on Node or on pointer-compressed V8 where one of these windows is above its limit.

### B2. Math.imul on a uint32 state word allocates in Maglev code (found and FIXED before commit)

- **What happened:** in d6457164, `RandomSet.sample`, `RandomSet.removeRandom` and `AliasTable.sample` allocate while V8
  runs Maglev (mid-tier) code on Node. With TurboFan code they read 0. 047d36ab reads 0 in both tiers.
- **Root cause:** the state word was kept as uint32. A value of 2^31 or more is a heap number on Node, and the new
  generator passes it to `Math.imul`. Shown by changing only that: with an int32 state (`| 0`) RandomSet and AliasTable
  both read 0 and draw the same numbers. No generated code was read.
- **Fix (8c4ee075):** both classes keep `_s` as int32 and read it as `s >>> 0` only to form the float. The index is the
  product truncated with `>>> 0` instead of `Math.floor`: the same number below 2^32, in fewer bytecode bytes. Draws are
  identical to d6457164.
- **Known limit (accepted by the maintainer, 2026-12-23):** with more than 2^31 live members (over 16 GiB of arrays) the
  drawn index can be >= 2^31, and `sample` then allocates with default flags too, as published 047d36ab already does: 153
  to 154 minor GCs per 2e6 such calls on 4555bcfb, 244 to 245 on 047d36ab, 5 runs each, 1 MB semi-space
  (`.handoff/archive/1.14.0/review/SAMPLER-B1b2/rev/run2.out`; the size was injected into private fields, every member
  0). An int32 state with `Math.floor` (dd3f03e5) reads 0 there, but 30 to 31 when the drawn member is itself >= 2^31;
  it costs 102 bytecode bytes (`.handoff/archive/1.14.0/sampler-1140/b1b/probe/run.log`) instead of 90. `removeRandom`
  reads 0 there with default flags on 047d36ab and 4555bcfb. AliasTable cannot reach it (n <= 2^26). Not measured on d8.
  Withdrawn: "047d36ab 0" in `.handoff/archive/1.14.0/sampler-1140/b1b/ruling/run.log` and
  `.handoff/archive/1.14.0/review/SAMPLER-B1b/rev/all2.out`; none of that probe's draws on 047d36ab reached an index >=
  2^31.
- **Evidence:** `.handoff/archive/1.14.0/sampler-1140/perfred/` exp5 and exp6. Minor GCs per 4.1e6 calls under
  `--no-turbofan`, 3 of 3 runs each, 047d36ab then d6457164: `sample` 0 / 31, `removeRandom` 0 / 31, `AliasTable.sample`
  0 / 63, `Reservoir.add` (int32 state) 0 / 0. 8c4ee075 reads 0 in all four
  (`.handoff/archive/1.14.0/sampler-1140/b1b/e/gate.log`). The state-only change is build dd3f03e5,
  `.handoff/archive/1.14.0/sampler-1140/b1b/probe/run.log`, 3 of 3 runs: `sample`, `removeRandom` and
  `AliasTable.sample` read 0. Below Maglev 047d36ab and d6457164 both allocate (`sample` 344, then 233 to 234; 8c4ee075
  171, 1 run, `.handoff/archive/1.14.0/review/SAMPLER-B1b/rev/all.out`). `test:perf` "RandomSet sample-read" run alone
  fails 0 of 25 and 25 of 25; in the full suite 0 of 4 and 2 of 4. On 8c4ee075 it passes alone in 25 of 25.
- **Law:** 1 and 2. The engine review saw `test:perf` pass once; here it passed 2 of 4 full-suite runs.
- **Gate:** `test/SamplerMaglev.test.js`, a `node --no-turbofan` child in `npm test`: at most 2 minor GCs per 1e6 calls. It
  fails on d6457164 for `sample`, `removeRandom` and `AliasTable.sample`, and has a box control and a uint32-state control
  that must read above zero. It needs a Node that has Maglev and fails by design without it: 5 of its 7 tests fail on
  22.23.5; all pass on 24.22.3 and 26.8.2 (8c4ee075, 1 run each,
  `.handoff/archive/1.14.0/review/SAMPLER-B1b/rev/all.out`). The known limit above has no gate.
- **Reopen only with:** a Node version where the uint32 form reads 0 under `--no-turbofan`; for the known limit, a user with
  more than 2^31 members.

### B3. Reading a number back can allocate one number per call (cause found; documented, methods unchanged)

- **What happened:** with default flags, on Node and on pointer-compressed V8, a method that returns a stored number
  can make one heap number per call when that number is not a small whole number: a fraction, or a whole number outside
  V8's small-integer range (from 2^31 on 64-bit Node, from 2^30 on pointer-compressed V8). Results are correct. With
  small whole numbers the loops read 0. Run alone in a loop with two objects in turn, these allocate with fractions and
  with large whole numbers: `RingDeque` `popFront` / `popBack` / `peekFront` / `peekBack`, `MonoDeque.value`,
  `MinStack` `pop` / `peek` / `extreme`, `RingLog` `push` (the value it returns) / `get` / `oldest` / `newest`,
  `CuckooMap.get`, `SparseTable` `query` / `at`, `Reservoir.get`; `EliasFano.access` with large whole numbers.
  `MonoDeque.frontSeq` has the same shape and was not run.
- **Root cause (found 2026-12-26):** when V8's TurboFan inlines the method, its result is one merged value:
  `undefined` from the empty path, or the double from the typed array. V8 keeps it tagged and builds a heap number for
  the double on every read, even if the empty path never runs, unless a later compiler phase removes it.
  - Shown by changing only the value on that path (`undefined` and `null` allocate; a number or a throw reads 0; 5 runs
    per cell, both engines, node v26.8.2 and d8 15.7.37, default flags), by a diagnostic build of the library, and in
    the final graph, where the heap number is built from the load.
  - A call that V8 does not inline allocates too.
  - **No shape tried with the same API is a lasting fix:** an empty path that V8 has never run reads 0, but empty reads
    can bring the allocation back (64 early ones, or one per 1000, did), `RingLog.push` cannot use it, and nothing
    helps when the call is not inlined.
  - **What helps the caller, first choice:** small slot numbers in the structure, the values in the caller's own
    `Float64Array`; the caller hands out and reuses the slots. It reads 0 on both engines, also with inlining off and in
    Maglev code. One exception: a helper of the caller's own that returns the fractional value and is not inlined. Not
    for classes that order by value (`MonoDeque`, `MinStack.extreme`, `SparseTable.query`), not for `EliasFano` (it
    stores the sorted numbers themselves) and not for `Reservoir` (`add` does not say which item it drops).
  - **Second choice, advice only:** `if (q.size !== 0) x = q.popFront()` reads 0 only when V8 inlines the read (the
    object in one local, one check per read, no call in between, the result not merged with `undefined` / `null`). In
    Maglev code on Node, or with inlining off, it allocates. So does `size > 0`. It is only for reads that need a
    non-empty structure (`pop*`, `peek*`, `extreme`, `value`, `oldest`, `newest`): `has` before `CuckooMap.get`, and an
    index check before `RingLog.get` or `Reservoir.get` with large whole numbers, read 15-16 on Node
    (`.handoff/qfrac/raw/r3.log`, `r8.log`).
  - `SparseTable.query` has no reliable pattern.
- **Evidence:** 2027-01-01, build 45b97852, node v26.8.2 and d8 15.7.37, default flags, 1 MB semi-space, each method
  alone in its loop, two objects in turn, minor GCs per 1e6 operations, two windows a run, 5 runs per cell, 2 for small
  whole numbers (`.handoff/minstack-push/logs/run-C.out`). A control that makes one number per operation reads 15-16 on
  Node and 11-12 on d8.

  | values | Node | d8 |
  |---|---|---|
  | fractions, the 16 `RingDeque` to `Reservoir` loops above | 15-16 | 11-12 |
  | whole numbers past 5e9, the same loops | 15-16 | 11-12 |
  | small whole numbers, the same loops | 0 | 0 |
  | `EliasFano.access`, large whole numbers | 15 | 11-12 |

  A 0 from a loop over ONE constant object is not proof. Earlier readings, 2026-12-23, build d6457164, fractions, 5
  runs per cell (`.handoff/archive/1.14.0/pcbox/raw/sweep.log`, `r8.log`, `t7.log`): `SparseTable` query + at on one
  table read 0 on both engines (two tables in turn: 11-12 on d8, 15-16 on Node); `sum += r.get(i)` on one `Reservoir`
  read 0, and `sum += r.get(i) || 0` 11-12 on d8, 15 on Node. `EliasFano.access` on d8 also read 0 in most one-object
  runs (B4). Cause runs: `.handoff/qfrac/raw/` r1.log, r1b.log (cause), r2.log, r8.log (methods and callers), hn.txt,
  merge.txt (graphs). `CuckooMap.get` on a research build: 5e9 and up, -0 and Infinity read 11 to 12 on d8 and 15 on
  Node (3 runs, `.handoff/archive/1.14.0/pcbox/review-r2/r1.log`). Outside `RandomSet`, `AliasTable` and `Reservoir`,
  d6457164 differs from published 1.13.3 in comments only, and `Reservoir.get` is unchanged, so 1.13.3 allocates too.
- **Not shown:** `MonoDeque.frontSeq` was not run. Speed was not measured.
- **Law:** 1, 6 and 11.
- **Gate:** the slot pattern and its plain `popFront` control (`test/HeapNumberAlloc.test.js`, Node only). The
  `size !== 0` check has no gate, by ruling.
- **Reopen only with:** the methods stay as they are (ruling of 2026-12-26). Reopen with a Node release whose default
  top compiler is Turbolev, or a shape that reads 0 after 64 early empty reads and with inlining off.

### B4. Most other classes allocate in Maglev code (shapes 1 to 3 FIXED in Unreleased except in HierarchicalTimerWheel, the rest OPEN)

- **What happened:** V8 runs a hot loop in Maglev (mid-tier) code until TurboFan replaces it. With TurboFan off
  (`--no-turbofan`), in the builds up to 1.14.1, `TimerWheel`, `HierarchicalTimerWheel`, `CoarseTimerWheel`,
  `BucketQueue`, `BitSet`, `RankSelect`, `EliasFano`, `WindowFold` and `WindowFoldUint32` allocated, besides
  `RandomSet` and `AliasTable` (B2, fixed) and `CuckooMap` (B1; with the B1 fix too, for large negative keys and for
  evictions that move large keys or fractional values). With default flags the same loops read 0 (1 in single windows),
  with the exceptions below. So for a loop that runs long it was a warm-up cost; how long real programs stay in Maglev
  code was not measured. The six
  other classes of B3 (`RingDeque`, `MonoDeque`, `MinStack`, `RingLog`, `SparseTable`, `Reservoir`) allocate in Maglev
  code on Node too when they hand back fractional values. Three of those loops read 0 with default flags: `SparseTable`
  query + at on one table (30 to 31 on Node, 11 to 12 on d8), `sum += r.get(i)` on `Reservoir` (15 to 16 on Node, 0
  on d8; 5 runs each, `sweep.log`; neither was run on diag/D) and the size-checked `popFront` of B3 (15 on
  Node, 0 on d8; 5 runs, `r8.log`).
- **Root cause:** in part known. Three code shapes, shown by a diagnostic build (diag/D) that changes only them. It is
  not a fix: it breaks ids of 2^31 and up.
  1. A list cursor kept as uint32 that ends at 0xFFFFFFFF: `TimerWheel`, `HierarchicalTimerWheel`, `BucketQueue`,
     shown on both engines, and part of the three wheel "throw" lanes, shown on Node.
  2. A raw uint32 word of 2^31 or more passed to a helper function: `BitSet`, `RankSelect`, `EliasFano`. Shown on
     Node. On pointer-compressed d8 the same change hardly helps: `RankSelect.select1` 14 to 11, `EliasFano.nextGEQ`
     45 to 44.
  3. The combine function of `WindowFold` and `WindowFoldUint32`, which takes and returns numbers that are not small
     integers. Shown on Node; on d8 the pushes read 0 before and after.
- **Evidence:** 2026-12-23, minor GCs per 1e6 operations, 1 MB semi-space, `--no-turbofan`, build d6457164, which has
  the same code as 1.13.3 in these classes (`.handoff/archive/1.14.0/pcbox/raw/r10.log`). The repository's torture lanes
  on Node, 3 runs each, two windows per run; a window is 1e6 steps, 2e5 in the throw lanes:

  | lane | d6457164 | diag/D |
  |---|---|---|
  | TimerWheel; HierarchicalTimerWheel | 15; 15 | 0; 0 |
  | BitSet firstSet / nextSet, words of 2^31 and up | 30-31 | 0 |
  | RankSelect select1; gappy vector | 8; 7-8 | 0; 0 |
  | EliasFano access; nextGEQ | 7-8; 4 | 0; 0 |
  | WindowFoldMinFracPre; WindowFoldMinFrac | 61; 76-77 | 15-16; 30-31 |
  | the three wheel "throw" lanes | 24-25 | 15-16 |
  | WindowFold, first window; second window | 2; 20 | 2; 15 |
  | CoarseTimerWheel | 0 | 4 |

  Loops the repository has no lane for, 5 runs each:

  | loop | d8, d6457164 | d8, diag/D | Node, d6457164 | Node, diag/D |
  |---|---|---|---|---|
  | BucketQueue insert + extractMin, empty buckets between keys | 82-83 | 0 | 110 | 0 |
  | WindowFoldUint32 push, OR; AND; XOR, words of 2^31 and up | 0; 0; 0 | 0; 0; 0 | 68-69; 69; 38-39 | 0; 0; 0 |
  | WindowFold push, SUM; MIN, fractional | 0; 0 | 0; 0 | 65; 46 | 0-1; 0 |
  | CoarseTimerWheel, clock past 2^31 | 52-53 | 50-52 | 64-71 | 68-70 |
  | RankSelect select0 | 11-12 | 11-12 | 0 | 0 |

- **Not explained:** every reading that stays above 0 in a diag/D column, among them most of `CoarseTimerWheel` past
  2^31, `RankSelect.select0` on d8, 15 of the 20 in the second WindowFold window, and what is left in the throw and
  MinFrac lanes. Loops that are not in the tables also stay above 0 on diag/D (5 runs each, `r10.log`), among them
  `HierarchicalTimerWheel` with the clock past 2^31 and a delay of 300 ticks (Node 46 to 30-31, d8 34-35 to 23),
  `WindowFold` SUM `query` (Node 21-22 to 13-14, d8 10-11 on both builds) and `EliasFano.access` with 31 low bits
  (Node 19 to 15-16, d8 21-22 on both builds). In the CoarseTimerWheel lane the diagnostic build is worse than the
  original. `WindowFoldUint32` `query` reads 85 (AND) and 24 (XOR) on Node (5 runs, `sweep.log`) and was not run on
  diag/D.
- **Exceptions on default flags** (Node, 5 runs, `sweep.log`; d8 reads 0 in all three): `EliasFano.access` with 31 low
  bits reads 15 to 16. `WindowFold` SUM with positions past 2^31 read 13 and 14 in one run and 0 in four.
  `WindowFoldUint32` AND `query` read 1 to 2 (see Fixed, shape 3). `EliasFano.access` is B3 (found 2026-12-26); the
  other two were not traced to a cause. The d8 zeros for `EliasFano.access` are with one object; with two in turn and
  large whole numbers it reads 11-12 (2027-01-01, B3).
  `EliasFano.access` returning values of 2^31 and up reads 15-16 on Node v26.8.2 on default flags, on 1.14.0 and on
  build G (3 runs each, 2026-12-26, `.handoff/maglev/raw/g4.log`); 45b97852 reads 15 there (5 runs, 2027-01-01, B3). d8 reads 0 in
  most runs: 14 of 400 allocate on the shipped code (build K), 13 of 400 on 1.14.0 (`.handoff/maglev/raw/final.log`).
  Same cause as B3, documented, no code change planned.
- **Law:** 1.
- **Fixed, how measured** (d5cc896d, Unreleased). Unless a line says otherwise: minor GCs per 1e6 calls, 1 MB
  semi-space, `--no-turbofan`, darwin-arm64, 2026-12-27, Node v26.8.2 and v24.22.3, d8 15.7.37 with pointer compression.
  The Maglev gate also pins `--max-maglev-inlined-bytecode-size=100 --min-maglev-inlining-frequency=0.95`. "Before" is
  1.14.1 (6ea4a1c4) in the gate, Node 26, 5 runs, forward lane order, Maglev inlining on / off
  (`.handoff/maglev/gates/before.log`); Node 24, 1 run, read the same except that `RankSelect` and `EliasFano` read 0
  with inlining on. "After" on d8 is build V, 3 runs (`.handoff/maglev/code/raw/cells0.log`). With default flags, 3
  runs, on Node v26.8.2 and d8, every loop named in the d8 readings of shapes 1 and 2 reads 0 before and after.
  `CoarseTimerWheel` past 2^31 read 53-54 in 1 of 3 Node runs on 1.14.1, and 0 in the other two and in 3 of 3 on V.
- **Fixed, shape 1 (cursor):** `peekMin` and `extractMin` of `BucketQueue` read the head of each bucket inside the
  step. The list walks of `TimerWheel` and `CoarseTimerWheel` (the drain relabel and the restore after a throwing
  callback) end at the stored list tail, not at NIL. `HierarchicalTimerWheel` keeps its 1.14.1 code: the same change
  there cost speed and was taken back (A2).

  | lane, Node 26 (inlining on / off) | 6ea4a1c4 |
  |---|---|
  | BucketQueue extractMin; peekMin | 109-110 / 109-110; 108-109 / 108-109 |
  | TimerWheel drain | 15 / 15 |
  | CoarseTimerWheel drain; delay 5 | 15-16 / 15-16; 15 / 17-18 |

  d8, 1.14.1 -> V: `BucketQueue` 82-83 -> 0; `TimerWheel` 11-12 -> 0; `CoarseTimerWheel` drain 11-12 -> 0.
  Not every `CoarseTimerWheel` loop reads 0 on d8: see "What stays".
- **Fixed, shape 2 (raw word):** `BitSet` loads the word inside a new helper (`_bitsetCtzAt`); the other sites take
  the word `| 0` at the load (`BitSet`, `RankSelect`, two loads in `CoarseTimerWheel`; `EliasFano` through
  `RankSelect`).

  | lane, Node 26 (inlining on / off), forward; reverse order where it differs | 6ea4a1c4 |
  |---|---|
  | BitSet firstSet, nextSet | 30-31 / 45-46 |
  | RankSelect select1; rank1 | 8 / 76 (reverse 8 / 73); 0 / 56 |
  | EliasFano access; nextGEQ | 8 / 78-79 (reverse 6 / 58); 4 / 39-40 (reverse 19-20 / 67-68) |
  | CoarseTimerWheel delay 100 (words of 2^31 and up), both orders, 1 run | 1-2 / 27-28 |

  One reverted `| 0` in `CoarseTimerWheel._peekNextTick` reads 12-13 with inlining off (5 runs Node 26, 3 runs
  Node 24). d8: `BitSet` firstSet 22-23 -> 0. No gain is claimed on d8 for `RankSelect` or `EliasFano`.
- **Fixed, shape 3 (fold):** `WindowFold` and `WindowFoldUint32` write every combine in place, with one shared combine
  for the reverse and merge steps; `_cmb` is gone, and `WindowFoldUint32` keeps its accumulators as int32 (ADR 0023,
  ADR 0027). Operand order and results are unchanged: 3,096,576 steps (every push / evict order of 12 steps,
  capacities 1, 2, 4, three start positions, 7 operators, seeded values), new against old fold code, 0 different
  (`.handoff/maglev/code/rv-E3/rv/logs/run.log`); a parity script, 9 of 9 sections the same
  (`.handoff/maglev/code/e3/logs/run-b.log`).

  | lane, Node 26 (inlining on / off) | 6ea4a1c4 |
  |---|---|
  | WindowFold push SUM; MIN | 64-65 / 107-108; 46 / 76-77 |
  | WindowFold push MAX; PRODUCT | 45-46 / 76-77; 62 / 103-104 |
  | WindowFoldUint32 push OR; AND | 68-69 / 98-99; 69-70 / 99-100 |
  | WindowFoldUint32 push XOR; query XOR | 38-39 / 53-54; 32-33 / 34-35 |

  The d8 pushes read 0 before and after; no gain is claimed there. With default flags (build G, same fold code, 3 runs,
  2026-12-26, `.handoff/maglev/raw/g4.log`): `WindowFoldUint32` OR and AND `query` 1-2 -> 0 on Node v26.8.2; AND with
  results of 2^31 and up 11 -> 0 on d8.
- **Fixed, evidence:** `test/WarmupMaglev.test.js` on d5cc896d, 2026-12-28: 32 of 32 tests pass in 5 of 5 runs on
  Node 26 and 3 of 3 on Node 24; every lane reads 0, with single windows of 1 in the fold push lanes. On 6ea4a1c4 all 20
  library lanes are red on both Nodes (12 tests pass, 20 fail). On Node v22.23.5 it is red by design, "no Maglev code
  here" (5 pass, 27 fail). 15 revert builds (one per shape, class or method), 1 run each on Node 26 and Node 24: each
  turns exactly its lanes red (`.handoff/maglev/code/h1/logs/run.log`). Bytecode: 172 of 172 limits exact on d5cc896d,
  node v26.8.2 (same log). Torture with default flags: 52 lanes, 0 B/op, scavenge max 0 (limit 2), `WindowFoldMinFrac`
  15-16 REPORTED; 2 runs on d5cc896d, 2026-12-29 (`.handoff/maglev/code/h1/logs/pre.log`).
- **What stays** (final code unless a row names G, `--no-turbofan` unless named; a cause marked "read" was read from the
  code and not shown by a run):

  | what | reading | cause |
  |---|---|---|
  | `query`: `WindowFold` fractional, U32 2^31 and up | Node 13-16 (was 21-22, 85), d8 10-12 | one number a call, read |
  | `HierarchicalTimerWheel` drain; cascade (as 1.14.1) | Node 15-16; 8-16, d8 11-12; 5-6 | shape 1, change taken back (A2) |
  | `HierarchicalTimerWheel`, clock past 2^31 (as 1.14.1) | Node 30-46, d8 22-35 | shape 1 in part; the due tick crosses a call, read |
  | `CoarseTimerWheel`, past 2^31 (V, 3 runs) | Node 26 67-69 (was 69-71), d8 51-52 (was 52-53) | tick numbers, read |
  | `CoarseTimerWheel`, mixed delays; delay 5 (d8, V, 3 runs) | 1 per window (was 2-3; was 12) | not shown |
  | `TimerWheel`, `CoarseTimerWheel` "throw" lanes, per 2e5 calls | 15-16 (was 24-25) | not found |
  | `HierarchicalTimerWheel` "throw" lane, per 2e5 calls | 24-25 (as 1.14.1) | shape 1 in part |
  | d8: `BitSet.nextSet`, sparse; U32 `query` XOR | 4 (was 4-5); 6-7 (unchanged) | not looked into |
  | d8: `select1`, `select0`; EliasFano `access`, `nextGEQ` | 11; 11-12; 16-17; 44 | wide words cross calls (below) |
  | `EliasFano.access`, 2^31 and up, DEFAULT flags | Node 15-16 (1.14.0, G); d8 14 of 400 runs, was 13 (one object; two: 11-12) | B3 |
  | `EliasFano.nextGEQ`, 2^31 and up (G; shipped code not run) | Node 15-16, d8 36-37 (was 19-20, 46-47) | not shown |

  U32 is `WindowFoldUint32`; `select1` and `select0` are `RankSelect`; "wide words" are words outside 31 bits; "tick
  numbers" means ticks held and handed back as numbers. Build H2 (81f0e9e5) is K with the two rejected `RankSelect`
  helpers, 3 runs each on d8: `select1` 11 -> 0, `access` 16-17 -> 0, `nextGEQ` 44 -> 34-35
  (`.handoff/maglev/raw/final.log`). `select0` reads 11-12 on both, so its cause is read, not shown. All Node readings
  here are v26.8.2. The `query` and d8 `nextSet` / XOR rows are build G, 3 runs each; the `HierarchicalTimerWheel` rows
  are d5cc896d, 2026-12-29, 3 runs per loop and 1 of the throw lane (`.handoff/maglev/code/h1/logs/`), except the
  cascade's 15-16: that is the gate lane taken out with the change, on 6ea4a1c4, 5 runs (2026-12-27,
  `.handoff/maglev/gates/before.log`); the probe loop reads 8. The d8
  `select1` row is build K, 3 runs (2026-12-26, `.handoff/maglev/raw/` g2.log, lit-cells.log, g1.log, final.log). The
  other throw lanes: 3 runs on K (2026-12-26, `finaltort.log`) and 1 run on b53070b8 against 1 on 6ea4a1c4 (2026-12-27,
  `.handoff/maglev/code/g2/logs/notf-NEW.log`, `notf-BEFORE.log`). Torture lanes with TurboFan off, Node 26, 1 run on
  b53070b8 (`.handoff/maglev/code/g2/logs/run.log`): `WindowFoldMinFrac` 30-31 (was 76-77), `WindowFoldMinFracPre` 15-16
  (was 61), `WindowFold` windows 2 and 16 (was 3 and 20). `CuckooMap`, `RandomSet`, `AliasTable` and the B3 classes are
  not touched.
- **Law:** 1 and 11.
- **Gate:** `test/WarmupMaglev.test.js`. The two torture lanes `BucketQueue empty buckets` and
  `WindowFoldUint32 >=2^31 mask` hold the same loops at 0 with default flags; they read 0 on 1.14.1 too, so they do
  not catch this defect. With `--no-turbofan` (REPORTED, 1 run, on b53070b8) the first reads 1437-1438 per 2e5 rounds
  of 64 calls on 1.14.1 and 0 after, the second 58-59 per 1e6 steps (evict + push + query) and 0 after. Before this
  change there was no gate for these classes: `test/SamplerMaglev.test.js` runs `--no-turbofan` for the samplers only,
  and the torture lanes run with default flags. Even with TurboFan off three of the older lanes would have missed it:
  the BucketQueue lane met hardly any empty bucket, the WindowFoldUint32 lane pushed 16-bit masks, and the
  CoarseTimerWheel lane read 0.
- **Reopen only with:** still open for what stays: a cause shown by changing only that code. For shapes 1 to 3, a run
  where `test/WarmupMaglev.test.js` is red on Node 24 or 26. For `HierarchicalTimerWheel`, which that gate does not
  cover, see A2.

### B5. HierarchicalTimerWheel hangs or loses a timer after clear() with timers pending (FIXED in 1.14.1)

- **What happened:** after `clear()` with timers pending, a timer scheduled later that cascades to a finer level could
  be linked to itself. `drainDue()` then never returned, or a timer never fired and stayed in `size`, or, rarely,
  fired too early. Found by reading, while planning another change.
- **Root cause:** `clear()` leaves every stored list tail in place. `_linkTail(j, list)` wrote `_listOf[j] = list`
  before the test that decides whether the stored tail `t` is live (`t < _size && _listOf[t] === list`). When the
  stale tail was `j` itself, the test read the label just written and passed. `schedule` never hits this, because
  there `j === _size`; a cascade does, because it re-files a node that is already live. The label is now written last.
- **Affected:** 0.10.0 (60218bf, the commit that added the class) to 1.14.0. `_linkTail` and `_cascade` are
  byte-identical in every commit in that range that changes `O1.js` (38, compared by hash). Only 7fd5aa10 was run.
- **Evidence:** `.handoff/maglev/raw/bugpar.log`, 2026-12-26, one run per case; the same results on Node 26.8.2 in
  `.handoff/htw-1141/raw/rev-ab.log`. On 7fd5aa10 two cases still ran after 10 s, and one never fired timer 4 and ended
  with size 1. The first schedule without `clear()` is correct. With the moved line all are correct.
  20000 seeded random runs on 7fd5aa10 (with a loop guard added, so that a hang ends as an error): 1882 hang, 1664 lose
  a timer and 2 fire one early (first fault per run, `.handoff/htw-1141/raw/cls.log`). An early one, replayed without
  the guard, fires a timer due at 6718 at tick 3394. 6ea4a1c4 is correct in all 20000 (`cls2.log`, same folder).
- **Why no gate saw it:** the older tests and the torture lane cleared a wheel and used it again, but none of them
  reached a cascade onto a list whose stale tail was the moved node. No test counted that state.
- **Checked for the same error, by reading:** the three wheels, `BucketQueue`, `FreqO1`, `CuckooMap`, `SparseSet` and
  `RandomSet`. No other case. `TimerWheel` and `BucketQueue` also write the label first when they insert, but their
  test is `h >= j`, which rejects the node itself; `CoarseTimerWheel` decides by an occupancy bit that `clear()`
  zeroes.
- **Law:** 9.
- **Gate:** `test/HierarchicalTimerWheelClear.test.js`: each case in a child process with a time limit, the old order
  as a must-fail control, and exact counts of the moved nodes that met their own stale tail. The torture lane
  `HierarchicalTimerWheel clear-cascade` pins the same state and fails on 7fd5aa10 at step 1.
- **Reopen only with:** a schedule on the fixed build that fires a timer at the wrong tick, twice or never.

### B6. CoarseTimerWheel fires a timer too early after clear() inside a drain callback (FIXED in 1.14.1)

- **What happened:** a `drainDue` callback that called `clear()` and then `schedule()` could see the new timer fire in the
  same drain. At tick 64, `clear()` + `schedule(2, 64)` fired id 2 at once, at tick 0. Found by the reviewer of B5.
- **Root cause:** `drainDue` reads `now` once and walks the levels from fine to coarse. `clear()` resets the clock to 0, but
  the loop went on with the old tick and drained a coarser bucket that by then held the new timer. The loop now stops
  when `_now` is no longer the tick it started with.
- **Affected:** 1.6.0 to 1.14.0: the lines that read the tick and pick the bucket are in every commit in that range that
  changes `O1.js`. Only the 1.14.0 code was run.
- **Evidence:** `.handoff/htw-1141/raw/rev-ab.log`, Node 26.8.2, 2026-12-26, one run: 1402 of 1126400 pairs (old tick 1 to
  1024, new delay 1 to 1100) fire early.
- **Why it was missed:** the class sweep for B5 looked for a label written before its test. This is the other half of the
  same event: a value read before a callback and used after it.
- **Checked for the same error, by reading:** every method that calls user code. No other case in the wheels. `forEach` and
  the iterators of `RingDeque`, `MonoDeque`, `MinStack`, `RingLog`, `WindowFold`, `WindowFoldUint32` and `Reservoir` read
  their bounds once, so a `clear()` in the callback does not end the walk, and a push or pop there can show overwritten
  values. A `CuckooMap.set` in a `forEach` callback that re-seeds the map can skip or repeat entries. None of this damages
  the structure and no document promises more; it is not changed.
- **Law:** 10.
- **Gate:** `test/CoarseTimerWheelClear.test.js`: the grid reads 0 early fires, and a control without the new check reads
  1402.
- **Reopen only with:** a schedule on the fixed build that fires a timer before its delay has passed.

### B7. The 1.13.3 drain fix made the three timing wheels slower (FIXED in Unreleased, HierarchicalTimerWheel in part)

- **What happened:** the guard and the `try` / `catch` of 1.13.3 made the wheel tick slower. The 1.13.3 CHANGELOG made no
  speed claim: it had not been measured.
- **Root cause:** V8 inlines into one loop up to 920 bytecodes. 1.13.3 added 87 bytes to the drain (guard 58, catch 29),
  so `_removeNode` no longer fitted into the witness loop on all three wheels. On `HierarchicalTimerWheel` `drainDue`
  (364) also grew past `advance` (350), so `advance` went in first. The per-method limits did trip and were raised on
  purpose; nobody added the sizes up for the loop. A one-byte budget test predicted 5 of 5 limits exactly.
- **Fix:** array fields read once into locals in the drain and in `_removeNode`; the entry guard is one compare on the
  DRAINING head plus a cold `_drainLive()`; the NIL test in the loop is gone. No API or result change. Bytes:
  `TimerWheel` `drainDue` 327 -> 263, `_removeNode` 288 -> 223; `HierarchicalTimerWheel` 364 -> 301, 307 -> 238;
  `CoarseTimerWheel` `_drainBucket` 349 -> 290, `_removeNode` 368 -> 302. New `_drainLive`: 43 / 41 / 41. Loop sums
  (limit 920): `TimerWheel` 943 -> 801, `CoarseTimerWheel` 990 -> 852 (still 990 if `advance` goes in first, seen in 5
  of 20 traces), `HierarchicalTimerWheel` 623, with `drainDue` 301 < `advance` 350.
- **Evidence:** one strict run each, Node v26.8.2, darwin-arm64, median ratios of rates. 1e4 / 1e5 timers for
  `TimerWheel` and `HierarchicalTimerWheel`, 1e5 / 1e6 for `CoarseTimerWheel`.
  - Loss (2026-12-29, 42 rounds, `.handoff/wheel-1133/ab6/`): the full 1.13.3 fix against the build before it read 0.810
    / 0.808, 0.786 / 0.849 and 0.901 / 0.897.
  - Fix (2026-12-29, 50 rounds, 250 children, `.handoff/wheel-1133/ab7/`, build f2f366ad): against d5cc896d, whose drains
    have the 1.13.3 code shape, 1.226 / 1.277, 1.174 / 1.100 and 1.092 / 1.094. Against the target (d5cc896d without the
    guard and the catch, never shipped): 1.015 / 1.030, 0.928 / 0.959 and 0.994 / 0.993.
  - With 64 timers due per tick (8192 / 65536 timers), against d5cc896d: `TimerWheel` 1.329 / 1.014,
    `HierarchicalTimerWheel` 0.996 / 1.007.
  - Strict witness on f66748f7 (2026-12-30, one run, `.handoff/evidence/WHEEL/witness-strict/`): 21 of 21 classes ok.
    `HierarchicalTimerWheel` against the heap: 1.78 / 2.23 at 1e4 / 1e5 (gate >= 1.50).
- **Not shown:** why `HierarchicalTimerWheel` is still 4 to 7 % under the target.
- **Law:** 13.
- **Gate:** `test/WheelLoopBudget.test.js`. It is a needed condition, not proof of inlining.
- **Reopen only with:** a red run of that file on Node 26, or an A/B of the witness process (law 12) that shows a loss.

### B8. A stack overflow inside a wheel drain loses timers without an error (FIXED in Unreleased)

- **Affected:** `TimerWheel` 0.9.0 to 1.14.1, `HierarchicalTimerWheel` 0.10.0 to 1.14.1 (drain and cascade),
  `CoarseTimerWheel` 1.6.0 to 1.14.1: timers lost without an error. Endless drain: `CoarseTimerWheel` 1.6.0 to 1.14.1;
  on `TimerWheel` only in unreleased builds. Injected cuts, Node 26.8.2, 2026-12-30
  (`.handoff/overflow-loss/logs/run5/`). This probe ran only 0.9.0, 0.10.0, 1.6.0, 1.13.2, 1.13.3 and 1.14.1; the older
  probes below also ran 1.14.0 (drain only).
- **What happened:** a drain that runs out of stack could lose its due timers with no error other than the overflow
  itself, on all three wheels. B7 did not fix it. (The text from here to "Why it was missed" describes the builds before
  the fix.) Three outcomes:
  - Cut in the relabel walk at the start of a drain: `TimerWheel` and `HierarchicalTimerWheel` can lose the due timers;
    `CoarseTimerWheel` recovers at its next drain if no timer is cancelled first. On `HierarchicalTimerWheel` a timer
    scheduled later into that slot is lost too, until the cut reaches the old tail (`ENTRY` rows 1 to 5 of the
    test at 5f61f87).
  - Cut in the put-back walk after a failed drain: the due timers are lost.
  - Stranded: timers stay in the DRAINING list. While another timer is due, `drainDue` and `advance` throw until
    `clear()`. With nothing else due, only `TimerWheel.advance` throws; on the other two wheels `drainDue` does nothing
    and `advance` moves on without an error.
- **Two more, found in the doc review and shown with injected errors** (`.handoff/wheel-land/logs/probe-hang.log` and
  `probe-hang2.log`, 2026-12-30, Node 26.8.2):
  - After one of the first two outcomes, `schedule` and `cancel` calls can leave a slot with a stored head or tail that no
    longer fits its chain, and a later `drainDue` never ends. Random call sequences, 1 to 6 due timers, a cut at every
    point of the walk (probe-hang2.log), endless ones after a relabel cut / after a put-back cut:
    - The released 1.13.3, 1.14.0 and 1.14.1: `CoarseTimerWheel` 268 of 60000 / 0 of 35501, `TimerWheel` 0 / 0. Those
      walks end at NIL. Example: one due timer, a cut after its label, then `cancel(0)`, `schedule(11, 0)`, `drainDue`.
      The new timer is filed at the stale tail and links to itself.
    - d5cc896d and f66748f7, whose walk ends at the stored tail (B4): `TimerWheel` 37 of 35501 / 292 of 21002,
      `CoarseTimerWheel` 82 of 35501 / 211 of 21002. The log prints 60000 for the first number: in the other 24499
      runs the error hit `_removeNode` before it wrote anything, so no walk was cut.
    - `HierarchicalTimerWheel`: 0 on all five builds. Without a cut: 0 everywhere.
    - The first probe (probe-hang.log: 4000 sequences, six due timers, no cut after the last label) read 0 on 1.13.3
      and 1.14.1. That was a miss. A cut before the last label can lead there too, on both versions
      (`CoarseTimerWheel` only): two due timers, a cut after the first label, then `cancel(1)`, `cancel(0)`,
      `schedule(11, 0)`, `drainDue` (`.handoff/wheel-land/qa/logs/`).
  - `HierarchicalTimerWheel._cascade` empties the source list before it re-files the timers. A cut there, out of
    `advance`, loses the timers not yet re-filed: 6, 5 and 4 of 6 for a cut at timer 1, 2 and 3. Also in 1.13.3 and
    1.14.1 (1.14.0 has the same code).
- **Root cause:** read from the states left behind. Both walks change labels one by one before the list heads are
  updated. A cut leaves a list whose head node does not carry that list's label, so `drainDue` and `advance` take it for
  empty. `CoarseTimerWheel` tests a bitmap bit instead, so it survives a cut in the first walk.
- **Evidence:** 2026-12-30, forced real overflows, 1250 per cell, one run per cell, Node 26.8.2 / 24.22.3 / 22.23.5,
  darwin-arm64, builds d5cc896d and f2f366ad (`.handoff/wheel-land/evidence/run.log`). Relabel walk: 0 to 2 per cell on
  `TimerWheel` and `HierarchicalTimerWheel`. Put-back walk: `HierarchicalTimerWheel` 275 to 550; the other two wheels 0.
  In the climb of `test/WheelStackOverflow.test.js` (400 start depths, Node 26.8.2) stranded was the most frequent
  outcome (261 on `CoarseTimerWheel`, 356 on `HierarchicalTimerWheel`) and the put-back case showed 0 on every wheel and
  Node version. So the share depends on the caller's frame sizes, that is, on where the stack ends.
  Injected cuts (Node 26.8.2, `.handoff/wheel-land/logs/probe-rel.log`): the published 1.13.3, 1.14.0 and 1.14.1,
  d5cc896d and f66748f7 give the same result for each wheel and each of the three outcomes.
- **Workaround:** after "Maximum call stack size exceeded" out of `drainDue` or `advance`, call `clear()` or make a new
  wheel before any other call. Not `clear()` on `HierarchicalTimerWheel` 0.10.0 to 1.14.0 (B5): make a new wheel.
- **Why it was missed:** the oracle and the fuzz cannot see it.
- **Fix (2026-12-30, build 58302133):** a private flag `_torn`, set before a chain walk and before the cascades of a
  wrap tick, cleared after the work or by `clear()`. `drainDue` and `advance` of a flagged wheel throw
  `[lite-o1] <Class> is stopped`; `CoarseTimerWheel.peekNext()` returns `now`. `CoarseTimerWheel.clear()` empties its
  bitmap first: a cut at that call used to leave old bits on an empty wheel (found by reading, shown with an injected
  cut only). See ADR 0014, "Amendment 2026-12-30". No change without an overflow: a parity fuzz against f66748f7, 4000
  seeds per wheel, 0 differences (2026-12-30).
- **Cost (2026-12-31):** 58302133 against f66748f7, median ratio of rates [95 % interval], one strict run, 40 rounds,
  load 1.0 to 3.0, Node v26.8.2, darwin-arm64 (`.handoff/overflow-loss/ab8/`, rule fixed before the run). NO LOSS =
  interval from 0.95 up at both sizes; the rule cannot tell a 2 % loss from none.
  - `TimerWheel` LOSS: 0.956 [0.949, 0.965] at 1e4 and 0.954 [0.948, 0.964] at 1e5 timers; 1e3 read 0.856 [0.844,
    0.880], shown but not judged. With 64 timers due per tick NO LOSS: 0.992 and 1.000.
  - `HierarchicalTimerWheel` NO LOSS (1.073, 1.055; no gain claimed). `CoarseTimerWheel` NO LOSS, with both intervals
    under 1: 0.989 [0.984, 0.997] at 1e5 and 0.985 [0.981, 0.994] at 1e6.
  - The cause was not looked for. The maintainer ruled on 2026-12-31 to land with this cost; a later research session
    is to look for the cause and a cheaper form. This is the kind of A/B that B7's reopen line names; the follow-up is
    that session.
- **Law:** 14.
- **Gate:** `test/WheelStackOverflow.test.js` and `test/WheelOverflowRecovery.test.js`. Both fail on f66748f7.
- **Reopen only with:** a cut point after which a wheel drops a timer without an error, or a `drainDue` that does not
  return.

### B9. MinStack.push made a heap number on a push that kept the extreme (FIXED in Unreleased)

- **What happened:** `MinStack.push` made one heap number on each push that left the running extreme unchanged, when
  the stack was not empty, that extreme was a fraction or outside V8's small-integer range, and the pushed value reached
  `push` tagged (for example read from an ordinary array that also holds an object). The pushed value itself could be a
  small whole number. A push that set a new extreme made none. Results were correct.
- **Root cause:** `push` chose the running extreme between the caller's own number and a double loaded from the column,
  and V8 merged the two into one tagged value: one new heap number, built from the load (graph:
  `.handoff/qfrac/review-r1/hn-mspush.txt`). Both compilers did it: with TurboFan off (Maglev code) 58302133 also reads
  14 (`'min'`) and 14-15 (`'max'`), 45b97852 reads 0 (`.handoff/minstack-push/review/rv/rv.out`).
- **Fix (57c89bb2; measured as 45b97852, the same code with one comment different):** `push` stores the value, reads it back from the `Float64Array` and chooses with that copy, as
  `WindowFold.push` already did. What stays: a number the caller computes fresh, at a call V8 does not inline, still
  becomes a heap number at the call. That is the caller's number, not `push`'s.
- **Evidence:** 2027-01-01, darwin-arm64, shared host, counts only; builds 58302133 (before) and 45b97852 (after)
  (`.handoff/minstack-push/logs/run-A.out`, `run-B.out`, `.handoff/minstack-push/laneproof/logs/`).
  - The lanes of `test/HeapNumberAlloc.test.js`, minor GCs per window of 1,024,000 operations, 1 MB semi-space, default
    tier flags, Node v26.8.2, 100 interleaved runs per build, two windows a run: push of number objects, two stacks in
    turn, `'min'` 14 -> 0 and `'max'` 14-15 -> 0, in 100 of 100 runs. On both builds the control with one heap number
    per operation reads 15-16, and so does the plain `popFront` loop. The slot pattern reads 0. 0 major GCs.
  - Which value decides (2027-01-01, `.handoff/minstack-push/review-docs/rv/kept.out`, build 58302133, `'min'`, per 1e6;
    Node 3 runs, d8 1 run): fractional or large extreme kept, small whole numbers pushed: 15-16, 11-12; small whole
    extreme kept, fractions or large numbers pushed: 0, 0. 45b97852: 0 in all.
  - The source of the pushed small whole number (`src.out` in the same folder, 58302133, fractional extreme kept):
    default flags, an array that also holds an object 15-16 on Node (3 runs) and 11-12 on d8 (1 run); an array of small
    whole numbers, a computed number and an object field 0. With `--no-turbofan` on Node all four read 15-16 (1 run
    each). 45b97852: 0 in all.
  - Node v22.23.5 and v24.22.3, 3 runs per build: push 14-15 -> 0, slot 0, plain and box 15-16.
  - Each method alone in its loop (B3, `run-C.out`), per 1e6 operations, fractions and large whole numbers: 58302133
    Node 14-15, d8 10-11; 45b97852 0 on both. Small whole numbers: 0 on both builds.
  - Parity of 45b97852 against 58302133: 882,022 operations, both kinds, capacities 1 to 64 and 4096, both columns
    compared bit for bit: the same. Four wrong builds are caught.
  - Bytecode: `MinStack.push` 159 -> 165; every other length unchanged.
- **Cost (2027-01-02):** 57c89bb2 against 58302133, median ratio of rates [95 % interval], above 1 is a higher rate. One
  strict run on one machine, 40 rounds, host quiet at the start, load 1.4 to 2.9, Node v26.8.2, darwin-arm64 (Apple M4
  Pro) (`.handoff/minstack-push/ab/`, rule fixed before the run). NO LOSS = interval from 0.95 up at both depths; LOSS =
  interval wholly under 0.97 at either. A first run was stopped by hand in round 10 and not judged.

  | Loop | Depth | 57c89bb2 | Equal copy of 58302133 |
  |---|---|---|---|
  | `push`, `extreme()`, `pop`; every push sets a new minimum | 1e4 | 0.969 [0.966, 0.975] | 1.001 [0.995, 1.006] |
  | the same | 1e5 | 0.968 [0.962, 0.973] | 1.001 [0.994, 1.007] |
  | `push`, `pop` of number objects (fractions) that keep the minimum, a small whole number | 1e4 | 1.001 [1.000, 1.003] | 0.999 [0.998, 1.000] |
  | the same | 1e5 | 1.045 [1.040, 1.052] | 0.997 [0.986, 1.012] |

  - Verdict NO LOSS for both loops. But the first loop read about 3 % slower at both depths, outside the 95 % interval
    of the equal copy; at depth 1e3 it read 0.964 [0.958, 0.972], shown but not judged. No gain is claimed for the
    second loop.
  - Neither loop is the case of this entry. The minimum kept in the second loop is -1e4 or -1e5, a small whole number,
    and there 58302133 makes no heap number: 0 minor GCs per 1e6 operations on both builds. The same loop with a
    fractional minimum reads 15 on 58302133 and 0 on 57c89bb2 (minor GCs, 1 MB semi-space, shared host, counts only, 3
    runs per depth, 2027-01-02, Node v26.8.2, `.handoff/minstack-push/speed-docs/logs/keepcount.log`).
  - The control slowed by 15 % was caught in all four cells. The cause of the 3 % was not looked for.
- **Not shown:** the speed of the pushes that made the heap number, and of `'max'` stacks. Versions before 1.14.0 were not
  measured.
- **Law:** 6 and 11.
- **Gate:** `test/HeapNumberAlloc.test.js`, Node only: `push` of number objects into `'min'` and `'max'` stacks, at
  most 2 minor GCs and 0 major per window of 1,024,000 operations, with a box control. It resolves about 0.13 heap
  numbers per operation: one made only on the replaced or empty-stack pushes stays under the limit. No gate on d8.
- **Reopen only with:** a red push lane of that file, or a run where a push that
  keeps the extreme makes a heap number of its own on 57c89bb2.

## C. Gates that had to be given teeth

### C1. A seed-equality lane is blind to missing seed mixing

- **What happened:** three mutants of the sampler change (seed not mixed; class constant off by one, in two classes)
  passed all 15 lanes of `test/SamplerGates.test.js`, including the one that compares first draws of seed q and seed
  q + 1.
- **Root cause:** the new multiplier already spreads neighbouring seeds, so their first draws differ without mixing.
- **Evidence:** `.handoff/archive/1.14.0/review/SAMPLER-B1/`, 2026-12-22.
- **Law:** 3.
- **Gate:** the start-word lane of `test/SamplerGates.test.js` (lands with SAMPLER-1140) catches all three mutants.
- **Reopen only with:** a statistic that tells a mixed from an unmixed seed without reading the start words.

### C2. An eviction lane can pass without evicting

- **What happened:** the first version of the `evict` lane in `test/CuckooMapAlloc.test.js` (written for the B1 fix,
  never committed) did not count evictions. Its review ran it on a build without the two unary `+` in `_evict`, which
  allocates there. As written the lane read 20 and 20 minor GCs and failed. With the map capacity changed from 1700 to
  3400 it read 0 and 0 and passed on the same build.
- **Root cause:** in the roomier map almost no `set` has to move an entry: 14 `_evict` calls in 8192 steps instead of
  2003. The lane checked its answers and its limit, not that it reached the case it is there for.
- **Evidence:** `.handoff/archive/1.14.0/review/CUCKOO-PCBOX/` s2.out (20 / 20 and 0 / 0, one run each) and s1.out (14
  and 2003), `.handoff/archive/1.14.0/cuckoo-fix/runs/fixround/c.log` (the pin rejects the 3400 map), darwin-arm64, Node
  v26.8.2, 2026-12-25.
- **Law:** 7. A lane for a rare branch counts how often it reached that branch, and pins the count exactly. "More than 0"
  would have passed here.
- **Gate:** the lane now requires exactly 2003 `_evict` calls in 8192 steps, and fractional values. The d8 child
  `test/d8/cuckoo-nat.mjs` has the same kind of pin (2016 and 1998, one per seed).
- **Reopen only with:** not applicable; this is a rule for gates.

## D. Measurement traps

### D1. The d8 cuckoo-smi window read 0 or 6, and was called a flake

- **What happened:** on one unchanged build the window read exactly 0 or exactly 6 scavenges, never a value between. It
  was filed as "tier-up or GC timing". It was B1. The window was removed on 2026-12-25;
  `test/d8/cuckoo-nat.mjs` replaces it.
- **Root cause:** two compile states. The 6 runs reached the window without a standalone TurboFan compile of `delete`;
  the 0 runs had one. This separates 80 of 80 runs. No compile or deopt line falls inside any cuckoo-smi window.
- **Evidence:** `.handoff/archive/1.14.0/sampler-1140/flake/` exp1 (047d36ab 9 runs at 0 and 31 at 6; d6457164 13
  and 27) and exp2: a window 4 times longer reads 24 or 25 in 28 of 40 runs (0 in the other 12), so the cost is per
  iteration.
- **Law:** 4. Divide the count by the window length first: the result is an average. Here it is about 6 bytes per
  iteration, half a 12-byte number. That fits one call whose int32 result is outside the 31-bit range half the time,
  but it was not shown (B1).
- **Trap:** `--trace-turbo-inlining` changes the state. With it, 60 of 60 runs read 0.
- **Reopen only with:** a run that reads neither value, or a compile, deopt or GC cause shown inside the window.

### D2. A probe that allocates in its own loop blames the library

- **What happened:** a first Node probe read 16 minor GCs per 1.02e6 CuckooMap calls with very large keys, and its
  control read 0.
- **Root cause:** the keys came from an array V8 stores as raw doubles, so reading a key to pass it to a call made the
  heap number. The control wrote into the same kind of array and allocated nothing.
- **Evidence:** `.handoff/archive/1.14.0/sampler-1140/flake/` exp7 (flawed) and exp8 (keys and control in arrays that
  hold objects): the library reads 0 (`has` 0 or 1) with these positive keys, the control 16. Large negative keys do
  allocate on Node: B1, case 3.
- **Law:** a zero-GC probe needs a control that reads above zero before any of its numbers count.
- **Reopen only with:** not applicable; this is a rule for probes.

### D3. A baseline that never reached the measured state

- **What happened:** a before / after probe of `RandomSet.sample` at drawn indexes >= 2^31 reported published 047d36ab at
  0. A maintainer ruling was made on that figure.
- **Root cause:** the injected start words were built for the new multiplier, so on 047d36ab none of the draws reached an
  index >= 2^31. The probe did not say so.
- **Evidence:** `.handoff/archive/1.14.0/review/SAMPLER-B1b2/rev/run2.out` (2026-12-23, node v26.8.2): with those words
  047d36ab reaches 0 of 4096; with each build's own multiplier it reads 244 to 245 minor GCs per 2e6 calls, default
  flags, 5 runs. Spec addendum A11 in `.handoff/archive/1.14.0/SPEC-sampler-1140.md`.
- **Law:** 8. A before / after probe prints, for each build, how many calls reached the state. 0 hits = no verdict.
- **Gate:** none; this is a rule for probes.
- **Reopen only with:** not applicable.

### D4. A helper change that read 0 in Maglev code cost a caller its default-flag 0

- **What happened:** new `RankSelect` helpers that load the word themselves lowered the Maglev readings on d8, and then
  `EliasFano.access`, three callers up, allocated more often on d8 with DEFAULT flags, for values of 2^31 and up
  (`nextGEQ` did not change). They were rejected; the code that ships takes the word `| 0` at the load.
- **Root cause:** read, not shown. TurboFan counts what a callee has already inlined when it decides whether to inline
  it. One d8 run per build with `--trace-turbo-inlining` and no GC count (2026-12-26, `.handoff/maglev/raw/inl-G.txt`,
  `inl-e16e4f1-7fd5aa10.txt`) shows `select1` left out of the loop's first TurboFan compile on build G (445 bytes, 314
  already inlined) and inlined on the old build (449, 164). In the last compile before the windows it was inlined on
  both. Build H was not traced, and tracing can change the state (D1).
- **Evidence:** d8 15.7.37 with pointer compression, default flags, 2026-12-26. "Old" is 1.14.0 (7fd5aa10), whose code
  in these classes equals 1.14.1's. Probe build G reads 11-12 in 3 of 3 runs, `access` only
  (`.handoff/maglev/raw/g4.log`). Probe build H allocates in 26 of 300 runs, the old build in 10 of 300
  (`.handoff/maglev/raw/stab2.log`). The `RankSelect` code that ships (probe build K) allocates in 20 of 600, the old
  build in 18 of 600, one-sided Fisher p 0.43 (`.handoff/maglev/raw/final.log`). This shows no loss; it does not prove
  equal shares.
- **Law:** 1 and 4. After every helper change, check default flags on BOTH engines, on the callers' callers, with
  enough runs to see a SHARE, not one reading.
- **Gate:** none; this is a rule for engine changes.
- **Reopen only with:** a run that shows the inlining decision and the GC count in the same compile state.

### D5. A loop timed alone read "no loss" where the full process lost 12 %

- **What happened:** after the first red witness run of A2, an A/B timed the class's witness loop alone, in a fresh
  process: df750cc1 against 1.14.1 at 1e5 timers read 1.002 [0.997, 1.009], "no loss", and the change stayed. The next
  strict witness run was red again. An A/B of the witness process itself then read 0.877 [0.856, 0.897].
- **Root cause:** read, not shown. In the witness the loop runs after nine other classes in the same process, so V8 has
  other type feedback, other code and another heap by then. Which of these matters was not looked for.
- **Evidence:** `.handoff/maglev/code/htw-ab/verdict.txt` (2026-12-27, 60 rounds) and
  `.handoff/maglev/code/wit-ab/verdict.txt` (2026-12-28, 40 rounds); Node v26.8.2, one run each, rule fixed first, a
  second copy of 1.14.1 and a slower control in both.
- **Law:** 12. A red gate is questioned in the setting where it was red.
- **Gate:** none; this is a rule for timing runs.
- **Reopen only with:** not applicable.
