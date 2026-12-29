# 0019 -- BitSet: a fixed-capacity multi-word dense bitset with an O(1) firstSet summary

Status: accepted (v1.4.0)

## Context

lite-o1's post-1.0 roster (RESEARCH.md 2026-09-22 audit, ROADMAP.md section 5) queued BitSet as
member #14. The suite has integer-keyed SETS (SparseSet, RandomSet) but no DENSE bitset: a
fixed-capacity structure over MANY Uint32 words (N >> 32) with worst-case-O(1) per-bit
test/set/unset/toggle, worst-case-O(1) firstSet/nextSet, and O(words) bulk set-algebra. It is the
canonical worst-case-O(1) membership/flag structure for visited sets, dirty masks, replay
windows, and permission bitmaps at scale -- a structure a working programmer otherwise hand-rolls
over a raw Uint32Array and gets the O(n) firstSet scan wrong.

BitSet is a MUTABLE worst-case member in the mainstream cohort (SparseSet / RandomSet), so it
raises no new charter boundary (unlike SparseTable's static-member question, ADR 0018). The one
load-bearing boundary is NON-OVERLAP with the sibling bit packages, settled below.

## The four settled calls

1. **FIXED capacity, fail-closed (NOT growable).** Growth would pay an amortized realloc, breaking
   the worst-case-O(1) tier every other per-bit op sits in. BitSet joins the worst-case cohort
   (SparseSet / RandomSet / RingLog / SparseTable): the flat per-bit line IS the claim, so there
   is NO max-single-op line. Bulk ops (and/or/xor/andNot) are a DISCLOSED co-headline (O(words)),
   exactly the shape of SparseTable's O(n log n) build -- measured outside the per-op claim.

2. **SHIP the firstSet/nextSet SUMMARY layer (a 3-level popcount hierarchy, fan-out 32).** Each
   summary bit records whether the word BELOW it is non-empty. firstSet/nextSet descend
   L3 -> L2 -> L1 -> data via Math.clz32/ctz32 -- a FIXED <= 32-word top scan + a 3-hop descent,
   worst-case O(1), no n-loop, no allocation. Without the summary, firstSet is an O(words) scan and
   the member is just a thin wrapper over a raw Uint32Array. The summary is kept coherent after
   every set/unset/toggle (a word transitioning empty<->non-empty propagates up ONLY while the
   level below flips 0<->non-0) AND rebuilt (`_rebuildSummary`, O(words)) after every bulk op (a
   stale summary after a bulk write is a silent firstSet corruption). Summary overhead ~ n/1024
   words. This is the differentiator over a raw Uint32Array + lite-fastbit32.

3. **BITSET_MAX_BITS = 2^25 (33,554,432 bits; 4 MiB data).** Derivation: with the fan-out-32
   summary, the data words W = MAX_BITS/32 = 2^20; level-1 = W/32 = 2^15 words; level-2 = 2^10
   words; level-3 (the top) = 2^5 = 32 words -- a FIXED 32-word top scan. 2^25 is the largest
   ceiling that keeps the top a fixed 32-word scan; every index (bit 2^25-1, data word 2^20, L1
   index 2^15) stays under 2^31, so `i >>> 5`, `1 << (i & 31)`, and clz32/ctz32 stay SMI-safe with
   no boxing on the hot path (the SPARSETABLE_MAX_LEN = 2^26 precedent). A TYPE bound (a
   fail-closed guard thrown BEFORE any store is allocated), not a size any host must materialize.

4. **Bad-index policy (the family value contract).** QUERIES never throw: `test` returns false and
   `firstSet` / `nextSet` return -1 on a bad / absent index (null is not zero: `(i >>> 0) !== i`
   rejects a negative / fractional / non-uint32 index; the typeof guard runs FIRST so a Symbol /
   BigInt never reaches the coercing `>>>`). MUTATORS fail closed: `set` / `unset` / `toggle` throw
   `[lite-o1]` on an out-of-range index. Bulk ops throw `[lite-o1]` on a capacity mismatch (or a
   non-BitSet operand). The constructor throws `[lite-o1]` on a non-integer / < 1 / > 2^25 / NaN
   nbits, before allocating any store.

## The clear()/unset(i) reconciliation (a recorded correction)

The planner's settled surface listed BOTH `clear(i)` (per-bit clear, out-of-range -> throw) AND
`clear()` (whole-set reset) -- a name collision. The coder's first pass resolved it by
arity-overloading a single `clear([i])`: `clear()` resets the whole set, `clear(i)` clears a bit.
This was REJECTED in review as a FAIL-OPEN violation of the "fail closed; null is not zero" law: a
stray `clear(undefined)` (a mis-passed variable, a lost argument) would SILENTLY wipe the entire
set instead of failing closed, and inspecting `arguments` to disambiguate is exactly the kind of
implicit contract the suite forbids.

**Resolution (accepted):** the per-bit clear is named **`unset(i)`** -- it pairs with `set(i)`,
takes a REQUIRED index, and throws `[lite-o1]` on a bad index like every other mutator (no
undefined special-case, no argument inspection). **`clear()`** is the NO-ARG whole-set reset only,
matching SparseSet / RingDeque / every cohort member's `clear()` (O(words), 0 B/op, no
reallocation). This keeps every mutator fail-closed and removes the fail-open wipe. The rename was
applied across O1.js, O1.d.ts, llms.txt, README.md, GUIDE.md, the tests, and the benchmark.
ROADMAP.md section 5 (the planner text, originally `clear(i)`) and ADR 0024 were aligned on 2026-12-08.

