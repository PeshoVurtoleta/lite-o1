# 0020 -- AliasTable: a static build-once Vose weighted sampler with an O(1) sample

Status: accepted (v1.5.0)

## Context

lite-o1's post-1.0 roster (RESEARCH.md 2026-09-22 audit, ROADMAP.md section 5) queued AliasTable
as member #15. The suite draws UNIFORMLY at random in O(1) (RandomSet's `sample` / `removeRandom`)
but nothing draws by WEIGHT. Vose's alias method is the canonical answer: an O(n) build produces
two flat typed arrays (`_prob` Float64, `_alias` Uint32), after which each draw is one column pick
+ one compare + one read -- worst-case O(1), independent of n and of the weight distribution. Loot
tables, weighted load-balancing, weighted Monte-Carlo, and procedural generation all reach for
this and otherwise hand-roll an O(n) cumulative scan per draw.

AliasTable is the suite's SECOND static build-once / immutable member. It raises no NEW charter
question: the static-member boundary was settled YES at the SparseTable session (ADR 0018) -- a
static, immutable member is admitted PROVIDED its query is a genuine O(1) family op and its build +
space are DISCLOSED co-headlines measured outside the per-op claim. AliasTable cites that precedent
rather than re-arguing it; `sample()` is the genuine worst-case-O(1) family op, and the O(n) build +
2n typed-array space are the disclosed co-headline.

## The settled calls

1. **IMMUTABLE, build-once (NO reweight path in 1.5.0).** A reweight is an O(n) rebuild; shipping a
   mutable `updateWeight` would either amortize an O(n) cost onto a "per-op" surface (breaking the
   worst-case-O(1) claim) or mislead. It is disclosed as future work; to change the weights, build a
   new table. This rides the SparseTable static-member precedent (ADR 0018): the O(n) Vose build +
   the 2n `Float64`/`Uint32` space are the disclosed co-headline, paid once and excluded from the
   per-op claim, so -- like SparseTable / BitSet -- AliasTable prints NO max-single-op line.

2. **`sample()` returns an integer outcome index in `[0, n)`.** The caller maps index -> payload.
   This keeps the member numeric-only and zero-GC: no stored object references, no GC roots, and the
   return value folds into a Uint32-domain integer with no boxing on the hot path.

