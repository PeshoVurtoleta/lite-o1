# lite-o1 -- which structure to pick (GUIDE)

A repo-only decision guide for the O(1) family: which member, reach-for / avoid,
and how to measure the constant yourself. At v1.14.1 the family is STABLE at twenty-one
members. The flowchart, the picker table and the per-member reach-for / avoid sections
cover all twenty-one, SparseSet v0.1.0 through WindowFoldUint32 v1.11.0.
It is NOT an API encyclopedia (that is the README + `O1.d.ts`); it answers "which
member, and is my constant real?"

Scope discipline (mirrors lite-lru's GUIDE): a decision flowchart + a picker table
up top, then reach-for / avoid + measure-it per member. No re-documenting signatures.

---

## The one question every member answers

> Is the headline op O(1) on a REAL engine, or only on paper?

lite-o1's answer is the O(1) Witness: ops/ms that stays flat as `n` grows is the
empirical witness of O(1). Every "reach for it" below is conditional on the witness staying above its
flatness floor for YOUR workload -- run `npm run witness` and read the shape.

Flat here means constant in OPERATION COUNT. The witness walks keys in order, so it does not
show memory tiers: with keys in no particular order the time per op is expected to step up when the
working set outgrows a cache level. `npm run bench:tiers` measures that curve on your host (README,
"What the witness does not show: memory tiers", which also prints one measured table from a named host).

---

## Which member? (decision flowchart)

ASCII, routes on the discriminating questions. Every leaf is one of the twenty-one
members; `(wc)` = worst-case O(1), `(am)` = amortized O(1), and EliasFano is the one
DATA-DEPENDENT member (O(1)-typical / O(log n)-worst access and nextGEQ).

```
START -- what is the SHAPE of your workload?
|
+-- Membership of INTEGER keys in a bounded [0, universe)?
|     |
|     +-- also need a UNIFORM-RANDOM live member (sample / removeRandom)? -> RandomSet (wc)
|     +-- also need the LEAST-FREQUENTLY-USED key (access counts, LFU victim)? -> FreqO1 (wc)
|     +-- a DENSE flag/dirty/visited mask over MANY bits, want O(1) firstSet
|     |   / nextSet + bulk and/or/xor/andNot? -> BitSet (wc)
|     +-- just add / has / delete / O(1) clear / dense iterate? -> SparseSet (wc)
|
+-- An exact key -> NUMBER map over SPARSE / large INTEGER keys (|k| <= 2^53),
|   not a dense [0, universe)? -> CuckooMap (am set / wc lookup)
|
+-- A LINEAR sequence of NUMBERS you push/pop (stack or queue)?
|     |
|     +-- need the running MIN or MAX of the WHOLE live stack? -> MinStack (wc)
|     +-- "keep the last N": never block, OVERWRITE the oldest on full,
|     |   a rolling window you READ (not a queue you drain)? -> RingLog (wc)
|     +-- FIFO / LIFO push+pop at either end, no extreme query? -> RingDeque (wc)
|
+-- The MIN or MAX of a SLIDING WINDOW over a numeric stream? -> MonoDeque (am)
|
+-- The SUM / MIN / MAX / PRODUCT AGGREGATE of a SLIDING WINDOW over a numeric
|   stream (ANY associative operator / monoid, not just min/max), with a HARD
|   per-op budget (no flip spike)? -> WindowFold (wc)
|
+-- The bitwise OR / AND / XOR of a SLIDING WINDOW of 32-bit MASKS (component
|   masks, state flags, permission sets -- union / intersection / parity)? -> WindowFoldUint32 (wc)
|
+-- The MIN or MAX over an ARBITRARY range [l, r] of a FIXED numeric array you
|   build ONCE and never mutate (static range-min/max query)? -> SparseTable (wc query)
|
+-- rank1(i) (how many set bits BEFORE i) / select1(k) (position of the k-th set
|   bit) over a FIXED bitvector you build ONCE (succinct positional index)? -> RankSelect (wc rank/access; bounded O(log n) select)
|
+-- The i-th value, or the successor (smallest value >= x), of a SORTED integer
|   sequence you build ONCE, in near-optimal (succinct) space? -> EliasFano (O(1) typical / O(log n) worst access and nextGEQ)
|
+-- Draw a random outcome by WEIGHT (a discrete distribution: loot table,
|   weighted load-balance), built ONCE from fixed weights? -> AliasTable (wc sample)
|
+-- Keep a UNIFORM random sample of k items from a STREAM of unknown / unbounded
|   length, in FIXED memory (you cannot store the whole stream)? -> Reservoir (wc add)
|
+-- "Are these two in the SAME GROUP?" over a fixed integer set,
|   merging groups incrementally (no un-merge)? -> UnionFind (am)
|
+-- Consume by an INTEGER PRIORITY, MONOTONICALLY (never below the frontier),
|   priorities small + bounded [0, ceiling]? -> BucketQueue (am)
|
+-- Fire events at a future TICK over a BOUNDED delay horizon?
      |
      +-- horizon fits ONE rotation (delay <= slots-1), want a hard
      |   per-tick budget (no spike)? -> TimerWheel (wc)
      +-- horizon WIDE but bounded (delay < 2^26), can tolerate a
      |   periodic cascade spike? -> HierarchicalTimerWheel (am)
      +-- horizon NEAR-UNBOUNDED (delay < 62*2^24), want a hard per-tick
          budget AND can tolerate an APPROXIMATE (bounded-late) fire time? -> CoarseTimerWheel (wc)
```

Budget rule of thumb: if you cannot tolerate ANY per-op spike (hard-real-time on
the WORST single op), stay on the fifteen `(wc)` members. The five `(am)` members
(UnionFind, MonoDeque, BucketQueue, HierarchicalTimerWheel, CuckooMap) buy their constant
with an amortized average and wear an honest worst-single-op tail -- read the MAX-single-op
line the witness prints, and the per-member "avoid it when" notes below. (CuckooMap's
lookup -- get / has / delete -- is worst-case O(1), a hard <= 8-slot probe; only its `set`
is amortized, wearing the in-place re-seed spike. SparseTable's QUERY is worst-case O(1); its
one-time O(n log n) BUILD is a disclosed co-headline paid at construction, not a per-op spike.)
EliasFano is the one DATA-DEPENDENT member: its `access` is O(1) typical but worst-case O(log n)
(it rides RankSelect's bounded `select1`), and `nextGEQ` is O(1) typical / O(log n) worst-case (two bounded
`select0` seeks + an in-bucket binary search that only bites on clustered keys) -- keep it off a strict
worst-case-O(1) path on adversarial data; `access` is no longer "always O(1)".

## Which member? (picker table)

One row per member; pick by the left column, confirm with the discriminator.

| If you need                                                  | Reach for              | Budget      | Discriminator (what sets it apart)                          |
|--------------------------------------------------------------|------------------------|-------------|------------------------------------------------------------|
| an integer set: add / has / delete / O(1) clear / iterate    | SparseSet              | worst-case  | membership only, bounded integer keys, clear() zeroes nothing |
| a FIFO/LIFO of numbers, O(1) push/pop at both ends           | RingDeque              | worst-case  | numeric deque over one ring; kills the `shift` O(n) trap     |
| "same component?" + incremental merges over a fixed set      | UnionFind              | amortized   | merge-only disjoint-set; near-O(1) alpha(n), no un-merge     |
| the MIN or MAX of a SLIDING WINDOW over a numeric stream     | MonoDeque              | amortized   | one extreme (kind frozen); kills the O(W)-rescan trap        |
| a numeric STACK plus its running MIN or MAX, hard budget     | MinStack              | worst-case  | extreme of the WHOLE live stack; no amortized pop-storm      |
| a UNIFORM-RANDOM live member of an integer set               | RandomSet              | worst-case  | SparseSet superset; O(1) sample/removeRandom, seeded         |
| the LEAST-FREQUENTLY-USED integer key (LFU victim)           | FreqO1                 | worst-case  | counts + O(1) peekMin/popMin; the LFU primitive, not a cache |
| a priority queue over SMALL BOUNDED INTEGER priorities       | BucketQueue            | amortized   | monotone Dial; O(1) decreaseKey; below-cursor insert throws  |
| timers over a delay horizon that fits ONE rotation           | TimerWheel             | worst-case  | simple Varghese-Lauck wheel; drain-before-advance, no spike  |
| timers over a WIDE but bounded delay horizon (< 2^26)        | HierarchicalTimerWheel | amortized   | cascading tvec wheel; O(1) amortized, periodic cascade spike |
| "keep the last N" numbers, never block, overwrite the oldest  | RingLog                | worst-case  | lossy overwrite-oldest ring; push returns the evicted; read-only, no drain |
| an exact key -> number MAP over sparse / large INTEGER keys   | CuckooMap              | amortized*  | bucketized cuckoo, <= 8-slot probe; *lookup wc, set amortized (re-seed spike) |
| the MIN or MAX over an ARBITRARY range of a FIXED numeric array | SparseTable            | worst-case  | STATIC build-once immutable range-min/max; O(1) query, O(n log n) build co-headline |
| a DENSE bit/flag/dirty mask over MANY bits (N >> 32)         | BitSet                 | worst-case  | fixed multi-word bitset; O(1) test/set/unset/toggle + O(1) firstSet/nextSet via a popcount summary; O(words) bulk set-algebra |
| a random outcome drawn by WEIGHT from a FIXED distribution   | AliasTable             | worst-case  | STATIC build-once alias method (Walker, Vose's O(n) build); O(1) weighted sample() after an O(n) build co-headline; the weighted complement to RandomSet |
| timers over a NEAR-UNBOUNDED horizon, hard per-tick budget, approximate fire OK | CoarseTimerWheel  | worst-case  | Linux-4.8 NON-cascading coarse-bucket wheel; O(1) schedule/cancel/advance/drainDue, NO spike; APPROXIMATE bounded-late fire (< 8/62 ~= 12.9%, L0 exact) is the co-headline |
| the SUM/MIN/MAX/PRODUCT aggregate of a SLIDING WINDOW, hard per-op budget | WindowFold             | worst-case  | GENERAL FIFO monoid aggregator (DABA-Lite); O(1) push/evict/query (<= 2 combines), NO flip spike; the general complement to MonoDeque's amortized min/max |
| the bitwise OR/AND/XOR of a SLIDING WINDOW of 32-bit MASKS (flags/permissions) | WindowFoldUint32       | worst-case  | the BITWISE/MASKING window engine; DABA-Lite over TWO Uint32 lanes, O(1) push/evict/query (single ALU \|/&/^), NO flip spike; a Float64 lane can't honestly carry 32-bit ops so it is a separate typed member; strict uint32 (fail closed, never coerced) |
| rank1(i) / select1(k) over a FIXED bitvector (succinct positional index)     | RankSelect             | wc rank/access, bounded select | STATIC build-once cs-poppy directory; O(1) rank/access, bounded O(log(nbits/2048)) select (hybrid linear/binary L1 search, <= 14 binary iterations at 2^25) over a frozen bitvector, ~3-6% index co-headline; the positional index BitSet stops short of |
| the i-th value / successor of a SORTED integer set in near-optimal space     | EliasFano              | data-dep access / nextGEQ | STATIC build-once succinct codec (~2+log2(U/n) bits/elem) on a composed RankSelect; access and nextGEQ O(1) typical / O(log n) worst; the compressed-monotone-sequence primitive |
| a UNIFORM sample of k items from an UNBOUNDED stream, in FIXED memory        | Reservoir              | worst-case  | Algorithm R; O(1)/item add keeps a uniform k-sample without storing the stream; the streaming complement to RandomSet (materialized) and AliasTable (weighted) |

---

## Members

### SparseSet (v0.1.0)

Integer set over a known, bounded `[0, universe)`. Dense + sparse array pair.

**Reach for it when:**

- Keys are integers in a fixed, bounded range (entity ids, node indices, small
  key spaces).
- You clear-and-refill often (per-frame scratch sets, visited masks) -- `clear()`
  is O(1) and zeroes nothing.
- You iterate the live set frequently -- iteration is a dense, cache-friendly
  linear scan in insertion order.
- You need worst-case O(1) membership with zero per-op allocation.

**Avoid it when:**

- Keys are strings, objects, or sparse integers over a huge / unbounded domain --
  the `sparse` array is universe-sized (4 bytes per possible key); use a native
  `Set` / `Map`.
- You need the set to grow past a capacity you cannot bound up front (it fails
  closed rather than resize).
- You need to store values, not just membership (pair it with a parallel SoA
  column or `@zakkster/lite-arena`).

**Measure it:** `npm run witness` -- SparseSet flatness `>= 0.70` over the steady
cache-resident window `[1e4..1e6]` (the sweep is displayed through `1e7` to show
the memory wall, and `1e3` as an L1 micro-case; both are excluded from the gate),
and it beats a native `Set` by `>= 1.5x` at every size on the sweep. If your
universe is much larger than your live set, watch the memory axis, not just ops/ms.

---

### RingDeque (v0.2.0)

Fixed-capacity double-ended queue of NUMBERS over one circular `Float64Array`
(head + count, power-of-two capacity, `& MASK` wrap).

**Reach for it when:**

- You need a FIFO queue, a LIFO stack, or a sliding window with O(1) push/pop at
  either or both ends -- and you were about to reach for `Array.prototype.shift` /
  `unshift` (which are O(n): every element re-indexes).
- The values are numbers (or integer handles / indices into a parallel store).
- You know a capacity bound up front (ring buffers, bounded work queues,
  fixed-length rolling windows over a numeric signal).
- You need zero per-op allocation on a per-frame / per-tick hot path. (Reading back a number that is not a small whole number can allocate: see
  [the README](./README.md#reading-a-number-back-can-allocate).)

**Avoid it when:**

- You need to queue objects, strings, or mixed values -- RingDeque stores numbers
  only. Queue their handles and keep the payloads in a SoA column or
  `@zakkster/lite-arena`.
- You cannot bound the capacity and need it to grow -- RingDeque fails closed on a
  full push (it does not resize). If you genuinely want "keep the last N, drop the
  oldest", use RingLog (v1.1.0): it overwrites the oldest entry on a full push
  instead of failing.
- You want NaN to be a storable value -- it is rejected (a NaN reaching the queue
  is treated as a bug); `+/-Infinity` are accepted.

**Measure it:** `npm run witness` -- RingDeque FIFO flatness `>= 0.70` across
`[1e3..1e5]` while the `Array.prototype.shift` foil collapses (`<= 0.55`), with a
`>= 1.5x` ratio at every size. Watch the ratio explode as `n` grows: shift is
O(n), the ring is O(1).

---

### UnionFind (v0.3.0)

Disjoint-set forest over a fixed `[0, n)` (two `Uint32Array` columns: parent +
subtree size). Path halving + union by size => near-O(1) AMORTIZED `find` /
`union` / `connected` / `componentSize`. The amortized-honesty member.

**Reach for it when:**

- You track "which things are in the same group" over a fixed integer element set
  and merge groups incrementally (connected components, Kruskal MST, percolation,
  cycle detection in a union-of-edges, equivalence classes).
- You need `find` / `union` / `connected` at near-constant amortized cost with
  zero per-op allocation.
- The live component count matters -- `count` is maintained in O(1) (never a scan).

**Avoid it when:**

- You need to SPLIT / un-merge components -- union-find is merge-only; `reset()`
  re-singletons everything (O(n)) but there is no per-element undo.
- Your elements are not integers in a fixed, bounded `[0, n)` -- it eagerly
  allocates two `n`-sized `Uint32Array` columns at construction (watch the memory
  axis for very large `n`).
- You are on a strict per-op WORST-CASE budget: a single `find` is worst-case
  O(log n), at most 31 links (amortized alpha(n), not worst-case O(1)). Read the
  amortized bar, and note that `reset()` and `forEachRoots()` / `roots()` are O(n)
  full-scan primitives, not per-op hot paths.

**Measure it:** `npm run witness` -- UnionFind amortized-find flatness `>= 0.70`
across `[1e3..1e5]` while a naive disjoint-set foil (no path compression, no
union-by-size -> a degenerate chain) collapses (`<= 0.55`), ratio `>= 1.5x`. The
foil is the honest "what you get without the two tricks" baseline.

---

### MonoDeque (v0.4.0)

Monotonic deque for O(1)-AMORTIZED sliding-window minimum / maximum, over two
parallel `Float64Array` columns (value + monotonic seq) in a power-of-two ring.
`kind` ('min' | 'max') is frozen at construction. The second amortized-honesty
member. The window is caller-driven: `push(v)` appends (and returns a seq),
`evictOlderThan(seq)` drops what you have slid past.

**Reach for it when:**

- You need the MIN or MAX of a sliding window over a numeric stream at O(1)
  amortized -- and you were about to rescan the window each step (O(W)/element:
  the exact trap this kills). Rolling extrema, envelope / peak detection,
  "largest rectangle"-style scans, stock-span, bounded-window statistics.
- The window rule is yours to drive: count-based (`evictOlderThan(seq - W)`),
  time-based (evict by a timestamp seq), or event-based -- one MonoDeque serves
  any of them.
- The values are numbers (or integer handles into a parallel store), and you know
  a capacity bound (the max simultaneously-live entries) up front.
- You need zero per-op allocation on a per-frame / per-tick hot path. (Reading back a number that is not a small whole number can allocate: see
  [the README](./README.md#reading-a-number-back-can-allocate).)

**Avoid it when:**

- You need BOTH the min AND the max of the same window -- run TWO MonoDeques (one
  'min', one 'max'); `kind` is frozen per instance on purpose (one monotone
  invariant, no per-op mode branch).
- You need arbitrary order statistics (median, k-th) or the window's SUM -- a
  monotonic deque only answers the extreme; reach for a different structure.
- You are on a strict per-op WORST-CASE budget: a single `push` is O(k) worst case
  (it can pop a whole dominated run), amortized O(1) -- read the amortized bar AND
  the MAX single-op line the witness prints.
- You cannot bound the capacity, need to queue non-numbers (queue handles instead),
  or would exceed the 2^53 seq ceiling without ever calling `clear()`.

**Measure it:** `npm run witness` -- MonoDeque amortized-push flatness `>= 0.70`
across the window sweep `[1e3..1e5]` while a naive O(W)-window-rescan foil
collapses (`<= 0.55`), ratio `>= 1.5x`. Read the MAX-single-op line beside the
flat amortized curve: a tall bar there is the honest worst-case pop-storm, not an
O(1) violation.

---

### MinStack (v0.5.0)

Fixed-capacity numeric stack that also reports the current MIN or MAX of every
live element in WORST-CASE O(1), over two parallel `Float64Array` columns (value +
a running-extreme prefix). `kind` ('min' | 'max') is frozen at construction.
Capacity is EXACT (a stack has a linear top pointer -- no wrap, no rounding).

**Reach for it when:**

- You push/pop a numeric stack (LIFO) and need the running MIN or MAX of the live
  elements at each step, at strict WORST-CASE O(1) -- expression evaluators, span
  problems, backtracking with a rolling bound, undo stacks with a live extreme.
- You want a HARD per-op budget (no amortized spike): unlike MonoDeque, MinStack
  never pops a run, so both `push` and `extreme()` are worst-case O(1), not merely
  amortized.
- The values are numbers (or integer handles into a parallel store), and you know
  a capacity bound up front.
- You need zero per-op allocation on a per-frame / per-tick hot path. (Reading back a number that is not a small whole number can allocate: see
  [the README](./README.md#reading-a-number-back-can-allocate).)

**Avoid it when:**

- Your access pattern is a QUEUE or a sliding WINDOW, not a stack -- reach for
  MonoDeque (window min/max) or RingDeque (FIFO/LIFO of numbers) instead. MinStack
  answers the extreme of the WHOLE live stack, not a moving window.
- You need BOTH the min AND the max of the same stack -- run TWO MinStacks (`kind`
  is frozen per instance).
- You need arbitrary order statistics (median, k-th) or the stack's SUM -- MinStack
  only answers the extreme.
- You cannot bound the capacity, or would need to queue non-numbers (queue handles
  instead). Note the honest memory cost: the running-extreme column DOUBLES the
  backing memory, so the 2^31 ceiling is a TYPE bound, not a practical size.

**Measure it:** `npm run witness` -- MinStack `extreme()` flatness `>= 0.70` across
the depth sweep `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case, shown but not
gated) while a naive plain-array rescan foil collapses (`<= 0.55`), ratio `>= 1.5x`.
The feed is strictly decreasing (every push rewrites the extreme -- MinStack's own
worst case) and the line still stays flat. There is deliberately NO MAX-single-op
line: push is worst-case O(1), so there is no amortized pop-storm to expose.

---

### RandomSet (v0.6.0)

Integer set over a known, bounded `[0, universe)` -- SparseSet's exact dense +
sparse substrate -- that ALSO samples a uniform-random live member in WORST-CASE
O(1). `sample()` peeks one, `removeRandom()` removes one. A per-instance seeded
32-bit LCG (period 2^32) drives the pick (positional 3rd ctor arg).

**Reach for it when:**

- You need a uniform-random element of a live integer set on a hot path -- random
  eviction, reservoir-style sampling, randomized load-balancing, particle / agent
  pools, fuzz-input selection -- and you were about to do `Array.from(set)[k]`
  (O(n) walk PLUS a per-pick allocation) or iterate a `Set` to the k-th element.
- You also need the full SparseSet contract (O(1) add / has / delete / clear /
  dense iteration) on the SAME structure -- RandomSet is a strict superset.
- You need REPRODUCIBLE randomness: a per-instance seed makes the sequence a pure
  function of (seed, op order), so a failing run replays.
- You need zero per-op allocation (in optimised (TurboFan) code; with more than 2^31 members
  `sample()` can allocate, as in 1.13.3) and a HARD per-op budget (sample / removeRandom
  are worst-case O(1) -- no rejection loop, no run).

**Avoid it when:**

- You need cryptographic uniformity: the pick uses the LCG's HIGH bits (not
  `s % n`) with NO rejection sampling, so the relative bias between two members is up to
  `1 / floor(2^32 / n)` (about 0.023% at 1e6 members, about 1.6% just under 2^26; disclosed).
  Draw from `crypto` and index the dense array directly for adversarial use.
- Keys are strings, objects, or sparse integers over a huge / unbounded domain --
  the `sparse` array is universe-sized; the same SparseSet caveat applies.
- You want two independent instances to differ by default -- two DEFAULT-seeded
  RandomSets produce IDENTICAL sequences; give each its own seed (a counter is fine, every
  seed is mixed once; `Date.now()` alone repeats within one millisecond).
- You need weighted (non-uniform) sampling -- RandomSet is uniform-only.

**Measure it:** `npm run witness` -- RandomSet `sample()` flatness `>= 0.70` across
the size sweep `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case, shown but not
gated) while a native `Set` that iterates-to-the-k-th collapses (`<= 0.55`), ratio
`>= 1.5x`. The foil is walked alloc-free with `Set.forEach`, so the gap is a pure
SPEED comparison. For uniformity itself, `npm test` runs the chi-square gate (100
members x 1e6 draws, deterministic).

---

### FreqO1 (v0.7.0)

Frequency structure over a known, bounded `[0, universe)` -- the standalone
WORST-CASE O(1) primitive behind O(1) LFU eviction. `add` / `increment` track an
access COUNT per key; `peekMin` / `popMin` read / remove the least-frequently-used
key (lowest count, FIFO tie-break) with NO scan, over a private bucket forest
(dense/sparse keys + a bump + free-stack bucket pool).

**Reach for it when:**

- You are building an LFU (least-frequently-used) eviction policy and need the
  victim -- the lowest-frequency key, oldest-first on ties -- in strict WORST-CASE
  O(1), and you were about to scan all keys for the minimum count (O(n)/eviction).
- You need to count accesses to integer keys in a fixed, bounded range and always
  know the current minimum (hot/cold classification, rate-limited admission, a
  frequency sketch over entity ids / handles).
- You need zero per-op allocation and a HARD per-op budget (add / increment /
  peekMin / popMin are worst-case O(1) -- no run, no amortized spike).

**Avoid it when:**

- You need a full LFU CACHE (key -> value with capacity eviction) -- FreqO1 is the
  frequency PRIMITIVE, not the cache: it holds counts, not payloads. Keep the values
  in a parallel SoA column or `@zakkster/lite-arena` and let FreqO1 pick the victim.
- You need to DECREMENT a count, read the MOST-frequently-used key (`peekMax`), or
  `delete(k)` a specific key -- the surface is deliberately lean (none of those
  ship). Aging is a caller concern (rebuild, or clear + refill).
- Keys are strings, objects, or sparse integers over a huge / unbounded domain --
  the `sparse` array is universe-sized; the same SparseSet caveat applies.
- You cannot bound the number of live keys up front (it fails closed past capacity),
  or a single key's access count could exceed `maxFrequency` (an increment past it
  throws rather than wrap -- pick a `maxFreq` your workload stays under).

**Measure it:** `npm run witness` -- FreqO1 `increment` + `peekMin` flatness
`>= 0.70` across the size sweep `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case,
shown but not gated) while a naive frequency-table min-scan foil collapses
(`<= 0.55`), ratio `>= 1.5x`. There is deliberately NO MAX-single-op line: every hot
op is worst-case O(1) (a fixed number of pointer writes on the bucket forest), so
there is no amortized spike to expose -- the flat line IS the worst-case claim.

---

### BucketQueue (v0.8.0)

Monotone integer priority queue ("Dial" / bucket queue) over private `Uint32Array`
key columns + a STATIC per-priority bucket array. `insert(k, p)` adds a key at an
integer priority, `decreaseKey(k, p)` lowers it, `extractMin` drains keys in
NON-DECREASING priority order (FIFO tie-break) -- all AMORTIZED O(1). The
amortized-honesty member for priority queues; the standalone primitive behind Dial's
algorithm.

**Reach for it when:**

- You need a priority queue whose priorities are SMALL BOUNDED INTEGERS (edge weights,
  distances, discrete levels) and you process them MONOTONICALLY -- Dijkstra / Dial's
  algorithm over integer weights, event simulation with integer timestamps, bucket /
  radix scheduling, level-by-level BFS with weights. Where a binary heap is O(log n) per
  op, a bucket queue is O(1) amortized.
- You need `decreaseKey` at O(1) (the relaxation step in Dijkstra) with zero per-op
  allocation -- a binary heap's decreaseKey needs a position map and a sift.
- The extract order is naturally non-decreasing (you never need to pull a priority below
  one you have already extracted) -- that monotone discipline is what buys the constant.

**Avoid it when:**

- Your priorities are LARGE or UNBOUNDED, floats, or sparse over a huge range -- the
  bucket array is `ceiling + 1` slots (space O(ceiling)); use a binary heap (O(log n) but
  O(1) space per element) for a wide/continuous priority domain.
- Your access pattern is NOT monotone -- you need to insert a priority BELOW the current
  frontier (the cursor), or re-lower a key past it. BucketQueue fails closed (throws) on
  a below-cursor insert / decreaseKey; a general (non-monotone) priority queue wants a
  heap.
- You are on a strict per-op WORST-CASE budget: a single `extractMin` is O(gap) worst
  case when the cursor must jump across a long run of empty buckets (amortized O(1)) --
  read the MAX-single-op line the witness prints, not just the flat amortized curve.
  If every insert is within k of the cursor (Dial with edge weights in [0, k]), the gap
  is bounded: a single `extractMin` scans at most k + 1 buckets.
- Keys are strings, objects, or sparse integers over a huge / unbounded domain -- the
  `sparse` array is universe-sized; the same SparseSet caveat applies.

**Measure it:** `npm run witness` -- BucketQueue `extractMin` flatness `>= 0.70` across
the size sweep `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case, shown but not gated)
while an alloc-free binary MIN-HEAP on the same monotone trace runs `>= 1.5x` slower per
op. The heap foil is O(log n), so it decays only GENTLY (unlike the O(n) foils that
collapse to `<= 0.55`) -- the evidence is BucketQueue's flat line plus its sustained
throughput lead, not a foil collapse. Read the MAX-single-op line beside the flat
amortized curve: a tall bar there is the honest O(gap) cursor-jump worst case, not an
O(1) violation.

---

### TimerWheel (v0.9.0)

Bounded "simple" timing wheel (Varghese-Lauck's single-wheel variant, NOT the hashed /
hierarchical one) over private `Uint32Array` id columns + a STATIC per-slot FIFO ring.
`schedule(id, delay)` files a timer into `slot[(now + delay) & MASK]`, `cancel(id)`
removes it, `drainDue(fn)` fires the slot due now, `advance(ticks)` steps the monotone
clock -- schedule / cancel / advance(1) all WORST-CASE O(1), drainDue O(due). The
standalone primitive behind O(1) timer scheduling; the drain-before-advance contract is
what removes the amortized asterisk (no cursor, no O(gap) worst case). If a `drainDue`
callback throws, the error propagates unchanged and the not-yet-reached due timers are
restored, so the next `drainDue` fires them (`advance` refuses until then). A stack
overflow inside a drain is different: the wheel stops, and `drainDue` and `advance` throw until
`clear()`. This holds for all three timing wheels; see "A stack overflow stops the wheel" under
TimerWheel in `README.md`.

**Reach for it when:**

- You schedule many timers against a TICK clock over a BOUNDED delay horizon -- discrete-
  event simulation, connection-timeout sweeps, rate limiters, retry backoff, game-loop
  cooldowns. Where a binary-heap timer queue is O(log n) per op and a linear scan is O(n)
  per tick, a timing wheel is O(1).
- You need `schedule` AND `cancel` at WORST-CASE O(1) (not amortized) with zero per-op
  allocation -- a heap's cancel needs a position map and a sift; the wheel unlinks in O(1).
- You fire timers by advancing a clock tick-by-tick and draining the due slot -- the
  natural discrete-event loop. The delay range fits `slots` (rounded up to a power of two).

**Avoid it when:**

- Your delays are UNBOUNDED, far in the future, or of unknown horizon -- the ring is
  `slots` slots (space O(slots)); a delay `>= slots` throws. Reach for
  HierarchicalTimerWheel (exact, delay < 2^26, amortized cascade spike), CoarseTimerWheel
  (near-unbounded, worst-case O(1), fires late by < 8/62 ~= 12.9%), or a binary-heap timer
  queue for a wide horizon.
- You need SUB-TICK or floating-point deadlines -- a wheel is integer-tick; quantize to a
  tick, or use a heap keyed by a float deadline.
- You cannot follow the drain-before-advance discipline (drain the due slot before you
  advance past it) -- `advance` fails closed (throws) on an undrained slot, by design, to
  prevent a silent misfire when the clock laps the wheel.
- Ids are strings, objects, or sparse integers over a huge / unbounded domain -- the
  `sparse` array is universe-sized; the same SparseSet caveat applies.

**Measure it:** `npm run witness` -- TimerWheel single-tick (`drainDue` + `advance`)
flatness `>= 0.70` across the size sweep `[1e4..1e5]` (the 1e3 point is a pure-L1
micro-case, shown but not gated) while a NAIVE-SCAN scheduler that scans all `n` pending
timers each tick collapses to `<= 0.55` and runs `>= 1.5x` (in practice hundreds of times)
slower per tick. Unlike BucketQueue's O(log n) heap, this is a TRUE O(n) foil, so it hits
the standard 0.55 collapse. NO MAX-single-op line: every hot op is worst-case O(1), so the
flat line is the whole claim.

---

### HierarchicalTimerWheel (v0.10.0)

Bounded CASCADING multi-level timing wheel (the Linux `tvec` shape: 1x256 + 3x64, delay
range 2^26) over the SAME substrate as TimerWheel plus a Float64 `expiry` column. Four
nested coarse-to-fine rings; as the clock advances, coarse timers CASCADE down to finer
rings BY INDEX (zero allocation). `schedule` / `cancel` / `advance(1)` / `has` are
amortized O(1); `drainDue` is O(due); a level-wrap tick runs the O(bucket) cascade -- the
teaching max-single-op spike. TimerWheel's cascading sibling: pick it when the delay
horizon outruns a single rotation but is still bounded.

**Reach for it when:**

- You schedule timers over a WIDE but BOUNDED horizon (up to 2^26 ticks) -- too far for a
  simple TimerWheel (whose flat ring you would have to size to the whole horizon), but you
  do NOT want a binary-heap timer queue's O(log n) per op. The hierarchy gives O(1)
  amortized firing at O(capacity + 449) space regardless of horizon width.
- You can tolerate a periodic per-tick SPIKE (a level-wrap cascade re-files a coarse bucket
  down, ~1 tick in 256) in exchange for an amortized-O(1) average -- the teaching feature,
  gated visible in the witness at `>= 8x` the typical tick.
- You need `schedule` AND `cancel` at amortized O(1) with zero per-op allocation, including
  on cascade ticks, and you follow the drain-before-cascade discipline (drain the due slot
  before advancing past it).

**Avoid it when:**

- Your horizon fits ONE rotation of a simple wheel -- reach for TimerWheel, which is
  WORST-CASE O(1) with NO cascade spike and a smaller 16 B/live footprint (vs 24 B/live
  here -- the Float64 `expiry` is the price of cascading).
- Your delays are UNBOUNDED / of unknown horizon -- a delay `>= 2^26` throws; reach for
  CoarseTimerWheel (delay < 62 x 2^24, APPROXIMATE fire, late by < 8/62 ~= 12.9%) or,
  for exact deadlines past that, a heap.
- You cannot tolerate ANY per-op spike (a hard-real-time deadline on the WORST single tick)
  -- the cascade tick is O(bucket); use TimerWheel (worst-case O(1)) if the horizon fits.
- You need sub-tick / float deadlines, or ids are strings / objects / sparse over a huge
  domain -- the same integer-tick + universe-sized-`sparse` caveats as TimerWheel apply.

**Measure it:** `npm run witness` -- HierarchicalTimerWheel single-tick (`drainDue` +
`advance`) flatness `>= 0.70` across `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case,
shown but not gated) while a FAIR alloc-free 4-ary min-heap foil (O(log n) per fired timer)
runs `>= 1.5x` slower and is measurably LESS flat -- like BucketQueue's heap, an O(log n)
foil decays gently rather than collapsing to 0.55, so the evidence is the sustained
throughput lead, not a foil collapse. UNLIKE TimerWheel, it WEARS a MAX-single-op line: the
witness gates the cascade spike at `>= 8x` the typical tick (the amortized-honesty bar).

---

### RingLog (v1.1.0)

Fixed-capacity LOSSY overwrite-oldest ring log of NUMBERS over one circular
`Float64Array` (head + count, power-of-two capacity, `& MASK` wrap -- RingDeque's
exact substrate). "Keep the last N": `push(v)` never blocks and never throws on full
-- a full push OVERWRITES the oldest entry and RETURNS it (`undefined` until the log
first fills). A READ-ONLY snapshot surface (`get` / `oldest` / `newest` / `forEach` /
iterate); no drain. WORST-CASE O(1) push (a single read + overwrite + head advance,
never a run), so it wears NO max-single-op line.

**Reach for it when:**

- You want to keep only the LAST N numbers of a stream and never block -- rolling
  telemetry / metrics windows, a recent-events / audit ring, the last N samples of a
  signal, a crash-dump breadcrumb log -- and dropping the oldest on overflow is the
  DESIRED behavior, not a bug.
- You want the eviction for free: `push` RETURNS the evicted oldest value, so a
  rolling aggregate is subtract-evicted + add-new with no rescan (the signature trick).
- You need a HARD per-op budget with zero per-op allocation: push is worst-case O(1),
  never an amortized spike. (Reading back a number that is not a small whole number can allocate: see
  [the README](./README.md#reading-a-number-back-can-allocate).)
- The values are numbers (or integer handles into a parallel store).

**Avoid it when:**

- You need to CONSUME entries (drain / pop the oldest) or must NOT lose data on
  overflow -- reach for RingDeque, which is a real queue and fails closed (throws) on
  a full push instead of overwriting. RingLog is a window you READ, not a queue you
  drain.
- You need the running MIN / MAX of the window (reach for MonoDeque) or of a stack
  (MinStack) -- RingLog answers only "the last N entries", not any aggregate but the
  ones you compute yourself via `forEach` / the push-return hook.
- You need to queue non-numbers (queue their integer handles instead) or want NaN to
  be storable (it is rejected; `+/-Infinity` are accepted).

**RingDeque vs RingLog** (the teaching pair): both are one-`Float64Array` power-of-two
rings with the identical numeric value contract. They differ ONLY in the full-push
policy -- RingDeque FAILS CLOSED (a full push throws, no data lost, you drain with
`popFront` / `popBack`), RingLog is LOSSY (a full push overwrites the oldest and
returns it, you never drain). Pick RingDeque when every entry matters and you consume
them; pick RingLog when only the last N matter and you never want to block.

**Measure it:** `npm run witness` -- RingLog overwrite-push flatness `>= 0.70` across
the size sweep `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case, shown but not
gated) while a naive Array bounded-log foil (`push` then `shift()` when over capacity,
O(n) per op) collapses (`<= 0.55`), ratio `>= 1.5x`. There is deliberately NO
MAX-single-op line: push is worst-case O(1) (a single overwrite, never a run), so
there is no amortized spike to expose -- the flat line IS the worst-case claim.

---

### CuckooMap (v1.2.0)

An exact key -> number MAP over GENERAL INTEGER keys (`|k| <= 2^53`,
`Number.isSafeInteger`), via bucketized cuckoo hashing (2 tables x 4 slots). `get` / `has`
/ `delete` probe AT MOST 8 slots -> a HARD bounded-probe WORST-CASE O(1) lookup; `set` is
AMORTIZED O(1) (an eviction chain bounded by `MaxLoop = 8*log2(cap)`, then ONE in-place
O(capacity) re-seed on a dead end -- the max-single-op spike). Fixed capacity, fail closed
under a 0.90 load ceiling. Values are numbers (any finite number + `+/-Infinity`); `0` is a
legal key (a per-slot stamp compared with the live epoch is the only emptiness signal). Space is O(capacity) over a
sparse / large integer key domain.

**Reach for it when:**

- You need an EXACT key -> value map (not membership, not approximate) and the keys are
  integers that are SPARSE or over a LARGE domain -- entity / handle ids, hashes truncated
  to 53 bits, sparse node ids -- so a dense SparseSet-style `[0, universe)` array would waste
  O(universe) memory.
- You need a HARD per-LOOKUP budget: `get` / `has` / `delete` are worst-case O(1) (at most
  8 slot reads), never an amortized probe chain -- the guarantee a general hash map's average
  case cannot make.
- You want zero per-op allocation and zero GC on the lookup path (the values live in a
  `Float64` column; no boxed keys, no per-op objects). (Reading back a number that is not a small whole number can allocate: see
  [the README](./README.md#reading-a-number-back-can-allocate).)
- The values are numbers (or integer handles into a parallel payload store).

**Avoid it when:**

- Keys are DENSE and bounded `[0, universe)` -- reach for **SparseSet** (an O(universe) dense
  integer SET with an O(1) clear) or **RandomSet** / **FreqO1** for the same domain with
  sampling / LFU. CuckooMap trades that O(universe) dense array for O(capacity) over a sparse
  domain; do not pay the cuckoo hashing for keys a dense array already serves for free.
- Keys are STRINGS or OBJECTS -- CuckooMap is integer-keyed (the zero-GC law forbids
  reference storage). Map them to integer handles first, or use a native `Map`.
- You can tolerate FALSE POSITIVES for a big memory win (approximate membership, not exact
  lookup) -- reach for `@zakkster/lite-filter` (Bloom / cuckoo / binary-fuse filters).
- You cannot bound capacity up front, or you cannot tolerate the occasional re-seed spike on
  `set` in a hard-real-time WRITE path (the lookup path has no spike; only `set` does).

**SparseSet vs CuckooMap** (the space contrast): both key on integers, but SparseSet is an
O(universe)-space DENSE integer SET (membership only, `[0, universe)`), while CuckooMap is an
O(capacity)-space exact MAP (key -> number) over SPARSE / large integer keys (`|k| <= 2^53`).
Pick SparseSet when the key range is dense + bounded and you need only membership; pick CuckooMap when the keys are sparse / large and you need to store a value per key.
For APPROXIMATE membership (false positives OK, no values), neither fits -- reach for
`@zakkster/lite-filter`.

**Measure it:** `npm run witness` -- CuckooMap lookup flatness `>= 0.70` across the
DRAM-resident sweep `[1e5..1e6]` (the 1e4 point is an L2 turbo micro-case, shown but not
gated) while a naive O(n) linear-scan map foil collapses (`<= 0.55`), ratio `>= 1.5x`. It
WEARS a MAX-single-op line: the witness prints the in-place O(capacity) re-seed spike (9
fully-colliding keys trip `MaxLoop`) beside a typical O(1) `set`, gated `>= 2x` -- the
amortized-honesty bar for `set`, the thematic sibling of HierarchicalTimerWheel's cascade.

---

### SparseTable (v1.3.0)

Static range-minimum / range-maximum table (the idempotent-operation "sparse table" /
StaticRMQ) over two immutable `Float64Array` columns (a source copy + a flat `n*(K+1)`
table, `K = floor(log2 n)`). Build it ONCE from a numeric array; then `query(l, r)` returns
the min OR max (the frozen `kind`) over any inclusive range in WORST-CASE O(1) -- a
floor-log2 (via `clz32`) + two table reads + one compare, independent of the range width.
The suite's FIRST static build-once / immutable member.

**Reach for it when:**

- You have a FIXED numeric array you build ONCE and then query many times for the min or
  max over arbitrary ranges `[l, r]` -- static range-min/max (RMQ) over precomputed data:
  offline analytics, a fixed heightmap / signal, a precomputed cost table, LCA-via-RMQ, or
  any "extreme of a slice" you hit far more often than you rebuild.
- You need a HARD per-QUERY budget: `query` is worst-case O(1), never an amortized probe
  or a tree descent (a segment tree is O(log n) per query).
- The data never changes after build (or changes rarely enough that a full rebuild is
  cheaper than carrying update machinery) -- SparseTable is immutable, so there is no
  per-update cost to amortize.
- You need zero per-query allocation, and you want the table self-contained: the source is
  COPIED at build, so a later mutation of your array cannot silently invalidate a query. (Reading back a number that is not a small whole number can allocate: see
  [the README](./README.md#reading-a-number-back-can-allocate).)

**Avoid it when:**

- Your data is MUTABLE (point updates between queries) -- SparseTable has no `set` / `update`
  and no `clear`; a change means rebuilding the whole table (O(n log n)). Reach for a segment
  tree / Fenwick tree (a future lite-logn member) for update + query.
- You need a NON-idempotent range aggregate -- SUM, product, count, XOR-with-updates -- the
  overlap trick only works for idempotent operations (min / max / gcd / and / or). A sum
  needs a prefix array or a Fenwick tree, not a sparse table.
- Memory is tight and `n` is large: the table is `n*(floor(log2 n)+1)` cells PLUS the `n`
  source cells (all Float64), i.e. O(n log n) space -- the disclosed co-headline. A segment
  tree is O(n) space (but O(log n) query); pick by which axis you must pay.
- Your build is itself on a hot path -- the O(n log n) build is paid up front; SparseTable
  wins only when queries dominate builds.

**Measure it:** `npm run witness` -- SparseTable range-min `query` flatness `>= 0.70` across
the length sweep `[1e4..1e5]` (the 1e3 point is a pure-L1 micro-case, shown but not gated)
while an alloc-free naive O(len) range-scan foil (recompute the extreme by scanning `[l, r]`
each query) collapses (`<= 0.55`), ratio `>= 1.5x`. The ratio is gated over WIDE ranges (width
~ len), where the O(len) foil genuinely diverges. There is deliberately NO MAX-single-op line:
the query is worst-case O(1); the one-time O(n log n) BUILD is the honest co-headline (measured
OUTSIDE the timed query, like every member's construction), not a per-op spike.

### BitSet (v1.4.0)

Fixed-capacity multi-word DENSE bitset over MANY `Uint32` words (N >> 32) plus a 3-level
popcount SUMMARY (fan-out 32). `test` / `set` / `unset` / `toggle` are worst-case O(1)
(one word load + one mask op); `firstSet` / `nextSet` are worst-case O(1) via the summary
(a fixed <= 32-word top scan + a 3-hop `clz32`/`ctz32` descent, never an O(words) scan).
Bulk `and` / `or` / `xor` / `andNot` (in place, same-capacity-or-throw) + `popcount` /
`setAll` / `clear()` / iterate are O(words) -- a disclosed co-headline, still 0 B/op. The
suite's canonical membership / flag structure for visited sets, dirty masks, replay windows,
and permission bitmaps at scale.

**Reach for it when:**

- You track a DENSE set of flags over MANY bits (an entity dirty mask, a visited set over a
  bounded id domain, a permission bitmap, a replay window) and want O(1) per-bit ops PLUS
  an O(1) `firstSet` / `nextSet` frontier -- the differentiator over a raw `Uint32Array`.
- You need in-place set-algebra (`and` / `or` / `xor` / `andNot`) between same-capacity masks
  in O(words) with zero allocation.
- You want the dense space win: one BIT per element, not one slot (SparseSet is O(universe)
  Uint32 slots; BitSet is O(nbits/8) bytes + an ~nbits/1024-word summary).

**Avoid it when:**

- Keys are SPARSE / large (map them with CuckooMap) -- a dense bitset over a huge domain
  wastes capacity you never touch.
- You need to store a VALUE per key (BitSet is membership / flags only) -- reach for
  SparseSet + a parallel column, or CuckooMap.
- You need SCHEDULING / priority semantics -- that is BucketQueue / TimerWheel /
  lite-scheduler's FastBitScheduler, NOT a membership bitset (the non-overlap boundary).
- You need <= 32 flags in a single word -- reach for `@zakkster/lite-fastbit32` (the
  single-word primitive BitSet is the multi-word sibling of, design-parity, zero-dep).

**Measure it:** `npm run witness` -- BitSet `test` flatness `>= 0.70` across the bit-capacity
sweep `[1e5..1e6]` (the 1e4 point is an L2 turbo micro-case, shown but not gated) while a
native `Set<number>` foil degrades on cache + boxing, ratio `>= 1.5x`. A SECOND gate is the
`firstSet` O(1) control (a single high bit in a large capacity, flatness `>= 0.70`) -- a
scanning `firstSet` would be O(words) and miss the floor. NO MAX-single-op line (worst-case
cohort; the O(words) bulk ops are the honest co-headline).

---

### AliasTable (v1.5.0)

Static build-once alias-method weighted sampler (Walker's alias method with Vose's
O(n) build): build a table from a fixed weight vector ONCE (an
O(n) precompute over two flat typed arrays `_prob` Float64 + `_alias` Uint32, plus an owned
`_w` weight copy), then `sample()` draws an outcome index in `[0, n)` by WEIGHT in worst-case
O(1) (one per-instance LCG advance + one multiply + one Float64 compare + one Uint32 read,
independent of n and of the weight distribution). The WEIGHTED complement to RandomSet's UNIFORM draw, and the
suite's SECOND static build-once / immutable member (after SparseTable). `weightOf(i)` reads
the original weight; `clear()` resets the seeded PRNG, replaying the stream.

**Reach for it when:**

- You draw from a fixed DISCRETE DISTRIBUTION repeatedly -- a loot / drop table, weighted
  load-balancing, weighted Monte-Carlo, procedural generation -- and want O(1) per draw
  instead of hand-rolling an O(n) cumulative scan.
- The weights are KNOWN up front and do not change between draws (build once, sample forever).
- You want a reproducible stream: a per-instance seed makes two same-seed tables draw the
  identical sequence; `clear()` restarts it.

**Avoid it when:**

- The weights CHANGE between draws -- AliasTable is immutable, and a reweight is an O(n)
  rebuild (disclosed future work); rebuild a new table, or reach for a Fenwick / segment tree
  over cumulative weights if updates dominate.
- You want UNIFORM sampling from a live membership set (add / remove members and sample) --
  that is RandomSet (`sample` / `removeRandom`), not a static weighted table.
- The table has many millions of outcomes and small accept probabilities matter -- read the
  accept-error figures in the README first.
- You need the drawn PAYLOAD, not an index -- `sample()` returns an outcome index in `[0, n)`;
  keep payloads in a parallel column keyed by the index (the zero-GC discipline).

**Measure it:** `npm run witness` -- AliasTable `sample` flatness `>= 0.70` across the n-sweep
`[1e4..1e5]` (the 1e3 point is an L1 micro-case, shown but not gated) while a naive O(n)
cumulative-scan sampler collapses (flatness `<= 0.55`), ratio `>= 1.5x`. The O(n) build is
measured OUTSIDE the timed op (the SparseTable precedent). NO MAX-single-op line (worst-case
cohort; the O(n) build + 2n typed-array space are the honest co-headline).

---

### CoarseTimerWheel (v1.6.0)

A tick-based timer wheel with a very long horizon that trades firing precision for a flat
cost: 9 levels of 64 buckets, and a timer fires from the bucket it was filed in (no
cascade). It never fires early. It is late by less than 8/62 of the delay (~12.9%), and
exact below 64 ticks. The delay must be below 62 x 2^24 ticks. `schedule` / `cancel` /
`advance` are worst-case O(1), and `drainDue` is O(due + levels). You must drain before you
advance: `advance` throws if it would skip a due bucket.

**Reach for it when:**

- You keep many timeouts with long or widely mixed delays, and a late fire within the bound
  is fine (idle timeouts, expiry sweeps, retry backoff).
- Most timers are cancelled before they fire, so precision matters less than a cheap
  `schedule` / `cancel`.
- You want a long horizon without the periodic cascade of HierarchicalTimerWheel.

**Avoid it when:**

- The fire tick must be exact and the delays are short and bounded -- TimerWheel.
- The fire tick must be exact over a longer horizon -- HierarchicalTimerWheel (delays
  below 2^26, amortized O(1)).
- It must be exact at any horizon -- a heap (`@zakkster/lite-logn`).
- You need sub-tick or floating-point deadlines: a wheel counts integer ticks.

**Measure it:** `npm run witness` -- the tick (`drainDue` + `advance`) sweeps `[1e4..1e6]`
live timers and is gated over `[1e5..1e6]` (the 1e4 point is an L2 turbo micro-case, shown
but not gated): flatness `>= 0.70` and ratio `>= 1.5x` against a 4-ary min-heap. The heap
foil must also be less flat than the wheel. NO MAX-single-op line (worst-case cohort, no
cascade).

---

### WindowFold (v1.7.0)

A FIFO sliding-window aggregate over numbers for one operator fixed at construction: SUM,
MIN, MAX or PRODUCT (DABA-Lite). You `push` the newest value, `evict` the oldest and
`query` the fold. A `push` does at most 2 combines and an `evict` at most 1, so there is no
flip spike. Capacity rounds up to a power of two. A `push` into a full ring throws, and
`query` on an empty window returns the operator's identity (0, +Infinity, -Infinity, 1).
The flip of the classic two-stacks queue is spread one step per `push` or `evict`. An
`evict` on an empty window is a no-op, and `query` never throws.

**Reach for it when:**

- You keep a rolling sum or product over a window that you slide yourself (by count, time
  or event).
- You need rolling MIN / MAX with a worst-case bound on every step, not an amortized one.
- You want one structure for any of the four operators, with no refold of the window.

**Avoid it when:**

- You only need sliding MIN / MAX and an amortized cost is fine -- MonoDeque.
- You fold 32-bit masks with OR / AND / XOR -- WindowFoldUint32.
- You query arbitrary ranges of a fixed array -- SparseTable.
- You need the extreme of a LIFO stack, not of a FIFO window -- MinStack.

**Measure it:** `npm run witness` -- a SUM push + evict + query step sweeps window widths
`[1e3..1e5]` and is gated from 1e4 up (the 1e3 point is an L1 turbo micro-case, shown but
not gated): flatness `>= 0.70`, ratio `>= 1.5x` against a foil that refolds the whole
window, and that foil must collapse (flatness `<= 0.55`). NO MAX-single-op line
(worst-case cohort). The combine bound is pinned by `test/WindowFoldCombineBound.test.js`.

---

### RankSelect (v1.8.0)

A static succinct index over a bit vector of up to 2^25 bits, built once (cs-poppy).
`rank1` and `access` are worst-case O(1). `select` (the position of the k-th set or clear
bit) is bounded at O(log(nbits/2048)); it is NOT O(1). The bits are copied at construction
and never change. The index is extra memory, about 3.2% on top of the bits, and the O(n)
build is paid once. Bits at or above the length you give are masked to zero. A bad index to
`access` reads `undefined`; it does not throw.

**Reach for it when:**

- You ask "how many set bits come before position i" many times over a fixed bit vector.
- You map between a sparse position and its dense index (rank one way, `select` back).
- You are building a succinct structure on top of a bit vector, as EliasFano does.

**Avoid it when:**

- The bits change -- BitSet (mutable, with `firstSet` / `nextSet`).
- Your hot op is `select` and you need it in O(1): it is not.
- You store a sorted list of integers and want successor queries -- EliasFano.
- You need a rank over VALUES that change -- a Fenwick tree (`@zakkster/lite-logn`).

**Measure it:** `npm run witness` -- `rank1` sweeps `[1e3..1e5]` bits and is gated from 1e4
up (the 1e3 point is an L1 micro-case, shown but not gated): flatness `>= 0.70`, ratio
`>= 1.5x` against a popcount scan, and that scan must collapse (flatness `<= 0.55`). The
O(n) build is outside the timed op, and `select` is not timed. NO MAX-single-op line.

---

### EliasFano (v1.9.0)

A static, compressed store for a sorted (non-decreasing) sequence of non-negative integers,
built once on RankSelect. `access(i)` returns the i-th value and `nextGEQ(x)` the first
value >= x. Both are O(1) typical and O(log n) in the worst case (for `nextGEQ`, on
clustered keys). The constructor throws if the input is not sorted.
The values are encoded, not referenced, so a later change to your array changes nothing.
The upper bit vector shares RankSelect's 2^25-bit ceiling and needs more than one bit per
value, so a list of fewer than 2^25 values can already be refused at construction. A value of
2^48 or more is refused too. An empty input is accepted.

**Reach for it when:**

- You hold a large, fixed, sorted id list (a posting list, an offset table) and memory
  matters.
- You need successor queries on it, to skip ahead or to intersect.
- You can pay an O(n) build once and then only read.

**Avoid it when:**

- The set changes -- this is build-once.
- You need a worst-case O(1) read -- keep the plain sorted array, which costs more memory.
- You only need membership in a dense bounded domain -- BitSet.
- You need rank / select on a raw bit vector -- RankSelect.

**Measure it:** `npm run witness` -- `nextGEQ` on UNIFORMLY spread keys sweeps
`[1e3..1e5]` and is gated from 1e4 up (the 1e3 point is an L1 micro-case, shown but not
gated): flatness `>= 0.70`, ratio `>= 1.5x` against a linear scan, and that scan must
collapse (flatness `<= 0.55`). Clustered keys are not gated, and `access` is not witnessed.
NO MAX-single-op line.

---

### Reservoir (v1.10.0)

Keeps a random sample of `k` items from a stream that is too long to store. Memory is fixed
at `k` slots, and each `add` is one bounded step (worst-case O(1)). The values are numbers.
`size` is how many slots are live and `seen` is how many items were accepted. `clear()` and
`reset()` both empty the sample and set the counters back to zero; `reset()` also restarts
the draw, so the same stream gives the same sample again. For how the draw is made, read
the Reservoir notes in the README (under "Zero-GC design notes").
A value that is not a number, or is NaN, throws. `get(i)` reads a live slot and returns
`undefined` for any other index. Slot order is not arrival order once items are replaced.

**Reach for it when:**

- You want a fixed-size sample of a stream whose length you do not know in advance.
- You sample telemetry or events for later inspection, within a fixed memory budget.
- One bounded step per item matters, with no pause to thin a growing buffer.

**Avoid it when:**

- You want the LAST `k` items, not a sample -- RingLog.
- You draw from a fixed table of weights -- AliasTable.
- You draw from a live set that you add to and remove from -- RandomSet.
- You need to keep objects: store them in your own column and sample numeric ids.

**Measure it:** `npm run witness` -- `add` sweeps `[1e3..1e5]` items already seen and is
gated from 1e4 up (the 1e3 point is an L1 micro-case, shown but not gated): flatness
`>= 0.70`, ratio `>= 1.5x` against a foil that keeps the whole stream and rescans it, and
that foil must collapse (flatness `<= 0.55`). NO MAX-single-op line.

---

### WindowFoldUint32 (v1.11.0)

The bit-mask sibling of WindowFold: a FIFO sliding window over 32-bit masks that folds OR,
AND or XOR (fixed at construction). The input is a strict uint32: a bad value throws and is
never coerced, so pass `0xFFFFFFFF`, not `-1`. A `push` does at most 2 combines, an `evict`
at most 1 and a `query` at most 2.
Capacity rounds up to a power of two, and a `push` into a full ring throws. On an empty
window `query` returns the identity: 0 for OR and XOR, `0xFFFFFFFF` for AND. An `evict` on
an empty window is a no-op.

**Reach for it when:**

- You need "which flags were set anywhere in the last W events" (OR).
- You need "which flags held for every one of the last W events" (AND).
- You need a rolling parity over the window (XOR).

**Avoid it when:**

- The values are numbers, or you want SUM / MIN / MAX / PRODUCT -- WindowFold.
- You need one mutable set of flags, not a window of masks -- BitSet, or
  `@zakkster/lite-fastbit32` for 32 flags.
- Your masks are wider than 32 bits: a wider value is refused.

**Measure it:** `npm run witness` -- an OR push + evict + query step sweeps window widths
`[1e3..1e5]` and is gated from 1e4 up (the 1e3 point is an L1 turbo micro-case, shown but
not gated): flatness `>= 0.70`, ratio `>= 1.5x` against a foil that re-ORs the whole window,
and that foil must collapse (flatness `<= 0.55`). NO MAX-single-op line (worst-case cohort).
The combine bounds are pinned by `test/WindowFoldCombineBound.test.js`.

---

## Roadmap members (not yet shipped, planned)

None. The roster is CLOSED at v1.14.1's twenty-one members. SlotPool, the last placeholder
here, is NOT a lite-o1 member: a free-list slot allocator with generational (ABA-safe)
handles is owned by `@zakkster/lite-arena` (a component-free `Arena` is exactly that pool),
see [`decisions/0021`](./decisions/0021-slotpool-rejected.md). The recipe
"A pool whose slots expire" below shows how to use it.

---

## Recipes (composing lite-o1 with sibling packages)

Recipes are code you copy into YOUR project. They are not members: lite-o1 itself stays
zero-dependency, so it never imports a sibling, and a recipe that does lives in your code.
The flag and pool recipes below were checked once, as written, against the source of lite-o1
1.11.3, lite-fastbit32 1.5.0 and lite-arena 1.10.0, including bad-input and stale-handle
cases; the reactive recipes at the end name their own versions. That check is not a gate in
this repo: re-check a recipe when a sibling it uses changes.

### First: do you need a wheel at all? (deadline on read)

A wheel earns its place when expiry must DO something at the moment it happens: return a
slot to a pool, despawn an entity, fire an event, or keep a count / flag word / BitSet exact
so a mask query stays one AND. If all you ever ask is "is it still on?", store a deadline
and compare on read. That needs no `tick()`, no drain contract, no delay ceiling, and it
works with real time (`performance.now()`) as well as ticks:

```js
export class DeadlineFlags {
    constructor(n) {
        this._until = new Float64Array(n).fill(-Infinity); // -Infinity = never set
    }

    _check(bit) {
        // A typed array silently DROPS a store to a bad index (40, -1, 1.5): fail closed instead.
        if (typeof bit !== 'number' || (bit >>> 0) !== bit || bit >= this._until.length) {
            throw new RangeError('DeadlineFlags: bad bit: ' + String(bit));
        }
    }

    /** On until `now + ttl` (exclusive). A NaN deadline reads as off, never as on. */
    set(bit, now, ttl) {
        this._check(bit);
        // typeof, not coercion: '1000' + 50 is '100050', and null + 50 is 50.
        if (typeof now !== 'number' || typeof ttl !== 'number') {
            throw new RangeError('DeadlineFlags: now and ttl must be numbers');
        }
        this._until[bit] = now + ttl;
        return this;
    }
    clear(bit) { this._check(bit); this._until[bit] = -Infinity; return this; }

    /** Bad bit or non-number now -> false (null < deadline would read as ON). */
    has(bit, now) {
        return typeof bit === 'number' && typeof now === 'number' &&
            now < (this._until[bit] ?? -Infinity);
    }
}
```

What it costs instead:

- **Nothing happens at expiry.** An expired entry stays until someone reads it; there is no
  callback and no reclaim, so it cannot drive a pool or an event.
- **Counts and masks are per-entry.** "How many are on?" or "are bits A, B and C all on?" is
  one compare per entry, O(n) or O(bits in the mask), not one popcount or one AND.
- **Pick it for**: cooldowns, buffs, invulnerability windows and rate-limit stamps that are
  only checked when they matter. Pick a wheel (below) for everything in the first sentence
  of this section.

For delays past a wheel's `slots`, use `HierarchicalTimerWheel` (exact fire, delay < 2^26,
amortized O(1) with a periodic cascade) or `CoarseTimerWheel` (approximate fire, near-unbounded
horizon). For exact fire at any horizon, key `@zakkster/lite-logn`'s indexed `BinaryHeap` by
deadline (push / pop / remove / changeKey all O(log n)); it is a heap, not a ready-made timer
queue.

### Expiring flags (TimerWheel + lite-fastbit32's FastBit32)

Up to 32 flags, each with its own time-to-live: a buff, a cooldown, an "invulnerable for
N frames" bit. The timer id IS the bit index, and a bit is set in the word if and only if
its timer is pending.

```js
import { TimerWheel } from '@zakkster/lite-o1';
import { FastBit32 } from '@zakkster/lite-fastbit32';

export class TimedFlags {
    constructor(slots = 64) {
        this._wheel = new TimerWheel(32, slots);  // timer id = bit index, so universe = 32
        this._bits = new FastBit32();             // mirror: bit set <=> wheel.has(bit)
        this._expire = (bit) => { this._bits.remove(bit); }; // made once, not per tick
    }

    /** Set `bit` until it expires `delay` ticks from now (0 = cleared by the next tick()). */
    set(bit, delay) {
        // Check delay BEFORE cancel: a throw after cancel would strand the bit in the word.
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= this._wheel.slots) {
            throw new RangeError('TimedFlags: bad delay: ' + String(delay));
        }
        this._wheel.cancel(bit);          // reschedule = cancel + schedule
        this._wheel.schedule(bit, delay); // throws on bit > 31 before the word is touched
        this._bits.add(bit);              // only reached with a validated bit
        return this;
    }

    /** Clear `bit` now. A bad or unset bit is a no-op that returns false. */
    clear(bit) {
        if (!this._wheel.cancel(bit)) return false;
        this._bits.remove(bit);
        return true;
    }

    has(bit) { return this._wheel.has(bit); }           // bad bit -> false, never aliases
    hasAll(mask) { return this._bits.hasAll(mask); }    // whole-mask queries: one AND
    hasAny(mask) { return this._bits.hasAny(mask); }
    get value() { return this._bits.value; }
    get size() { return this._wheel.size; }

    /** One tick: expire what is due, then step the clock. */
    tick() {
        this._wheel.drainDue(this._expire);
        this._wheel.advance(1);
    }

    reset() { this._wheel.clear(); this._bits.clear(); }
}
```

What makes it correct (each line is a bug an obvious version has):

- **One timer per BIT, not per owner.** Key the timers by an owner id over one shared
  word and every flag shares one timer: setting flag B reschedules flag A, and when it
  fires, one callback has to clear the whole word.
- **`schedule` before `add`.** FastBit32 does not range-check: `add(40)` computes
  `1 << 40`, which is `1 << 8`, and silently sets bit 8. The wheel's universe of 32 rejects
  bit 40 first, so the word is never touched. For the same reason `has` and `clear` go
  through the wheel (`has(40)` is `false`, `clear(40)` is a no-op), and only whole-mask
  queries read the word.
- **The expiry callback is made once**, in the constructor. `drainDue(id => ...)` inside
  `tick()` allocates a closure every tick.
- **`tick()` is drain, then `advance(1)`.** `advance(n)` throws if it would pass a slot that
  still holds a timer (drain-before-advance), so to step `n` ticks, call `tick()` `n` times.
- **Timing.** A flag set with delay `d` reads `has() === true` for the next `d` ticks and
  is cleared by the `(d + 1)`-th `tick()`. `delay` is an integer in `[0, slots - 1]`; the
  wheel rounds `slots` up to a power of two (read it back from `wheel.slots`).
- **Named flags.** Resolve a `BitMapper` name once at setup
  (`const BURNING = names.get('burning')`) and pass the number; `get` is a `Map` lookup that
  throws on an unknown name.
- **No mirror class needed.** `TimerWheel` already answers `has(id)`, `size` and
  `forEach(fn)` over the live timers.

### Expiring flags per owner (TimerWheel + a Uint32Array)

The same idea for many entities, 32 flags each: timer id `owner * 32 + bit`, one 32-bit
word per owner.

```js
import { TimerWheel } from '@zakkster/lite-o1';

function badArg(name, v) {
    throw new RangeError('TimedOwnerFlags: bad ' + name + ': ' + String(v));
}

export class TimedOwnerFlags {
    constructor(owners, slots = 64, capacity = owners * 32) {
        this._words = new Uint32Array(owners);             // one 32-flag word per owner
        this._wheel = new TimerWheel(owners * 32, slots, capacity); // id = owner * 32 + bit
        this._expire = (id) => { this._words[id >>> 5] &= ~(1 << (id & 31)); };
    }

    set(owner, bit, delay) {
        // Validate BOTH halves: owner * 32 + 40 is a valid id -- bit 8 of the NEXT owner.
        if (typeof bit !== 'number' || (bit >>> 0) !== bit || bit > 31) badArg('bit', bit);
        if (typeof owner !== 'number' || (owner >>> 0) !== owner) badArg('owner', owner);
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= this._wheel.slots) badArg('delay', delay);
        const id = owner * 32 + bit;
        this._wheel.cancel(id);
        this._wheel.schedule(id, delay);   // throws on owner >= owners or a full wheel, before the word is touched
        this._words[owner] |= 1 << bit;
        return this;
    }

    clear(owner, bit) {
        if (typeof bit !== 'number' || (bit >>> 0) !== bit || bit > 31) return false;
        if (typeof owner !== 'number' || (owner >>> 0) !== owner) return false;
        const id = owner * 32 + bit;
        if (!this._wheel.cancel(id)) return false;
        this._words[owner] &= ~(1 << bit);
        return true;
    }

    /** The owner's flag word (unsigned); 0 for an owner out of range. */
    word(owner) { return typeof owner === 'number' ? this._words[owner] ?? 0 : 0; }

    tick() {
        this._wheel.drainDue(this._expire);
        this._wheel.advance(1);
    }

    reset() { this._wheel.clear(); this._words.fill(0); }
}
```

- **Validate the bit AND the owner yourself.** Here the wheel cannot do it: `owner * 32 + 40`
  is a legal id (bit 8 of the next owner), and so is `1.5 * 32 + 0`. Only the combined id's
  upper bound is the wheel's to check.
- **Validate the delay before `cancel`** (both flag recipes). A reschedule cancels first; if
  `schedule` then threw on a bad delay, the bit would stay set with no timer to clear it.
- **Size it.** The wheel keeps one `Uint32Array` entry per possible id (`owners * 32`), plus
  four per unit of `capacity` (the most timers live at once), all allocated up front. Pass
  a smaller `capacity` when only a few flags are ever live at once.

### Expiring flags at any width (TimerWheel + BitSet, lite-o1 only)

One flag per entity, for thousands of entities: "stunned", "recently hit", "dirty". Same
idea, timer id = bit index, but both pieces are lite-o1 members, so there is no sibling
import, and BitSet range-checks every index itself.

```js
import { TimerWheel, BitSet } from '@zakkster/lite-o1';

export class TimedBitSet {
    constructor(nbits, slots = 64, capacity = nbits) {
        this._bits = new BitSet(nbits);                    // bit set <=> wheel.has(bit)
        this._wheel = new TimerWheel(nbits, slots, capacity); // same index range as the BitSet
        this._expire = (bit) => { this._bits.unset(bit); };
    }

    /** Set `bit` until it expires `delay` ticks from now (0 = cleared by the next tick()). */
    set(bit, delay) {
        // Check delay BEFORE cancel: a throw after cancel would strand the bit.
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= this._wheel.slots) {
            throw new RangeError('TimedBitSet: bad delay: ' + String(delay));
        }
        this._wheel.cancel(bit);
        this._wheel.schedule(bit, delay); // throws on bit >= nbits or a full wheel
        this._bits.set(bit);              // same range check as the wheel: cannot throw here
        return this;
    }

    /** Clear `bit` now. A bad or unset bit is a no-op that returns false. */
    clear(bit) {
        if (!this._wheel.cancel(bit)) return false;
        this._bits.unset(bit);
        return true;
    }

    has(bit) { return this._bits.test(bit); }      // bad bit -> false
    firstSet() { return this._bits.firstSet(); }   // -1 when none
    nextSet(from) { return this._bits.nextSet(from); }
    /** fn(bit) per live flag, ascending. Not BitSet.forEach: that passes the BitSet as arg 2. */
    forEach(fn) {
        const b = this._bits;
        for (let i = b.firstSet(); i !== -1; i = b.nextSet(i + 1)) fn(i);
    }
    get size() { return this._wheel.size; }        // O(1); BitSet.popcount() is O(words)

    /** out = (live flags) AND other. `out` and `other` are BitSets of the same nbits. */
    intersectInto(out, other) {
        const n = this._bits.capacity;
        // Check everything BEFORE writing `out`, so a bad call leaves it untouched.
        if (!(out instanceof BitSet) || !(other instanceof BitSet) ||
            out.capacity !== n || other.capacity !== n) {
            throw new RangeError('TimedBitSet: intersectInto needs two BitSets of capacity ' + n);
        }
        if (out === other) return out.and(this._bits); // aliased: clear() would wipe `other`
        return out.clear().or(this._bits).and(other);
    }

    tick() {
        this._wheel.drainDue(this._expire);
        this._wheel.advance(1);
    }

    reset() { this._wheel.clear(); this._bits.clear(); }
}
```

- **Never hand out the inner BitSet.** Its `and` / `or` / `clear` work in place, so a caller
  holding it could clear a bit whose timer is still pending, or set one with no timer.
  Combine through `intersectInto(out, other)` instead, into a scratch BitSet you reuse:
  `stunned.intersectInto(scratch, visible)` gives "stunned AND visible" with no allocation.
- **Cost.** Per-bit `set` / `clear` / `has` stay O(1); `tick()` is O(1) plus O(1) per bit
  expiring on it (`drainDue` is O(due)). `intersectInto` is
  O(nbits / 32) (BitSet's bulk ops scan the words); `forEach` is O(set bits).
- **Size it.** The wheel's sparse column is one `Uint32Array` entry per bit, plus four per
  unit of `capacity`; the BitSet is about one bit per bit. Lower `capacity` when only a few
  flags are live at once.

### A pool whose slots expire (TimerWheel + lite-arena's Arena)

A fixed pool of slots that return themselves after a time-to-live: projectiles, pooled
effects, leases. Do NOT build this on plain slot indexes (for example lite-fastbit32's
`FastBit1024` `acquire` / `release`): once slot 5 expires and is handed out again, a caller
still holding the old `5` releases the NEW occupant. lite-arena's handles carry a
generation, so a stale handle is refused.

```js
import { TimerWheel } from '@zakkster/lite-o1';
import { Arena } from '@zakkster/lite-arena';

export class TimedPool {
    constructor(capacity, slots = 128) {
        this._arena = new Arena(capacity);                 // generational handles
        this._wheel = new TimerWheel(capacity, slots);     // timer id = slot index
        this._handleOf = new Int32Array(capacity);         // Int32: handles can be negative
        this._mask = this._arena.indexMask;
        this._expire = (i) => { this._arena.despawn(this._handleOf[i]); };
    }

    /** A live handle that despawns itself `delay` ticks from now, or -1 when no slot is free. */
    acquire(delay) {
        // Validate BEFORE spawn so a bad delay cannot leak a live slot with no timer.
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= this._wheel.slots) {
            throw new RangeError('TimedPool: delay out of range [0, ' + (this._wheel.slots - 1) + ']: ' + String(delay));
        }
        if (this._arena.remainingCapacity() === 0) return -1;
        const h = this._arena.spawn();
        const i = h & this._mask;
        this._handleOf[i] = h;
        this._wheel.schedule(i, delay);
        return h;
    }

    /** Early release. A stale handle (already expired, slot reused) returns false and touches nothing. */
    release(h) {
        if (typeof h !== 'number' || (h | 0) !== h) return false; // no coercion to a live handle
        if (!this._arena.isAlive(h)) return false;
        this._wheel.cancel(h & this._mask);
        return this._arena.despawn(h);
    }

    isAlive(h) { return typeof h === 'number' && (h | 0) === h && this._arena.isAlive(h); }
    get size() { return this._arena.activeCount; }

    tick() {
        this._wheel.drainDue(this._expire);
        this._wheel.advance(1);
    }

    /** Empty the pool. Drop every handle you hold first: clear() re-issues old generations,
     *  so a pre-clear handle can alias a later acquire (lite-arena ADR 0004). */
    clear() { this._wheel.clear(); this._arena.clear(); }
}
```

- **The timer id is the slot index** (`handle & arena.indexMask`), and `_handleOf` maps it
  back to the live handle. It is an `Int32Array` because a handle whose generation is 2048
  or more is negative: lite-arena keeps handles signed int32 (its `spawn()` explains why
  it never returns `>>> 0` handles).
- **`release` checks `isAlive` first and cancels the timer**, so an early release can never
  be followed by a second despawn when the timer would have fired.
- **`-1` means full.** It is never a valid handle (its index part, `0xFFFFF`, is never
  issued).
- **The generation budget is finite.** Each slot has 4095 lifetimes and is then RETIRED
  for good (lite-arena's fail-closed rollover, its ADR 0001), so the pool as a whole has
  `capacity x 4095` acquires. A TTL pool churns, and lite-arena reuses the most recently
  freed slot first, so the same few slots take most of the churn: watch
  `arena.retiredCount`, and `clear()` the pool between levels or sessions (it revives every
  retired slot). Once every slot has retired, `acquire` returns `-1` even with nothing live.
  Drop every held handle at `clear()`: a handle kept across it can alias a new occupant.
- **Handles are checked as exact int32 numbers.** `isAlive` and `release` reject a string,
  a fraction or `h + 2**32` instead of letting the `&` / `>>>` in lite-arena coerce them
  into a live handle.
- **Components make expiry heavier.** If you register components on the arena, `despawn`
  (and so each expiry) is O(registered components), not O(1).

### Expiring reactive values (a timing wheel + lite-signal)

Three reactive pieces that run out: a signal that reads `EXPIRED` after its time-to-live, a
computed that is not older than its time-to-live (plus the wheel's lateness, if it has
one), and an effect or watcher that is disposed after a deadline. You pass the wheel and
you drive time: there is no `setTimeout` here, a "tick" is whatever your loop says it is (a
frame, a simulation step, 100 ms).

These need `@zakkster/lite-signal` in YOUR project and are written for its 1.6.0. They were
checked once, as written, against lite-o1 1.13.0 and the released lite-signal 1.6.0, on
`TimerWheel`, `HierarchicalTimerWheel` and `CoarseTimerWheel`. That check is not a gate in
this repo.

The shared piece comes first: one `ExpiryTimers` per wheel. It owns the id -> expiry
table and the one drain callback. It imports nothing.

```js
// expiry-timers.js
export const EXPIRED = Symbol('EXPIRED');   // unique; never undefined or null
export const isExpired = (v) => v === EXPIRED;

export class ExpiryTimers {
    /** `wheel`: anything with schedule / cancel / drainDue. Timer ids are [0, ids). */
    constructor(wheel, ids) {
        if (wheel == null || typeof wheel.schedule !== 'function' ||
            typeof wheel.cancel !== 'function' || typeof wheel.drainDue !== 'function') {
            throw new TypeError('ExpiryTimers: wheel needs schedule / cancel / drainDue');
        }
        if (typeof ids !== 'number' || (ids >>> 0) !== ids || ids < 1) {
            throw new RangeError('ExpiryTimers: ids must be an integer >= 1: ' + String(ids));
        }
        this._wheel = wheel;
        this._fire = new Array(ids).fill(undefined);   // id -> its owner's expiry function
        this._errors = null;
        this._onDue = (id) => {
            const fire = this._fire[id];
            // Keep user code out of drainDue: a throw propagates and the wheel restores the
            // remaining due timers for the next drain; here we collect and rethrow after the drain.
            try {
                if (fire === undefined) throw new Error('ExpiryTimers: unclaimed id fired: ' + id);
                fire();
            } catch (e) { (this._errors ??= []).push(e); }
        };
        /** Made ONCE. The tick loop is: wheel.advance(1); batch(timers.drain); */
        this.drain = () => {
            wheel.drainDue(this._onDue);
            const errors = this._errors;
            if (errors === null) return;
            this._errors = null;
            throw errors.length === 1 ? errors[0]
                : new AggregateError(errors, 'ExpiryTimers: expiry callbacks threw');
        };
    }

    _owns(id, fire) {
        return typeof id === 'number' && typeof fire === 'function' && this._fire[id] === fire;
    }

    /** Reserve `id`. `fire` runs inside drain when the timer is due; it is also the
     *  owner's token for arm / disarm / release. */
    claim(id, fire) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._fire.length) {
            throw new RangeError('ExpiryTimers: bad id: ' + String(id));
        }
        if (typeof fire !== 'function') throw new TypeError('ExpiryTimers: fire must be a function');
        if (this._fire[id] !== undefined) throw new RangeError('ExpiryTimers: id already claimed: ' + id);
        this._fire[id] = fire;
    }

    /** (Re)start the timer: due `ttl` ticks from now (a CoarseTimerWheel may be later). */
    arm(id, fire, ttl) {
        if (typeof ttl !== 'number' || (ttl >>> 0) !== ttl || ttl < 1) {
            throw new RangeError('ExpiryTimers: ttl must be an integer >= 1 (ticks): ' + String(ttl));
        }
        if (!this._owns(id, fire)) throw new RangeError('ExpiryTimers: not the owner of id ' + String(id));
        this._wheel.cancel(id);          // re-arm = cancel + schedule: schedule alone is a
        this._wheel.schedule(id, ttl);   // no-op on a pending id. A refused delay throws HERE.
    }

    /** Stop the timer, keep the id. False when nothing was pending or `fire` is not the owner. */
    disarm(id, fire) { return this._owns(id, fire) && this._wheel.cancel(id); }

    /** Give the id back. Cancels FIRST, so a freed id never fires for its next owner. */
    release(id, fire) {
        if (!this._owns(id, fire)) return false;
        this._wheel.cancel(id);
        this._fire[id] = undefined;
        return true;
    }
}
```

**An expiring signal.** It holds a value for `ttl` ticks, then reads `EXPIRED`.

```js
import { signal, dispose } from '@zakkster/lite-signal';
import { EXPIRED, isExpired } from './expiry-timers.js';

export class ExpiringSignal {
    /** Holds `initial` for `ttl` ticks, then reads EXPIRED. Omit `initial` to start expired. */
    constructor(timers, id, ttl, initial = EXPIRED) {
        this._timers = timers;
        this._id = id;
        this._ttl = ttl;
        this._fire = () => { this.signal.set(EXPIRED); };   // made once; runs inside drain
        timers.claim(id, this._fire);          // bad or taken id: throws, nothing made yet
        try {
            timers.arm(id, this._fire, ttl);   // bad ttl, or one the wheel refuses: throws here
            this.signal = signal(initial);     // the raw lite-signal handle (see the rules)
            if (isExpired(initial)) timers.disarm(id, this._fire);
        } catch (e) {
            timers.release(id, this._fire);
            throw e;
        }
    }

    get() { return this.signal(); }            // tracked read: the value, or EXPIRED
    peek() { return this.signal.peek(); }      // untracked read

    /** Write AND re-arm: `value` lives `ttl` ticks from now. An equal value re-arms too. */
    set(value) {
        if (isExpired(value)) { this.expire(); return; }
        try {
            this._timers.arm(this._id, this._fire, this._ttl);
        } catch (e) {
            this.signal.set(EXPIRED);          // no timer -> no live value
            throw e;
        }
        this.signal.set(value);
    }

    /** Expire now. */
    expire() {
        this._timers.disarm(this._id, this._fire);
        this.signal.set(EXPIRED);
    }

    /** Cancel the timer, free the id, dispose the signal. Safe to call twice. */
    dispose() {
        this._timers.release(this._id, this._fire);
        dispose(this.signal);
    }
}
```

**A TTL computed.** A computed over something that is NOT reactive (a clock, a sensor, an
external store) is cached forever. This one is at most `ttl` ticks old (plus a
`CoarseTimerWheel`'s lateness): the timer bumps a hidden epoch signal, so the next read
runs `fn` again.

```js
import { signal, computed, dispose } from '@zakkster/lite-signal';

export class TtlComputed {
    constructor(timers, id, ttl, fn) {
        if (typeof fn !== 'function') throw new TypeError('TtlComputed: fn must be a function');
        this._timers = timers;
        this._id = id;
        this._fire = () => { this._epoch.set((this._epoch.peek() + 1) | 0); };
        timers.claim(id, this._fire);
        try {
            timers.arm(id, this._fire, ttl);   // a refused ttl throws now, not at the first read
            this._epoch = signal(0);           // hidden: bumped by the timer, read by the computed
            this.computed = computed(() => {
                this._epoch();                 // subscribe to the timer
                timers.arm(id, this._fire, ttl); // the age counts from THIS evaluation
                return fn();
            });
        } catch (e) {
            this.dispose();
            throw e;
        }
    }

    get() { return this.computed(); }
    peek() { return this.computed.peek(); }

    dispose() {
        this._timers.release(this._id, this._fire);
        if (this.computed !== undefined) dispose(this.computed);
        if (this._epoch !== undefined) dispose(this._epoch);
    }
}
```

**An expiring effect or watcher.** Pass the dispose handle that `effect()`, `watch()` or
`subscribe()` returned; it is called when the timer fires.

```js
/** Dispose `stop` after `ttl` ticks. Returns end(): stop it early (true), or false if it
 *  already ended. */
export function expireAfter(timers, id, ttl, stop) {
    if (typeof stop !== 'function') throw new TypeError('expireAfter: stop must be a dispose function');
    let live = true;
    const end = () => {
        if (!live) return false;
        live = false;
        timers.release(id, end);   // cancel before the id is free
        stop();
        return true;
    };
    try {
        timers.claim(id, end);
        timers.arm(id, end, ttl);
    } catch (e) {
        end();                     // no deadline -> it does not outlive this call
        throw e;
    }
    return end;
}
```

Wiring it up, and the tick loop:

```js
import { TimerWheel } from '@zakkster/lite-o1';
import { batch, computed, effect } from '@zakkster/lite-signal';
import { ExpiryTimers, isExpired } from './expiry-timers.js';
import { ExpiringSignal } from './expiring-signal.js';
import { TtlComputed } from './ttl-computed.js';
import { expireAfter } from './expire-after.js';

const wheel = new TimerWheel(1024, 1024);         // ids below 1024, ttl up to 1023 ticks
const timers = new ExpiryTimers(wheel, 1024);

export function tick() {       // once per frame / simulation step
    wheel.advance(1);          // FIRST
    batch(timers.drain);       // then fire what is due; effects run once, after the drain
}

export const session = new ExpiringSignal(timers, 0, 120, 'ada');
export const alive = computed(() => !isExpired(session.get()));
export const reading = new TtlComputed(timers, 1, 30, () => Date.now());
export const stopLogging = expireAfter(timers, 2, 600, effect(() => {
    console.log(alive() ? 'signed in' : 'signed out');
}));
```

The rules (each one is a bug an obvious version has):

- **Expiries fire in `drainDue(fn)`, not in `advance`.** `advance` fires nothing.
  `timers.drain` is made once, in the constructor: `wheel.drainDue(id => ...)` written
  inline allocates a closure every tick.
- **The loop is `wheel.advance(1); batch(timers.drain);`, advance FIRST**, and `ttl` is an
  integer >= 1 (`arm` throws a `RangeError` on 0). A reactive loop arms timers DURING a
  tick: an expiry or an effect that `batch()` flushes writes an expiring signal. A timer
  armed there with delay 0 lands in the slot being drained, and the next `advance(1)` throws
  "advance would skip an undrained due slot" ("bucket" on a `CoarseTimerWheel`). With
  advance first and `ttl >= 1`, a timer armed anywhere (between ticks, in an expiry, in an
  effect) fires on the `ttl`-th `tick()` after it (later on a `CoarseTimerWheel`, by the
  bound in the table below). The flag and pool recipes above keep drain-then-advance with
  delay 0 because they never arm inside a tick.
- **`batch()` around the drain.** Everything due on one tick expires before any effect
  runs, so no effect sees half a tick. It also keeps your code out of `drainDue`, where a
  throw is awkward: the error propagates unchanged and that timer counts as fired, and the
  due timers not yet reached are restored at the front of their list, so the next `drainDue`
  fires them (the wheel refuses `advance`, throwing `[lite-o1]`, until they are drained;
  `size` stays exact). A `drainDue` called from inside a callback throws a `RangeError`
  when it finds a timer due while the outer drain still has un-fired ones (for example
  `schedule(id, 0)` in the callback, or on a `CoarseTimerWheel` a coarser bucket due at the
  same tick, while the bucket being fired still has un-fired timers -- from that bucket's
  last callback the coarser bucket drains normally); with nothing due it is a no-op.
  Inside `batch()` an effect runs after the drain, so one that throws surfaces from
  `batch()` with every due timer already fired. `drain` gives the same guarantee to a
  `stop()` that throws (an `onCleanup` handler): it collects the error, finishes the drain,
  then rethrows (two or more as one `AggregateError`).
- **Pick the wheel by horizon and precision, not by timer count** (all three are O(1) per
  timer). Delays are ticks, not milliseconds:

  | Wheel                    | Largest `ttl`     | Fires                                | Cost shape                         |
  |--------------------------|-------------------|--------------------------------------|------------------------------------|
  | `TimerWheel`             | `slots - 1`       | exactly on the `ttl`-th tick         | worst-case O(1), no spike          |
  | `HierarchicalTimerWheel` | `2^26 - 1`        | exactly on the `ttl`-th tick         | amortized O(1), periodic cascade   |
  | `CoarseTimerWheel`       | `62 x 2^24 - 1`   | never early; late by < 8/62 of `ttl` (~12.9%; exact below 64 ticks) | worst-case O(1), no spike |

- **The wheel is duck-typed.** Anything with `schedule` / `cancel` / `drainDue` that
  behaves like the three wheels works: `schedule` must THROW to refuse (`arm` does not read
  its return value; a wheel that returns `false` leaves a value that never expires) and
  `cancel` must not throw. A wrong object throws a `TypeError` from
  `new ExpiryTimers(...)`, not on the first expiry. A `ttl` the wheel refuses (past its
  horizon, or a full wheel) throws the WHEEL's `RangeError`, synchronously, from the call
  that arms: the constructor (all three arm once there, so a bad `ttl` never waits for the
  first write or read), `set`, or a `TtlComputed` read that re-evaluates.
- **Give the wheel room for every id.** Leave the wheel's `capacity` at its default. A
  `TtlComputed` read that finds the wheel full throws inside the computed; lite-signal
  caches that error until a dependency changes, and the only dependency is the epoch the
  missing timer would bump, so every later read rethrows until `dispose()`.
- **Only a write through the wrapper re-arms.** `session.set(v)` is cancel + schedule.
  `session.signal` is the raw lite-signal handle, exposed so it can be passed to anything
  that takes one; a raw `session.signal.set(v)` changes the value and leaves the timer
  alone. The value then expires when the OLD deadline says so, or never if no timer was
  pending. Treat `signal` as read-only.
- **A live value has a pending timer.** `set` arms before it writes, and if the re-arm
  throws after the old timer was cancelled, the signal is set to `EXPIRED` before the error
  propagates. A value with no timer would never expire.
- **`EXPIRED` is one write of one sentinel.** There is no separate `alive` flag to tear
  against the value; derive it: `computed(() => !isExpired(s.get()))`. It is a `Symbol`, so
  it is never confused with `undefined` (what a disposed lite-signal handle reads) or
  `null`, and using it in arithmetic or a template string throws instead of rendering.
- **Expiry does not free the value by itself (lite-signal 1.6.0).** The expiry write runs
  inside `batch()`, and lite-signal keeps the value a signal held before a batch reachable
  until that signal is written inside a LATER batch or disposed (the retention note on its
  `batch`). An expired `ExpiringSignal` therefore still pins its last value: a plain `set`
  afterwards does not let it go; a `set` of a NEW value inside `batch()` does, and so does
  `dispose()` (`expire()` or `set(EXPIRED)` inside `batch()` is an equal write and frees
  nothing). When the value is large, `set` a new value inside `batch()`, or `dispose()`.
- **Stale handles are no-ops.** lite-signal handles are generation-checked: disposing,
  reading or writing a handle that was already disposed does nothing, even after its slot
  was reused. So an expiry may dispose an effect that already disposed itself, and you may
  call the `stop` you passed to `expireAfter` after the timer did.
- **Ids are yours to allocate**, one per expiring thing, below both `ids` and the wheel's
  universe. `claim` refuses a taken id (`schedule` on a pending id is a silent no-op, so
  two owners on one id would share one timer). `release` cancels before it frees: an id
  freed with its timer still pending would fire for the next owner.
- **One `ExpiryTimers` owns the wheel.** `drainDue` hands every due id to one callback, so
  a second drainer on the same wheel (a `TimedBitSet`, your own code) takes these timers
  and they never expire. An id that fires with no owner is reported as an error from
  `drain`.
- **A `TtlComputed` nobody reads keeps no timer.** The constructor arms once; that timer
  fires once and nothing re-arms it. From then on it arms only when it
  evaluates: after a timer fires, nothing is pending until the next read runs `fn` and arms
  again.
- **Three edges the code leaves open.** In `expireAfter`, a `stop` that throws while the
  call is already failing replaces the original error. If a duck-typed wheel's `drainDue`
  itself throws, the errors already collected are delivered by the next `drain`. `ids` is not
  capped, and `new Array(ids).fill()` on a value near 2^32 can run for a very long time or run out
  of memory, so pass what you need.

---

## How to read a witness result

- **Flat line (flatness ~ 1.0):** the constant is real; the op is O(1).
- **Gentle decay (flatness ~ 0.7-0.9):** honest cache effects at large `n`; still
  O(1), still above the floor.
- **Steep decay (flatness -> 0):** the constant is NOT holding on this engine /
  workload -- the structure is behaving like O(log n) or O(n). Do not ship it as
  O(1); pick a different member or a different layout.

## Measure it yourself (the benchmark suite)

The witness is one axis (throughput invariance). The repo-only **eight-dimension
benchmark suite** (`benchmark/`, not in the published tarball) profiles every member
against its JS built-in on the axes a single ops/ms number hides -- latency tails,
amortized drift, memory, cache proxy, bundle size, GC pressure, key-type / load-factor
scaling, and workload micro-benches. The bench profiles all twenty-one members:
**twenty-one members x 8 dimensions = 168 cells**.

```bash
npm run bench          # all 168 (member x dimension) cells, one child process each
npm run bench:report   # renders a zero-dep HTML report -> benchmark/report.html
npm run bench:tiers    # cache-tier curve: seq vs random keys per memory tier (REPORTED, gates nothing)
```

The suite is a full-rigor "Bench v2" (ADR [`0009`](./decisions/0009-benchmark-suite.md)
+ [`benchmark/METHODOLOGY.md`](./benchmark/METHODOLOGY.md)): strong (alloc-free)
baselines, a 95% bootstrap confidence interval on each subject median, a Mann-Whitney
U significance test vs the foils, per-op overhead subtraction, a D7 load-factor curve,
and a shared `benchmark/Template.mjs` the members copy so every cell is measured the
same way.

Decision-relevant highlights. The table is a snapshot of an EARLIER TEN-MEMBER RUN:
SparseSet, RingDeque, UnionFind, MonoDeque, MinStack, RandomSet, FreqO1, BucketQueue,
TimerWheel and HierarchicalTimerWheel. The newer members are not in it. `benchmark/results.json`
is gitignored and rewritten by each run, and `npm run bench:report` renders the charts and
tables of your own run.

| axis | what to read | what the members show |
|------|--------------|-----------------------|
| D5 bundle | single-member gzip vs all-member (~5.0 KB / 5085 B) | each lone import drops the other nine; every member < 40% of all-ten, HierarchicalTimerWheel closest at ~0.31 (~1593 B) then TimerWheel ~0.28, SparseSet lightest at ~0.11 (~581 B) |
| D6 GC | zero-alloc + max major GC over n=1e3..1e6 | 0 major GC for all ten; the torture + perf gates hold 0 B/op steady-state on Node for all twenty-one (incl. HierarchicalTimerWheel); D6's coarse heap-delta sampler reads a 0-2 B/op rounding wobble for RingDeque / TimerWheel / HierarchicalTimerWheel, and HTW carries the largest pause (~50.8 ms per 1e6 ops at n=1e6, all minor GC -- the cascade's driver-side allocation, not a per-op leak) |
| D3 memory | bytes/live vs theoretical min | RingDeque + UnionFind + MinStack 1.0x, SparseSet + RandomSet 2.0x (sparse index), HierarchicalTimerWheel 1.17x + TimerWheel 1.75x, FreqO1 2.40x, BucketQueue 9.25x (static per-priority buckets); MonoDeque's B/live is load-dependent (few live entries over a fixed ring reads far above theoMin); all fixed-capacity (clear() keeps the buffer) |
| D1 latency | p99 / max ns/op (with + without GC) | flat tails; the four amortized members (UnionFind, MonoDeque, BucketQueue, HierarchicalTimerWheel) show a true per-op tail (p99/max via hrtime) for their worst single op vs the typical one -- HierarchicalTimerWheel p99 ~82 ns / max ~195 ns is the cascade spike -- while the six worst-case-O(1) members read n/a there |

D4 is a labelled PORTABLE PROXY (dense-iteration vs random-lookup + a working-set
stride sweep) -- no native perf counters. The applicability matrix prints `n/a`
(never `0`) for cells that do not apply. See ADR
[`0009`](./decisions/0009-benchmark-suite.md) and
[`benchmark/METHODOLOGY.md`](./benchmark/METHODOLOGY.md) for the design.
