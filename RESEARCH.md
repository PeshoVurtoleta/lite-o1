# lite-o1 Research Notes

**Status**: Living research document
**Scope**: Design decisions, theoretical anchors, and experimental directions for a tree-shakeable,
zero-GC family of **O(1) and O(1)-amortized data structures** in JavaScript/TypeScript that doubles
as a teachable textbook -- each member solves a real problem AND explains why its constant is real.

---

## 1. Core Identity

- **The complexity class IS the product.** Every member's headline op is O(1) worst-case or O(1)
  amortized -- and the library's job is to PROVE it, not assert it (see section 2).
- Fixed, preallocated capacity (entry count, not bytes). `null` is not zero; an unsized structure is
  never a zero-capacity one.
- Zero garbage collection on the steady-state hot path (0 B/op). Bytes live in a hot body, not in
  per-op instructions.
- Structure-of-Arrays (SoA) + typed-array substrate for cache locality; a `Map`/open-addressed index
  only where an integer-keyed dense layout cannot serve.
- Tree-shakeable: import ONE structure and extend it. No barrel forces the others into the bundle.
- Single-file ESM per structure, zero runtime dependencies, `node:test` only, ASCII-only source.
- **"Measure the constant" as the primary product differentiator** (section 2).

The library does not compete on breadth with a general collections package, nor on cleverness with a
data-structures course. It wins on a different axis: a curated family of the O(1) structures that
actually matter, each zero-GC, each shipped with a harness that DEMONSTRATES the flat cost curve, and
each written to teach the trick that buys the constant.

### The honest unifying thread

O(1) structures are heterogeneous: a sparse set, a ring deque, and a union-find do not share one
swappable interface the way lite-lru's eviction policies share `get`/`put` or lite-filter's members
share `add`/`mightContain`. So the family is unified NOT by a single interface but by three things:

1. **The complexity guarantee** -- every member's hot op is O(1) (worst-case or amortized, always
   labeled which).
2. **The zero-GC SoA substrate** -- a shared free-list slot allocator, typed-array backing, and the
   `keys:'int'` strict-zero-alloc discipline borrowed from lite-lru / lite-filter.
3. **The throughput witness** -- one measurement harness (section 2) proves the constant for every
   member the same way.

Where a common collection spine DOES fit (`add`/`has`/`delete`/`size`/`clear`/iterate over an
integer domain), members share it; structure-specific ops (`union`/`find`, `pushFront`/`popBack`,
`min`/`max`) extend it. The spine is offered where honest, never forced where it is not.

---

## 2. The Analytical Anchor: The O(1) Witness (throughput invariance)

### Why it belongs in the project

lite-lru's killer feature is "% of Belady optimal" -- an absolute reference that turns a hit-rate into
an actionable number. lite-filter's is "measured vs theoretical FPR" -- the paper's formula checked
against your keys.

> **The anchor's lineage.** The name honors Laszlo Belady, the
> Hungarian-American computer scientist (1928-2021) who at IBM in 1966 formulated the optimal, clairvoyant
> page-replacement algorithm ("Belady's OPT/MIN", the unbeatable ceiling lite-lru measures every policy
> against) and is also the namesake of Belady's anomaly. lite-o1 inherits the discipline his idea started:
> measure the real structure against a provable reference -- here, the flat O(1) throughput line and the
> built-in `Map`/`Set`/`Array` baseline (section 3) -- never against a marketing number. **lite-o1's analytical anchor is throughput invariance: ops/ms that stays FLAT as
`n` grows across orders of magnitude.**

That flat line IS the proof of O(1). A structure whose per-op cost is truly independent of size keeps
the same ops/ms at n=1e3 and n=1e7; an O(log n) structure's ops/ms decays with the log; an O(n) one
collapses. So the benchmark does not merely report a number -- it reports a SHAPE, and the shape is the
theorem made visible.

**Why it is a killer feature**:

- "SparseSet does 210 M ops/s" is ambiguous -- at what size?
- "SparseSet holds 205-212 M ops/s from n=1e3 to n=1e7 (flatness 0.98x) while a `Set` foil falls from
  120 M to 41 M (0.34x)" is immediately convincing: the constant is real, and the gap widens with n.
- Almost no JS data-structure library ships the evidence that its Big-O claim survives contact with a
  real engine (megamorphic call sites, GC pauses, cache misses, deopts). This one does.

### The witness, precisely

Two numbers per member, both cheap to report:

- **ops/ms at each n** across a geometric sweep (e.g. n = 1e3, 1e4, 1e5, 1e6, 1e7).
- **flatness = ops/ms(n_max) / ops/ms(n_min)**. O(1) => flatness ~ 1.0 (a small dip from cache
  effects is honest and expected); O(log n) => flatness ~ (log n_min / log n_max); O(n) => flatness
  -> 0. A flatness floor per member is a falsifiable gate: if it drops below the floor, the constant
  regressed and the build fails.

Paired with the suite's existing zero-alloc proof (`0 B/op` via lite-leak + lite-gc-profiler), the
witness closes both halves of an honest O(1) claim: **flat time AND no per-op allocation.** A GC pause
is O(1)'s silent killer -- an amortized structure that allocates per op has an O(1) that a real engine
will not honor. So the two gates run together. But throughput and allocation are only two of the eight
axes an honest O(1) claim needs; the full benchmark suite (section 3) surrounds the witness with the
other six and is the product's MVP.

### Reference harness (the witness)

```js
/**
 * The O(1) Witness: throughput invariance under growing n.
 *
 * Times a fixed batch of the structure's hot op at each n in a geometric sweep and
 * reports ops/ms + the flatness ratio. O(1) => flatness ~ 1.0 (flat line); O(log n)
 * or O(n) => flatness decays. Runs a warm-up to defeat JIT tiering, then measures.
 *
 * This is an OFFLINE measurement tool, never a hot-path dependency. It exists to
 * PROVE the constant, exactly as lite-lru's Belady OPT proves the hit-rate ceiling.
 *
 * @param {(n:number)=>{op:(i:number)=>void}} build  builds a warmed structure of size
 *                                                   n and returns its hot op closure
 * @param {number[]} sizes    geometric n sweep, ascending (e.g. [1e3,1e4,1e5,1e6,1e7])
 * @param {number}   batch    ops timed per size (fixed, so ops/ms is comparable)
 * @returns {{rows:{n:number,opsPerMs:number}[], flatness:number}}
 */
export function witness(build, sizes, batch) {
    const rows = [];
    for (let s = 0; s < sizes.length; s++) {
        const n = sizes[s] | 0;
        const { op } = build(n);
        // Warm-up: run the batch once, discard -- lets V8 tier up to optimized code
        // so the measured pass reflects steady state, not the interpreter.
        for (let i = 0; i < batch; i++) op(i);
        const t0 = performance.now();
        for (let i = 0; i < batch; i++) op(i);
        const dt = performance.now() - t0;
        rows.push({ n, opsPerMs: dt > 0 ? batch / dt : Infinity });
    }
    // Flatness: last/first. A ratio near 1.0 is the O(1) signature; a ratio that
    // tracks (log n_min / log n_max) is O(log n); a ratio near 0 is O(n).
    const first = rows[0].opsPerMs;
    const last = rows[rows.length - 1].opsPerMs;
    const flatness = first > 0 && isFinite(last) ? last / first : 0;
    return { rows, flatness };
}
```

### The foil (making the shape legible)

Every member's bench ships a deliberately-chosen O(log n) or O(n) FOIL run on the identical sweep, so
the reader sees two curves: the member's flat line and the foil's decay. SparseSet vs `Set.prototype.has`
on a growing universe; BucketQueue vs a binary heap; UnionFind vs a naive "walk the parent chain with no
compression"; RingDeque vs `Array.prototype.shift` (the O(n) trap everyone falls into). The foil is not a
strawman -- it is the thing a working programmer would reach for by default, shown losing to the constant.

---

## 3. The Benchmark Suite (the ecosystem MVP)

**`benchmark/` is the flagship deliverable, not a supporting tool.** The O(1) Witness of section 2
(throughput invariance) is the analytical ANCHOR, but raw ops/ms is NECESSARY and far from SUFFICIENT:
a single throughput number hides latency spikes, memory behaviour, cache effects, GC-induced jitter, and
real-world usage patterns. A library that advertises O(1) / amortized O(1) has to prove the constant on
every axis a real consumer feels. So the benchmark suite is planned as the ecosystem's REFERENCE for how
to honestly benchmark a data structure: it ships both TABLES and GRAPHS, and compares every member
against the language's built-in `Map` / `Set` / `Array` so a user sees exactly where the library wins or
loses. This is the lite-o1 MVP and its most defensible differentiator.

The witness (section 2) is dimension 1 below (throughput + flatness). The other seven are what turn a
suggestive ops/ms number into an honest, complete picture.

### The eight measurement dimensions

**1. Latency distribution (the most important addition).**
- Report p50, p90, p99, p99.9, and max latency per operation under sustained load -- not just the mean.
- Especially valuable for amortized members: a "rare" resize or rehash can still produce a multi-
  millisecond spike, and real-time consumers (games, audio, UI) care far more about the tail than the
  average. This is the quantified form of the section 5 amortized-honesty hook.
- Run each test WITH and WITHOUT forced GC to expose GC-induced jitter.

**2. Amortized cost over long mixed sequences.**
- Generate long traces (millions of ops) that interleave add / set / delete / get at realistic ratios,
  with periodic growth past power-of-two boundaries.
- Plot cumulative cost / number of ops; the curve should stay FLAT. Any upward drift reveals the
  amortized analysis is not holding in practice (poor hash distribution, excessive probing).

**3. Memory footprint and stability.**
- Peak resident set size and high-water mark after a fill -> heavy-delete -> refill cycle.
- Memory left behind after `clear()` or after deleting 90% of elements -- does the structure shrink, or
  retain huge empty capacity? (For lite-o1's fixed-capacity members this is a deliberate design answer,
  and the bench states it rather than leaving it implicit.)
- For SoA / sparse-set containers: bytes per LIVE element vs the theoretical minimum.

**4. Cache and memory-subsystem behaviour.**
- Cache-miss rate (L1/L2/L3) and memory bandwidth, via `perf`, VTune, or browser performance tools.
- This is where SoA designs shine and a naive open-addressing map can lose badly despite good ops/ms.
- Compare sequential dense iteration vs random key lookup; the gap tells you how friendly the layout
  really is.

**5. Bundle size and tree-shaking effectiveness.**
- Measure final minified + gzipped size when only ONE structure is imported vs when several are.
- Verify unused helpers truly disappear. This is part of the "lite" promise and is a first-class
  benchmark, not an afterthought -- it also feeds the tree-shaking boundary open question (section 11).

**6. GC pressure and allocation rate (JS-specific).**
- Allocations per operation and total GC pause time under a steady workload.
- Structures that allocate on the hot path (temporary objects, boxed keys, growing hidden arrays) look
  fine in ops/ms and fall apart once the GC runs. This extends the suite's existing `0 B/op` gate
  (lite-leak + lite-gc-profiler) from a pass/fail into a measured curve.

**7. Scalability across key types and load factors.**
- Integer keys vs string keys vs object keys.
- Load factors from 0.3 to 0.9.
- Behaviour when the table is 99% full and immediately after it has resized.

**8. Workload-specific micro-benchmarks.**
- ECS-style: dense iteration over one component + random `has`/`get` by entity id.
- Cache-style: repeated lookup of a hot subset of keys.
- Churn-style: continuous insert + delete of the same keys (tests tombstone / generational handling).

### What "shipped" means for the suite

A good public benchmark suite for lite-o1 ships ALL eight dimensions, produces both tables and graphs,
and always benchmarks against the built-in `Map` / `Set` / `Array` baseline. The comparison is the point:
a user should be able to read the suite and know, per workload and per size, exactly where a lite-o1
member beats the builtin and where it does not. Where a member deliberately loses (e.g. a fixed-capacity
structure that refuses to grow), the bench states WHY -- the same honesty discipline as the witness
(section 2) and the amortized hook (section 5).