## NON-OVERLAP (the load-bearing boundary, settled by the 2026-09-22 audit)

BitSet is the MULTI-WORD, arbitrary-N structure. `@zakkster/lite-fastbit32` stays the SINGLE
32-flag word (a raw engine primitive that trusts the caller); `@zakkster/lite-scheduler`'s
`FastBitScheduler` stays the bit-bucket SCHEDULER (a 32-tier priority queue over handles); lite-o1's
own BucketQueue stays the priority queue. BitSet reuses fastbit32's branchless word-op idiom by
DESIGN-PARITY ONLY -- never a runtime dependency (the zero-deps law; the SlotPool / NodePool
borrow-without-depend precedent). BitSet is membership / flags only and must never drift into
scheduling. lite-fastbit32's own llms.txt names the boundary from its side ("You need more than 32
flags -> use a multi-word bitset"); BitSet is that multi-word sibling.

## Internal layout (flat SoA, pointer-free)

- `_w`  : `Uint32Array(ceil(nbits/32))` -- data words; bit i at `_w[i >>> 5]`, mask `1 << (i & 31)`.
- `_s1` : `Uint32Array(ceil(W/32))`  -- `_s1` bit j set iff `_w[j] != 0`.
- `_s2` : `Uint32Array(ceil(L1/32))` -- `_s2` bit j set iff `_s1[j] != 0`.
- `_s3` : `Uint32Array(ceil(L2/32))` -- `_s3` bit j set iff `_s2[j] != 0` (the top, <= 32 words).

Trailing-zero count is `31 - Math.clz32(x & -x)` (isolate the lowest set bit, then clz32); popcount
is the standard SWAR `_bitsetPopcount32`. Both are module-level helpers (the `_roundPow2` house
style), off the class so they stay monomorphic.

## Cohort classification

BitSet is in the **worst-case cohort** (SparseSet / RandomSet / RingLog / SparseTable): every
per-bit op is worst-case O(1), and firstSet/nextSet are worst-case O(1) via the summary -- so it
wears NO max-single-op line. The O(words) bulk ops + popcount / setAll / clear() are the disclosed
co-headline (the honest analogue of SparseTable's build), STILL 0 B/op (they write into the
existing words), proven by the torture gate SEPARATELY from the O(words) time claim.

## The witness-foil judgment + measured numbers

