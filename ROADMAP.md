# lite-o1 -- post-1.0 roster roadmap (BitSet + AliasTable, then M16-M18)

Two BRIEF sessions extending `@zakkster/lite-o1` from thirteen members to fifteen
(BitSet 1.4.0, AliasTable 1.5.0 -- **both SHIPPED**), then a post-1.5 continuation
(M16-M18) from a second research sweep -- see **section 7** (M16 CoarseTimerWheel SHIPPED in
1.6.0; its settled calls are in `decisions/0022-coarsetimerwheel.md`). Modeled on `../BLUEPRINT_ROADMAP.md`
(the ecosystem's session-brief blueprint). Sourced from the 2026-09-22 RESEARCH.md
audits that REOPENED the post-1.0 queue.

**Why it exists.** The first three post-1.0 sessions SHIPPED (RingLog 1.1.0,
CuckooMap 1.2.0, SparseTable/StaticRMQ 1.3.0), and that backlog is exhausted.
The 2026-09-22 research audit -- run against the whole `@zakkster` O-notation
shelf -- found exactly two canonical, zero-GC, zero-overlap O(1) structures the
roster still lacks: a multi-word dense **BitSet** and a Walker / Vose **AliasTable**. Both
were vetted against every sibling package (section 1); neither duplicates a niche
another package owns. This roadmap turns those two RESEARCH.md rows into two full
pipeline sessions.

Unlike the blueprint (a bug-audit of three published packages with 33 reproduced
findings), this is a FEATURE roadmap: lite-o1 is healthy, its gates hold, and the
work is additive. So there is no "verified findings" section -- its place is taken
by the DESIGN CALLS each session must settle before coding (section 2), lifted
verbatim from RESEARCH.md so they are not a surprise at planning time.

| Session | Member | Version | Bound | State |
| --- | --- | --- | --- | --- |
| **M14** | **BitSet** (multi-word dense bitset) | 1.4.0 | O(1) worst-case per-bit; O(1) firstSet/nextSet via summary; bulk ops O(words) disclosed | SHIPPED |
| **M15** | **AliasTable** (weighted sampling: Walker's alias method, Vose's O(n) build) | 1.5.0 | O(1) worst-case sample (after O(n) build) | SHIPPED |
| **M16** | **CoarseTimerWheel** (near-unbounded approximate wheel) | 1.6.0 | O(1) worst-case, no cascade/no spike; approximate fire time < 8/62 (~12.9%) disclosed | SHIPPED (ADR 0022) |
| **M17** | **WindowFold / DABA-Lite** (general sliding-window aggregation) | 1.7.0 | O(1) worst-case push/evict/query (DABA-Lite) | SHIPPED (ADR 0023) |
| **M18** | **RankSelect bitvector** (cs-poppy class) | 1.8.0 | O(1) worst-case rank + O(1) select (after O(n) build) (select bound: see 1.11.2 note) | SHIPPED (ADR 0024) |
| **M19** | **EliasFano** (succinct monotone-sequence codec) | 1.9.0 | O(1) worst-case access (select bound: see 1.11.2 note) + data-dependent O(1)-typical/O(log n)-worst nextGEQ, ~2+log2(U/n) bits/elem, on the M18 rank/select layer | SHIPPED (ADR 0025; HOME resolved = lite-o1, lite-loglogn is DYNAMIC so it does not fit a static codec) |
| **M20** | **Reservoir** (Algorithm R streaming sampler) | 1.10.0 | uniform k-sample from an UNBOUNDED stream, worst-case O(1)/item | SHIPPED (ADR 0026; Algorithm R -- per-item worst-case O(1); L rejected as data-dependent; add()/get(), no sample(); clear() vs reset()) |
| **M21** | **WindowFoldUint32** (bitwise/masking window engine) | 1.11.0 | bitwise OR/AND/XOR sliding-window folds over Uint32 masks; DABA-Lite core | SHIPPED (ADR 0027; renamed from WindowFoldInt32 -> Uint32 lane; strict uint32 fail-closed, never coerced; CLOSES lite-o1 at 21) |

M14 is the 14th member, M15 the 15th. Suggested order (RESEARCH.md): **BitSet
first** (broadest reuse, easy win, mutable worst-case cohort), then **AliasTable**
(leans on the SparseTable static-member contract already SETTLED YES at 1.3.0).

---

## 0. Preflight -- member accounting (do this before appending #14)

lite-o1 is a SINGLE-FILE library: every member is a class appended to `O1.js`,
and each release touches the SAME fixed set of registration sites. Adding a
member means editing all of them in one pass, not one at a time -- a missed site
is how a member ships witnessed-but-unbenchmarked, or typed-but-untortured. Grep
the current member roster and confirm all thirteen sites agree BEFORE you append:

| # | Site | What a new member adds |
| --- | --- | --- |
| 1 | `O1.js` | the appended `export class <Member>` (+ any module-level `const` cap) |
| 2 | `O1.js` header comment | the member-count word ("thirteen" -> "fourteen") + roster list |
| 3 | `O1.js` `VERSION` | bump (one of three version sites) |
| 4 | `package.json` `version` | bump (site two) + `description` roster + `keywords` |
| 5 | `llms.txt` | API surface + version stamp (site three -- three-place sync) |
| 6 | `O1.d.ts` | the typed export |
| 7 | `test/types/o1.test-d.ts` | a type-level smoke of the new export |
| 8 | `test/<Member>.test.js` | the boundary + behaviour suite |
| 9 | `test/torture.mjs` | import + retention + 0 B/op hot-path phase |
| 10 | `test/witness.mjs` | witness + foil + flatness/ratio gate |
| 11 | `test/perf/PerfGate.test.mjs` | hot-op zero-alloc scenarios |
| 12 | `benchmark/Matrix.mjs` | `SUBJECTS` + foil map + dimension flags |
| 13 | `README.md` + `CHANGELOG.md` + `decisions/00NN-*.md` | the docs + the ADR |

The published metadata (`homepage` / `repository` / `bugs`) already points at
`PeshoVurtoleta/lite-o1` consistently -- verify it still does (the blueprint
found sibling packages cross-wired to `lite-scheduler`; confirm lite-o1 is clean
rather than assuming it). `npm pack --dry-run` must exclude `test/`, `benchmark/`,
`demo/`, and `decisions/`, and include only the six `files[]` entries.

**Read before you write.** Each session appends to files another session wrote.
Read `../lite-fastbit32/llms.txt` and `../lite-scheduler/llms.txt` (BitSet) and
the SparseTable ADR `decisions/0018-sparsetable.md` (AliasTable) at the session
start -- do not write a cross-package boundary claim or a static-member contract
from memory. That anti-hallucination habit is the whole point of the pipeline.

---

## 1. Shared law (holds across both sessions, every member)

Inherited from `CLAUDE.md` and the twelve ADRs before these two. Nothing here is
negotiable per session; it is the frame both briefs live inside.

1. **Zero runtime deps. `node:test` only. ASCII-only source** (U+00D7 `x` and
   U+00B5 excepted). `->`, `<=`, `>=`, "degrees" -- never the Unicode glyphs.
2. **Single PascalCase class appended to `O1.js`.** The prior thirteen members
   stay BYTE-IDENTICAL -- a new member is a pure append plus the header/VERSION
   bump. `sideEffects: false` holds; the member is tree-shakeable named export.
3. **Zero allocation on the hot path (0 B/op).** Bytes in a hot body, not
   instructions. Every guard added must be provably absent from the hot path
   (diff the method, or gate with the perf-gate scenarios).
4. **Fail closed on every unverified state. `null` is not zero.** Constructors
   throw `[lite-o1]` on bad input, thrown BEFORE any store is allocated so
   nothing half-built escapes. QUERIES never throw -- a bad key/index returns
   `false` / `undefined` / `-1`, the family value contract.
5. **The O(1) claim is PROVEN, not asserted.** Every member ships a witness
   (flat ops/ms across a geometric `n` sweep) against a deliberately-chosen foil
   that decays, gated by a falsifiable flatness floor + a min ratio. No gate
   output is a FAIL.
6. **Worst-case vs amortized is LABELED, and drives the max-single-op line.**
   Worst-case members (SparseSet, RingDeque, MinStack, RandomSet, FreqO1,
   TimerWheel, RingLog, SparseTable) wear NO max-single-op bar -- the flat line
   IS the claim. Amortized members disclose their worst single op and the witness
   prints its spike. BOTH new members are WORST-CASE -> neither wears a spike bar.
7. **Every gate must be provably able to fail.** The witness / torture / perf
   gates already carry control paths; a new member's gate is not "done" until a
   deliberately-broken variant exits non-zero.
8. **Pipeline: planner -> settle design calls -> coder -> reviewer -> qa.**
   Reviewer REJECTED goes back to coder, not forward. User commits/publishes;
   `/release <semver>` gate + card sync after, same as members 1-13.

The budget frontmatter is IDENTICAL in both briefs and never moves:
`gc_maxMajor: 0`, `gc_maxPauseMs: 2` (superseded by the D8 ruling 2026-11-18: the pause is measured and REPORTED, no bound), `alloc_bytes_per_op: 0`, `leak_cycles: 4096`.
lite-o1 has exactly one identity -- zero allocation and a witnessed flat constant
-- and neither number changes for a new member.

---

## 2. Design calls to settle FIRST (lifted from RESEARCH.md)

Each session opens by settling its calls on the record in a new ADR
(`decisions/0019-bitset.md`, `decisions/0020-aliastable.md`) BEFORE any code, the
same discipline the SparseTable session used to settle the static-member boundary.
RESEARCH.md already states the leaning for each; the session confirms or overturns
it with the user, then records it.

### BitSet (M14)

- **Capacity: FIXED, fail-closed (lean) vs growable.** Growth would pay an
  amortized realloc, breaking the worst-case-O(1) tier every other per-bit op sits
  in. Lean FIXED -- matches the whole worst-case cohort.
- **The firstSet/nextSet SUMMARY layer: SHIP it (lean) vs flat O(n/32) scan.** A
  two-level popcount hierarchy (~n/1024 extra words) keeps find-first WORST-CASE
  O(1) and is the differentiator over a raw `Uint32Array` + lite-fastbit32. Lean
  SHIP -- without it, firstSet is an O(words) scan and the member is just a wrapper.
- **Bulk set-algebra (`and`/`or`/`xor`/`andNot`, in place, O(words)): include
  (lean) vs defer.** They are the point of a bitset; O(words) is honestly
  disclosed (NOT part of the per-bit O(1) claim -- a disclosed co-headline, like
  SparseTable's O(n log n) build). Iteration = ascending set-bit indices.
- **NON-OVERLAP (the load-bearing boundary -- section 1 of RESEARCH.md 6).**
  BitSet is the MULTI-WORD, arbitrary-N structure. lite-fastbit32 stays the
  SINGLE-word 32-flag primitive; lite-scheduler's `FastBitScheduler` stays the
  bit-bucket scheduler. BitSet reuses fastbit32's branchless word-op idiom by
  DESIGN-PARITY only -- never a runtime dep (zero-deps law), exactly as
  SlotPool/NodePool borrow without depending. Cross-link both ways in the docs.

### AliasTable (M15)

- **Build-once IMMUTABLE (lean) vs a reweight/update-weight path.** Reweight is
  an O(n) rebuild -- disclose it as future work, ship immutable. This rides the
  SparseTable static-member precedent (ADR 0018): a static build-once member is
  admitted PROVIDED the query is a genuine O(1) family op and the build + space
  are disclosed co-headlines measured outside the per-op claim.
- **`sample()` returns an integer outcome index in [0, n).** The caller maps
  index -> payload; keeps the member zero-GC and numeric-only (no stored object
  refs, no GC roots).
- **PRNG: instance-local, deterministic** (mulberry32 / splitmix idiom), a `seed`
  arg with a fixed default, and `clear()` resets to the seed -- the seed
  discipline a seeded structure uses for reproducibility. [superseded 1.14.0: see ADR 0020 amendment]
- **Guards, typeof FIRST:** weights finite and `>= 0`, at least one strictly
  positive. Thrown before any table is built.
- **Cohort: WORST-CASE sample -> NO max-single-op line.** The O(n) build is the
  disclosed co-headline (exactly like SparseTable), not a hidden amortized cost.

---

## 3. Gates -- what "proven" means for each member (shared spec)

One member, five gates, all of which must ship a fail-path. The blueprint's
ten-tier torture layout is for greenfield packages; lite-o1 already has its
harness -- these two members EXTEND it in place (the SparseTable precedent), they
do not rebuild it.

### 3.1 The witness (`test/witness.mjs`)

Append a `build<Member>(n)` returning the warmed hot-op closure, a foil on the
identical sweep, and a printed table + a gated verdict line. Gates mirror the
existing members (flatness `>= 0.70` over the DRAM-resident window, min ratio
`>= 1.50x`); the exact numbers are the member's to measure and record in its ADR.

| Member | Witness hot op | Foil (the default a working programmer reaches for) | Foil class |
| --- | --- | --- | --- |
| BitSet | `test` (or `set`) -- flat ops/ms line | a `Set<number>` or boolean `Array` whose per-op throughput degrades with n (cache / box pressure) | cache-degrading |
| AliasTable | `sample` -- flat ops/ms line | a naive O(n) cumulative-scan sampler whose per-sample cost rises with n | TRUE O(n) |

AliasTable's foil is a full O(n) linear scan -> it collapses to the low bar (like
the RingLog / SparseTable linear-scan foils), not the gentler O(log n) heap foils
(BucketQueue / HTW). BitSet's foil degrades more gently (cache, not asymptotics),
so gate the ratio over a window large enough that the `Set`/`Array` cache and
boxing penalty is unambiguous, and say so in the ADR.

### 3.2 The torture gate (`test/torture.mjs`)

Add the member to the import and to two phases: (1) RETENTION -- churn instances
through `createLeakTracker`, `gc`, assert `tracker.size() -> 0` (a bitset / alias
table owns only its typed arrays, nothing external, so reclamation is the desired
outcome); (2) HOT PATH -- `measureAllocs` / `checkNoGc` over the steady op at
`maxMajor: 0`, `maxPauseMs` REPORTED (not gated; D8 ruling 2026-11-18), `0 B/op`, and an `arrayBuffers` delta of 0
across fill/reset cycles (no store is reallocated). BitSet's bulk ops are O(words)
but STILL 0 B/op -- they write into existing words, allocating nothing; torture
must prove that, since "O(words)" is a time claim, not an allocation one.

### 3.3 The perf gate (`test/perf/PerfGate.test.mjs`)

Zero-alloc scenarios for each hot op over a primed instance with a HOISTED
module-scope sink (the CuckooMap forEach-drain precedent), gated under
`--max-semi-space-size=4`. BitSet: `test-hit`, `set`, `unset`, `firstSet`,
`nextSet`, and one bulk `or` (proving the O(words) loop still allocates nothing).
AliasTable: `sample` (the only hot op), driven from a seeded instance.

### 3.4 The benchmark matrix (`benchmark/Matrix.mjs`)

Add each to `SUBJECTS`, its foil to the foil map, and its dimension flags. Foils:
BitSet -> a `Set<number>` (the fair, familiar default for a sparse-membership
set); AliasTable -> `scan-fold` style naive cumulative-scan sampler. The eight
dimensions apply as they do to SparseTable (a static-build member reports its
build + space as disclosed co-headlines, not folded into the per-op number).

### 3.5 The control (fail-path)

Every gate above ships a deliberately-broken variant that must exit non-zero: an
allocating op inside the witnessed loop; a firstSet that scans instead of using
the summary (must miss the flatness floor on a sparse high bitset); a
non-idempotent / unnormalized alias build (must fail the distribution check). If a
control passes, the gate is decorative.

### 3.6 The engine ROUTINE and the import audit (unit A9, 2026-12-08)

Tooling for both is the devDependency `@zakkster/lite-utils` `^1.4.1` (1.4.3 installed; `dependencies` stays empty and
none of it is in `files[]`). Call the released CLIs as `./node_modules/.bin/<name>`, require the `VERDICT <v>` line as
well as the exit code (`alloc-per-op` prints no `VERDICT` line: use its exit code 0 / 1 / 2), and read exit 2
(`NO-VERDICT`) as "no result": it never counts as a pass.

**Import audit -- `npm run audit:import` (DETERMINISTIC).** `test/audit/import.mjs` runs `import-audit` on `O1.js`
and proves the `"sideEffects": false` claim of package.json: importing the module leaves behind no changed global,
watched prototype or constructor static (record kind G), no open handle (H), no `process.env` key (E), no process
listener (L), no changed export of `node:fs` / `node:url` / `node:async_hooks` (M) and no invalidated V8 protector
cell (P). Exit 0 `VERDICT CLEAN`; exit 1 `VERDICT DIRTY` (a finding on `O1.js`) or `VERDICT CONTROL-FAILED`; exit 2
`VERDICT NO-VERDICT`. Four controls run after a CLEAN lane (the live file is never written; C0, C1 and C2 audit
copies in a temp dir, C3 is a refused call that imports nothing): C0 a byte-identical copy must read CLEAN; C1 a copy
that sets `globalThis.__liteO1 = 1` and C2 a copy that sets `Array.prototype.__x = 1` must each read DIRTY with that
finding named; C3 a refused tool call must read NO-VERDICT. A C0 / C1 / C2 control that reads NO-VERDICT makes the
whole run NO-VERDICT. The tool gives a verdict on node majors 24, 26 and 27 only; on any other major the run ends
NO-VERDICT (exit 2). Young GCs during the import are REPORTED and gate nothing.
What the tool does not detect is listed in lite-utils `llms.txt`, Known limits (its LEDGER #182).
Maintainer ruling 2026-12-08: it is its own script, outside `npm test` and NOT called by `npm run verify` (the
`npm run budget` precedent). It is required at every unit boundary that edits `O1.js` and at release prep: a DIRTY is
a blocker; a NO-VERDICT is reported and stays open, it is not a pass.

**ROUTINE for every engine session** (a unit that edits `O1.js`). Freeze the "before" build first. The coder then runs,
before vs after:
- the DETERMINISTIC gates: `npm run budget` (bytecode length per gated method; an OVER is a blocker unless the spec
  raises that limit on purpose, new limit + reason in the CHANGELOG), `npm run audit:import`, and the torture gate;
- REPORTED evidence for the reviewer brief, never a pass / fail: `deopt-diff` (file mode), `inlining-budget-diff`
  (driver mode; its ref / file modes are lite-signal-shaped), `alloc-per-op` A/B (one lane per touched method, a
  B/op table), and, since the devDependency moved to 1.4.x, `shape-diff` and `code-size-diff`;
  `allocation-diff --zero` is a second opinion for allocation leads only.
- `shape-diff --fn LIST before/driver.mjs after/driver.mjs`: did the shape instability of the named functions change
  (maps, elements kinds, field generalizations). Driver mode only; exit 0 SAME / 1 DIFF / 2 NO-VERDICT. A unit that
  ADDS fields (B1 `_stamp` / `_epoch`, B5 `_s4` / `_n`) also runs it with `--include-transitions`: by the tool's docs
  a constructor field add can read SAME / NO-VERDICT in default mode. Its documented blind spot: a single cold call
  (`Array.prototype.push(1.5)` once) emits no trace line, so two drivers that differ only by it read SAME.
- `code-size-diff --fn LIST before/driver.mjs after/driver.mjs`: native code bytes per tier for the named functions
  (default tiers on this node: turbo,maglev). Exit 0 SAME / 1 DIFF / 2 NO-VERDICT; the sizes are REPORTED. It sits
  beside `npm run budget`, which stays the DETERMINISTIC bytecode gate; a DIFF says the machine code changed, not why.
- Layout for both: one directory per side, each holding its own `driver.mjs` and its own `O1.js` (before = the frozen
  build, after = a copy of the edited file), the driver importing the LITERAL path `./O1.js`. One member per driver.
- Observed on a no-op pair (the frozen `O1.js` 464b2d47 on both sides, a CuckooMap driver; one run of each tool per
  configuration, node v26.8.2 (darwin-arm64, V8 14.6.202.34), lite-utils 1.4.3, 2026-12-08, host PRELIMINARY; logs
  in `.handoff/evidence/A9/`):
  - `has`, `delete`, `_evict`, driven by 400 rounds of fill / probe / half-delete on a map filled to 90% of its
    capacity: SAME on both tools (exit 0).
  - a target the driver never calls: NO-VERDICT on both (`no execution evidence` / `no compile ... never called`).
  - `clear` (24 B of bytecode; A9-time record -- clear's budget limit is 57 B since B1, test/budget/limits.json) read NO-VERDICT on both tools after 400 calls and again after 30,400 calls (no
    optimizing compile of its own); with `--v8-flags "--no-turbo-inlining --no-maglev-inlining"` it read SAME on
    both. A method that reads NO-VERDICT this way may therefore need those flags; sizes taken with them are not
    comparable with default-flag sizes (`has` turbo: 1468 B default, 2008 B with the flags).
  - one NO-VERDICT target makes the whole run NO-VERDICT, so a target that needs other flags goes in its own run.
  - a pair whose drivers reach the build by different relative paths (`./O1.js` vs `../before/O1.js`) read
    code-size-diff NO-VERDICT `moved`; hence the layout rule above.
  - `has` / `delete` / `clear` also exist in other members; with one member per driver no target read ambiguous.
    Methods named `get` / `set` were not probed (bytecode-budget drops them: node compiles functions of those names).

---

## 4. Session order

```
M14 (BitSet 1.4.0) --> M15 (AliasTable 1.5.0)
```

Strictly sequential, one concept per release, same cadence as members 1-13.
**BitSet first** -- it is a MUTABLE worst-case member in the mainstream cohort
(SparseSet / RandomSet), the broadest-reuse structure (visited sets, dirty masks,
replay windows, permission bitmaps), and the easier win: no new boundary to
settle beyond the fastbit32/scheduler non-overlap, which the audit already
resolved. **AliasTable second** -- it leans on the SparseTable static-member
contract (ADR 0018), so shipping BitSet first keeps a mutable member between two
that could otherwise blur the "is this a static or mutable member" question in the
reader's mind, and lets AliasTable cite a settled precedent rather than re-argue
it.

Neither blocks the other's DESIGN, but the version line is linear (1.4.0 -> 1.5.0)
and each is a full pipeline session with its own `/release`.

---

## 5. The briefs

===============================================================================
# M14 -- lite-o1 v1.4.0 -- BitSet (multi-word dense bitset)
===============================================================================

```markdown
---
package: "@zakkster/lite-o1"
version_target: 1.4.0
status: planned
member_index: 14
cohort: worst-case            # no max-single-op line
gc_maxMajor: 0
gc_maxPauseMs: 2            # superseded 2026-11-18 (D8): REPORTED, no bound
alloc_bytes_per_op: 0
leak_cycles: 4096
peers: ["@zakkster/lite-gc-profiler", "@zakkster/lite-leak", "@zakkster/lite-perf-gate"]
adr: decisions/0019-bitset.md
depends_on: []
blocks: [M15]
---

# lite-o1 -- the arbitrary-capacity dense bitset the roster lacks

PURPOSE
  The suite has integer-keyed SETS (SparseSet, RandomSet) but no DENSE bitset:
  a fixed-capacity structure over MANY Uint32 words (N >> 32) with worst-case
  O(1) per-bit test/set/unset/toggle, worst-case O(1) firstSet/nextSet via a
  two-level popcount summary, and O(words) bulk set-algebra disclosed as a
  co-headline. It is the canonical worst-case-O(1) membership/flag structure for
  visited sets, dirty masks, replay windows, and permission bitmaps at scale --
  a structure a working programmer otherwise hand-rolls over a raw Uint32Array
  and gets the O(n) firstSet scan wrong.

  NON-OVERLAP is load-bearing and settled by the 2026-09-22 audit: this is the
  MULTI-WORD structure. lite-fastbit32 stays the SINGLE 32-flag word;
  lite-scheduler's FastBitScheduler stays the bit-bucket scheduler; lite-o1's own
  BucketQueue stays the priority queue. BitSet is membership/flags only and must
  never drift into scheduling.

SETTLE FIRST (write decisions/0019-bitset.md BEFORE coding)
  - FIXED capacity, fail-closed (recommended) -- growth pays an amortized
    realloc and would break the worst-case tier.
  - SHIP the firstSet/nextSet summary layer (recommended) -- a two-level popcount
    hierarchy (~n/1024 extra words) that keeps find-first worst-case O(1). This
    is the differentiator; record the exact summary geometry (word count,
    fan-out) and why it stays O(1).
  - INCLUDE bulk and/or/xor/andNot, in place, O(words) (recommended) -- disclosed
    as a co-headline, NOT part of the per-bit O(1) claim.
  - Record the fastbit32 relationship explicitly: DESIGN-PARITY on the branchless
    word ops, ZERO runtime dependency. Cite the SlotPool/NodePool precedent.

TASKS
  - Append `export class BitSet` to O1.js after SparseTable. Constructor takes a
    bit-capacity; allocate `Uint32Array(ceil(cap/32))` words + the summary
    layer's words. A `BITSET_MAX_BITS` module const bounds capacity so word and
    summary indices stay in SMI/Uint32 range (the SparseTable MAX_LEN precedent).
  - Per-bit ops, all worst-case O(1), all bounds-guarded to a value contract:
      test(i) -> boolean      (out-of-range -> false, never throws)
      set(i) / unset(i) / toggle(i) -> this   (out-of-range -> throw [lite-o1])
    Decide and DOCUMENT which ops throw vs return-false on a bad index, matching
    the family split (queries never throw; mutators fail closed).
  - firstSet() / nextSet(from) -> index | -1, worst-case O(1) via the summary
    (a top-level word points at the first non-empty group; ctz32 within). -1 is
    the "no more set bits" sentinel (never throws).
  - Bulk set-algebra between two SAME-capacity bitsets, in place, O(words):
    and/or/xor/andNot, each asserting capacity match (fail closed on mismatch).
    Each MUST update the summary consistently (or recompute it) -- a stale
    summary after a bulk op is a silent firstSet corruption.
  - popcount() (O(words), disclosed), clear() / setAll() (reset in O(words)),
    forEach(fn) / [Symbol.iterator]() over ascending set-bit indices, alloc-free.
  - Bump: O1.js header member-count ("thirteen" -> "fourteen") + roster list +
    VERSION to 1.4.0; package.json version + description + keywords; llms.txt.
  - O1.d.ts + test/types/o1.test-d.ts: the typed export.
  - test/BitSet.test.js: the boundary + behaviour suite (see ASSERTIONS).
  - Extend torture, witness, perf gate, and benchmark Matrix per section 3.
  - README section (blueprint spine) + CHANGELOG 1.4.0 + the ADR.

HOT PATH
  test/set/unset/toggle are `words[i >>> 5]` + a mask op -- one load, one store,
  no branch beyond the range guard, no allocation. firstSet/nextSet touch the
  summary word then one data word (clz32/ctz32) -- worst-case O(1), never a scan.
  Prove the per-bit ops are branchless past the guard by diffing the method; the
  perf gate asserts 0 B/op. Bulk ops are O(words) BUT still 0 B/op -- they write
  into existing words; the torture gate must prove the allocation claim
  separately from the time claim.

ASSERTIONS
  - test/set/unset/toggle round-trip across word boundaries: bit 31, 32, 33, the
    last bit, and one past capacity (guarded per the recorded policy).
  - firstSet on an empty set -> -1; on a set with one high bit -> that index;
    nextSet walks every set bit in ascending order and terminates at -1.
  - firstSet is worst-case O(1): on a bitset with a single bit set at the TOP of
    a large capacity, the witness flatness holds (a scanning impl would fail it
    -- that is the T9 control).
  - Bulk and/or/xor/andNot match a bit-by-bit reference over random pairs;
    firstSet after each bulk op agrees with a fresh scan (summary stays coherent).
  - Capacity-mismatch bulk op throws [lite-o1]; a bad constructor arg (0, -1,
    2.5, NaN, > BITSET_MAX_BITS) throws before any store is allocated.
  - forEach / iterator yield ascending set-bit indices, alloc-free, and agree
    with popcount().
  - Witness: BitSet `test` flatness >= gate over the sweep; the Set/Array foil
    decays; ratio >= gate. Numbers recorded in the ADR.
  - torture "ok": tracker.size() -> 0; 0 B/op on per-bit AND bulk ops;
    arrayBuffers delta 0 across cycles. Perf gate green under semi-space cap.
  - The prior thirteen members diff BYTE-IDENTICAL (a pure-append diff).
  - npm pack --dry-run excludes test/ benchmark/ demo/ decisions/.

NON-GOALS
  No growable capacity. No runtime dependency on lite-fastbit32 or lite-scheduler
  (design-parity only). No scheduling / priority semantics -- membership + flags
  only. No object/string element storage -- pure bit indices.

DONE WHEN
  BitSet appended and exported; per-bit ops worst-case O(1) and 0 B/op; firstSet
  /nextSet O(1) via a shipped summary; bulk ops O(words) and 0 B/op; witness flat
  with a decaying foil; torture "ok"; ADR records the four settled calls and the
  fastbit32/scheduler non-overlap; prior members byte-identical; /release 1.4.0 clean
```

===============================================================================
# M15 -- lite-o1 v1.5.0 -- AliasTable (weighted sampling: Walker's alias method, Vose's O(n) build)
===============================================================================

```markdown
---
package: "@zakkster/lite-o1"
version_target: 1.5.0
status: planned
member_index: 15
cohort: worst-case-static     # no max-single-op line; O(n) build is a disclosed co-headline
gc_maxMajor: 0
gc_maxPauseMs: 2            # superseded 2026-11-18 (D8): REPORTED, no bound
alloc_bytes_per_op: 0
leak_cycles: 4096
peers: ["@zakkster/lite-gc-profiler", "@zakkster/lite-leak", "@zakkster/lite-perf-gate"]
adr: decisions/0020-aliastable.md
depends_on: [M14]
blocks: []
---

# lite-o1 -- O(1) WEIGHTED sampling, the complement to RandomSet

PURPOSE
  RandomSet draws UNIFORMLY at random in O(1). Nothing in the suite draws by
  WEIGHT. Walker's alias method with Vose's O(n) build is the answer: an O(n) build produces two flat
  typed arrays (`_prob` Float64, `_alias` Uint32), after which each sample is one
  PRNG draw + one compare + one read -- worst-case O(1), independent of n and of
  the weight distribution. Loot tables, weighted load-balancing, Monte-Carlo,
  and procedural generation all reach for this and otherwise hand-roll an O(n)
  cumulative scan.

  It is the suite's SECOND static build-once member, and it rides the boundary
  precedent SETTLED YES at the SparseTable session (ADR 0018): a static,
  immutable member is admitted PROVIDED its query is a genuine O(1) family op and
  its build + space are DISCLOSED co-headlines measured outside the per-op claim.
  AliasTable cites that ADR rather than re-arguing the boundary.

SETTLE FIRST (write decisions/0020-aliastable.md BEFORE coding)
  - IMMUTABLE, build-once (recommended) -- no reweight path in 1.5.0; a reweight
    is an O(n) rebuild, disclosed as future work. Cite ADR 0018.
  - sample() returns an integer outcome index in [0, n) -- the caller maps
    index -> payload. This keeps the member numeric-only and zero-GC (no stored
    object refs, no GC roots).
  - PRNG is instance-local and deterministic (mulberry32 / splitmix idiom), a
    `seed` arg with a fixed default; clear() resets the generator to the seed.
    Record the exact PRNG and why (reproducibility, zero-alloc, no Math.random
    global-state coupling). [superseded 1.14.0: see ADR 0020 amendment]
  - Guards, typeof FIRST: every weight a finite number >= 0, at least one > 0.

TASKS
  - Append `export class AliasTable` to O1.js after BitSet. Constructor takes the
    weights (a numeric array / TypedArray) and an optional seed; validate every
    weight (typeof 'number' && finite && >= 0, typeof guarded FIRST so a Symbol/
    BigInt never coerces), require at least one positive, THEN build.
  - Build (Vose; the alias method is Walker's): normalize weights to n*p_i, partition into small (<1) and large
    (>=1) worklists over PRE-ALLOCATED index scratch (no per-step allocation),
    fill `_prob` (Float64Array(n)) and `_alias` (Uint32Array(n)). O(n), run ONCE
    at construction, EXCLUDED from the timed sample op. COPY the caller's weights
    into owned scratch during build -- a later mutation of the caller's array
    must not affect an already-built table (the SparseTable copy-not-reference
    discipline; fail closed on shared-mutable-state footguns).
  - sample() -> integer in [0, n): draw one PRNG value, pick a column, compare
    against `_prob`, return the column or its `_alias`. Worst-case O(1),
    zero-alloc, never throws.
  - at(i) / weightOf(i) style symmetry read if it helps inspection (O(1), never
    throws) -- optional, decide in the ADR. clear() resets the PRNG seed only
    (the table is immutable; there is nothing else to reset). NO mutators.
  - Bump: O1.js header member-count ("fourteen" -> "fifteen") + roster + VERSION
    to 1.5.0; package.json version + description + keywords; llms.txt.
  - O1.d.ts + test/types/o1.test-d.ts: the typed export.
  - test/AliasTable.test.js: boundary + distribution suite (see ASSERTIONS).
  - Extend torture, witness, perf gate, and benchmark Matrix per section 3.
  - README section (blueprint spine, DISCLOSING the O(n) build + 2n Float64/Uint32
    space as a co-headline) + CHANGELOG 1.5.0 + the ADR.

HOT PATH
  sample() is one PRNG step (a few integer ops on instance-local state) + one
  Float64 compare + one Uint32 read -- no branch on n, no allocation, no closure.
  The build is O(n) and cold; it runs once and says so. Prove sample() is 0 B/op
  in the perf gate and the witness; prove the build is excluded from the timed op
  (built outside the witness closure, the SparseTable precedent).

ASSERTIONS
  - Distribution: over a large sample count with a seeded PRNG, the empirical
    frequency of each outcome converges to its normalized weight within a stated
    tolerance. A DEGENERATE control (all weight on one outcome) samples only that
    outcome; a uniform weight vector matches RandomSet-style uniformity.
  - Determinism: two tables with the same seed and weights produce the identical
    sample sequence; clear() then re-sampling reproduces it exactly.
  - Guards: a NaN / Infinity / negative weight, an all-zero weight vector, an
    empty input, and a non-numeric element each throw [lite-o1] BEFORE any table
    is built. A since-mutated caller weights array does NOT change past samples
    (copy-not-reference proven).
  - sample() returns only indices in [0, n); never throws for any PRNG state.
  - Witness: AliasTable `sample` flatness >= gate; the naive O(n) cumulative-scan
    foil decays (a full O(n) foil -> collapses to the low bar); ratio >= gate.
    The build is measured OUTSIDE the timed op. Numbers recorded in the ADR.
  - torture "ok": tracker.size() -> 0; 0 B/op on sample; arrayBuffers delta 0
    across build/clear cycles. Perf gate green under semi-space cap.
  - The prior fourteen members diff BYTE-IDENTICAL (a pure-append diff).
  - npm pack --dry-run excludes test/ benchmark/ demo/ decisions/.

NON-GOALS
  No reweight / update-weight path (disclosed future; a rebuild is O(n)). No
  payload storage -- sample() returns an index, the caller owns the mapping. No
  max-single-op line (worst-case sample; the O(n) build is the disclosed
  co-headline). No global Math.random coupling -- instance-local seeded PRNG only.

DONE WHEN
  AliasTable appended and exported; sample() worst-case O(1) and 0 B/op; build
  O(n), copy-not-reference, excluded from the timed op; distribution converges
  under a seeded PRNG; witness flat with a decaying O(n) foil; torture "ok"; ADR
  records the settled calls and cites the ADR 0018 static-member precedent; prior
  members byte-identical; /release 1.5.0 clean
```

---

## 6. How to run it

In order, `status: planned -> shipped` after each `/release`. Author the brief
in the package, then `Use the planner subagent on the brief`, settle the design
calls with the user and write the ADR, then coder -> reviewer -> qa, then
`npm run verify` (test + types + torture + witness + perf), then `/release`.

The budget frontmatter is identical in both -- lite-o1 has one identity (zero
allocation, a witnessed flat constant) and neither number moves for a new member.

### The habit this roadmap is built around

Every registration site in section 0 is a place a member can ship half-wired: a
witness with no benchmark foil, a typed export with no torture phase, a README
paragraph the ADR contradicts. Before calling a member done, grep the roster word
across all thirteen sites and confirm the new member appears in every one. The
SparseTable session is the template -- read `decisions/0018-sparsetable.md` for
what a complete static-member landing looks like, and (for BitSet) read the
sibling `llms.txt` files rather than writing the non-overlap boundary from memory.

### If you only do one

**BitSet.** It is the broadest-reuse structure of the two (visited sets, dirty
masks, replay windows, permission bitmaps), a mutable member in the mainstream
worst-case cohort, and the easier win -- its only real boundary (the
fastbit32/scheduler non-overlap) was already resolved by the 2026-09-22 audit.
AliasTable is the more specialized draw and it depends on BitSet only for version
ordering, so it can follow whenever the weighted-sampling niche is wanted.

---

## 7. Post-1.5 continuation (M16-M18) -- the second research sweep

BitSet (1.4.0) and AliasTable (1.5.0) SHIPPED, exhausting sections 1-6. A SECOND
research sweep (2026-09-22, vs the whole @zakkster O-notation shelf and Linux/IBM/
adopted implementations) queued three more members and CLOSED two roadmap items.
Same cadence: one concept per release, ADR + design-calls settled with the user
BEFORE code, `/release` gate + card sync after. Each is a full pipeline session.

### Closed by the sweep (NOT lite-o1 members -- recorded so they are not re-proposed)

- **SlotPool -- REJECTED (ADR 0021).** The generational-handle free-list is owned by
  `@zakkster/lite-arena` (a component-free `Arena` IS a slot pool); a lite-o1 SlotPool
  would fork it, which the family LAW forbids. Members needing pooling keep private
  purpose-fit pools (FreqO1, TimerWheel). Closes ADR 0003's open deferral.
- **The "unbounded / hashed wheel" roadmap item -- ANSWERED by M16.** The classic
  hashed-with-rounds wheel (Netty) is expected-O(1)/worst-case-O(n) on drain -- rejected
  as dishonest for a proven-flat suite. M16 ships the honest Linux-4.8 non-cascading
  design instead; unbounded + EXACT deadlines route to a `lite-logn` heap.
- **LRU / SIEVE / cache eviction -> `@zakkster/lite-lru`** (a 13-policy `LiteCache<K,V>`
  family already owns these). **Frequency/cardinality sketches (HLL/Count-Min/...) ->
  the proposed `@zakkster/lite-sketch` sibling.** Neither is lite-o1's niche.

### M16 -- CoarseTimerWheel (1.6.0) -- SHIPPED (ADR 0022)

Settled calls in `decisions/0022-coarsetimerwheel.md`.
The near-unbounded THIRD timing wheel: Linux-4.8-style non-cascading coarse-bucket
wheel, worst-case O(1) with NO cascade spike (NO max-single-op line -- the honest
difference from HierarchicalTimerWheel). Trade is PRECISION not complexity: approximate
fire time, bounded one-sided-late (< 8/62 (~12.9%), L0 exact; corrected in 1.11.3) -- the disclosed co-headline. 9
levels x 64 buckets, MAX_DELAY = 62 x 2^24 (~0.97 x 2^30, the Linux WHEEL_TIMEOUT_MAX
phase margin), strict never-early round-up-then-verify select, 18-word non-empty-bucket
bitmap, exposes `peekNext()` + `fireTimeOf()`.

===============================================================================
# M17 -- lite-o1 v1.7.0 -- WindowFold / DABA-Lite (general sliding-window aggregation)
===============================================================================

PURPOSE
  The suite tracks a sliding-window MIN or MAX (MonoDeque, one frozen extreme) and a
  stack-lifetime min/max (MinStack), but has NO general FIFO-window aggregator for an
  ARBITRARY associative operator (sum, product, mean/variance, min+max together,
  bitwise-or, gcd). SWAG (sliding-window aggregation) needs only associativity; the
  monotonic-deque discard trick is specific to idempotent order-dominating operators
  and does not generalize. DABA-Lite (De-Amortized Banker's Aggregator; Tangwongsan,
  Hirzel, Schneider -- IBM Research, arXiv:2009.13768; IBM/sliding-window-aggregators)
  is WORST-CASE O(1) push/evict/query for any monoid in n+2 space -- the more
  distinctive claim (lite-o1 already ships an amortized MonoDeque). Feeds lite-charts
  rolling stats / min-max bands / rolling stddev, lite-audio RMS + peak-lookahead
  envelopes, and telemetry windowed counters.

SETTLE FIRST (write decisions/0023-windowfold.md BEFORE coding)
  - DABA-Lite (worst-case O(1), n+2 space) vs two-stacks (amortized O(1), simpler to
    render zero-GC) -- lean DABA-Lite (worst-case is the rarer, more defensible claim
    beside the amortized MonoDeque; ship two-stacks only if the de-amortization proves
    not worth the bookkeeping in a numeric SoA). Whichever ships, LABEL it honestly.
  - Operator = a FROZEN NUMERIC ENUM chosen at construction (the MonoDeque frozen-kind
    pattern): SUM, PRODUCT, MIN, MAX, MINMAX (pair, two lanes), COUNT, SUMSQ (+ SUM ->
    mean/variance), AND, OR, XOR, GCD. Each an inlined branch-free combine over
    TypedArray lanes with a compile-time identity constant. NO JS-callback combine (it
    allocates / deopts and breaks 0 B/op). Decide the exact operator set.
  - Empty-window query returns the operator identity or a sentinel (fail closed).
  - Capacity FIXED, fail closed (the whole worst-case cohort). typeof-first guards.

TASKS (all registration sites, per section 0 accounting)
  - Append `export class WindowFold` to O1.js after CoarseTimerWheel + any operator-enum
    const. Bump header "sixteen" -> "seventeen" + roster + VERSION 1.7.0; package.json
    version + description + keywords; llms.txt (Version + surface + design bounds).
  - O1.d.ts + test/types/o1.test-d.ts; test/WindowFold.test.js (see ASSERTIONS).
  - Extend torture, witness, perf gate, benchmark Matrix (it is MUTABLE -- churn workload
    applies, unlike the static members). README (blueprint spine) + GUIDE + CHANGELOG + ADR.

HOT PATH
  push / evict / query are a bounded number of `combine` calls (DABA-Lite: <= 2 per op)
  over fixed TypedArray lanes -- no branch on window size, no allocation, no closure.
  Prove 0 B/op in the perf gate; witness `query` flat vs an O(W) rescan foil.

ASSERTIONS
  - Correctness vs a naive O(W) recompute over random push/evict traces, for EVERY
    shipped operator (SUM/MIN/MAX/MINMAX/SUMSQ/AND/OR/XOR/GCD/PRODUCT).
  - DABA-Lite: push/evict/query do a BOUNDED number of combines independent of window
    size -- max-op/median-op ratio stays bounded (a two-stacks build discloses the O(W)
    flip spike instead; the label must match the build).
  - Empty-window query returns the operator identity; a non-associative misuse is not
    silently accepted (typeof-first numeric guards).
  - torture "ok": tracker.size() -> 0; 0 B/op on push/evict/query; arrayBuffers delta 0.
  - witness: `query` flatness >= 0.70; the O(W)-rescan foil decays; ratio >= 1.5x.
  - The prior sixteen members diff BYTE-IDENTICAL (a pure-append diff).
  - npm pack --dry-run excludes test/ benchmark/ demo/ decisions/.

NON-GOALS
  No JS-callback operator (breaks 0 B/op). No arbitrary-index / out-of-order window
  (that is FiBA, O(log d), or lite-logn Fenwick/segment tree -- O(log n) mutable range).
  No non-associative "operators". No growable capacity. No payload storage.

DONE WHEN
  WindowFold appended + exported; push/evict/query O(1) (labeled worst-case for
  DABA-Lite) and 0 B/op; the frozen operator enum correct vs a naive recompute; witness
  flat with an O(W)-rescan foil; torture "ok"; ADR 0023 records the DABA-Lite-vs-two-stacks
  call + the operator set + the MonoDeque/MinStack/SparseTable/Fenwick non-overlap; prior
  members byte-identical; /release 1.7.0 clean.

===============================================================================
# M18 -- lite-o1 v1.8.0 -- Rank/Select bitvector (cs-poppy class)
===============================================================================

PURPOSE
  BitSet has popcount O(words) and firstSet/nextSet, but NOT O(1) `rank1(i)` (count of
  set bits in [0, i)) nor O(1) `select1(k)` (position of the k-th set bit). A static
  build-once popcount-directory index over an immutable bitvector delivers both:
  worst-case O(1) rank and O(1) select (with a sampling layer), at ~3-6% index overhead
  (cs-poppy; Zhou-Andersen-Kaminsky). The canonical succinct primitive under FM-indexes,
  Elias-Fano, and compressed posting lists -- adopted by SDSL, Facebook folly, and
  bioinformatics tooling. Fits lite-o1's STATIC-member honesty contract (decisions/0018):
  query worst-case O(1) zero-alloc; the O(n) build + index space a disclosed co-headline;
  NO max-single-op line.

SETTLE FIRST (write decisions/0024-rankselect.md BEFORE coding)
  - THE ROUTING CALL (confirm with the user): build Rank/Select in lite-o1 (pure
    worst-case O(1) -- lite-o1's flat-line identity) and have `lite-loglogn` RE-ADOPT it
    as substrate (never fork -- lite-loglogn's RESEARCH lists RankSelectBits Tier-3 +
    EliasFano Tier-2). Confirm before code so lite-loglogn does not duplicate it.
  - Index geometry: cs-poppy 4-level popcount directory (512-bit basic blocks) vs SDSL
    rank_support_v (~25%) / v5 (~6.25%) -- lean cs-poppy (~3-6%, near-succinct). Record it.
  - `select` ships a GENUINE O(1) sampling layer vs rank + binary-search (lean: ship the
    sampling layer -- true O(1) select is the differentiator; rank+bsearch is O(log n)).
  - Immutable build-once: source bits COPIED in; NO mutators; rebuild to change. Queries
    (rank/select/access) never throw on a bad index (return 0 / -1 / undefined); the
    constructor fails closed on bad length / non-integer capacity.
  - Elias-Fano is a FOLLOW-ON (O(1) access on top of this select), home TBD -- NOT M18.

TASKS (all registration sites, per section 0 accounting)
  - Append `export class RankSelect` (name TBD -- RankSelect / BitRankSelect) to O1.js
    after WindowFold + any BITVEC_MAX const. Bump header "seventeen" -> "eighteen" +
    roster + VERSION 1.8.0; package.json; llms.txt.
  - O1.d.ts + test/types/o1.test-d.ts; test/RankSelect.test.js (see ASSERTIONS).
  - Extend torture, witness, perf gate, benchmark Matrix (STATIC -- like SparseTable /
    AliasTable, NOT in the churn workload set). README + GUIDE + CHANGELOG + ADR.

HOT PATH
  rank(i) = directory reads + one masked popcount of the target word (Math.clz32 /
  popcount machinery shared with BitSet) -- worst-case O(1), zero-alloc. select(k) =
  a sample-table lookup + a bounded in-block scan -- worst-case O(1). Prove 0 B/op in
  the perf gate; witness `rank` flat vs an O(words) popcount-scan foil.

ASSERTIONS
  - rank1(i) matches a naive prefix-popcount for all i over random bitvectors; rank1(0)=0;
    rank1(length)=popcount. select1(k) returns the k-th set bit for all valid k, and -1
    past popcount; rank(select(k)) round-trips.
  - Worst-case O(1): rank/select touch a bounded number of words independent of i / of
    the bitvector length (a rank-by-scan control misses the witness flatness floor).
  - Construction fails closed (bad length / non-integer / oversize throws before alloc);
    queries never throw (bad index -> 0 / -1 / undefined).
  - torture "ok": tracker.size() -> 0; 0 B/op on rank/select; arrayBuffers delta 0.
  - witness: `rank` flatness >= 0.70; the O(words)-scan foil decays; ratio >= 1.5x. NO
    max-single-op line (static member; the O(n) build is the disclosed co-headline).
  - The prior seventeen members diff BYTE-IDENTICAL (a pure-append diff).
  - npm pack --dry-run excludes test/ benchmark/ demo/ decisions/.

NON-GOALS
  No mutable bitvector (that is BitSet -- reach for it to set/unset/toggle; RankSelect is
  the static rank/select INDEX over a frozen bitvector). No O(log n) rank-by-bsearch
  masquerading as O(1) select. No Elias-Fano in M18 (a follow-on). No compressed-bitvector
  (RRR) unless a later session wants the space/time trade.

DONE WHEN
  RankSelect appended + exported; rank + select worst-case O(1) and 0 B/op; build-once
  immutable with the O(n) build + index space disclosed; witness flat with an O(words)-scan
  foil, NO max-single-op line; torture "ok"; ADR 0024 records the lite-o1-vs-lite-loglogn
  routing, the cs-poppy geometry, and the true-O(1)-select call; prior members
  byte-identical; /release 1.8.0 clean.

---

### Order (M16 -> M17 -> M18)

M16 (CoarseTimerWheel) SHIPPED in 1.6.0. M17 (WindowFold) and M18 (Rank/Select) are
independent of each other; suggested order WindowFold first (broadest reuse -- charts /
audio / telemetry), then Rank/Select (whose rank/select layer carried Elias-Fano, since SHIPPED in 1.9.0 (ADR 0025), and is a
substrate lite-loglogn re-adopts). Reorder freely.

### Finishing lite-o1 -- the M19-M21 closing sequence (GREENLIT 2026-09-23)

Decision (2026-09-23): FINISH lite-o1 -- take the three remaining candidates to shipped so the
package is CLOSED and fully developed, then freeze the roster (new work goes to the sibling
`@zakkster/lite-sketch`, whose RESEARCH.md + ROADMAP.md are now drafted). Order below; each is a
full pipeline session (planner -> settle -> coder -> reviewer -> qa) after 1.8.0 publishes. Detail
in `RESEARCH.md` section 4, "Deferred candidates beyond M18".

| # | Member | Ver | One-line | Depends on | SETTLE FIRST |
|---|--------|-----|----------|------------|--------------|
| **M19** | **EliasFano** (succinct monotone-sequence codec) | 1.9.0 | O(1) worst-case access (select bound: see 1.11.2 note) + data-dependent O(1)-typical/O(log n)-worst nextGEQ, ~2 + log2(U/n) bits/elem, on the M18 rank/select layer | M18 (RankSelect, shipped) | **SHIPPED (ADR 0025).** HOME RESOLVED = lite-o1: lite-loglogn is a DYNAMIC add/delete predecessor family and does NOT fit a STATIC codec (and does not actually plan EliasFano -- the earlier note was stale). Framing A: access() worst-case O(1) headline + succinct space; nextGEQ() shipped and labeled DATA-DEPENDENT (O(1) typical / O(log n) worst), the family's first data-dependent op -- NOT a clean expected-O(1). |
| **M20** | **Reservoir** (Algorithm R) | 1.10.0 | uniform k-sample from an UNBOUNDED stream, worst-case O(1)/item; distinct from RandomSet (live set) / AliasTable (static weights) | none | **SHIPPED (ADR 0026).** Algorithm R chosen (per-item worst-case O(1) -- the honesty fit); Algorithm L REJECTED (skip-based EXPECTED cost -- a second data-dependent member). Fixed EXACT k, ONE Float64 store, per-instance NR-LCG seed. [superseded 1.14.0: see ADR 0026 amendment] Surface: add(v)/get(i)/forEach/iterate + size/seen/capacity/seed + clear() (no reseed) / reset() (reseed); NO sample() (the reservoir IS the sample). 2^53 seen ceiling fails closed. Weighted reservoir (A-Res) OUT of scope. |
| **M21** | **WindowFoldUint32** (bitwise/masking window engine) | 1.11.0 | bitwise OR/AND/XOR sliding-window folds a Float64 lane cannot honestly carry (ADR 0023 deferral) | M17 (DABA-Lite core, design-parity) | **SHIPPED (ADR 0027).** Branded as the BITWISE/MASKING engine (not a clone) -- register width dictates structure. RENAMED WindowFoldInt32 -> **WindowFoldUint32** (Uint32 lane: masks are unsigned; AND identity 0xFFFFFFFF reads as 4294967295). Op set = the three associative bitwise monoids OR/AND/XOR only (no int MIN/MAX -- WindowFold's Float64 covers numeric). Separate class. Value contract = STRICT fail-closed uint32 (`(mask>>>0)!==mask` throws; NEVER coerced -- silent truncation of a 53-bit int would violate the fail-closed law). Same DABA-Lite worst-case-O(1) core; query = a single ALU op. CLOSES lite-o1 at 21 members. |

**lite-o1 is CLOSED at twenty-one members (2026-09-23).** The M19-M21 closing sequence is complete:
M19 Elias-Fano (ADR 0025), M20 Reservoir (ADR 0026), and M21 WindowFoldUint32 (ADR 0027) are all
SHIPPED. The public roster is frozen; new work moves to the @zakkster/lite-sketch approximate-summary
sibling. (Any future lite-o1 member would be a deliberate re-opening, not a planned continuation.)

---

## 8. Post-close hardening -- M22 (1.11.1): the 2026-09-23 zero-GC audit close-out

**Source.** A full adversarial audit (reviewer, read-only) of lite-o1 @ 1.11.0 run from the lite-hud
session on 2026-09-23 against the bar "everything zero-GC, no allocations, fully developed". Details +
the per-member inventory: `RESEARCH.md` section 12. **Verdict: APPROVED** -- this is a HARDENING
milestone, NOT a roster re-opening. The roster stays CLOSED at twenty-one; no public API changes.

Gate baseline at audit time (all green): `npm test` 763/763; `test:types` clean; `torture` ok (0 B/op
on every member, gc major 0, bitRetGrowth 0 B); `witness` ok on every member; `test:perf` 101/101
(incl. 19 MUST CATCH controls).

| # | Finding | Sev | Work | SETTLE FIRST |
|---|---------|-----|------|--------------|
| **F1** | README headline drift: `README.md:3` (blockquote tagline) and `README.md:2028` ("What this is not") still say **v1.6.0 / sixteen members**; truth is 1.11.0 / twenty-one (README:20 is already correct) | minor (docs) | regenerate both from the README:20 roster; grep README/GUIDE/llms.txt for any other stale `1.6`/"sixteen" | none |
| **F2** | `CuckooMap._reseed` allocates two `Float64Array(cnt)` snapshots (`O1.js:3424-3425`), reachable from hot `set()` (`O1.js:3248`) on a MaxLoop stall. Disclosed (`O1.js:3136-3138`, `3404-3418`) + functionally tested (`test/CuckooMap.test.js:250`), but EVERY zero-GC gate keeps the map at ~0.5 load so it never fires (`test/torture.mjs:559-563`, `:1099`; `PerfGate.test.mjs:1258-1269`; `Bench.test.mjs:634`) -- the "sole allocator" claim is ASSERTED, not GATED | minor (coverage) | (a) preallocate re-seed scratch at construction (`cap+1` x 2 Float64) and add a forced-MaxLoop 0 B/op torture + perf scenario; OR (b) keep the allocation and add a gated control that forces a re-seed and records its bounded, disclosed byte count | **(a) vs (b).** (a) ~doubles resident footprint (scratch ~0.9 x total vs keys+vals 2 x total) to remove an astronomically rare allocation; (b) keeps footprint and turns the disclosure into a witnessed number. LEAN (b). |
| **F3** | `test/torture.mjs` has NO must-fail mode (no env/BREAK/controls path; no `torture:controls` script) -- the torture gate is not self-verifying (the perf gate is, via its 19 controls) | minor (harness) | add `torture:controls` (lite-lru pattern: an env var arms deliberately-allocating steps; the run MUST exit non-zero) + wire into `verify` | env var name (suite convention, e.g. `LITE_O1_TORTURE_BREAK=1`) |
| **N1** | perf-gate `mustFail` covers 19/21 members: **RingDeque** and **CoarseTimerWheel** lack a positive control (`PerfGate.test.mjs:2744`) | nit | add `rdMustFailAlloc` + `ctwMustFailAlloc` | none |

- GATE: `npm run verify` green incl. the new `torture:controls` (must fail as designed) and the F2
  scenario; 21/21 members carry T + P + M coverage (RESEARCH.md 12.3 table all-yes, or F2 row marked
  "gated control" under option b).
- NON-GOALS: new members (see RESEARCH.md 12.5 -- proposals only, each a deliberate re-opening);
  any change to hot-path source other than F2(a) if chosen.
- DONE WHEN: F1-F3 + N1 closed, CHANGELOG 1.11.1, /release 1.11.1 clean, catalog card synced.

### Consumer note (lite-hud, 2026-09-23)
lite-hud v2.x (the suite's observability HUD) evaluated lite-o1 as an optional peer. OUTCOME:
`WindowFold` / `WindowFoldUint32` / `MonoDeque` are the planned M4 (lite-hud 2.4.0) peers for O(1)
rolling aggregates; `CuckooMap` was REJECTED for lite-hud's paired-span open pool (Float64 correlId
keys, needs bounded oldest-first EVICTION, not a throw at the load ceiling) -> lite-hud inlines a
design-parity pool; `BitSet` REJECTED as overkill for a few-word dirty-channel set (inline parity).
None of this asks lite-o1 to change; it is recorded so the next session knows who consumes what.

### 1.11.2 note (2026-10-19): RankSelect select-bound fix
RankSelect select1/select0 were mislabelled worst-case O(1) (a linear block walk, O(nbits/512) on gappy vectors); 1.11.2 makes them a sample-bracketed hybrid linear / binary L1 search (worst-case O(log(nbits/2048)), <= 14 binary iterations at 2^25) and relabels EliasFano.access O(1)-typical / O(log n) worst. ADR 0024 call #4 amended; see decisions/0024 Amendment.

---

## 9. Research intake (2026-10-18) -- clear() patches + cache-tier disclosure  [P1 LANDED 1.13.2 (B1); P3 LANDED 1.13.1; P2 OPEN, queued in B5 (READY, not started)]

**Sequencing (maintainer, 2026-10-18):** the lite-signal 1.6.0 release has the highest priority.
Nothing here starts before it ships. Suite-wide order: `../Research/SUMMARY.md` section 1.

**Sources:** `../Research/RESEARCH_EPOCH_O1.md` sections 2.4 and 3.5, and `../Research/SUMMARY.md`
items #7, #8 and #9. These are PATCH-level changes: the roster stays CLOSED at twenty-one, with no
new members and no public API change. Every speed figure in the sources is REPORTED from another
host (260 MB L3). None enters README, GUIDE, llms.txt or CHANGELOG until a run from this cycle
reproduces it under `quiet-lock.mjs`.

| id | item | where (checked 2026-10-18 at 1.11.1; O1.js line refs re-pinned 2026-12-11 at 8837c66 / 047d36ab) | size | SETTLE FIRST |
| --- | --- | --- | --- | --- |
| **P1** | CuckooMap stamped clear: O(capacity) -> epoch-bump (O(1) per call; one O(capacity) refill per 65535 clears) | as proposed at 1.11.1 (`_occ` Uint8 column filled by `clear()`); both replaced by a `Uint16Array` `_stamp` column + `_epoch` field (see the P1 section) | tiny | LANDED at 81be17b (2026-12-08); stamp column narrowed to `Uint16Array` at 38e26e4 (unit B1-U16, 2026-12-09; both released in 1.13.2; bound 65535, bytes per slot 17 -> 18); the A/B of the hot-path cost of `_stamp[i] === _epoch` against the old `_occ[i] === 1` is still pending (STATISTICAL tier, not measured) |
| **P2** | BitSet summary-guided clear: O(W) -> O(non-empty words + summary) | `O1.js:3955-3961` (`clear()` fills `_w`, `_s1`, `_s2`, `_s3`) | tiny | none |
| **P3** | Cache-tier disclosure curve: random-key ns/op per member and size, labelled by memory tier | witness output + benchmark v3 tier labels | small | SETTLED 2026-12-08 (maintainer): keep "witnesses its constant", add ONE scoped disclosure |

### P1 -- CuckooMap stamped clear

- Status: LANDED at `81be17b` (unit B1, 2026-12-08; released in 1.13.2). The proposal
  below is kept as history; it differs from what landed in three ways (the first by maintainer
  ruling Q-EPOCH, 2026-12-08, revised by Q-FIX, see the second bullet below):
  - the epoch bound is 65535 (`CUCKOO_EPOCH_MAX`), not 2^32, so `_epoch` and every stamp stay
    small integers; and `clear()` compares then increments (`if (_epoch === CUCKOO_EPOCH_MAX) {
    _stamp.fill(0); _epoch = 1 } else _epoch++`) instead of testing `_epoch === 0` after the bump.
    clear() is an O(1) epoch bump; one O(capacity) stamp refill per 65535 clears, reachable through
    the public API; no wording says worst-case O(1) for `clear()`. See ADR 0017, addenda of
    2026-12-08 and 2026-12-09;
  - the stamp column was narrowed at `38e26e4` (unit B1-U16, 2026-12-09; released in 1.13.2) by ruling
    Q-FIX, which revisits Q-EPOCH: a `Uint16Array` (the column landed at 81be17b was a
    `Uint32Array`), the epoch bound is 65535, bytes per slot 17 -> 18. See ADR 0017, addenda of
    2026-12-08 and 2026-12-09;
  - the hot-path A/B named in the table's SETTLE FIRST cell is still pending (it waits for the
    hosted A/B gate, `@zakkster/lite-ab-gate`, not adopted yet); no speed claim is made.
- What each proposed gate became (all DETERMINISTIC unless stated):
  - differential parity against the pre-change class: `test/CuckooMapStampParity.test.js` (9
    cases, 48 traces x 4000 steps = 192,000 ops against the frozen class 44c6e36 / 464b2d47 copied
    verbatim, clear() interleaved, pinned digest and counts, plus a public-wrap trace; must-fail
    teeth RM1, RM2, RM3 and RM1 again on the public-wrap trace);
  - forced wrap with a must-fail control: `test/CuckooMapStamp.test.js` (18 cases; the seam writes
    `_epoch` upward only while the map is empty; must-fail mutants M1, M2, M6, M8 break the wrap)
    plus the boundary suite `test/CuckooMapStampQa.test.js` (27 cases, 14 must-fail mutants) and
    `test/CuckooMapStampU16Qa.test.js` (16 cases: a full 65535-clear cycle with no `_epoch` write, a
    refill on a column longer than 2^16 slots, a walk pending across the wrap; four scenarios H1,
    H2, H3fe, H3it; six must-fail mutants ZS, ZT, ZE, Z0, Z1, M1; the pre-narrowing `Uint32Array`
    build OLD is a control that passes every public assertion and is told apart only by the
    private-read coverage lists);
  - torture 0 B/op: 43 lanes (was 41), new 'CuckooMap clear' (it crosses the wrap) and 'CuckooMap
    clear wrap', and a must-fail control, step 9 of `npm run torture:controls`
    (`LITE_O1_TORTURE_BREAK=cuck-clear`);
  - the epoch-bump `clear()` witness (O(1) per call; one O(capacity) refill per 65535 clears) did NOT land: `npm run witness` (`test/witness.mjs`) has no CuckooMap
    `clear()` lane, and CuckooMap is not in the benchmark kit's clear()-invariance witness set
    (`CLEAR_WITNESS` in `benchmark/Matrix.mjs`: SparseSet, RingDeque, RandomSet, RingLog). The per-call O(1) claim is
    gated by the stamp test (a non-wrap clear writes zero slots and moves the epoch by exactly 1)
    and by the two torture lanes. The existing set / get / has witnesses are unchanged.
- Also changed with it: `npm run budget` limits raised on purpose (`has` 292 -> 353, `delete` 198
  -> 217, `clear` 24 -> 57, `forEach` 68 -> 77, `_evict` 231 -> 245 bytes of bytecode) and the
  bytes per slot 17 -> 18.
Original proposal (history):

- How:
  - replace `_occ` with `Uint32Array _stamp` and a `_epoch` field (starts at 1);
  - a slot is occupied iff `_stamp[i] === _epoch`, and `set` writes `_stamp[i] = _epoch`;
  - `clear()` is `_epoch++`, and the `_epoch === 0` wrap refills `_stamp` once per 2^32 clears;
  - the same pattern as lite-lru ADR 0029, copied by design parity, not imported.
- Price: +3 B per slot (Uint8 -> Uint32). Reads compare against a field instead of a constant.
- Fix the comment at `O1.js:3322-3325`: its "emptiness must be signalled per slot -> O(capacity)"
  argument stops being true.
- Gates:
  - parity of every op against `git show HEAD:O1.js` on a differential fuzz that interleaves `clear()`;
  - a forced-wrap test (`_epoch` set near 2^32 through a test hook) must keep cleared slots empty, with
    a must-fail control that drops the wrap refill;
  - torture 0 B/op unchanged;
  - an O(1) `clear()` witness, plus the existing set / get / has witnesses unchanged.

### P2 -- BitSet summary-guided clear

- How: walk `_s1` and zero only the data words whose summary bit is set, then the `_s1` words whose
  `_s2` bit is set, and so on up. `test` / `set` / `unset` are untouched.
- Gates:
  - a differential test against `fill(0)` after random set / unset sequences (an empty set, a full
    set, one bit in the last word);
  - a must-fail control that skips one summary level and leaves a stale bit;
  - torture 0 B/op unchanged.
- Burst placement (maintainer ruling D2, 2026-11-18): P2 runs with P4-P6 in ONE BitSet-internals
  burst (section 11), since all four touch summary upkeep. P1 runs alone.

### P3 -- cache-tier disclosure curve

- Status: LANDED in `bafa2ec` (unit B2-cachetier, 2026-12-08): the tool `benchmark/CacheTier.mjs`
  (`npm run bench:tiers`, repo-only), its deterministic gate `test/CacheTier.test.js` (69 cases in
  `npm test`, no timing threshold) and the disclosure in README / llms.txt. Unit B2-table then
  published the measured table (README "What the witness does not show: memory tiers" and
  llms.txt: two curves from one run on 2026-12-08, the host judged QUIET by `quiet-lock.mjs` at
  its start while curve 1's own start check listed one other node process at 16.7% CPU, taken
  without `--strict`; REPORTED tier) and added the disclosure to GUIDE.md.
- Rulings (maintainer, 2026-12-08): D-WORDING keep "witnesses its constant" and add ONE scoped
  disclosure; D-NUMBERS no figure until a quiet run; D-TABLE "Publish the table" from that run.
- Why: the witnesses walk keys sequentially, so the prefetcher hides misses. With random keys,
  SparseSet `has()` got ~17x slower from 1e4 to 1e7 entries in the source run (REPORTED). The O(1)
  claim is about operation count, not wall time across memory tiers, and the docs should say so.
- What: a REPORTED-tier curve (never a flatness gate) with provenance (date, CPU, L2 / L3, Node,
  load). It runs under `quiet-lock.mjs`; a noisy host is PRELIMINARY.
- The same idea is planned in lite-lru (`../LiteLru/ROADMAP.md` section 8, R2) and lite-logn
  (`../LiteLogN/ROADMAP.md` section 11, C4). The three can run in parallel sessions.

---

## 10. Research intake (2026-10-20) -- BitSet's summary beyond lite-o1  [Q1 held for a consumer (Q-CLEAR, PHASE C); nothing scheduled]

**Source:** `../Research/BITWISE_RESEARCH.md` section 10 (a maintainer Q&A after 1.11.2). The
roster stays CLOSED at twenty-one. The only lite-o1 item below is a DECISION; everything else
lands in sibling packages.

| id | item | home | status |
| --- | --- | --- | --- |
| **Q1** | BitSet `firstClear()` / `nextClear(from)`: a second "word not full" summary per level, so the lowest free slot above 1,024 is bounded | lite-o1 BitSet (an API addition to a closed member), OR a sibling | **maintainer decision; hold for a consumer** |
| -- | RoaringSet with a summary pyramid at both levels | lite-loglogn (`../LiteLogLogN/ROADMAP.md` section 10) | queued there |
| -- | per-value summary index, Morton dirty bitset, 32-way min pyramid | BITWISE 10.2 H / I / J | hold, no consumer |

### Q1 -- BitSet clear-bit search

- **Ruling (B4, 2026-12-06):** Q1 / Q4 (`firstClear` / `nextClear`) stay consumer-gated, PHASE C (Q-CLEAR A). Text: `.handoff/archive/1.13.0/PROPOSAL-bitset.md` section 7 (Q-CLEAR).

- **Why it comes up:** FastBit1024 `acquire()` already returns the lowest free slot up to
  1,024. BitSet (up to 2^25) only finds SET bits. Nothing in the suite finds the lowest free
  slot above 1,024 in bounded time.
- **Cost:** three more summary arrays (`_c1` / `_c2` / `_c3`, the "not full" mirror of `_s1` to
  `_s3`), and an extra summary update on every `set` / `unset` / bulk op. That taxes every user
  of the hot path, including those who never search for clear bits. Alternative: an opt-in
  constructor flag.
- **Before deciding:** name a consumer. It needs more than 1,024 slots AND a reason to want the
  LOWEST free one (deterministic compact ids for rollback / netcode, ECS entity ids, GPU slots).
  Check LiteEcs, LiteObjectPool and LiteSoaParticleEngine. If order does not matter, a free-list
  stack already gives O(1).
- **If built:** the bound is O(1) only because the 2^25 cap fixes three levels. State that, as
  the firstSet docs do. Must-fail control: a not-full summary left stale after `unset` / `or` /
  `clear` must make `firstClear` return a set bit, or -1 while a clear bit exists. Revert-check
  against `git show HEAD:O1.js`.
- **Interacts with P2** (summary-guided clear, section 9): both touch BitSet's summary upkeep. Do
  them in one burst or in strict order, never in parallel.

---

## 11. Research intake (2026-11-01) -- BitSet borrows from FastBit1024 / StratifiedBitset  [Q2 + Q3 LANDED 1.13.0 (B6a); P4-P6 OPEN, queued in B5 (READY, not started); Q4 held; B6b copy/clone + ranges + image later MINOR (READY, not started)]

**Source:** a maintainer-supplied outside review, checked against `O1.js` at 1.11.3 and
`../LiteFastBit32/FastBit32.js` (verification notes: `../LiteLogLogN/RESEARCH.md` section 15). The
roster stays CLOSED at twenty-one. P4-P6 are internal (no new API); Q2 is an API addition, so it is
a decision. Sequencing as section 9 (lite-signal 1.6.0 first).

**Status 2026-12-08:** Q2 is RULED (2026-12-06, Q-REV) and RELEASED in 1.13.0 (2026-12-07) as part of B6a
(c78f371 + 855604a). P4-P6 are still not scheduled: they are B5 (a patch after B6a, Q-ORDER / Q-RELMAP).
Q3 (the 2026-11-12 "BitSet counting forms" note below) is also released in 1.13.0; Q4 stays held (Q-CLEAR).

| id | item | where (checked 2026-11-01 at 1.11.3; O1.js line numbers re-pinned 2026-12-11 at 8837c66 / 047d36ab) | size | SETTLE FIRST |
| --- | --- | --- | --- | --- |
| **P4** | `_s4` root scalar over `_s3` (FastBit1024 `_active` parity) | `_firstWordFrom` top loop `O1.js:4378`; `_markNonEmpty` / `_markEmpty` `:4316-4342`; `_rebuildSummary` `:4440-4446` | tiny | none |
| **P5** | O(1) `size` via an `_n` counter (FastBit1024 `_n` parity) | `get size()` `:3893`; `set` / `unset` / `toggle` `:3916-3978`; bulk ops `:4052-4101` | small | the `set` hot-path cost (A/B, STATISTICAL tier) |
| **P6** | summary-guided bulk ops: `and` / `andNot` walk this set's non-empty words, `or` / `xor` walk the other's, summaries patched incrementally | `:4052-4101`, `_rebuildSummary` `:4440-4446` | medium | worth it only for sparse operands; same worst case |
| **Q2** | `lastSet()` / `prevSet(from)`: the mirror of firstSet / nextSet (FastBit32 `prevSetBit` parity) | new methods | small | **RULED 2026-12-06 (Q-REV), RELEASED 1.13.0 (2026-12-07; c78f371 + 855604a)** (was: maintainer decision) |

### P4 -- a one-word root over `_s3`

- What it fixes: `_firstWordFrom` scans the remaining `_s3` words in a loop. Counted from the code,
  worst-case `nextSet` reads <= 38 typed-array words today and <= 9 with `_s4` (one field read
  replaces the loop). Only for nbits > 2^20: below that `_s3` is one word and the loop never runs.
  The worst-case O(1) claim already holds; this is a constant factor. (The outside claim "35 -> 4"
  was wrong.)
- Upkeep: one more propagation step in `_markNonEmpty` / `_markEmpty` (only when an `_s3` word
  flips), one more line in `_rebuildSummary` and `clear()`. Update the firstSet / nextSet JSDoc
  ("a fixed <= 32-word top scan" -> a 4-level descent).
- Gates: differential vs `git show HEAD:O1.js` at nbits in {2^20, 2^20 + 1, 2^25}; a must-fail
  control that leaves `_s4` stale after `unset`; torture 0 B/op unchanged; a deterministic read
  count if the witness can carry one.

### P5 -- O(1) size

- `set` / `unset` already branch on a real change, so `_n++` / `_n--` goes inside that branch;
  `toggle` adds or subtracts by the new bit; `clear()` sets 0; the bulk ops recount inside the loop
  they already run. `size` becomes O(1); `popcount()` stays as the O(words) cross-check.
- Gates: `size === popcount()` after every step of a fuzz that mixes single-bit and bulk ops, with a
  must-fail control that skips the update in `toggle`; the `set` A/B under `quiet-lock`.

### P6 -- summary-guided bulk ops

- Bound: O(non-empty words of the driving operand + summary), worst case still O(words). Pays off
  for sparse sets; dense sets gain nothing and lose the flat loop's simplicity.
- Risk: a stale summary after a bulk op silently corrupts `firstSet` -- the reason the summary is
  rebuilt today. Gate: differential vs the current flat implementation on random, empty, full and
  one-bit operands, with a must-fail control that skips one patch.
- Do P2, P4, P5 and P6 in ONE burst (they all touch summary upkeep), never in parallel with Q1.

### Q2 -- reverse cursor

- `lastSet()` / `prevSet(from)` with the same bounded descent (after P4: <= 9 reads). Returns -1 on
  a bad / absent index and never throws (the query contract). No upkeep cost. Name a consumer, or
  accept it for symmetry.
- **RULED 2026-12-06 (Q-REV); RELEASED 1.13.0 (2026-12-07; c78f371 + 855604a).**
  SUPERSEDED 2026-12-07: the "<= 9 reads after P4" estimate. The gated bounds hold WITHOUT P4: prevSet
  worst <= 3 / 5 / 7 / 38 element reads and lastSet worst <= 4 / 5 / 5 / 37 at n = 1025 / 32769 / 2^20+1 /
  2^25 (DETERMINISTIC, counting-Proxy tests in test/BitSetB6a.test.js).

**Rejected:** a facade that swaps BitSet <-> lite-loglogn StratifiedBitset by density (both
preallocate O(nbits / 32), so a swap saves nothing and allocates after construction).
**Elsewhere:** the PagedBitset hybrid (StratifiedBitset directory + pooled FastBit1024 pages) is
lite-loglogn's (`../LiteLogLogN/ROADMAP.md` section 10, D-R5).

MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>

## LiteBisect adoption lead (note added 2026-11-12 from the LiteBisect orchestrator; a LEAD, not a plan)

`@zakkster/lite-bisect` (../LiteBisect) ships per-type sorted-array search kernels for Float64Array,
Float32Array, Uint32Array, Uint16Array and Int32Array, each called as `(a, lo, hi, x)` on a sub-range:
lowerBound / upperBound in a branchless and a branchy form, lowerBoundHint (gallops from the previous
answer; coherent query streams only), segment (upper - 1), nearest (tie -> lower index), and cold
assertRange / assertSorted. Status: 1.0.0 and 1.1.0 are on npm (versions: 0.0.0-stage, 1.0.0, 1.1.0; time.modified
2026-11-24T22:56:29.555Z; npm registry, checked 2026-12-11). The note above was written before the release. Inventory and plan: ../LiteBisect/ROADMAP.md sections 2 and 8 (P2 adoption).

Sites here (LiteBisect inventory 2026-11-10; re-checked 2026-11-12):
- RankSelect.select1 (O1.js:5892-5899, re-pinned 2026-12-11 at 8837c66): upper bound on a Uint32Array, with a linear scan in front for hi - lo <= 16.
  Fit: upperBoundBranchlessU32. LiteBisect dropped its own linear front (its R-1 measured the length
  switch SLOWER at n = 1..8); drop this one only after this package's own A/B.
- RankSelect.select0 (O1.js:5945-5952, re-pinned 2026-12-11): a computed key. No fit.
- EliasFano.nextGEQ (O1.js:6207-6210, re-pinned 2026-12-11): reads through `_readLow(i)`, not a plain array. No fit (LiteBisect R-6).

Rules if this is ever picked up:
- Adoption is this package's own reviewed change, with its own A/B that times the consumer, not the
  search alone (LiteBisect LEDGER law 1). The start condition "lite-bisect 1.0 is on npm" is met (checked 2026-12-11); the maintainer decision below is still open.
- Suite law: zero runtime deps. Using lite-bisect at runtime needs a maintainer decision first
  (peerDependency, or a copied kernel pinned by sha); ask before adding it.
- A site whose result feeds a write (splice / copyWithin) stays branchy unless measured: LiteBisect's
  P3 A/B read branchless SLOWER there (PRELIMINARY: one Apple M4 Pro, claims review pending).
- LiteBisect's speed evidence covers n <= 65,536 Float64 (powers of two); larger arrays are unmeasured.

## BitSet counting forms and clear-bit search (note added 2026-11-12 from the lite-fastbit32 orchestrator; a LEAD, not a plan)

Source: a maintainer-supplied "bit-hack families" list, triaged against the suite's three bitsets on 2026-11-12.
BitSet (checked at HEAD eaa46e3, `O1.js:3739`) has `test / set / unset / toggle`, `firstSet / nextSet`, in-place
`and / or / xor / andNot`, `popcount`, `setAll`, `clear` and `forEach`.

- **Q3 (candidate): counting forms without a result set.** [RULED 2026-12-06 (Q-REL + Q-CNT + Q-CAP);
  RELEASED 1.13.0 (2026-12-07) as B6a (c78f371 + 855604a), together with `isSubsetOf` / `equals`.] `intersects(other)` / `intersectionSize(other)` /
  `unionSize(other)` / `differenceSize(other)` plus the symmetric-difference count. Today a count means `and()`
  into a copy, which allocates or destroys an operand. BitSet's own use list names permission bitmaps, where
  "any overlap?" / "how many shared?" are the usual questions. Cost: O(words), 0 B/op, capacity-match-or-throw
  like the bulk ops. Use lite-loglogn RoaringSet's names (FastBit1024 already does).
  - Name Q-XSZ, cross-package: `symmetricDifferenceSize` vs `xorSize`. Rule it ONCE with lite-loglogn RoaringSet R2
    and the lite-fastbit32 1.8.0 intake; both ROADMAPs carry the same note.
  - **RULED 2026-11-22 (maintainer, in the lite-fastbit32 1.8.0 research handshake,
    `../LiteFastBit32/.handoff/PROPOSAL-word-ops-1.8.md` section 7): "symmetricDifferenceSize (Recommended)".**
    The count is `symmetricDifferenceSize` on BitSet Q3, on lite-loglogn RoaringSet R2 and on FastBit32 /
    FastBit64 / FastBit1024. (Rejected: "xorSize"; "Split by class family".) Binding; do not re-ask. The
    in-place operation keeps the name `xor`.
- **Q4 (candidate, consumer-gated): `firstClear()` / `nextClear(from)`** (java.util.BitSet `nextClearBit`).
  Without it BitSet cannot hand out free slots. O(1) like `nextSet` needs a second summary of the words that are
  not full (FastBit1024 keeps `_full` for this), so every `set` / `unset` pays more upkeep. That is a design
  change: only with a named slot-allocator consumer.
- **Not for BitSet:** rank / select (kept in the frozen `RankSelect` by design, zero coupling), PEXT / PDEP,
  Morton, SWAR word functions, and a multi-word `findClearRun(k)`. lite-fastbit32 verified only the one-word
  kernel; a run that crosses words needs a carry between neighbour words, which is not designed.
- Sequencing: as section 9 / section 11; Q3 sits with P4-P6 (they touch the same bulk-op loops).
  SUPERSEDED 2026-12-06 (Q-ORDER / Q-RELMAP): B6a = Q2 + Q3 + isSubsetOf / equals shipped as MINOR 1.13.0 (released 2026-12-07);
  B5 = P2 + P4-P6 follows as a patch; B6b = copy / clone + ranges + image is a later MINOR. Q4 stays held
  (Q-CLEAR).

## RingLog / RingDeque bulk ops (note added 2026-11-15 from the lite-ring-buffer orchestrator; a LEAD, not a plan)

Source: lite-ring-buffer 1.3.0-1.5.0 shipped `copyTo` (0 B at every size), `pushBatch` and `copyLast` / `copyLastFast`
over the same head + count, power-of-two-mask ring layout. Checked at HEAD (2026-11-15): `RingDeque` (`O1.js:212`)
and `RingLog` (`O1.js:2932`) have no bulk op; reads are single-value plus `forEach` / the iterator (RingDeque has no
`get(i)`). Both store ONE Float64Array (lite-ring-buffer stores Float32).

- **RingLog (candidate):** `copyTo(dst, off?)` (oldest-first snapshot into a reused Float32Array / Float64Array, 0 B)
  and `copyLast(dst, off, n)` (the newest n; "keep the last N" is RingLog's whole use). `pushBatch(src, off?, n?)` is
  weaker here: `push` rejects NaN (`O1.js:2973`), so a batch must validate every element BEFORE the first store
  (fail closed, nothing written), which rules out jumping straight to an intrinsic `set` and shrinks the gain over a
  push loop; and `push` returns the evicted value (the rolling-aggregate hook), which a batch that returns a count
  cannot give. Measure before proposing it.
- **RingDeque (candidate):** `copyTo` (front-to-back snapshot), `pushBackBatch` (all-or-nothing is natural: check
  `count + n <= capacity` up front, then write), and a bulk `popFront` into a buffer ("drain n" = copy + head advance;
  a deque IS a queue, unlike lite-ring-buffer, which refuses queue semantics). A bulk `pushFront` has no named use.
- **Claim tier:** every bulk op is O(n). Disclose it as a co-headline like BitSet's O(words) bulk ops; it is not the
  member's O(1) claim. 0 B/op is gated in torture as usual.

Lessons to carry (lite-ring-buffer LEDGER, read it before the planner pass):
- A hot body under ~460 B of bytecode with cold paths split into helpers, and the caller's CUMULATIVE inlining budget
  (~767 B on Node v26.8.2 / V8 14.6): copyLast(count) ran 1.17x / 1.52x slower than copyTo only because its chain
  was 791 B (LEDGER A15, D13 -- time the consumer, not the bodies).
- One store site per element family: a shared site goes megamorphic past 4 `dst` hidden classes and boxes every
  non-integer (B8). A `subarray` view costs 104 B; each intrinsic `buffer` getter read ~4-5 ns.
- A `dst` / `src` that shares the ring's ArrayBuffer must throw (RangeError, nothing written); 1.2.1 corrupted a
  wrapped ring silently. Read storage identity every call (A12).
- With Float64 storage the `set` fast path fits a Float64 src / dst; Float32 needs the per-family loop.
- Run the FULL shipped suite on every research variant (D14).

Rules if this is ever picked up: new public surface, so a research burst + ruled PROPOSAL first (orchestrator rules).
RingDeque and RingLog are a teaching pair: keep their bulk surfaces symmetric where the policies allow.

---

## Knuth TAOCP 4A intake for BitSet (note added 2026-12-14 from the lite-fastbit32 orchestrator; a LEAD, not a plan)

RESEARCH.md section 18. No speedup and no new member for BitSet.

- **KN2 (docs candidate): a reachability recipe**, one BitSet per graph node, on the existing in-place `or` / `andNot` /
  `firstSet`. O(words) per reached node. README or GUIDE only, with a tested snippet, in a docs batch.
- Unchanged: `forEach` (Q-L1) and the held clear-bit search (Q-CLEAR).

## Carry-save counting for BitSet (note added 2026-12-30 from the Learning session; PARKED by the maintainer, a LEAD, not a plan)

Idea: `popcount`, `intersectionSize`, `unionSize`, `differenceSize` and `symmetricDifferenceSize` count one word at a
time. Harley-Seal (Hacker's Delight section 5-1) adds 8 consecutive words with carry-save adders and pays one SWAR
popcount for each group of 8.

Measured on `intersectionSize` only. PRELIMINARY: one host. `O1.js` at d2d5ce2 / d5cc896d, Apple M4 Pro, Node v26.8.2,
under `quiet-lock` (host QUIET at the start, load1 2.28), 2 runs, median of 15 rounds, random sets at 50% density, all
forms return the same count. Three compiled copies each of the copied loop, its twin and the carry-save form; the
shipped method is one function behind 3 wrappers. The gap between the copied loop and its identical twin was at most
10% at 32 words and at most 6% elsewhere (from times rounded to 1 ns).

| words (bits) | as shipped, ns | carry-save, ns | shipped / carry-save |
|---|---|---|---|
| 8 (256) | 10 / 10 | 12 / 13 | 0.8 (slower) |
| 32 (1,024) | 35 / 32 | 24 / 24 | 1.3 to 1.5 |
| 64 (2,048) | 63 / 60 | 40 / 40 | 1.5 to 1.6 |
| 256 (8,192) | 251 / 250 | 135 / 135 | 1.9 |
| 1,024 (32,768) | 971 / 1017 | 520 / 536 | 1.9 |
| 2,048 (65,536) | 1922 / 1908 | 1029 / 1028 | 1.9 |
| 8,192 (262,144) | 8094 / 7967 | 4080 / 4075 | 2.0 |

- One carry-save step on words a, b, c: `u = a ^ b; high = (a & b) | (u & c); low = u ^ c`. The total is
  `8 * eights + 4 * pop(fours) + 2 * pop(twos) + pop(ones)`, and the last `n & 7` words go through the plain loop.
- A batch of 31 words with byte sums was tried on a plain range count (separate runs, host PRELIMINARY, load1 5.53): 0
  to 11% faster at 32 to 256 words, 4 to 6% slower at 2,048 and 65,536. A weaker single-compile script showed it 12 to
  25% faster at 65,536. Carry-save beat it there and in every log from 32 words up, so it is not a candidate.
- **Overlap with P5 / P6 (section 11).** P6 as written covers only the in-place `and` / `or` / `xor` / `andNot`, not
  these five methods. The overlap is P5's recount inside those same loops. For sparse sets, a P6-style walk that skips
  empty words may beat carry-save. Carry-save can also be fed only the non-empty words, in any order. Neither is
  measured. If this lead reopens, compare them together.
- `size` is not a reason to do this: P5 (still open) would make it O(1) (RESEARCH.md: "A carry-save array popcount does not fit `size`").
- Small sets must keep the plain loop. The threshold is somewhere between 8 and 32 words; not measured.
- NOT tested: x64, other Node versions, other densities, the other four methods, bytecode size and inlining in a caller.
- **Reopens with:** a consumer that counts large sets often. Fix the kill rule before the run.

## Adaptive numeric sort: runs, Pratt, radix (note added 2027-01-01 from the Learning session; PARKED by the maintainer, a LEAD, not a plan)

Idea (the maintainer's): a Timsort-like hybrid for typed arrays, from a Pratt Shellsort and a radix sort. No member of
this package sorts today, the roster is closed at twenty-one (section 7), and a sort is not O(1). So its home is not
decided, and a member here would be a deliberate re-opening.

The prototype for a `Float64Array` of n values, in place:

1. Count the descents `d` (`a[i] < a[i - 1]`). `d = 0`: sorted, done. `d = n - 1`: reverse, done.
2. If `8 * d <= n`, try insertion sort with a budget of `4 * n` moves. When the budget runs out, the array is still a
   permutation of the input, and step 3 takes over.
3. `n <= 512`: Pratt's Shellsort. Otherwise: LSD radix sort, 6 passes of 11 bits.

Pratt's Shellsort: gaps are all `2^a * 3^b < n`, largest first. Each gap needs one pass of
`x = a[i - h]; y = a[i]; a[i - h] = min(x, y); a[i] = max(x, y)`, with no data-dependent branch.

Measured on a prototype (`hybrid.mjs` and its logs, kept only locally, in the git-ignored
`.handoff/research/adaptive-sort/`). PRELIMINARY: one host. Apple M4 Pro, Node v26.8.2, under `quiet-lock` (host QUIET,
load1 1.12), 2 runs, median of 9 rounds, 131,072 values per lane and round, the copy-in time subtracted. The
hybrid and the radix sort matched the built-in sort on 6,000 arrays: 5,709 with n up to 200, and 291 larger (up to
3,979), which were only random, sorted or swapped halves. The compare was `!==`, so it does not see `-0` against `0`.
ns per element, run 1 / run 2:

| data | n | built-in `sort()` | Pratt alone | radix alone | hybrid |
|---|---|---|---|---|---|
| random | 16 | 8.9 / 8.9 | 5.6 / 5.6 | 343.8 / 300.2 | 7.1 / 6.9 |
| random | 64 | 15.8 / 15.8 | 10.0 / 9.9 | 82.8 / 83.5 | 12.5 / 12.4 |
| random | 256 | 22.3 / 22.2 | 15.1 / 15.1 | 28.4 / 28.4 | 17.4 / 17.6 |
| random | 1,024 | 28.3 / 28.5 | 20.8 / 21.1 | 14.3 / 16.0 | 16.8 / 18.5 |
| random | 4,096 | 34.6 / 35.2 | 28.2 / 28.1 | 12.1 / 11.3 | 14.4 / 13.8 |
| 2% replaced | 256 | 8.5 / 8.6 | 15.1 / 15.4 | 28.7 / 29.1 | 2.7 / 2.8 |
| 2% replaced | 1,024 | 12.2 / 12.4 | 20.8 / 21.5 | 15.5 / 15.4 | 19.1 / 19.0 (slower) |
| sorted | 1,024 | 1.9 / 1.9 | 20.9 / 21.3 | 15.7 / 15.2 | 0.8 / 0.7 |
| two sorted halves, swapped | 1,024 | 4.7 / 4.1 | 21.4 / 21.4 | 15.4 / 15.4 | 18.5 / 18.5 (slower) |
| 8 distinct values | 4,096 | 14.1 / 14.6 | 30.5 / 28.8 | 12.7 / 12.2 | 14.9 / 14.7 (slower) |

- **Where it loses.** "(slower)" means slower than the built-in sort in both runs. That is 10 of the 36 data and size
  pairs measured: swapped halves from n = 64 up, 8 distinct values from n = 256 up, 2% replaced at n = 16 and 1,024.
- **For few descents, the missing part is the merge.** In the 2% and swapped-halves rows at n = 1,024 the insertion sort
  runs out of budget on every array. The radix sort that takes over is itself slower there than the built-in sort.
  Merging the runs, as Timsort does, is the next thing to try. Not built. It would not help the 8 distinct values: more
  than a third of their neighbours are descents, so step 2 never runs.
- A second form returns the stable order of `Uint32` keys (key and index packed into one double; its cut to radix is at
  n = 64). Against a copy of the LiteDepth radix loop, random keys: n = 16: 8.3 against 31.4 to 31.9 ns; n = 64: 13.0
  against 12.0 to 13.1; n = 1,024: 8.0 to 8.6 against 6.2. So it is no replacement for LiteDepth's sort of big scenes.
- Cost of the first form: a second buffer of n doubles and 48 KB of radix counters, allocated once, up front.
- A `NaN` breaks it. On the Pratt path `min` / `max` copy it over other values; in steps 1 and 2 every compare with it
  is false, so the array can come back unsorted. Filter it first, or fail closed. `-0` and `0` keep their input order in
  steps 1 and 2; the built-in sort puts `-0` first.
- NOT tested: x64, other Node versions, `Float32Array`, n above 4,096, the cuts (512, 64) and the budget, which are first
  guesses, and allocation (no B/op gate was run).
- No consumer that needs it. lite-ambient-fx sorts 32 `Float32` values per frame when `frameBudget` is on
  (`_frameBudgetP90`), but only to read one p90, so a selection fits better. lite-gc-profiler, lite-fps-meter and
  lite-charts sort typed arrays only for reports, text ticks, chart setup or data changes. lite-stats-math: a full sort
  very likely loses to its quickselects at n = 64 (its LEDGER #3; a hint, not a run). LiteDepth: see above.
- **Reopens with:** a consumer that needs the full sorted order often on a hot path. Fix the kill rule before the run.