> **Authoritative steer (user, 2026-09-15):** these eight dimensions are the user's own research, folded
> in as the authoritative benchmark spec, and `benchmark/` is called out as the ecosystem MVP. The user's
> stated preference (pending approval) is a DEDICATED SESSION to design and build the full suite -- "best
> benchmarks beyond raw ops/ms" -- rather than treating it as a side effect of the first member. Treat it
> as a planned, standalone workstream on the roadmap (section 10).

---

## 4. The Candidate Roster (all candidates)

O(1) here means the HEADLINE op; every member states its exact bound and, for amortized members, its
worst-case single-op cost (the honesty hook -- see section 5). Build order is one concept per release,
simplest and most broadly useful first, novel/attention members later.

### Tier 1 -- core roster (the members to ship)

| Structure       | Headline op(s)                         | Bound            | Why it earns a slot |
|-----------------|----------------------------------------|------------------|---------------------|
| **SparseSet**   | add / has / delete / clear / iterate   | O(1) worst-case  | THE textbook O(1) integer set: dense+sparse array pair. `clear()` in O(1) (reset the count, never zero the store) is the teachable gem. Iterable in insertion order. The headline member. |
| RingDeque       | pushFront / pushBack / popFront / popBack | O(1) worst-case | Fixed-capacity double-ended queue over a circular typed array. Kills the `Array.prototype.shift` O(n) trap. FIFO, LIFO, and sliding-window all fall out of it. |
| ~~SlotPool~~ REJECTED | alloc / free                     | O(1) worst-case  | ~~Free-list slot allocator with generational (ABA-safe) handles.~~ REJECTED as a member (ADR 0021): OWNED by @zakkster/lite-arena (a component-free `Arena` IS this pool); a lite-o1 SlotPool would fork it (forbidden). Members needing pooling keep private purpose-fit pools (FreqO1, TimerWheel). See section 6. |
| UnionFind       | find / union                           | O(alpha(n)) ~ O(1) amortized | Disjoint-set with path compression + union by rank. The near-O(1) inverse-Ackermann story is the family's best amortized-honesty teaching case. |
| MonoDeque       | push / evictOlderThan / min or max     | O(1) amortized   | Monotonic deque = sliding-window minimum/maximum in O(1) amortized per element. The interview classic, made zero-GC and practical (streaming telemetry, rate limiting). |

### Tier 2 -- strong candidates (next releases)

| Structure       | Headline op(s)                         | Bound            | Why it earns a slot |
|-----------------|----------------------------------------|------------------|---------------------|
| BucketQueue     | push / popMin                          | O(1) for bounded integer priorities | Dial's bucket / radix priority queue. O(1) where a binary heap is O(log n), when priorities are small integers (Dijkstra on bounded weights, timers, scheduling). The clean foil-beating member. |
| TimerWheel      | schedule / cancel / tick-expire        | O(1) amortized   | Hashed timing wheel (Varghese & Lauck): O(1) timer insert/cancel/expire vs a heap's O(log n). Extremely practical (connection timeouts, animation, game loops) and rarely done zero-GC. High attention potential. |
| RandomSet       | add / delete / getRandom / sample      | O(1) worst-case  | The "Insert Delete GetRandom O(1)" structure: array + index map with swap-remove. O(1) uniform random draw and removal -- shuffle bags, reservoir-free sampling, ECS random iteration. |
| FreqO1          | inc / dec / getMax / getMin            | O(1) worst-case  | The "All O(1)" frequency structure (doubly-linked frequency buckets). Constant-time min/max frequency. Cross-referenced with lite-lru's `Lfu` (see section 6) -- this is the standalone primitive, not the cache. |
| MinStack        | push / pop / min or max                | O(1) worst-case  | The min/max stack: carry the running extreme alongside each frame. The smallest teachable O(1) trick; a natural first "warm-up" member and a MonoDeque building block. |

### Tier 3 -- adjacent / substrate (evaluate; may fold in or cross-reference)

| Structure       | Headline op(s)                         | Bound            | Note |
|-----------------|----------------------------------------|------------------|------|
| IntMap          | get / set / delete                     | O(1) amortized   | Open-addressing (Robin Hood / linear probe) int->int map on typed arrays. The zero-GC index substrate under several members; ship it only if it earns a standalone slot beyond being a substrate. |
| Interner        | intern (string -> id) / resolve        | O(1) amortized   | String interning table: dedup strings to dense integer ids so the rest of the family stays on the `keys:'int'` fast path. Practical glue. |
| RingLog         | push (overwrite-oldest) / iterate      | O(1) worst-case  | Fixed-capacity overwrite ring for telemetry/time-series (a RingDeque specialization). May be a RingDeque preset rather than a member. |
| CountMin / HLL  | update / estimate                      | O(1) worst-case  | Probabilistic O(1)-update sketches (frequency / cardinality). ROUTED OUT to the proposed @zakkster/lite-sketch sibling (the gap between lite-filter's approximate MEMBERSHIP and lite-o1's EXACT O(1)) -- NOT a lite-o1 member. Noted here for the boundary; see section 6. |

### The boundary -- explicitly NOT O(1) (out of scope, and why)

Naming the boundary is the honesty discipline (as lite-lru kept LIRS/CLOCK-Pro out of its v1). These are
excellent structures, but their headline op is not O(1), so they do not belong in lite-o1:

- **Binary heap / priority queue** -- O(log n) push/pop. (BucketQueue is the O(1) answer for bounded
  integer priorities; a general heap is not O(1) and is out.)
- **Fenwick (BIT) / segment tree** -- O(log n) update and query.
- **Balanced BST / skip list** -- O(log n) ordered operations.
- **van Emde Boas / y-fast trie** -- O(log log u) successor/predecessor (sub-log, still not O(1)).
- **B-tree / LSM** -- O(log n), and disk-oriented.

If a sibling "sub-linear but not constant" family is ever wanted, it is a DIFFERENT package. lite-o1
holds the line at the constant. (The van Emde Boas / y-fast line above is exactly that sibling: it is
owned by the drafted lite-loglogn package -- O(log log U) -- not lite-o1.)

### Post-1.0 roster -- three dedicated future sessions

lite-o1 reaches its 1.0.0 milestone at ten members (SparseSet, RingDeque, UnionFind, MonoDeque, MinStack,
RandomSet, FreqO1, BucketQueue, TimerWheel, HierarchicalTimerWheel) plus the two-round benchmark suite and
the 1.0 docs/GUIDE capstone. 1.0.0 is "complete for now," NOT "closed" -- the roster stays a textbook one
keeps adding to. Three vetted candidates are queued as their own dedicated post-1.0 sessions, one concept
per session, drafted-then-greenlit like every member before them (each gets its design settled with the
user before any code). Sourced from the user's 2026-09-16 candidate list; the vEB/y-fast and Soft-Heap
entries from that list were routed elsewhere (see below).

| Session | Structure | Headline op(s) | Bound | Why it earns a slot | Version |
|---------|-----------|----------------|-------|---------------------|---------|
| Post-1.0 #1 | **RingLog** (lossy overwrite ring) | push (overwrite-oldest) / iterate / drain | O(1) worst-case | The real-time/telemetry/audio idiom: a fixed-capacity ring that OVERWRITES the oldest entry on full, rather than failing closed like RingDeque. Distinct SEMANTIC, not a RingDeque preset (supersedes the Tier-3 "may be a preset" hedge). Cleanest win: low complexity, pure O(1), naturally zero-GC. Teaching pair with RingDeque (lossy-overwrite vs fail-closed-at-capacity). | 1.1.0 |
| Post-1.0 #2 | **CuckooMap / HopscotchMap** (name TBD) | get / set / delete | O(1) worst-case lookup; O(1) amortized insert | The first GENERAL-KEY exact dictionary with worst-case-O(1) lookup in the suite (SparseSet/RandomSet are integer-keyed; lite-lru is caches; lite-filter is APPROXIMATE membership -- none is an exact worst-case-O(1) map). Its rehash spike WEARS THE MAX-SINGLE-OP LINE, the same honesty headline as HierarchicalTimerWheel's cascade -- a thematic sibling. The meatiest of the three (eviction-loop bound + zero-GC rehash to design). | 1.2.0 |
| Post-1.0 #3 | **SparseTable / StaticRMQ** | build / query (range min/max) | O(1) query (after O(n log n) build) | Legit O(1) range-min/max query over flat typed arrays, zero-GC. The O(1)-query answer to lite-logn's O(log n) Fenwick/SegmentTree -- a perfect cross-package teaching contrast. Carries ONE boundary decision to settle first (see open question below). | 1.3.0 |
| Post-1.0 #4 | **BitSet** (multi-word dense bitset) | test / set / unset / toggle / firstSet / nextSet | O(1) worst-case per-bit; O(1) firstSet via a summary layer; bulk popcount/and/or/xor O(n/32) DISCLOSED | The general ARBITRARY-CAPACITY dense bitset over MANY Uint32 words (N >> 32) -- the canonical worst-case-O(1) structure the roster still lacks: visited sets, dirty masks, replay windows, permission bitmaps at scale. NOT lite-fastbit32 (that is the SINGLE-word 32-flag manager) and NOT a bit-bucket scheduler (lite-scheduler's FastBitScheduler / lite-o1's own BucketQueue own that) -- a distinct structure at a different scale, design-parity with fastbit32's branchless word ops but NOT a runtime dep (zero-deps law). Its differentiator over a raw Uint32Array is the O(1) firstSet/nextSet via a two-level popcount summary; bulk word ops are honestly O(words). | 1.4.0 |
| Post-1.0 #5 | **AliasTable** (Vose weighted sampling) | build / sample | O(1) worst-case sample (after O(n) build) | O(1) WEIGHTED random sampling (one PRNG draw + one compare + one read over two typed arrays: `_prob` Float64, `_alias` Uint32). The weighted complement to RandomSet (uniform-only). Fits the SparseTable static build-once/immutable member contract (query worst-case O(1) zero-alloc; O(n) build a disclosed co-headline; NO max-single-op line). Instance-local seeded PRNG (deterministic, clear() resets seed). Loot tables, weighted load-balancing, Monte-Carlo, procedural gen. | 1.5.0 |
| Post-1.0 #6 | **CoarseTimerWheel** (near-unbounded approximate wheel) | schedule / cancel / advance / drainDue / peekNext / fireTimeOf | O(1) worst-case (NO cascade, NO spike) | The near-unbounded THIRD timing wheel, modeled on the Linux 4.8 timer-wheel rework (Gleixner 2016): far-future timers sit in COARSE buckets and fire IN PLACE -- NEVER cascaded -- so schedule/cancel/advance/drainDue are worst-case O(1) with NO max-single-op line (the honest difference from HierarchicalTimerWheel's cascade spike). The trade is PRECISION, not complexity: fire time is APPROXIMATE, bounded one-sided-late (< 8/62 ~= 12.9%, L0 exact; corrected from the original "< 12.5%") -- the disclosed co-headline. 9 levels x 64 buckets, MAX_DELAY = 62 x 2^24 (~0.97 x 2^30, the Linux WHEEL_TIMEOUT_MAX phase margin), 18-word non-empty-bucket bitmap. The classic hashed-with-rounds wheel (Netty) was REJECTED (expected-O(1)/worst-case-O(n) drain -- dishonest for a proven-flat suite); unbounded+EXACT deadlines route to a lite-logn heap. ADR 0022. | 1.6.0 |
| Post-1.0 #7 | **WindowFold / DABA-Lite** (general sliding-window aggregation) | push / evict / query | O(1) worst-case (DABA-Lite) | A GENERAL sliding-window aggregator for ANY associative operator -- the generalization MonoDeque (min/max only) and MinStack (stack lifetime, no eviction) leave open. DABA-Lite (De-Amortized Banker's Aggregator, Tangwongsan/Hirzel/Schneider, IBM Research; arXiv:2009.13768) is worst-case O(1) push/evict/query in n+2 space for any monoid -- the more distinctive claim vs the amortized two-stacks. A JS-callback combine breaks 0 B/op, so the operator is a frozen NUMERIC enum at construction (SUM/PRODUCT/MIN/MAX/MINMAX/SUMSQ/AND/OR/XOR/GCD), the MonoDeque frozen-kind pattern. Witness foil = a naive O(W) window rescan. Non-overlap: MonoDeque, MinStack, SparseTable (static), lite-logn Fenwick (arbitrary-index mutable). Feeds lite-charts rolling stats / min-max bands / stddev, lite-audio RMS+peak envelopes, telemetry counters. | 1.7.0 (proposed) |
| Post-1.0 #8 | **Rank/Select bitvector** (cs-poppy class) | rank(i) / select(k) | O(1) worst-case (after O(n) build) | Static build-once popcount-directory index over an immutable bitvector: rank1(i) (set bits in [0,i)) worst-case O(1) and select1(k) (position of the k-th set bit) O(1), the ops BitSet stops short of (BitSet has popcount O(words) + firstSet/nextSet, NOT O(1) rank/select). ~3-6% index overhead (cs-poppy, Zhou-Andersen-Kaminsky). Fits the SparseTable static-member honesty contract (flat witness, O(n) build a disclosed co-headline). Adopted by SDSL, folly, FM-index. ROUTING: build in lite-o1 (pure worst-case O(1)); lite-loglogn RE-ADOPTS it as substrate (never fork -- it lists RankSelectBits Tier-3 + EliasFano Tier-2), and Elias-Fano (O(1) access, expected/O(log log U) successor) follows on top, home TBD. | 1.8.0 (proposed) |