The foil is a native `Set<number>` holding the SAME even-bit members, probed with the IDENTICAL
walking key -- the fair, familiar sparse-membership default a working programmer reaches for.
`Set.has` is O(1) amortized, so unlike the O(n) foils (native Set-as-list, Array.shift, the naive
scans) it does NOT collapse to the <= 0.55 bar; it DEGRADES GENTLY on cache + boxing pressure as
the working set outgrows the caches (the BucketQueue O(log n)-heap treatment, ADR 0013). So the
gate is BitSet's OWN flatness (>= 0.70) plus a sustained BitSet/Set throughput ratio (>= 1.5x);
the Set foil's flatness is REPORTED and asserted merely to be LESS flat than BitSet. A SECOND gate
is the firstSet O(1) CONTROL: a bitset with a SINGLE bit set at the TOP of an n-bit capacity,
timing firstSet() -- worst-case O(1) via the summary, so its flatness holds; a scanning firstSet
would be O(words) and MISS the 0.70 floor (the ROADMAP section 3.5 fail-path). The gate window is
the DRAM-resident steady band size >= 1e5 (n=1e4 fits L1/L2 and turbo-spikes as the flatness
denominator, the ADR-0004 effect -- shown, tagged, not gated).

Gated: BitSet flatness >= 0.70, min BitSet/Set ratio >= 1.5x, firstSet control flatness >= 0.70,
Set foil flatness < BitSet flatness. MEASURED (node test/witness.mjs, sizes 1e4/1e5/1e6, batch
5e5, median of 9):

| size | BitSet ops/ms | Set ops/ms | ratio |
| --- | --- | --- | --- |
| 1e4 (L1/L2 micro, not gated) | ~238417 | ~77251 | ~3.09x |
| 1e5 | ~197391 | ~50249 | ~3.93x |
| 1e6 | ~201715 | ~38944 | ~5.18x |

