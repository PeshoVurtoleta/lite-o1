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
  build of the unreleased sampler change (SAMPLER-1140); it was never committed or published.
- All counts here are garbage-collection counts, not timings. Hosts: node v26.8.2 and d8 (V8's shell) 15.7.37 with
  pointer compression, darwin-arm64, 2026-12-23.

## How to add an entry

1. Take the next free number in the section. Never renumber.
2. One title line, then: **What happened**, **Root cause**, **Evidence**, **Law**, **Gate**, **Reopen only with**.
3. A measurement enters only from a run log, with run count, host and engine version.
4. What was not shown is said in the entry.

## 0. The laws

1. Zero-GC is a claim about one engine and one code tier. Name both, and test each tier separately. (B1, B2)
2. Keep a generator state word that is passed to `Math.imul` as int32 (`| 0`). (B2)
3. Two seeds giving different output does not prove the seed is mixed. Pin the stored start words. (C1)
4. A count that flips between two exact values is two compile states, not noise. (D1)
5. A zero-GC probe needs a control that reads above zero before any of its numbers count. (D2)

## B. Defects

### B1. CuckooMap delete + set allocates on pointer-compressed V8 (OPEN)

- **What happened:** a loop of `delete` + `set` allocates about 12 bytes per iteration (the size of one number) on
  a pointer-compressed d8, the V8 build type Chrome and Electron use. `get` and `has` measured 0 in the same test, but
  with inlining turned off `get` allocates too. Node is not affected. Results are correct.
- **Root cause:** `_cuHash` returns an int32. With pointer compression a small integer has 31 bits, so a value outside
  [-2^30, 2^30) returned from a call that V8 did not inline becomes a heap number. Which call site stays a real call
  was not seen: turning on the inlining trace changes the outcome.
- **Evidence:** `.handoff/sampler-1140/flake/` exp2 and exp3. With no forced compile, 12 and 11 scavenges per 1e6
  iterations (1 MB semi-space) in 25 of 25 runs on 047d36ab and on d6457164. With default flags, builds whose hash
  return is always a small integer read 0; with `--no-turbo-inlining` two of the three read 52 again, the same as
  047d36ab. A loop that also calls `get` and `has` reads 6 and 6 (25 of 25 runs); why it costs half was not shown. Node
  (exp8, 3 runs each, small and very large keys): `delete` + `set` and `get` read 0 and `has` 0 or 1 minor GCs per
  1.02e6 calls, in TurboFan and in Maglev code; a one-number-per-call control reads 16. Below Maglev 047d36ab does
  allocate on Node, as RandomSet does in B2 (exp7, small keys, 3 runs each: `delete` + `set` 163, `get` 102, `has` 71).
  Not measured inside Chrome or Electron themselves, nor on versions before 1.13.3.
- **Law:** 1. The d8 lane compiled its loop by force, and that state hid the allocation in 9 of 40 runs.
- **Gate:** `test/d8/o1-pc.mjs` window cuckoo-smi catches it only in some runs. The fix must add a window with no
  forced compile that fails on 047d36ab.
- **Reopen only with:** once fixed, a pointer-compressed run where that new window is above its limit.

### B2. Math.imul on a uint32 state word allocates in Maglev code (found before commit)

- **What happened:** in d6457164, `RandomSet.sample`, `RandomSet.removeRandom` and `AliasTable.sample` allocate while V8
  runs Maglev (mid-tier) code on Node. With TurboFan code they read 0. 047d36ab reads 0 in both tiers.
- **Root cause:** the state word was kept as uint32. A value of 2^31 or more is a heap number on Node, and the new
  generator passes it to `Math.imul`. Inferred from a probe: with an int32 state RandomSet reads 0 and draws the same
  numbers. AliasTable was not tried with an int32 state, so its cause is inferred by analogy. No generated code
  was read.
- **Evidence:** `.handoff/sampler-1140/perfred/` exp5 and exp6. Minor GCs per 4.1e6 calls under `--no-turbofan`, 3 of 3
  runs each, 047d36ab then d6457164: `sample` 0 / 31, `removeRandom` 0 / 31, `AliasTable.sample` 0 / 63,
  `Reservoir.add` (int32 state) 0 / 0. Below Maglev both builds allocate (`sample` 344, then 233 to 234). `test:perf`
  "RandomSet sample-read" run alone fails 0 of 25 and 25 of 25; in the full suite 0 of 4 and 2 of 4.
- **Law:** 1 and 2. The engine review saw `test:perf` pass once; here it passed 2 of 4 full-suite runs.
- **Gate:** none yet for Maglev code. The fix must add a `node --no-turbofan` window that fails on d6457164.
- **Reopen only with:** a Node version where the uint32 form reads 0 under `--no-turbofan`.

## C. Gates that had to be given teeth

### C1. A seed-equality lane is blind to missing seed mixing

- **What happened:** three mutants of the sampler change (seed not mixed; class constant off by one, in two classes)
  passed all 15 lanes of `test/SamplerGates.test.js`, including the one that compares first draws of seed q and seed
  q + 1.
- **Root cause:** the new multiplier already spreads neighbouring seeds, so their first draws differ without mixing.
- **Evidence:** `.handoff/review/SAMPLER-B1/`, 2026-12-22.
- **Law:** 3.
- **Gate:** the start-word lane of `test/SamplerGates.test.js` (lands with SAMPLER-1140) catches all three mutants.
- **Reopen only with:** a statistic that tells a mixed from an unmixed seed without reading the start words.

## D. Measurement traps

### D1. The d8 cuckoo-smi window read 0 or 6, and was called a flake

- **What happened:** on one unchanged build the window read exactly 0 or exactly 6 scavenges, never a value between. It
  was filed as "tier-up or GC timing". It was B1.
- **Root cause:** two compile states. The 6 runs reached the window without a standalone TurboFan compile of `delete`;
  the 0 runs had one. This separates 80 of 80 runs. No compile or deopt line falls inside any cuckoo-smi window.
- **Evidence:** `.handoff/sampler-1140/flake/` exp1 (047d36ab 9 runs at 0 and 31 at 6; d6457164 13 and 27) and exp2: a
  window 4 times longer reads 24 or 25 in 28 of 40 runs (0 in the other 12), so the cost is per iteration.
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
- **Evidence:** `.handoff/sampler-1140/flake/` exp7 (flawed) and exp8 (keys and control in arrays that hold objects):
  the library reads 0 (`has` 0 or 1), the control 16.
- **Law:** a zero-GC probe needs a control that reads above zero before any of its numbers count.
- **Reopen only with:** not applicable; this is a rule for probes.