Sessions #1-#5 SHIPPED (RingLog 1.1.0, CuckooMap 1.2.0, SparseTable/StaticRMQ 1.3.0, BitSet 1.4.0,
AliasTable 1.5.0 -- the static build-once/immutable boundary was SETTLED YES at the SparseTable session, so
it is now the template for a static sub-family; AliasTable and the Rank/Select bitvector both ride it). A
SECOND research sweep (2026-09-22, vs the whole @zakkster O-notation shelf, Linux/IBM/adopted implementations)
reopened the queue with #6-#8: **CoarseTimerWheel** (in progress, 1.6.0), **WindowFold/DABA-Lite**, and a
**Rank/Select bitvector**. All three are canonical, zero-GC, and zero-overlap with any sibling (the sweep
confirmed the routing in section 6).

Suggested order (adjustable): RingLog -> CuckooMap -> SparseTable -> BitSet -> AliasTable (all shipped) ->
CoarseTimerWheel (in progress) -> WindowFold/DABA-Lite (M17, the general-SWAG generalization of MonoDeque)
-> Rank/Select bitvector (M18, the O(1) rank/select BitSet stops short of). Each is a full pipeline session
(planner -> discuss/settle -> coder -> reviewer -> qa), user commits/publishes, /release gate + card sync
after, same as members 1-10.

REJECTED / re-routed by the 2026-09-22 sweep (recorded so they are not re-proposed as lite-o1 members):
- **SlotPool** -- REJECTED as a member (ADR 0021). The generational-handle free-list is OWNED by
  @zakkster/lite-arena (a component-free `Arena` IS a slot pool); a lite-o1 SlotPool would fork it, which
  the family LAW forbids. Members needing pooling keep private purpose-fit pools (FreqO1, TimerWheel). This
  closes ADR 0003's open deferral -- SlotPool is NO LONGER a Tier-1 core member (see section 4 / section 6).
- **LRU / SIEVE / ARC and the cache-eviction family** -> @zakkster/lite-lru (a 13-policy `LiteCache<K,V>`
  family already owns these). Not lite-o1.
- **HyperLogLog / Count-Min / CountSketch / DDSketch / Space-Saving** -> the proposed @zakkster/lite-sketch
  sibling (probabilistic frequency/cardinality/heavy-hitters; see section 6). NOT lite-o1's exact-O(1) niche.
- **Classic hashed-with-rounds timing wheel** (Netty-style) -- REJECTED (expected-O(1)/worst-case-O(n) drain);
  CoarseTimerWheel ships the honest Linux-4.8 non-cascading design instead, unbounded+exact -> lite-logn heap.
- **Robin Hood / Swiss tables / Hopscotch** -- expected-O(1) only, or (Swiss) SIMD-dependent so the advantage
  evaporates in scalar JS, or (Hopscotch) redundant with CuckooMap's existing worst-case-O(1) contract.
- Reservoir sampler (Algorithm R, exact worst-case O(1) streaming sample) -- a VALID future lite-o1 candidate
  surfaced by the sweep, distinct from RandomSet (live set) / AliasTable (static weights); not queued this round.

Design calls to settle at each session's start (surfaced now so they are not a surprise):
- **RingLog:** does overwrite return/expose the evicted entry (a drain hook) or silently drop it? clear()
  semantics vs RingDeque; is it a distinct class or a RingDeque mode flag (lean: distinct class, distinct
  contract). Witness/foil = vs `Array.prototype.shift`-on-full (the O(n) trap it kills).
- **CuckooMap:** cuckoo vs hopscotch (worst-case guarantee vs cache-locality); table count + bucket width;
  the eviction/relocation-loop bound before declaring a rehash; rehash = fail-closed-at-capacity (preferred,
  keeps true worst-case O(1)) vs opt-in labeled growth; key domain (general via a hash fn vs int-fast-path).
  Bench foil = a plain JS object/Map (FAIR).
- **SparseTable:** THE boundary call -- does lite-o1 admit STATIC, build-once/immutable members (O(1) query
  but not a mutable O(1)-op structure)? If yes, SparseTable is the template for that sub-family; if no, it is
  routed out. Also: min/max only vs an idempotent-monoid generalization (gcd, bitwise-or) -- lean: ship RMQ
  min/max, note the monoid generalization. Bench foil = lite-logn SegmentTree (O(log n) query) if available,
  else a naive O(n) scan. (SETTLED YES: static members admitted under an honesty contract -- SparseTable shipped.)
- **BitSet:** fixed-capacity fail-closed vs growable (lean: FIXED, matching every worst-case-O(1) member --
  growth would pay an amortized realloc). Does it ship the O(1) firstSet/nextSet SUMMARY layer (a two-level
  popcount hierarchy, ~n/1024 extra words) or stay flat with an O(n/32) scan (lean: SHIP the summary -- it is
  the differentiator over a raw Uint32Array + lite-fastbit32, and keeps find-first worst-case O(1))? Bulk
  set-algebra between two same-capacity bitsets (and/or/xor/andNot, in place, O(words)) -- include or defer
  (lean: include, they are the point of a bitset). Iteration = ascending set-bit indices. NON-OVERLAP: this is
  the multi-word arbitrary-N structure; lite-fastbit32 stays the single-word 32-flag primitive and
  lite-scheduler's FastBitScheduler stays the bit-bucket scheduler -- BitSet reuses fastbit32's branchless
  word-op idiom by DESIGN-PARITY, never as a runtime dep (zero-deps law), exactly as SlotPool/NodePool do.
  Witness op = test (or set) as a flat ops/ms line; foil = a `Set<number>` or boolean `Array` whose per-op
  throughput degrades with n (cache/box pressure) while BitSet stays flat.
- **AliasTable:** build-once immutable (no reweight) vs a rebuild/update-weight path (lean: IMMUTABLE, the
  SparseTable static-member precedent -- reweight is an O(n) rebuild, disclosed/future). `sample()` returns an
  integer outcome index in [0, n); the caller maps index -> payload (keeps it zero-GC, numeric-only). PRNG =
  instance-local deterministic (mulberry32/splitmix idiom, seed arg with a fixed default, clear() resets the
  seed -- the SkipList/Treap seed discipline). Guard: weights finite and >= 0, at least one positive, typeof
  FIRST. Witness op = sample (flat O(1) line); foil = a naive O(n) cumulative-scan sampler whose per-sample
  throughput falls as n grows. WORST-CASE member -> no max-single-op line (the O(n) build is the disclosed
  co-headline, like SparseTable). (SETTLED + SHIPPED 1.5.0, ADR 0020.)
- **CoarseTimerWheel:** the MODEL -- Linux 4.8 non-cascading coarse-bucket wheel (lean/settled) vs a classic
  hashed-with-rounds wheel (REJECTED: expected-O(1)/worst-case-O(n) drain). Approximate fire time is the
  HEADLINE co-headline: bounded, one-sided-LATE, < 8/62 ~= 12.9% (L0 exact; corrected from the original "< 12.5%"). Geometry 9 levels x 64 buckets,
  MAX_DELAY = 62 x 2^24 (the Linux WHEEL_TIMEOUT_MAX phase margin, NOT a full 2^30 -- the coarsest level can't
  escalate the top ~3% never-early). Strict never-early via round-up-then-verify select. 18-word non-empty
  bitmap (BitSet firstSet idiom, design-parity). Exposes peekNext() + fireTimeOf(). Worst-case O(1), NO
  cascade -> NO max-single-op line. Witness foil = a 4-ary min-heap timer queue (exact, O(log n)). (SETTLED,
  ADR 0022; in progress 1.6.0.)
- **WindowFold / DABA-Lite:** DABA-Lite (worst-case O(1), n+2 space -- IBM Research) vs two-stacks (amortized
  O(1), simpler) -- lean DABA-Lite (the rarer, more defensible claim; MonoDeque already ships amortized). The
  operator is a FROZEN NUMERIC ENUM chosen at construction (SUM/PRODUCT/MIN/MAX/MINMAX/SUMSQ/AND/OR/XOR/GCD),
  each an inlined branch-free combine over TypedArray lanes with a compile-time identity -- a JS callback would
  break 0 B/op. Empty-window query returns the operator identity or a sentinel (fail-closed). Witness foil = a
  naive O(W) window rescan. Non-overlap: MonoDeque (min/max only), MinStack (stack lifetime), SparseTable
  (static), lite-logn Fenwick (arbitrary-index mutable). Worst-case member (DABA-Lite) -> no max-single-op
  line; two-stacks would disclose an O(W) flip spike.
- **Rank/Select bitvector:** index geometry (cs-poppy 4-level directory, ~3-6% overhead) and whether select
  ships a genuine O(1) sampling layer vs rank+binary-search (lean: SHIP the sampling layer -- true O(1) select
  is the differentiator). STATIC build-once/immutable (the SparseTable/AliasTable contract): O(n) build +
  index space the disclosed co-headline; rank/select worst-case O(1) zero-alloc; NO max-single-op line.
  ROUTING call to settle with the user: build in lite-o1 and have lite-loglogn RE-ADOPT it as substrate (never
  fork); Elias-Fano (O(1) access, expected/O(log log U) successor) is a follow-on whose home (lite-o1 static
  vs lite-loglogn) is a separate later call. Witness op = rank (flat O(1) line); foil = a naive O(words)
  popcount-scan whose per-query cost climbs with i.

Routed elsewhere (from the same candidate list, for the record, so they are not re-proposed as lite-o1):
- **van Emde Boas / y-fast trie** -> lite-loglogn (O(log log U); already drafted RESEARCH.md/ROADMAP.md there).
- **Fibonacci-heap alternative** (O(1) amortized decrease-key, O(log n) delete-min) -> lite-logn (its
  IndexedHeap/decrease-key slot). **Soft Heap** is APPROXIMATE (deliberate key corruption for speed) and
  exotic -- research-shelf only, philosophically closer to lite-filter's approximate world than to lite-o1's
  exactness; not queued.

### Deferred candidates beyond M18 (NEED A RESEARCH PASS before they earn a milestone)