3. **PRNG: a per-instance Numerical-Recipes LCG, DUPLICATED inline (RandomSet's idiom).** The LCG is
   `s = (s * 1664525 + 1013904223) >>> 0`, advanced twice per `sample()`: the FIRST word's HIGH bits
   pick a column (`floor(s / 2^32 * n)`, NOT `s % n` -- the NR LCG's low bits are weak), the SECOND
   word's high bits give a uniform in `[0, 1)` compared against `_prob[col]`. It is duplicated inline
   (~a handful of lines) rather than shared through a module-level helper so there is NO shared
   mutable module state and tree-shaking stays intact -- the SlotPool / NodePool "borrow the idiom,
   never depend" precedent, and the user's explicit call. The `seed` is a second constructor arg with
   a fixed default (`0x9e3779b1`), per-instance; `clear()` resets the generator to the seed, so two
   same-seed tables draw the identical sequence (reproducibility) and a cleared table restarts its
   stream exactly. The residual multiply-bias is `<= n / 2^32` (disclosed, statistical -- not
   cryptographic; pass distinct seeds to decorrelate, draw from crypto for adversarial use).

4. **Guards, typeof FIRST.** Every weight must be `typeof 'number'` AND finite AND `>= 0`, with at
   least one strictly `> 0`. A non-array / empty / bad-length weights, a NaN / `+/-Infinity` /
   negative / non-numeric element, or an all-zero vector throws `[lite-o1]` -- the typeof guard runs
   FIRST so a Symbol / BigInt never reaches coercion, messages via `String(x)`. The throw precedes
   any table allocation (`_prob` / `_alias` are allocated only after validation), so nothing
   half-built escapes. Queries never throw: `sample()` returns only an index in `[0, n)` for any PRNG
   state; `weightOf(i)` returns the original weight, or 0 for a bad / out-of-range index (a
   zero-weight outcome is never sampled anyway) -- the family "queries never throw" law.

5. **Read surface: `weightOf(i)` + `forEach` + `size` / `seed`; NO `at()` alias, NO iterator.**
   `weightOf(i)` reads the ORIGINAL input weight from the owned `_w` copy (O(1), never throws) -- the
   one inspection read worth shipping. `forEach(weight, index, table)` is the alloc-free O(n) scan
   (the documented scan exception). There is deliberately NO `[Symbol.iterator]` (a weighted sampler
   is sampled, not iterated element-by-element as a collection), so AliasTable has no per-protocol
   iterator allocator at all -- the only allocator is the constructor.

## Layout

Flat SoA, pointer-free: `_prob` (`Float64Array(n)`) per-column accept probability in `[0, 1]`;
`_alias` (`Uint32Array(n)`) per-column fallback outcome; `_w` (`Float64Array(n)`) an OWNED copy of
the caller's input weights (so a later mutation of the caller's array can never invalidate an
already-built table -- the SparseTable copy-not-reference discipline, and the store `weightOf`
reads). The Vose build scales weights to `n * p_i`, partitions into small (`< 1`) / large (`>= 1`)
worklists over ONE pre-allocated `Int32Array` scratch (a small stack from the front, a large stack
from the back -- they only ever shrink, so they never overlap; no per-step allocation), pairs a
small column with a large donor until one stack empties, and finalizes any float residue as a full
column (`_prob = 1`). The scratch + the scaled-weight temporary are discarded build locals, never
instance fields. `ALIASTABLE_MAX_N = 2^26` bounds n so every index stays SMI-safe (< 2^31), the
SparseTable `*_MAX_*` precedent.

## Consequences

- AliasTable is the WEIGHTED complement to RandomSet's uniform draw, and the second static
  build-once member after SparseTable -- the static/immutable sub-family the SparseTable session
  opened now has two members.
- `sample()` is worst-case O(1), 0 B/op; the witness shows a flat `sample` line while a naive O(n)
  cumulative-scan foil collapses (flatness `<= 0.55`, ratio `>= 1.5x`), the build measured outside
  the timed op. The torture + perf gates prove `sample()` at 0 B/op; the ADR 0018 honesty contract
  holds (the O(n) build + 2n space are the disclosed co-headline, not a hidden amortized cost).
- No new runtime dependency and no shared module state: the LCG lives inline, so a bundler importing
  only AliasTable still drops every other member.

## Rejected alternatives

- **A mutable reweight / `updateWeight` path** -- an O(n) rebuild masquerading as a per-op mutator;
  deferred as disclosed future work (build a new table to change weights).
- **`s % n` for the column pick** -- the NR LCG's low bits are weak; the high-bits map
  `floor(s / 2^32 * n)` is the RandomSet precedent.
- **A shared module-level LCG helper** -- would introduce shared mutable module state and defeat
  tree-shaking; the inline duplication is deliberate (the SlotPool / NodePool borrow-not-depend
  precedent).
- **Returning the payload instead of an index** -- would force stored object references / GC roots;
  `sample()` returns an index and the caller owns the mapping (zero-GC).

## Amendment 2026-12-25, for 1.14.0: one advance per sample, mixed seeds, accept error stated

The text above stays as history. This amendment replaces decision 3 and what is said about the generator and seeds.

**What was wrong.** `sample()` advanced `s = (s * 1664525 + 1013904223) >>> 0` (the Numerical Recipes pair) twice: one
word picked the column, the next one accepted. The second word depends strongly on the first, so in large tables a
column's accept share was far from its probability. The defect was that correlation, not the interval map. Neighbouring
seeds also gave nearly the same first draw, and the period was 2^31.

**What is used now.** One advance, `s = (Math.imul(s, 1812433253) + 1013904223) | 0`, a 32-bit LCG (period 2^32), int32
state. The column is `floor((s >>> 0) / 2^32 * n)` (the code truncates with `>>> 0`). The accept word is the same word
times 0x9E3779B1, `Math.imul(s, 0x9E3779B1) >>> 0`, read as a fraction of 2^32 and compared with `_prob[col]`. So one
`sample` is one LCG advance, one multiply, one Float64 compare and one Uint32 read. The constructor mixes the seed once
(fmix32, the MurmurHash3 finalizer by Austin Appleby, of the seed XOR a constant of this class). So a counter is a fine
seed source: seeds q and q + 1 give unrelated streams, and the same seed in another class gives an unrelated stream.
Two tables with the same seed still give identical sequences. `Date.now()` alone repeats within one millisecond. Use
`crypto.getRandomValues` for a seed nobody can guess; the generator stays statistical, not cryptographic. `seed`
returns the caller's seed as uint32, and `clear()` replays the stream. Seeded sequences differ from 1.13.x; pin `~1.13`
to keep the old ones.

**Known limits.** The accept word depends on the column word, so a column's accept share is a little off. "Worst error"
below is the largest gap, over any column and any threshold, between the share of draws that column really accepts and
its table probability (an absolute gap, in percentage points of that column). The relative figure is for a column whose
accept probability is 0.01.

| outcomes n | worst error | worst relative error at accept probability 0.01 | columns that never accept there |
|---|---|---|---|
| 2^16 | about 0.0075% | not stated | not stated |
| 2^20 | about 0.090% | about 5.0% | 0% |
| 2^22 | about 0.32% | about 12% | 0% |
| 2^26, the cap (computed, not gated) | about 4.2% | about 210% | about 38% |

- For tables of many millions of outcomes, know these figures. The 2^26 row comes from the model of the generator; no
  table of that size was driven.
- With n = 2^b equal weights, the lowest bit of the returned index repeats every 2^(33 - b) draws: 8192 at 2^20, 128 at
  the cap.
- Column bias, between two columns: the relative bias is at most 1 / floor(2^32 / n). It is about 0.023% at 1e6
  outcomes, about 1.6% just under 2^26, and 0 when n divides 2^32.

**Credits.** Walker's alias method with Vose's O(n) build. A. J. Walker, "An Efficient Method for Generating Discrete
Random Variables with General Distributions", ACM TOMS 3(3), 1977, 253-256 (first note 1974). M. D. Vose, "A Linear
Algorithm for Generating Random Numbers with a Given Distribution", IEEE TSE 17(9), 1991, 972-975,
doi 10.1109/32.92917. See also Knuth, Vol. 2, 3.4.1. Gate for the figures: `test/SamplerDocNumbers.test.js`.