- BitSet `test` flatness (bits >= 1e5): **~1.02** (gate >= 0.70).
- Set foil flatness: **~0.78** (reported; < BitSet's, degrades on cache + boxing, not big-O).
- min BitSet/Set ratio (bits >= 1e5): **~3.93x** (gate >= 1.5x).
- firstSet O(1) control flatness (single high bit, bits >= 1e5): **~0.99** (gate >= 0.70).

(ops/ms are host-dependent; the gate is the flatness + ratio, not the absolute numbers.)

## Consequences

- The suite gains its canonical dense-membership / flag structure and the first member with an
  explicit multi-level popcount summary as its O(1) find-first mechanism.
- `O1.js` grows by exactly the appended `BitSet` class (+ its `BITSET_MAX_BITS` const + the two
  module-level `_bitsetCtz32` / `_bitsetPopcount32` helpers) plus the header member-count word and
  the `VERSION` bump; the prior thirteen members stay BYTE-IDENTICAL (a pure-append diff).
- Remaining post-1.0 work: AliasTable (Vose weighted sampling, member #15, v1.5.0) rides the
  SparseTable static-member precedent (ADR 0018); SlotPool remains queued.

## Addendum 2026-12-07 -- relations, counts and the reverse cursor (B6a)

Nine methods join `BitSet` (the roster stays at twenty-one; B6a is MINOR, additive; released 1.13.0, 2026-12-07):
`intersects` / `isSubsetOf` / `equals`, `intersectionSize` / `unionSize` / `differenceSize` /
`symmetricDifferenceSize`, and `lastSet` / `prevSet`. Rulings (maintainer, 2026-12-06 unless dated; verbatim in
`.handoff/archive/1.13.0/PROPOSAL-bitset.md` section 7):

- Q-REL: relations are `intersects` / `isSubsetOf` / `equals`, early exit, summary-guided. Rejected: FastBit1024's
  `hasAny` / `hasAll` names; none for now.
- Q-CNT: all four counts, read-only, one pass, 0 B/op. Rejected: only two; none.
- Q-XSZ (2026-11-22): the XOR count is `symmetricDifferenceSize` (the Hamming distance).
- Q-CAP: a non-BitSet or a capacity mismatch throws RangeError `[lite-o1]` through `_matchOrThrow`, the check
  `and` / `or` / `xor` / `andNot` use. Rejected: FastBit1024's rule (capacities may differ); relations returning
  false on a mismatch.
- Q-REV: `lastSet()` / `prevSet(from)`, `from` inclusive; a bad `from` (including `from >= capacity`) returns -1
  and never throws (the `nextSet` contract). Rejected: clamping to `lastSet()`; hold for a consumer.
- Q-L1: keep today's `forEach`. A word-local loop changes callback-mutation visibility (bits {1, 5, 9}: unset 5
  at i = 1 visits [1, 9] today, [1, 5, 9] word-local), so adopting it needs its own ruling. Rejected: adopt now;
  drop the lead.
- Q-CLEAR: `firstClear` / `nextClear` stay held. Rejected: an opt-in "not full" summary flag.
- Q-ORDER / Q-RELMAP: B6a now (MINOR 1.13.0, released 2026-12-07), then B5 (a patch), then B6b (a later MINOR). Rejected: B5 first;
  all of B6 now; hold B6a until B6b.

### Summary-guided relations, flat counts

The relations descend `_s3` -> `_s2` -> `_s1` -> data only where the summaries allow and stop at the first
deciding word; the counts are one flat pass like `popcount()`. Element reads per call, flat / summary-guided,
n = 2^20 + 1 (W = 32,769 words; PROPOSAL section 4 R1.1, DETERMINISTIC counts, one run, node v26.8.2): `intersects`
sparse-sparse 65,538 / 56, full-sparse 1,038 / 8; `isSubsetOf` sparse-full 65,538 / 308; `equals` sparse-sparse
1,038 / 2. SG loses where the flat loop exits at word 0: `intersects` dense-dense reads 2 flat vs 8 SG, a fixed
+6 (one pair per summary level) that does not grow with n. The worst cases (disjoint dense / equal sets) cost
+3.2% reads (n = 2^25 disjoint: 2,097,152 -> 2,164,800). Why SG anyway: the early-exit cases are orders of
magnitude cheaper and the loss is a constant. `equals` trusts summary coherence (a class invariant, gated by the
BitSetCidf lane); no `this === other` shortcut exists, so self-aliasing runs the normal path (it only reads).
All seven are O(words) worst case, the disclosed co-headline, outside the per-bit O(1) claim.

### Reverse-cursor read bounds (DETERMINISTIC, `test/BitSetB6a.test.js`)

Counting Proxies over adversarial (single-bit position x `from`) grids: `prevSet` reads <= 3 / 5 / 7 / 38 and
`lastSet` <= 4 / 5 / 5 / 37 elements at n = 1025 / 32769 / 2^20+1 / 2^25 (`nextSet`, counted the same way in
the B4 research burst, read 5 / 7 / 8 / 38: PROPOSAL section 4 R1.2, one run, not gated by this test). The
2^25 figure is the <= 31-word top scan. At 2^20+1 (`_s3` has 2 words) a `prevSet` cannot reach the top loop
(its scan starts at word (from >>> 5) - 1 <= 32767, inside `_s3` word 0; `lastSet()` does reach it there); the
2^21 torture lane and qa's 2^25 structured sets do. A qa set caught an ascending `_lastWordTo` top scan that
passed the 30 H1 tests, the torture lanes and the d8 window.

### The `| 0` rule (SPEC-B6a addendum A1; REPORTED, B1 review)

In new code every word argument reaching `_bitsetCtz32` / `_bitsetMsb32` / `_bitsetPopcount32` is int32 (`| 0`
on raw `Uint32Array` reads); a word >= 2^31 passed raw to a helper V8 does not inline boxes a HeapNumber per
call. Measured without it (node v26.8.2): the reverse path boxed (`prevSet` on {31} 16 B/op; raw words at every
level 64 / 80 B/op) while the forward mirror read 0.01-0.06 B/op. Existing bodies (`firstSet`, `nextSet`,
`_firstWordFrom`) stay byte-identical. A review mutant dropping the six SUMMARY-level `| 0` survives Node's
default-flag torture child BY DESIGN (the helpers inline there) and shows only in a scav child run with inlining
off (REPORTED review probe: 14-15 and 91-92 scavenges vs 0 pristine); that probe is not a committed gate.

Amendment 2026-12-27 (MAGLEV): `firstSet`, `nextSet` and `_firstWordFrom` are no longer byte-identical. A new helper,
`_bitsetCtzAt(w, j)`, loads the word inside as int32, so no data word crosses that call; `popcount` and the remaining
raw load in `_firstWordFrom` take the word `| 0`. Why: in Maglev code a raw uint32 word of 2^31 or more passed to a
helper is a heap number (`LEDGER.md` B4). Bytecode: `firstSet` 53 -> 48, `nextSet` 148 -> 143, `popcount` 53 -> 56,
`_firstWordFrom` 427 -> 400, `_bitsetCtzAt` 38. The `| 0` rule now holds for every site.

### The d8 decision (A3 "Extend now", 2026-12-06)

`npm run torture:d8` gains a 'bitset' window that gives band-valued (>= 2^30) helper arguments at every summary
level. Inlined: 0 scavenges per 1e6 ops (gate <= 2). `--no-turbo-inlining`: 2561 (the blindness floor >= 2: the
window must be able to see a box). Review mutants read 66, 137 and 354 and each fails the gate (mutA marks
`_bitsetMsb32` never-optimized; mutB routes `unionSize`'s word through an array slot). DETERMINISTIC.

### The phase-2b torture window (2026-12-07 "Harness-only"; D-RES "Accept as reported")

A flake (about 1 run in 30, `gc major=1`, also on the 1.12.2 files) was the harness's own closure accumulator
leaving int32. The fix touches `test/torture.mjs` only (int32 `SINK`, `Math.imul` temporaries, `gc()` + settle
before `start()`); 60 of 60 traced runs then show 0 scavenges in the window (REPORTED, shared host, load1
1.40-5.12). maxMajor 0 stays the gate; the in-window minor count stays REPORTED. Declined: a "minor 0" gate and a
smaller window. A one-time first-call garbage residue (0.46-0.65 MB in each of three blocks) stays, REPORTED, its
mechanism INFERRED (NIL-sentinel loads boxing below the optimizing tiers); accepted as reported, with no
pre-window warm-up. `minor > 0` on the GATE line is the harness-regression signal.

### The mismatch-message exception (D-MIS, ruled 2026-12-07 "Document and ship")

Maintainer ruling, 2026-12-07 (D-MIS): "Document and ship". It shipped in 1.13.0 as documentation only (README,
llms.txt, CHANGELOG [1.13.0]); `O1.js` did not change for it. The documented behaviour, as the CHANGELOG states it: when
`other` is not a BitSet, the error message is built with `String(other)`; if that conversion itself throws
(`Object.create(null)` gives a TypeError, an object whose `toString` throws gives the caller's own error), that
error is thrown instead of RangeError `[lite-o1]`. It is pre-existing and covers the seven two-set methods and the
four bulk ops (`and` / `or` / `xor` / `andNot`). A Proxy that throws during the check (a throwing trap, or a
revoked Proxy) propagates its error the same way. Still fail closed: no answer is returned and nothing is written.
This narrows the Q-CAP line above, and decision 4's "Bulk ops throw `[lite-o1]` on a capacity mismatch (or a
non-BitSet operand)", for those arguments only. A code change in `O1.js` that describes `other` without
`String(other)` would be a later PATCH, started only on the maintainer's word; it is not part of 1.13.0.

### Out of scope here

`copy` / `clone`, `addRange` / `removeRange`, the image (`saveInto` / `loadFrom` / `serialize` / `deserialize`)
and `imageLength` are B6b, a later MINOR after B5. `firstClear` / `nextClear` stay held (Q-CLEAR).