The Post-1.0 roster table (#1-#8) is scheduled through **M18 (Rank/Select, 1.8.0), the last NUMBERED
milestone.** M18 is the end of the current plan, NOT a closed roster. Three candidates are recorded here as
DEFERRED -- each is credible and zero-overlap, but none has a settled design, an ADR, or a milestone number
yet. Each needs its own research pass (a full brief + the open questions below resolved with the user) before
it is promoted to M19+. Listed newest-first by how load-bearing the open questions are.

- **Elias-Fano encoded monotone sequence** -- a succinct representation of a NON-DECREASING integer
  sequence in ~2 + ceil(log2(U/n)) bits/element (near the information-theoretic minimum), giving O(1)
  random ACCESS to the i-th element and successor/predecessor queries, built ON TOP of the M18 Rank/Select
  bitvector (upper bits as a unary-coded bitvector read via rank/select, lower bits bit-packed). Adopted by
  SDSL, folly, FM-index / inverted-index compression. Already noted as a follow-on to M18 (Post-1.0 #8 row;
  section 6). **SHIPPED as M19 / v1.9.0 in lite-o1 (ADR 0025) -- no longer deferred.** THE HOME CALL was
  RESOLVED to lite-o1 (not lite-loglogn): correcting a stale note, @zakkster/lite-loglogn is a DYNAMIC
  add/delete predecessor family (StratifiedBitset / XFastTrie / YFastTrie / vEBTree) that does NOT plan
  EliasFano and does not fit a STATIC build-once codec; EliasFano's substrate (RankSelect) is in lite-o1,
  and access() is worst-case O(1) -- lite-o1's static sub-family. Framing A: access() worst-case O(1) is
  the headline (+ succinct space); nextGEQ() ships LABELED DATA-DEPENDENT -- O(1) typical on well-distributed
  keys, O(log n) worst-case on clustered keys (an in-bucket binary search after an O(1) select0 seek) --
  the family's first data-dependent op, NOT a clean expected-O(1). It composes M18's RankSelect (reuse,
  never fork). Sub-logarithmic (O(log log U)) predecessor remains lite-loglogn's separate domain.

- **WindowFoldUint32** (renamed from the provisional WindowFoldInt32) -- **SHIPPED at v1.11.0 (M21, ADR
  0027), the CLOSING member.** The BITWISE / MASKING sliding-window engine: the bitwise sibling of
  WindowFold (M17), carrying the associative BITWISE operators a Float64 value lane cannot honestly hold.
  Same DABA-Lite worst-case-O(1) push/evict/query engine, over TWO Uint32Array lanes (value + aggregate).
  RESOLVED research questions: (a) **a SEPARATE class** (a frozen lane TYPE keeps it 0 B/op; register width
  dictates structure -- the ADR 0027 thesis), NOT a re-parameterized WindowFold; (b) operator set = **OR /
  AND / XOR only** (the three associative bitwise monoids; NAND/NOR are non-associative -> out; int MIN/MAX
  stay on WindowFold's Float64 lane, which already covers integers to 2^53); (c) **Uint32, not Int32** --
  masks are unsigned, so a `>>> 0`-normalized Uint32Array lane makes `0xFFFFFFFF` round-trip as 4294967295
  and AND's identity read as unsigned; the value contract is **STRICT fail-closed uint32**
  (`typeof mask !== 'number' || (mask >>> 0) !== mask` throws, the family's canonical inline guard) --
  NEVER coerced, because silently truncating a 53-bit compound integer under `>>> 0` would corrupt the
  aggregate and violate the fail-closed law (the HierarchicalTimerWheel / Reservoir precedent); `-1` is not
  all-ones (pass 0xFFFFFFFF); (d) it shares the DABA-Lite six-cursor core with WindowFold by
  DESIGN-PARITY (an inlined copy at Uint32 width), NO runtime cross-dep. `query()` is a single ALU op
  (`|`/`&`/`^`), identity-on-empty (0 / 0xFFFFFFFF / 0). Feeds bitmask-window / rolling-permission /
  windowed-flags / presence-bitmap workloads. This closes the lite-o1 roster; new work -> lite-sketch.

- **Reservoir sampler (Algorithm R)** -- **SHIPPED as `Reservoir` at v1.10.0 (M20, ADR 0026).** Exact
  UNIFORM sampling of k items from an unbounded STREAM of unknown length in worst-case O(1) per item (for
  the i-th item, keep with probability k/i via a swap into a fixed-size reservoir). Distinct from RandomSet
  (samples a LIVE bounded set) and AliasTable (static weights): the reservoir samples a stream you CANNOT
  store. RESOLVED research questions: (a) **Algorithm R chosen** (per-item worst-case O(1) -- the honesty
  fit); **Algorithm L REJECTED** (skip-based EXPECTED bound -- a second data-dependent member, rejected for
  the same reason the hashed wheel was); (b) fixed EXACT reservoir size k at construction, ONE Float64
  store, a per-instance NR-LCG seed (the RandomSet / AliasTable discipline); (c) surface = **`add(v)` /
  `get(i)` / `forEach` / iterate** + `size` / `seen` / `capacity` / `seed` + `clear()` (no reseed) /
  `reset()` (reseed) -- **NO `sample()`** (the reservoir IS the sample; a second RNG surface was cut) and
  the ROADMAP-sketched `offer()` renamed `add()` for verb parity; (d) a weighted reservoir (A-Res / A-ExpJ)
  is **OUT of scope** (neither a weighted nor a sliding-window stream sample ships). The 2^53 seen-count
  ceiling fails closed (a `>=` guard). The high-bits multiply index carries a disclosed `<= n/2^32` bias.

---

## 5. The Amortized-Honesty Hook

Amortized O(1) is a promise about a SEQUENCE, not a single op. A structure that is O(1) amortized can
still have an O(n) single op (a hash-map resize, a UnionFind find before compression, a RingDeque that
grows). The suite's honesty discipline (the lite-lru "% of optimal" / lite-filter "measured vs theory"
counterpart) demands this be stated and MEASURED, never hidden:

- Every amortized member documents its worst-case single-op cost explicitly.
- The witness harness (section 2) additionally reports the **max single-op time** across the batch, not
  just the mean ops/ms -- so a hidden O(n) spike shows up as a tall bar even when the average looks flat.
- Fixed-capacity members that fail closed at capacity (rather than silently growing and paying an
  amortized resize) are PREFERRED for the true worst-case-O(1) tier, matching the suite's "fail closed
  on every unverified state" law. Growth, where offered, is opt-in and its amortized cost is labeled.

This is the lite-o1 equivalent of BlockedBloom reporting its FPR penalty as a labeled floor: the
constant is stated with its caveats, and the bench proves both the promise and its edges.

---

## 6. Boundaries with sibling packages (no duplication)

The suite ships one clear niche per package. lite-o1 must not re-implement what a sibling already owns:

- **lite-arena** (zero-GC ECS allocator): already the generational-handle SoA allocator. RESOLVED (ADR 0021,
  2026-09-22): a lite-o1 `SlotPool` is REJECTED -- lite-arena's `Arena.spawn/despawn/isAlive` IS exactly the
  free-list-with-generational-ABA-safe-handles primitive (a component-free `Arena` is a bare slot pool), so a
  lite-o1 SlotPool would FORK it, which the family LAW forbids. lite-o1 members that need pooling keep private
  purpose-fit pools (FreqO1's node+bucket pool, the timing wheels' slot rings); users wanting standalone
  generational handles are pointed at lite-arena.
- **lite-fastbit32** (branchless 32-bit flag manager): the SINGLE-WORD 32-flag primitive (ECS masks/pools).
  lite-o1's `BitSet` (post-1.0 #4) is a DIFFERENT structure -- the multi-word, arbitrary-capacity dense bitset
  (N >> 32) with an O(1) firstSet/nextSet summary layer and bulk set-algebra. Zero-deps law forbids a runtime
  dependency, so BitSet reuses fastbit32's branchless word-op idiom by DESIGN-PARITY only (the SlotPool/NodePool
  precedent), and the two cross-link: reach for fastbit32 for a fixed 32-flag word, BitSet for an N-bit set.
- **lite-scheduler** (`FastBitScheduler`, an O(1) 32-tier Int32 bucket queue): owns the bitmask-AS-scheduler
  niche. lite-o1's own `BucketQueue` (Dial's monotone queue) is the priority-queue cousin; neither is a general
  bitset. BitSet must not drift into scheduling -- it is a membership/flag structure only.
- **lite-lru** already ships the full cache-eviction family (a 13-policy `LiteCache<K,V>`: LRU, SIEVE, ARC,
  S3-FIFO, W-TinyLFU, LIRS, ClockPro, LRU-K, Multi-Queue, CAR, and a constant-time `Lfu`). lite-o1 does NOT
  add caches or eviction policies (an LRU/SIEVE member is routed OUT here). lite-o1's `FreqO1` is the
  standalone frequency PRIMITIVE (inc/dec/getMax/getMin), not a cache; the doc cross-links the two.
- **lite-loglogn** (PROPOSED, O(log log U) predecessor/successor family): owns vEB / x-fast / y-fast. Its
  RESEARCH lists a Rank/Select bitvector (Tier-3 substrate) and Elias-Fano (Tier-2). RESOLVED direction: the
  Rank/Select bitvector is built in lite-o1 (pure worst-case O(1) rank/select -- lite-o1's flat-line identity),
  and lite-loglogn RE-ADOPTS it as substrate rather than forking (the SlotPool/NodePool reuse discipline).
  Elias-Fano (O(1) access, expected/O(log log U) successor) is a follow-on; its home (lite-o1 static member vs
  lite-loglogn) is a separate later call, decided when it is scheduled.
- **lite-filter** owns approximate MEMBERSHIP (Bloom -> Cuckoo -> Quotient -> Xor -> BinaryFuse, complete at
  1.0.0). It is frozen at membership -- it is NOT the home for frequency/cardinality sketches.
- **lite-sketch** (PROPOSED, user-approved 2026-09-22): the probabilistic frequency/cardinality family --
  HyperLogLog (distinct count), CountMinSketch / CountSketch (frequency), HeavyKeeper / SpaceSaving (top-k /
  heavy hitters). These are NEITHER membership (lite-filter) NOR exact-O(1) (lite-o1), so they route to their
  own sibling with a shared "bounded error, zero-GC register arrays, measured-vs-theory honesty" contract.
  lite-o1 lists them ONLY to mark the boundary; the deterministic-approximate SpaceSaving/Misra-Gries may land
  here instead if the family prefers to keep all approximate-streaming together.
- **lite-adaptive** (PROPOSED, user-approved): the future home for HYBRID structures that are O(1)
  common-case but resolve to O(log n)/O(log log U) worst-case (interpolation search, fusion trees,
  splay-augmented caches). Such a member routes to the library of its PROVABLE WORST-CASE bound and discloses
  the O(1) fast path; a dedicated lite-adaptive is warranted only when BOTH bounds are load-bearing. Build
  after lite-logn / lite-loglogn. lite-o1 keeps ONLY structures whose worst/amortized/expected bound is truly
  O(1).

---

## 7. Reference Implementation: SparseSet (the headline member)

The cleanest demonstration of a real, worst-case O(1) constant -- including the delightful O(1) `clear()`.

```js
/**
 * SparseSet -- a zero-GC O(1) integer set (dense + sparse array pair).
 *
 * add/has/delete/clear are ALL O(1) worst-case. Membership is a single indirection
 * with a validity cross-check (sparse[k] points into dense, and dense[sparse[k]] === k),
 * so `clear()` is O(1): reset the count -- the stale sparse entries are ignored because
 * the cross-check fails. No store is ever zeroed. Iteration is over the dense prefix,
 * in insertion order, alloc-free.
 *
 * Universe [0, universe); capacity entries. Fail closed on an out-of-range key.
 */
export class SparseSet {
    constructor(universe, capacity) {
        if (!Number.isInteger(universe) || universe < 1) throw new RangeError("[lite-o1] universe must be an integer >= 1");
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > universe) throw new RangeError("[lite-o1] capacity must be an integer in [1, universe]");
        this._universe = universe;
        this._cap = capacity;
        this._dense = new Uint32Array(capacity); // dense[i] = the i-th member key
        this._sparse = new Uint32Array(universe); // sparse[k] = index into _dense (valid iff cross-check holds)
        this._n = 0;
    }

    get size() { return this._n; }
    get capacity() { return this._cap; }

    /** True iff k is present. O(1): one bounds check + one cross-checked indirection. */
    has(k) {
        if (k < 0 || k >= this._universe) return false; // null is not zero: a bad key is absent, not slot 0
        const i = this._sparse[k];
        return i < this._n && this._dense[i] === k;
    }

    /** Add k. O(1). Idempotent; throws (fail closed) only when full with a new key. */
    add(k) {
        if (k < 0 || k >= this._universe) throw new RangeError("[lite-o1] key out of universe: " + k);
        if (this.has(k)) return this;
        if (this._n === this._cap) throw new Error("[lite-o1] SparseSet full (" + this._cap + ")");
        const i = this._n++;
        this._dense[i] = k;
        this._sparse[k] = i;
        return this;
    }

    /** Delete k by swapping the last dense entry into its slot. O(1). */
    delete(k) {
        if (!this.has(k)) return false;
        const i = this._sparse[k];
        const last = --this._n;
        const moved = this._dense[last];
        this._dense[i] = moved;
        this._sparse[moved] = i;
        return true;
    }

    /** Empty the set in O(1): the stale sparse entries fail the has() cross-check. */
    clear() { this._n = 0; }

    /** Iterate present keys in insertion order, alloc-free. */
    forEach(fn) { for (let i = 0; i < this._n; i++) fn(this._dense[i]); }
    *[Symbol.iterator]() { for (let i = 0; i < this._n; i++) yield this._dense[i]; }
}
```

The teaching beat: `has()` is O(1) with no zeroing on `clear()` BECAUSE the cross-check
(`dense[sparse[k]] === k`) rejects stale pointers. That single invariant is the whole trick, and the
witness bench proves the cost is flat from n=1e3 to n=1e7 while `Set` decays.

---

## 8. Experimental Direction: UnionFind (the amortized hero)

The near-O(1) member with the best story: the inverse-Ackermann bound, and the honest gap between the
naive O(n) foil and the compressed near-constant.

```js
/**
 * UnionFind -- zero-GC disjoint-set union with path compression + union by rank.
 *
 * find/union are O(alpha(n)) amortized -- inverse Ackermann, effectively O(1) for any n
 * that fits in memory. The HONEST caveat (section 5): a single find BEFORE compression can
 * walk an O(log n) chain; the witness harness reports the max single-op time so the
 * amortization is measured, not assumed. The naive foil (find with NO compression) is the
 * O(n)-chain trap that makes the compressed curve legible.
 */
export class UnionFind {
    constructor(n) {
        if (!Number.isInteger(n) || n < 1) throw new RangeError("[lite-o1] n must be an integer >= 1");
        this._parent = new Uint32Array(n);
        for (let i = 0; i < n; i++) this._parent[i] = i; // each element its own root
        this._rank = new Uint8Array(n);
        this._sets = n;
    }

    get count() { return this._sets; } // number of disjoint sets

    /** Representative of x, compressing the path (halving) as it walks. O(alpha(n)) amortized. */
    find(x) {
        let root = x;
        const p = this._parent;
        while (p[root] !== root) { p[root] = p[p[root]]; root = p[root]; } // path halving, alloc-free
        return root;
    }

    /** Merge the sets of a and b by rank. O(alpha(n)) amortized. Returns false if already joined. */
    union(a, b) {
        let ra = this.find(a), rb = this.find(b);
        if (ra === rb) return false;
        const rank = this._rank;
        if (rank[ra] < rank[rb]) { const t = ra; ra = rb; rb = t; } // attach smaller under larger
        this._parent[rb] = ra;
        if (rank[ra] === rank[rb]) rank[ra]++;
        this._sets--;
        return true;
    }

    /** True iff a and b are in the same set. O(alpha(n)) amortized. */
    connected(a, b) { return this.find(a) === this.find(b); }
}
```

Why it is the "experimental direction" slot (the LiteMGLRU counterpart): it is the member whose Big-O is
most surprising, most worth teaching, and most in need of the witness -- "amortized inverse-Ackermann" is
exactly the claim a reader should demand proof of, and the harness delivers it (flat ops/ms plus a bounded
max single-op).

---

## 9. The Demo (in the style of lite-lru)

A repo-only dev artifact, never shipped in the tarball, modeled beat-for-beat on lite-lru's demo:

- **One shared op-stream fed to all members side by side.** For lite-o1 the "trace" is a stream of
  structure ops (adds/deletes/finds/pushes) generated from a seeded workload, at a chosen `n`. Each
  panel is drawn STRICTLY from that member's live `dump()`/`inspect()` snapshot after each step -- no
  shadow state -- the same discipline as lite-lru drawing every policy from `dump()`.
- **The headline stat is the O(1) witness, not "% of optimal".** Each panel shows a live **ops/ms
  gauge** and, as you crank `n` up by orders of magnitude, the gauge stays FLAT -- the visible proof of
  the constant. A second lane runs the member's FOIL (the O(log n)/O(n) default) on the identical stream,
  and its gauge visibly COLLAPSES as `n` grows. The flat-vs-collapsing pair is the demo's whole point,
  exactly as "member hit-rate vs Belady OPT" is lite-lru's.
- **Each panel draws the STRUCTURE, from its snapshot.** SparseSet: the dense prefix and the sparse
  pointers (watch `clear()` empty it in one frame with the store untouched). RingDeque: the circular
  buffer with head/tail wrapping. UnionFind: the forest, with path compression flattening trees live.
  BucketQueue/TimerWheel: the buckets/slots filling and draining. RingLog: the overwrite ring.
- **Architecture mirrors lite-lru's five files.** `Visualize.mjs` (headless engine, imports only the
  package main, Node-main prints a per-member ops/ms + flatness table), `renderers.mjs` (pure, one
  renderer per member, each declares its snapshot `fields` + a `model(snap)` the test deep-equals against
  `dump()`), `serve.mjs` (zero-dep http, computes the seeded op-stream + the foil timings, serves
  statics), `visuals.html` (dark terminal-green, one canvas panel per member, controls: structure /
  workload / seed / **n** / play / step / speed), `Demo.test.mjs` (model==dump, renderer teeth,
  determinism, zero-alloc engine step, leak-free build/run/reset, fail-closed serve + fetch matrix).
- **The honesty caveat rendered:** for amortized members the panel also shows the **max single-op** bar
  from section 5, so the demo never lets an amortized member masquerade as worst-case O(1).

The demo and the peel-style build animations are their own later sessions, as with lite-filter; the first
demo shows steady-state ops + the throughput witness.

---

## 10. Recommended Path

1. Finalize the zero-GC SoA substrate (`SlotPool` / free-list + `keys:'int'` discipline), reconciled
   against lite-arena to avoid duplication (section 6).
2. Ship **SparseSet** as the headline member (the O(1)-clear teaching gem) + the witness harness
   (section 2) as a core feature from day one.
3. Add RingDeque, then UnionFind (the amortized-honesty hero), then MonoDeque.
4. Ship the demo (section 9) once 3-4 members exist, so the throughput-witness comparison has range.
5. **DEDICATED SESSION -- the benchmark suite (section 3), the ecosystem MVP:** design and build all
   eight measurement dimensions (latency distribution, amortized-sequence cost, memory footprint, cache
   behaviour, bundle size, GC pressure, key-type/load-factor scaling, workload micro-benches), with
   tables + graphs and a built-in `Map`/`Set`/`Array` baseline. User-preferred as its own session; do
   not fold it in piecemeal.
6. Move into Tier 2: BucketQueue, TimerWheel, RandomSet, FreqO1, MinStack -- one concept per release.
7. Keep IntMap/Interner/RingLog and the probabilistic sketches on the research track until each earns a
   standalone slot or is cross-referenced to its rightful sibling package.
8. Every member proven by `node --expose-gc test/torture.mjs` (0 B/op) AND the witness flatness gate
   (ops/ms stays within its floor across the n sweep). No gate output is a FAIL.

---

## 11. Open Questions

- **The tree-shaking boundary:** one entry point per structure (`@zakkster/lite-o1/SparseSet`) vs one
  barrel with `sideEffects:false`? The parked idea calls for "import a single structure and extend it,"
  which argues for per-structure entries; confirm against the suite's single-PascalCase-main-file law.
- **The shared spine's honest reach:** how much of `add`/`has`/`delete`/`size`/`clear`/iterate can be a
  common interface before it starts lying about structures that do not fit it (UnionFind, RingDeque)?
- **`SlotPool` vs lite-arena:** RESOLVED (ADR 0021, 2026-09-22) -- REJECTED as a member; lite-arena owns the
  generational-handle pool, and a lite-o1 SlotPool would fork it. See section 6.
- **Flatness floors:** what per-member flatness threshold is a fair, non-flaky gate across machines and
  CI noise (the witness must fail a real regression without failing on a busy runner)?
- **What does the user's existing research add or reorder?** (The candidate roster here is a first pass
  from the O(1) literature; fold the user's notes in as the authoritative input at planning time.)
- **Does lite-o1 admit STATIC members?** RESOLVED YES (2026-09-16): a labeled "static/immutable, O(1)-query"
  sub-family is admitted under an honesty contract (query worst-case O(1) zero-alloc; the O(n)/O(n log n)
  build + space a disclosed co-headline; NO max-single-op line). SparseTable is its template; AliasTable and
  the planned Rank/Select bitvector both ride it. Load-bearing call, settled -- see decisions/0018.
- **Rank/Select bitvector: lite-o1 or lite-loglogn?** LEANING lite-o1 (it is pure worst-case O(1) rank +
  O(1) select -- lite-o1's flat-line identity -- with an O(n) build as the disclosed co-headline), with
  lite-loglogn RE-ADOPTING it as substrate rather than forking. Confirm with the user at M18 planning, and
  decide Elias-Fano's home (lite-o1 static member vs lite-loglogn, whose successor op is O(log log U)) then.
- **WindowFold operator surface:** ship the frozen NUMERIC enum only (SUM/MIN/MAX/MINMAX/SUMSQ/AND/OR/XOR/
  GCD/PRODUCT), or also a guarded callback path? Lean enum-only (a JS callback breaks 0 B/op and deopts the
  hot combine). Decide the exact operator set + whether DABA-Lite (worst-case O(1)) or two-stacks (amortized)
  is the shipped build at M17 planning.

---

## 12. The 2026-09-23 zero-GC audit (post-close, v1.11.0)

Run from the lite-hud session by an adversarial read-only reviewer against the maintainer's bar:
"everything zero-GC, no allocations, fully developed". **Verdict: APPROVED.** No hot-path allocation,
retention, fail-open path, or contract break in the shipped source. Work items -> ROADMAP.md section 8
(M22, 1.11.1 hardening). NOTE 2026-12-07: the `O1.js:` line numbers in this section are as audited
at v1.11.0 / 1.11.x; O1.js has moved since, find the code by name, not by line.

### 12.1 Gate results at audit time
`npm test` 763/763 pass; `npm run test:types` clean; `npm run torture` -> `gc major=0 ... alloc=0 B/op`
on every member incl. BitSet firstSet/nextSet >= 2^31 word, RankSelect rank1/select1, EliasFano
access/nextGEQ, Reservoir add/get, WindowFoldUint32; `bitRetGrowth=0 B | ok`. `npm run witness` ok on
every member (e.g. RankSelect minRatio 10.13x, EliasFano 9.80x, WindowFoldUint32 219.64x).
`npm run test:perf` 101/101 (per-member zero-GC scenarios + 19 MUST CATCH controls).

### 12.2 Hot / cold / allocator inventory (all 21 members)
One discipline throughout: typeof-first guards, cold `_`-prefixed throw builders using `String(x)`
(Symbol/BigInt-safe), flat typed-array SoA, `& MASK` pow2 wrap, hoisted `forEach` callbacks, and
`[Symbol.iterator]` as the single documented per-protocol allocator.

| Member | HOT (0-alloc verified) | COLD / O(n) (disclosed) | Only allocators |
|---|---|---|---|
| SparseSet | add/has/delete/clear/forEach | -- | ctor, iterator |
| RingDeque | push/pop/peek Front/Back, clear, forEach | -- | ctor, iterator |
| UnionFind | find/union/connected/componentSize | reset, forEachRoots O(n) | ctor, roots(), iterator |
| MonoDeque | push/evictOlderThan/value/frontSeq | -- | ctor, iterator (tuple) |
| MinStack | push/pop/peek/extreme | -- | ctor, iterator |
| RandomSet | add/has/delete/sample/removeRandom | -- | ctor, iterator |
| FreqO1 | add/increment/peekMin/popMin/frequencyOf | -- | ctor, iterator |
| BucketQueue | insert/decreaseKey/extractMin/peekMin/priorityOf | -- | ctor, iterator |
| TimerWheel | schedule/cancel/drainDue/advance(1) | advance(k) O(k) | ctor, iterator |
| HierarchicalTimerWheel | schedule/cancel/drainDue | advance amortized (cascade by index, 0-alloc) | ctor, iterator |
| RingLog | push/get/oldest/newest/forEach | -- | ctor, iterator |
| CuckooMap | get/has/delete (WC O(1)); set common path | re-seed O(cap) -- ALLOCATES (12.4 F2) | ctor, iterator, re-seed |
| SparseTable | query/at | O(n log n) build | ctor, iterator |
| BitSet | test/set/unset/toggle/firstSet/nextSet | and/or/xor/andNot/popcount/setAll O(words), 0-alloc | ctor, iterator |
| AliasTable | sample/weightOf | O(n) build | ctor |
| CoarseTimerWheel | schedule/cancel/drainDue/advance/peekNext/fireTimeOf | -- | ctor, iterator |
| WindowFold | push/evict/query (WC O(1), de-amortized flip) | -- | ctor, iterator |
| RankSelect | rank1/rank0/select1/select0/access | O(n) build | ctor, iterator |
| EliasFano | access (WC O(1)); nextGEQ (O(1) typ / O(log n) WC, disclosed) | O(n) build | ctor, iterator |
| Reservoir | add/get | -- | ctor, iterator |
| WindowFoldUint32 | push/evict/query | -- | ctor, iterator |

Hidden-allocation hunt (per-call closures, literals, spread/rest, `arguments`, boxed doubles,
`Math.max(...)`, comparator closures, late field adds, try/catch in hot bodies): NONE in any shipped hot
body. Notable: CuckooMap hashing forces cross-boundary values to SMI via `| 0` (`O1.js:3069-3098`);
`advance(ticks = 1)` does not box; the only try/catch (HTW / CoarseTimerWheel drainDue/advance,
`O1.js:2647`, `2682`, `4614`) wraps user-callback regions and torture confirms 0 B/op.

### 12.3 Coverage matrix (T = torture 0 B/op, P = perf-gate scenario, M = perf-gate mustFail control)
All 21 members: T yes, P yes. M yes on 19; **no M on RingDeque and CoarseTimerWheel** (N1).
**CuckooMap re-seed: T no, P no, M no** (F2 -- the only reachable allocation, never gated).
The torture gate itself has no must-fail mode (F3).

### 12.4 Findings
- **F1 (minor, docs)** -- README headline drift: `README.md:3` tagline + `README.md:2028` still v1.6.0 /
  sixteen members (truth 1.11.0 / twenty-one; README:20 correct; all machine-readable version sites --
  package.json / VERSION / llms.txt / CHANGELOG -- are correctly 1.11.0).
- **F2 (minor, coverage + design call)** -- `CuckooMap._reseed` (`O1.js:3420-3451`) allocates
  `new Float64Array(cnt)` x 2 at `O1.js:3424-3425`, reachable from `set()` (`O1.js:3248`) on a MaxLoop
  stall. Not a common-path hole (update / empty-slot / bounded-eviction paths are 0-alloc and gated); it
  is the disclosed max-single-op rebuild. Option (a): preallocated scratch -> 0-alloc re-seed, but ~doubles
  resident footprint for an astronomically rare event. Option (b): keep it, add a gated control that forces
  the re-seed and records its bounded byte count. LEAN (b) -- the disclosure becomes a witnessed number.
  The total-failure path is already fail-closed (restores originals and throws, `O1.js:3441-3450`).
- **F3 (minor, harness)** -- no `torture:controls`: if the alloc sampler broke and always reported 0, the
  torture gate would still print ok. The perf gate is self-verifying (19 controls); torture is not.
- **N1 (nit)** -- RingDeque + CoarseTimerWheel lack perf-gate mustFail controls (`PerfGate.test.mjs:2744`).
- ASCII: `O1.js` has 0 non-ASCII bytes (uses `x` for multiplication; never needs the U+00D7 exception).

Fail-closed: PASS -- typeof-first everywhere; null is not zero (CuckooMap emptiness via `_occ`
(replaced in B1 by the Uint16 `_stamp` column, live iff `_stamp[i] === _epoch`); BucketQueue.priorityOf -> -1
for absent); NaN rejected via `v !== v`; WindowFoldUint32 rejects negatives
and >= 2^32 with no coercion (`O1.js:6123`); every rejected write throws before the first store; 2^53
counters (MonoDeque seq, wheel ticks, WindowFold positions, Reservoir seen) fail closed with `>=` guards;
timer drainDue re-entrancy self-terminates. "Fully developed": PASS except F1 -- d.ts parity 22/22
exports; version sync; files[] ships README, no demo/benchmark/decisions leak; sideEffects false; MIT
(c) Zahary Shinikchiev; README blueprint spine complete and in order.

### 12.5 Candidate members surfaced by the audit (PROPOSALS ONLY -- the roster is CLOSED)
Each would be a DELIBERATE re-opening (ROADMAP section 7), needing the maintainer's call + a research
pass + an ADR before any milestone number. Ranked by the auditor (opinion):
1. **CuckooSet** -- exact membership over general safe-integer keys (CuckooMap minus the Float64 value
   lane). Highest value / lowest overlap; same substrate. Check overlap with lite-filter (approximate)
   and SparseSet (dense universe) first.
2. **Static minimal perfect hash (build-once)** -- rides the static sub-family (decisions/0018); O(1)
   general-key lookup on a frozen key set at lower space than CuckooMap.
3. **Public SlotPool / NodePool** -- already RESOLVED REJECTED (ADR 0021; lite-arena owns it). Recorded
   only so it is not re-proposed.
4. **Approximate membership (counting Bloom / quotient)** -- belongs to `@zakkster/lite-filter`, which
   ships CountingBloom and Quotient. NOT a lite-o1 candidate; recorded so it is not re-proposed.

## 13. BitSet's summary as a general pattern (addendum 2026-10-20)

The full record is `../Research/BITWISE_RESEARCH.md` section 10; the decision is
`ROADMAP.md` section 10 (Q1). What belongs HERE is why BitSet's design generalizes, and where it
stops.

- **The pattern.** BitSet's `_s1` / `_s2` / `_s3` levels each hold one bit per child: "this
  child is non-empty". That is an OR over the children, and it is exact. The same holds for any
  EXISTENTIAL question: "not full" (lowest free slot), "holds value c" (a per-value index), "below
  a FIXED threshold".
- **Where it stops.**
  - AND across two sets: the AND of the summaries is only a superset, so the walk is no longer
    bounded.
  - An arbitrary query threshold: needs min / max per block, so up to 32 compares per level.
  - Strings: no exact bit-level test. That is Bloom-filter territory (lite-filter).
- **The label.** BitSet's firstSet / nextSet are O(1) because the 2^25 cap fixes three levels.
  A structure that keeps the pattern but lifts the cap is O(log_32 U), and is labelled that way.
  1.11.2 relabelled RankSelect select from "worst-case O(1)" to bounded O(log(nbits/2048)) for the
  same reason: the cost grew with the universe (see the `sampled-scan-not-o1` lesson).
- **Who carries it forward:**
  - lite-fastbit32 FastBit1024 (1,024 bits, `acquire` = lowest free);
  - lite-loglogn RoaringSet (queued: a summary over chunk keys AND inside bitmap containers);
  - possibly BitSet itself, via Q1.

---

*This document consolidates the design identity, the throughput-witness anchor, the full candidate
roster with its explicit boundary, reference implementations, and the demo direction for the lite-o1
project. It is an internal research reference, modeled on lite-lru/RESEARCH.md.*

---

## 14. Hacker's Delight intake for BitSet (2026-11-12) -- two leads, both UNMEASURED

Source: Hacker's Delight (Warren, 2nd ed. 2012) via cp-algorithms "Bit manipulation" and the Go port
https://github.com/nikolaydubina/go-hackers-delight (MIT, one file per book section, active 2026-11; checked 2026-11-12). Teaching write-up:
`../../Learning/Bitwise.md` PART 15. Every formula named below was checked against a naive per-bit
oracle (2,000,000 random int32 + edge words, Node 26.8.2, 0 mismatches). Nothing here is timed, nothing
shipped changes, and none of it is a PROPOSAL.

Already on record elsewhere (not repeated): no `prevSet` / `lastSet`, `size` is a full popcount, bulk ops
rebuild the whole summary (lite-loglogn RESEARCH 15).

- **L1 `forEach` re-enters `nextSet` once per set bit.** `forEach` is
  `for (i = firstSet(); i !== -1; i = nextSet(i + 1))` (O1.js:4191-4193). Each step repeats `nextSet`'s
  input guard, rebuilds the `0xFFFFFFFF << (from & 31)` mask and re-reads the word. The Bitwise.md 12.2 loop
  stays inside the word and touches the summary only to find the next non-empty word:

  ```
  w = words[iw]
  while (w !== 0) { fn((iw << 5) + ctz(w)); w &= w - 1 }
  ```

  The same applies to `[Symbol.iterator]`.
  - Hypothesis: fewer operations per set bit on dense words.
  - Risks: a callback that mutates the set mid-scan (today it sees each step's live state; a word-local copy
    would not), and the HOISTED-callback zero-alloc contract.
  - STATISTICAL claim: interleaved A/B with an A/A and a must-fail control, at densities 1%, 50% and 99%.
- **L2 `rank(i)` / `select(k)` port.** FastBit32 already has a verified word `rank` and `select` (a 5-step
  popcount descent). On BitSet, `rank` is O(words) without a directory; lite-o1 RankSelect is the directory.
  A port is a feature decision (consumer-gated, like FastBit1024's tier-2 parity), not a speedup.
- **A carry-save array popcount does not fit `size`.** It would speed an O(words) popcount, but keeping an
  incremental count (FastBit1024 keeps `_n`) makes `size` O(1). That is the fix the earlier review points at.
- **The Go port's own benchmarks agree with Bitwise.md 12.10.** On its arm64 run, the plain or built-in
  version beat the book's trick for leading zeros and for division by small constants. A book trick is a
  candidate for a measurement, not a speedup.

---

## 15. Bitcoin Core bitset.h intake for BitSet (2026-11-12) -- gaps in the fuzz, three read-only relations

Source: Bitcoin Core `src/util/bitset.h` (528 lines) and `src/test/fuzz/bitset.cpp` (318 lines), MIT, read from
bitcoin/bitcoin master on 2026-11-12. (The link offered was kerrigan-network/kerrigan, a Dash-derived coin: it has
NO bitset.h -- 404, and no match in its 4,875-file tree. The description fits Bitcoin Core's cluster-mempool
bitset.) Nothing here is timed; nothing shipped changes; none of it is a PROPOSAL.

Design and method notes: lite-loglogn RESEARCH 20 (lead CIDF).

- **The current BitSet fuzz (test/BitSet.test.js:214) is narrower than the method there.**
  - It uses ONE live set, three mutators (set / unset / toggle) and N = 4096, a multiple of 32, so the partly
    used last word is never fuzzed.
  - It checks popcount + firstSet only every 8,192 ops (firstSet via `Math.min(...oracle)`), then one final walk.
  - `nextSet(from)` from arbitrary points, `setAll`, `clear` and the bulk ops are NOT in the stream. The bulk
    ops are tested separately on random pairs, so a summary rebuilt by `and` and then mutated by `unset` is
    never exercised in sequence.
  - Aliasing (`a.and(a)`, `a.xor(a)`) is not tested. By reading, `and` / `or` / `xor` / `andNot` loop
    `w[i] op= o[i]` and then rebuild, so self-aliasing looks safe. Pin it with a test anyway.
  - Landed: A3 (2026-11-18, test-only, fe6848e) -- test/BitSetGaps.test.js, plus the stream gaps in
    test/BitSetCidf.test.js; see CHANGELOG [1.12.1].
- **Three read-only relations BitSet lacks:** `isSubsetOf(other)`, `intersects(other)`, `equals(other)`. Today a
  caller must copy and run a mutating bulk op.
  - All three exit early.
  - With the summary they can beat Bitcoin's linear scan: `intersects` can AND the top summary words first and
    descend only where both sides are non-empty.
  - FastBit32 has the one-word forms (`isSubsetOf`, `hasAll`, `hasAny`).
  - Consumer-gated, like the rest of the tier-2 parity list.
- **The iterator corroborates section 14 L1.** Bitcoin's iterator stays inside the word (`v &= v - 1`, then
  ctz) and touches the next word only when this one is exhausted: the same shape as the `forEach` lead. This is
  corroboration, not a measurement.

---

## 16. lite-fastbit32 1.6.x intake for BitSet (2026-11-12) -- four API leads, two test leads, all UNMEASURED

Source: `../LiteFastBit32` at 1.6.1 plus its `[Unreleased]` (CHANGELOG `[1.6.0]` / `[1.6.1]`, FastBit32.js,
RESEARCH sections 20-22), read 2026-11-12. Already on record and not repeated here: ROADMAP section 10 Q1
(`firstClear` / `nextClear`), section 11 P4-P6 + Q2 (`_s4` root, O(1) `size`, summary-guided bulk ops,
`lastSet` / `prevSet`), sections 14 L1-L2 and 15 above. Nothing here is timed, nothing shipped changes, and
none of it is a PROPOSAL: leads 16.1-16.4 add public API to a closed member, so each needs a research burst
and a ruled PROPOSAL before any planner pass; 16.5-16.6 are test-only.

- **16.1 Counted relations: `intersectionSize` / `unionSize` / `differenceSize` (FastBit1024 1.6.0).**
  - Today a BitSet caller copies into a scratch set (`scratch.clear().or(a)`, see 16.2), runs a mutating `and` /
    `or` / `andNot`, then `popcount()`: four O(words) passes plus two summary rebuilds.
  - A read-only count is one pass. `intersectionSize` can also skip every word whose summary bit is empty on
    either side.
  - It answers section 15's `intersects(other)` as a count > 0, but without its early exit (`intersects` stops at
    the first common bit), so it does not replace it: FastBit1024 keeps both (`hasAny` exits early,
    `intersectionSize` walks every common non-empty word; its CHANGELOG `[1.6.0]`: "`hasAny` is RoaringSet's
    `intersects`, no alias").
  - Consumers: ECS query overlap counts, Jaccard similarity.
- **16.2 `copy(other)` / `clone()` (FastBit1024 1.6.0).**
  - BitSet has no copy; the workaround is `out.clear().or(src)` (as in GUIDE's `TimedBitSet.intersectInto`),
    which is two passes and a full summary rebuild.
  - A real `copy` is one `TypedArray.prototype.set` per array (`_w`, `_s1`, `_s2`, `_s3`) and needs no
    rebuild; with `_nbits` those are all the state BitSet keeps (O1.js:3776-3780). If ROADMAP section 11 P4 /
    P5 land, it also copies the `_s4` root and the `_n` count. `clone()` is the COLD allocating form.
  - Same capacity-match-or-throw contract as the bulk ops (`_matchOrThrow`, O1.js:4352).
- **16.3 `addRange(lo, hi)` / `removeRange(lo, hi)`, half-open (FastBit1024 1.6.0).**
  - BitSet can only fill or empty everything (`setAll` / `clear`). A range fill is two edge masks plus
    full-word stores in between.
  - The summary changes only where a word flips: `addRange` can only mark words non-empty, and
    `removeRange` can only mark them empty (every interior word that held a bit, plus an edge word that ends
    at 0).
  - Consumers: reserving an id block, marking a window. Not on any lite-o1 list before this.
- **16.4 `saveInto(out, offset)` / `loadFrom(src, offset)` / `imageLength` (FastBit1024 1.6.0).**
  - A snapshot into a caller-owned `Int32Array`: save games, worker hand-off, lite-signal's coming
    `snapshot` / `restore` (unverified as a consumer: its values are held by reference, so the fit would be a
    caller-side copy).
  - `loadFrom` must validate the whole image before its first write, including stray bits past `nbits` in the
    last word, and then rebuild the summary.
  - Open format question for the PROPOSAL: match FastBit1024's image layout, so each loads the other's (at
    `nbits <= 1024`), or keep a BitSet-only layout. Matching couples two packages to one format, by copy
    (zero-deps law), never by import. FastBit1024's header keeps the capacity in bits 0..10 and accepts
    1..1024 only (FastBit32.js:554-558, :948-949), so above 1024 bits BitSet needs a second header form
    either way.
- **16.5 Test lead: a pointer-compressed (`d8`) zero-GC lane.**
  - lite-o1's 0 B/op gates run on Node only. lite-fastbit32's FB64-PC burst (its RESEARCH 20.1) found one
    allocation that shows up only on a pointer-compressed engine (Chrome / Electron): FastBit64's bare
    `#lo; #hi;` fields started as undefined, generalized to Tagged, and boxed every store of an int32 outside
    [-2^30, 2^30) (11-24 scavenges per 1e6 ops on d8 in TurboFan, 0 on Node; REPORTED, its RESEARCH 20.1).
    `#lo = 0; #hi = 0;` makes them Double fields, written in place; `../LiteFastBit32/test/torture/d8-fb64.mjs`
    now gates it (CHANGELOG `[Unreleased]`, FB64-PC). `d8-loadfrom.mjs` found nothing in FastBit1024 (already
    Smi-first; 0 per 1e6), and at its old 1e5 window could not see one box per load. Its source rule since
    then: every numeric field starts as a Smi. What still boxes there, by design: an out-of-Smi int32 passed
    to, or returned from, a non-inlined call.
  - Candidates here, none bare (each is assigned in its constructor):
    - CuckooMap `_seed` / `_seed2` are int32 (`| 0`, O1.js:3194-3195) and are passed as an ARGUMENT to the
      module-level `_cuHash` by `_h1` / `_h2` (:3214, :3217): the call-boundary class above. They are Smis on
      Node, but on a 31-bit-Smi engine half of all int32 values are not, and the comment at :3181-3182 ("a
      tagged SMI, never a boxed HeapNumber") holds only for 32-bit Smis. The strongest candidate.
      (Fixed in 1.14.0: `_cuHash` is gone. LEDGER.md B1 names all three causes.)
    - RandomSet, AliasTable and Reservoir keep their RNG word as a uint32 in a plain field (`this._s = seed >>> 0`,
      O1.js:1030, :4499, :6170; AliasTable and Reservoir also `_seed`, :4498, :6169). The default seed
      `0x9e3779b1` is above 2^31, a non-Smi on every engine, so Node's torture lanes already drive these fields
      with non-Smi values (test/torture.mjs:548, :918, :1078, at 0 B/op). Only the [2^30, 2^31) band is new on a
      pointer-compressed engine.
  - Whether any of these allocates under pointer compression is UNMEASURED. The lane would answer it; port
    the harness shape from lite-fastbit32, do not assume its result.
  - RESULT: the lane exists since 1.12.1 (`npm run torture:d8`). The RandomSet, AliasTable, Reservoir and BitSet
    windows are gated at <= 2 scavenges per 1e6 calls. CuckooMap does allocate there: a loop of `delete` + `set`
    on 1.13.3. Cause and evidence are in LEDGER.md B1 (the value RETURNED by `_cuHash` from a call V8 did not
    inline, not only the seed argument named above).
    FIXED in 1.14.0: all three causes are in LEDGER.md B1.
- **16.6 Test lead: a CIDF lane for BitSet, with FastBit1024 as a second implementation (lead CIDF: lite-loglogn
  RESEARCH 20, adopted by lite-fastbit32 RESEARCH 22).**
  - The oracle is CIDF's plain reference (a Uint8Array of bits). One seeded op stream runs through the reference
    and `BitSet(n)` at every n, and through `FastBit1024(n)` at n in {1, 31, 32, 33, 1023, 1024}. Compare every
    inspector after every op while n <= 256; above that, a rotating subset each op and everything every K ops
    (CIDF's rule): test / firstSet / nextSet / popcount, plus prevSet once Q2 lands. FastBit1024 names them
    has / lowest / nextSetBit / size / prevSetBit, and its domains differ (`has` throws on a bad index where
    `test` returns false; `nextSetBit` takes 0..capacity), so it is fed in-domain arguments only.
  - Q2 landed in 1.13.0 (2026-12-07); this lane was not extended: `prevSet` / `lastSet` are covered by
    test/BitSetB6a.test.js (exhaustive at every `from` 0..n-1 (from = n is in the 14-value bad-from lane) for n
    in {1, 31, 32, 33, 1023, 1024, 1025, 32769} over 8 set kinds + one-bit sets, plus n = 2^20 + 1 at the word /
    summary boundaries), not by the CIDF stream.
  - FastBit1024 has no in-place `and` / `or` / `xor` / `andNot`, so after each bulk op it is reloaded from the
    reference (`clear` + `add` per bit), never from BitSet (a reload from BitSet agrees with the bug).
  - What it adds over today: the op-stream fuzz (test/BitSet.test.js:214) runs only at N = 4096, so the partly
    used last word is covered only by fixed tests (:47 at N = 100, :125 at n in {1, 31, 32, 33, 70, 256}, :176
    at N = 777), never inside a sequence. It also puts bulk ops and single-bit edits in one stream, the gap
    section 15 names.
  - Limit: at n <= 1024 BitSet has <= 32 data words, so `_s1`, `_s2` and `_s3` are one word each
    (O1.js:3778-3780) and no summary climb in `_firstWordFrom` (:4243-4281) is reachable. Reference-only sizes
    must reach them: n = 1025 (the `_s2` climb), 32769 (`_s3`), 2^20 + 1 (the top loop).
  - lite-fastbit32 becomes a devDependency only (zero runtime deps unchanged).
  - Landed: A3 (2026-11-18, test-only, fe6848e) -- test/BitSetCidf.test.js; see CHANGELOG [1.12.1].

Not useful for lite-o1: SharedArrayBuffer acceptance, `FastBit64` itself (BitSet covers any width up to 2^25),
`BitMapper`, and the bit tricks in lite-fastbit32 RESEARCH 21 (its verdict: nothing to change; the unused
`x & (x + 1)` belongs to lite-logn's Fenwick tree).

## 17. B4 BitSet research burst (2026-12-06) -- RULED, B6a released 1.13.0 (2026-12-07)

**Asked (B4, one sitting; evidence `.handoff/archive/1.13.0/PROPOSAL-bitset.md`):** which of the leads in sections 14 / 15 / 16
(and ROADMAP Q2 / Q3 / Q4) become BitSet API, and in which order. Read-count tables: PROPOSAL section 4
(R0 oracle, R1.1 relations, R1.2 reverse cursor; DETERMINISTIC counts, one quiet run, node v26.8.2). The verbatim
rulings: PROPOSAL section 7. Quote read counts only as section 4 states them.

**Outcome per Q-id (maintainer, 2026-12-06):**
- Q-REL: `intersects` / `isSubsetOf` / `equals`, early exit, summary-guided. RELEASED 1.13.0 (B6a, c78f371 + 855604a).
- Q-CNT: all four counts (`intersectionSize`, `unionSize`, `differenceSize`, `symmetricDifferenceSize`). RELEASED 1.13.0.
- Q-CAP: a non-BitSet or a capacity mismatch throws RangeError [lite-o1], like the bulk ops. RELEASED 1.13.0.
- Q-REV: `lastSet()` / `prevSet(from)`, `from` inclusive, any bad `from` returns -1, never throws. RELEASED 1.13.0.
- Q-L1: keep today's forEach (the word-local rewrite is a behaviour change, PROPOSAL section 4). Closes 14 L1.
- Q-CLEAR: `firstClear` / `nextClear` stay HELD (ROADMAP Q4; needs a named slot-allocator consumer).
- Q-COPY / Q-RANGE / Q-IMAGE: copy + cold clone, `addRange` / `removeRange` (half-open), BitSet-only 'BS' image.
  RULED, NOT in B6a: they are B6b.
- Q-ORDER / Q-RELMAP: B6a now (MINOR 1.13.0, released 2026-12-07), then B5 (a patch: P2 + P4-P6), then B6b (a
  later MINOR). Supersedes the ROADMAP 2026-11-12 note "Q3 sits with P4-P6".

**Why summary-guided (PROPOSAL section 4, R1.1; element reads, flat / summary-guided, n = 2^20 + 1):**
intersects sparse-sparse 65,538 / 56, full-sparse 1,038 / 8; isSubsetOf sparse-full 65,538 / 308; equals
sparse-sparse 1,038 / 2. It is not free: intersects dense-dense reads 2 flat vs 8 guided (a fixed +6), and the
worst cases (disjoint, equal sets) read about 3.2% more. R1.2 worst-case reverse reads: prevSet 3 / 5 / 7 / 38,
lastSet 4 / 5 / 5 / 37 at n = 1025 / 32769 / 2^20 + 1 / 2^25.

**Earlier leads closed or moved:** section 15 relations = RELEASED 1.13.0; section 16.1 counts = RELEASED 1.13.0; section 14 L1 =
keep forEach; 16.2-16.4 (copy / ranges / image) = B6b; ROADMAP Q1 / Q4 clear-bit search = held. Section 16.6
(CIDF lane) landed earlier as A3 and is unchanged.

---

## 18. Knuth TAOCP 4A intake for BitSet (2026-12-14) -- no speedup; one recipe

Source: Knuth, The Art of Computer Programming, Volume 4A (Combinatorial Algorithms, Part 1), section 7.1.3 "Bitwise
tricks and techniques" and its answers, read by the lite-fastbit32 main session from the
maintainer's PDF. Read: pages 134-169, 186-197 (exercises) and 587-600 (answers); NOT read: pages 170-185, and
7.1.4 (BDDs) / 7.2 on. Ideas only, restated; nothing is copied. Nothing here is a PROPOSAL and no source file changed.
Formula checks: none needed here. KN2 below is a sketch and was not run; the lite-fastbit32 and lite-loglogn intakes
(their RESEARCH 24) hold the probes for the formulas they use.

- **No faster kernel for BitSet.** `firstSet` / `nextSet` / `lastSet` / `prevSet` already use the rightmost-bit and
  `clz32` forms. The book's other ways to find the top or bottom bit (masks, a de Bruijn multiply, Brodal's algorithm)
  are for machines without such an instruction.
- **The `forEach` ruling stands (section 17, Q-L1).** The remove-the-lowest-1 loop (formula 36) is the word-local rewrite
  already refused there as a behaviour change. The book adds no new mechanism.
- **Recipe KN2: reachability / transitive closure with one BitSet per node** (Algorithm R, page 159, which the book
  states for at most 64 nodes in one word). Sketch on the current API, NOT RUN:
  `u = todo.firstSet(); todo.unset(u); seen.set(u); todo.or(succ[u]); todo.andNot(seen)` until `todo` is empty.
  - O(words) per reached node, and 0 B/op by construction (every call is in place). Uses: job and dependency graphs,
    dirty propagation. lite-fastbit32 RESEARCH 24 has the one-word form.
  - Docs at most: a README / GUIDE recipe with a tested snippet, if a consumer or a docs batch wants it.
- **`firstClear` / `nextClear` stay held (Q-CLEAR).** The book works inside one word and has nothing on the second
  summary they need.

## 19. Knuth reading list intake (2026-12-14) -- one credit to fix, nothing to build

Source: a list of 48 Knuth titles, checked against this package by the maintainer's Learning session. Not reviewed,
not ruled. No source file changed.

- **TO DO (done in 1.14.0): the Reservoir credit is wrong.** The docs say "Vitter's Algorithm R". Vitter's own paper ("Random Sampling
  with a Reservoir", 1985, https://www.cs.umd.edu/~samir/498/vitter.pdf) says Algorithm R is due to Alan Waterman.
  Suggested wording: "Algorithm R (Alan Waterman; described by Vitter, 1985)". The algorithm does not change.
  - Sites at 6a892ff (grep `vitter`, any case; node_modules and .handoff not searched): README.md:3, :20, :1962;
    GUIDE.md:139; DEMO.md:83, :219; llms.txt:144, :1358; O1.js:6271 (comment); O1.d.ts:1099; package.json:5
    (description); decisions/0026-reservoir.md:1; benchmark/Matrix.mjs:264; demo/index.html:569, :1524, :1540;
    demo/kernels.mjs:1408; test/Reservoir.test.js:4; test/perf/PerfGate.test.mjs:2108.
  - Leave CHANGELOG.md:580 as history. The `vitter` keyword (package.json:67) can stay: people search for it.
  - O1.js is the main file, so even a comment edit changes its sha: do it in a unit that already touches O1.js.
- **No new member and no speedup** from the rest of the list. Two volumes that are not on it look more useful, from
  general knowledge and NOT read: Vol. 2 section 3.4 (random sampling, for Reservoir and AliasTable) and Vol. 3
  (sorting and searching).

## 20. Sampler PRNG quality (2026-12-14) -- two defects confirmed, two new, fixes compared

Source: Knuth Vol. 2, 3.4.1 and 3.6 (leads by the dispatcher), then this package's own enumeration. Probes are
repo-ignored: `.handoff/research/sampler-prng-2026-12-14/`. Proposal and rulings:
`.handoff/archive/1.14.0/PROPOSAL-sampler-prng.md`. Counts only; nothing timed. Figures below are from
`.handoff/archive/1.14.0/sampler-1140/evidence/doc-numbers.json` (2026-12-25, node v26.8.2, 1 run; old build 047d36ab),
with its ids.

- **AliasTable.** The accept word followed the column word by the multiplier 1664525, so within one column the accept
  words covered the range unevenly. Worst accept error, full period: about 0.95% at 2^16, 15% at 2^20, 60% at 2^22, 98%
  at 2^26 (OLD_N1_full_*). Rule learned: when one LCG word is conditioned on the one before it, judge the multiplier by
  the continued fraction of a / 2^32, not by its spectral score alone.
- **Reservoir.** A 32-bit state has ceil(k * 2^32 / (seen + 1)) accepting words. Past 2^32 items slots go dead one after
  another. No index formula on the 32-bit word alone can repair it: it needs a wider state or a limit.
- **Seeds.** Seeds were offsets on one orbit, so q and q + 1 mostly shared the first draw. `Date.now()` was as bad as a
  counter; a hash of the seed fixes that, but `Date.now()` still repeats within one millisecond.
- **Pairs.** Reservoir: no practical effect. RandomSet: the next draw depended strongly on the last one in large sets.
- **Best cheap form for AliasTable:** one advance of 1812433253, accept word = the same word times 0x9E3779B1. Both
  multipliers, and the link from the accept word to the next column, must be checked.
- **Lost:** one draw split in two (accept pattern of period 2^32 / n for n = 2^b), hashing the accept word (worst column
  is random-like), two words from one 32-bit state, a cap at 2^32 alone.

**Outcome (1.14.0).** RandomSet and AliasTable use one advance of 1812433253 per draw. The state word is int32 (`| 0`,
because a uint32 word passed to `Math.imul` allocates in Maglev code on Node), and the index is the product truncated
with `>>> 0`. AliasTable accepts with that word times 0x9E3779B1. Reservoir uses xoroshiro64*. Each constructor mixes
its seed with fmix32 and a constant of its own. Accept error now: about 0.090% at 2^20 and 0.32% at 2^22 (N1_b20,
N1_b22), about 4.2% at 2^26 (N1_b26, computed, not gated). See the amendments to ADR 0011, 0020 and 0026.

## 21. Contest library intake (2026-12-31) -- one lead for SparseTable: range minimum in O(n) space

Source: a list of contest and low-level C / C++ libraries, all in the Learning folder's `Resources.md` (2.1). Ideas
only, restated; nothing is copied. `maspypy/library`, where the lead was seen, has no licence. A LEAD, not a plan: not
reviewed, not ruled, nothing timed. No source file changed.

**The lead: blocks of 32, one mask per element.**
- **Today:** `SparseTable` keeps n x (floor(log2 n) + 2) Float64 slots (ADR 0018): 168 MB at n = 1e6.
- **Idea:** cut the array into blocks of 32. For each element keep a 32-bit mask of the positions in its block that can
  still be the minimum of a range ending there (the monotonic stack as bits). Build the sparse table over the block
  minimums only. A query takes the lowest mask bit at or after `l` in the first block, the same in the last block, and
  two overlapping table reads for the blocks between. No loop, so the query stays worst-case O(1).
- **Space:** 12 bytes per element + the small table. The build is O(n) + O((n / 32) log n).

| n | today | blocks of 32 | ratio |
|---|---|---|---|
| 1e3 | 0.09 MB | 0.01 MB | 6.5 |
| 1e4 | 1.20 MB | 0.14 MB | 8.4 |
| 1e5 | 14.40 MB | 1.50 MB | 9.6 |
| 1e6 | 168.00 MB | 15.75 MB | 10.7 |
| 2^26 | 15,032 MB | 1,174 MB | 12.8 |

- **Checked:** an own Python probe against a plain scan, min only: 1,081,495 queries, 0 wrong. Sorted, reversed,
  all-equal, few-value and random input, every range for n = 1 to 99, 127 to 129 and 160, random ranges for n up to
  6,000. At most 6 value or mask reads per query (today 2). The table above is computed, not measured.
  `.handoff/evidence/sparsetable-linear-2026-12-31/`.
- **Not known: the speed.** More work per query, far less memory touched. Compare per size and range width, as in the
  cache-tier curve (ROADMAP P3). Any timing run needs the maintainer's word.
- **A build must also settle:** `kind` = max; the sign of a tie between 0 and -0 (parity with today's `query`); masks
  kept as int32, because a uint32 word of 2^31 or more can be a heap number (LEDGER B2 and B4).
- **Fit:** an engine change to an existing member, so the closed roster stays at 21. ADR 0018 names an O(n)-space range
  minimum as a possible later member; its space figures, the README and the witness notes would change with this.
- **Consumer:** none found in the suite (grep of .js, .mjs and package.json, 2026-12-31). Reopen with a user who needs
  large tables, or on the maintainer's word.

**A smaller saving, separate from the above.** Level 0 of `_table` equals `_src`, so the source is stored twice. `at`,
`forEach` and the iterator could read level 0 instead: 8 bytes per element less (8 of 168 MB at 1e6), `query` unchanged.

**Looked at, not proposed:**
- Union-find with a difference per element (potentials): O(alpha(n)), would fit as an addition to `UnionFind`. No consumer.
- Union-find with undo: no path compression, so `find` is O(log n). Belongs in lite-logn.
- Sliding window open at both ends: amortized O(1) by rebalancing two stacks. `WindowFold` is first-in first-out. No consumer.
- Disjoint sparse table: O(1) query for any associative fold on fixed data, O(n log n) space. Prefix sums cover sums.
- Radix heap: pop is amortized O(log C), C = key width in bits. Not O(1).
- klib `khash` / `khashl`: expected O(1) only. `CuckooMap` has the worst-case lookup.

**Not read** (GitHub refused the folder listings): the data structure folders of ecnerwala, AtCoder, Neal Wu and
spaghetti-source; parts of maspypy and ei1333. Only the top level of `bqi343/cp-notebook` was seen.
