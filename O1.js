/**
 * @zakkster/lite-o1 -- a tree-shakeable, zero-GC family of O(1) data structures
 * that doubles as a teachable textbook: each member solves a real problem AND
 * witnesses its constant on a host (the O(1) Witness -- see test/witness.mjs).
 *
 * v1.14.1 ships twenty-one members -- SparseSet, RingDeque, UnionFind, MonoDeque,
 * MinStack, RandomSet, FreqO1, BucketQueue, TimerWheel, HierarchicalTimerWheel,
 * RingLog, CuckooMap, SparseTable, BitSet, AliasTable, CoarseTimerWheel, WindowFold, RankSelect, EliasFano, Reservoir, and WindowFoldUint32 --
 * plus its `VERSION` const. The twenty-one are independent (no shared mutable module state),
 * so a bundler that imports one drops the others (`sideEffects: false`).
 *
 * The complexity class IS the product: every hot op below allocates ZERO bytes after
 * construction, and every one is O(1) worst-case except the disclosed logarithmic ops,
 * labeled at their member (RankSelect select1 / select0, EliasFano access / nextGEQ).
 * The witness harness (never imported here) empirically witnesses the throughput
 * staying FLAT from n=1e3 to n=1e7 while a native Set (or Array.prototype.shift) decays
 * -- that flat line is the constant made visible, an observation on a host, not a deduction.
 *
 * @license MIT
 */

/** Package version. One of the three version sites (package.json / VERSION / llms.txt). */
export const VERSION = '1.14.1';

/** Largest universe the Uint32 substrate + the (k >>> 0) key check can honor. */
const MAX_UNIVERSE = 0x100000000; // 2^32

/**
 * SparseSet -- a zero-GC O(1) integer set (a dense + sparse Uint32Array pair).
 *
 * add / has / delete / clear / iterate are ALL O(1) worst-case. Membership is a
 * single cross-checked double indirection:
 *
 *     sparse[k] < n  &&  dense[sparse[k]] === k
 *
 * so `clear()` is O(1): it resets the live count and touches NEITHER array. A
 * stale sparse entry left behind by a previous fill is ignored because the
 * cross-check fails -- no store is ever zeroed. Iteration walks the dense prefix
 * in insertion order, alloc-free.
 *
 * Universe is [0, universe); at most `capacity` entries are live at once. Fail
 * closed: an out-of-range or non-integer key is ABSENT (has returns false, never
 * throws); adding one, or adding past capacity, throws a [lite-o1]-tagged error.
 * `null` is not zero -- (null >>> 0) === null is false, so null is rejected.
 */
export class SparseSet {
    /**
     * @param {number} universe        exclusive key ceiling; integer in [1, 2^32].
     * @param {number} [capacity=universe]  max live entries; integer in [1, universe].
     */
    constructor(universe, capacity = universe) {
        if (!Number.isInteger(universe) || universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + universe);
        }
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + capacity);
        }
        this._universe = universe;
        this._cap = capacity;
        this._dense = new Uint32Array(capacity);  // dense[i] = the i-th member key
        this._sparse = new Uint32Array(universe); // sparse[k] = index into _dense (valid iff cross-check holds)
        this._n = 0;
    }

    /** Number of live members. O(1). */
    get size() { return this._n; }

    /** Max live members this set was sized for. O(1). */
    get capacity() { return this._cap; }

    /**
     * True iff k is present. O(1): one branchless key check + one cross-checked
     * indirection. A bad key (negative, fractional, NaN, null, Symbol, BigInt,
     * >= universe) is ABSENT, never a throw and never slot 0. The `typeof`
     * short-circuits BEFORE `>>>` runs, because `>>>` coerces its operand first
     * and that coercion THROWS on a Symbol or BigInt; `(k >>> 0) !== k` then
     * rejects every non-uint32 number in one test.
     */
    has(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return false;
        const i = this._sparse[k];
        return i < this._n && this._dense[i] === k;
    }

    /**
     * Add k. O(1). Idempotent -- re-adding a present key is a no-op. Fails closed:
     * a bad key throws via _oob; a new key when full throws via _full.
     * @returns {SparseSet} this
     */
    add(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return this._oob(k);
        const i = this._sparse[k];
        if (i < this._n && this._dense[i] === k) return this; // already present
        if (this._n === this._cap) return this._full();
        const j = this._n++;
        this._dense[j] = k;
        this._sparse[k] = j;
        return this;
    }

    /**
     * Delete k by swapping the last dense entry into its slot and fixing that
     * entry's back-pointer. O(1). A bad or absent key returns false (never throws).
     * @returns {boolean} true iff k was present and removed.
     */
    delete(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return false;
        const i = this._sparse[k];
        if (i >= this._n || this._dense[i] !== k) return false;
        const last = --this._n;
        const moved = this._dense[last];
        this._dense[i] = moved;
        this._sparse[moved] = i;
        return true;
    }

    /**
     * Empty the set in O(1). Resets the live count only -- the dense and sparse
     * stores are left BYTE-IDENTICAL; the stale sparse entries fail the has()
     * cross-check, so they can never read as present.
     */
    clear() { this._n = 0; }

    /**
     * Iterate present keys in insertion order, alloc-free. O(size).
     * @param {(key:number, set:SparseSet)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        for (let i = 0; i < this._n; i++) fn(d[i], this);
    }

    /** Iterate present keys in insertion order. O(size). */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._n; i++) yield d[i];
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _oob(k) {
        // String(k) -- NOT '+ k' / template literal: those THROW on a Symbol,
        // which would turn a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] key out of universe [0, ' + this._universe + '): ' + String(k));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] SparseSet full (capacity ' + this._cap + ')');
    }
}

/** Largest element count a Float64Array ring can honor (2^31 slots = 16 GiB). */
const MAX_CAPACITY = 0x80000000; // 2^31

/**
 * Round `c` (an integer >= 1) UP to the next power of two >= c. Cold path only
 * (constructor), so a plain doubling loop -- not a bit trick -- is used: `1 << 31`
 * would overflow int32 to a negative, but `p *= 2` walks the double cleanly up to
 * 2^31 in at most 31 steps.
 * @param {number} c
 * @returns {number}
 */
function _roundPow2(c) {
    let p = 1;
    while (p < c) p *= 2;
    return p;
}

/**
 * RingDeque -- a zero-GC O(1) fixed-capacity double-ended queue over ONE
 * `Float64Array` (numeric values only).
 *
 * pushFront / pushBack / popFront / popBack / peekFront / peekBack / clear /
 * iterate are ALL O(1) worst-case. The buffer is a CIRCULAR ring: the live window
 * is described by `head` (the index of the front element) and `count` (how many
 * are live). The physical slot for logical offset `i` from the front is:
 *
 *     store[(head + i) & MASK]
 *
 * `MASK = capacity - 1`, and `capacity` is a power of two, so the modulo that
 * wraps the index is a single `& MASK` -- no branch, no division. The requested
 * capacity ROUNDS UP to the next power of two (>= requested), and the `capacity`
 * getter reports that rounded value. A pushFront off slot 0 wraps to the top via
 * `(head - 1) & MASK` (int32 `-1 & MASK === MASK`).
 *
 * Fail closed, mirroring SparseSet's discipline exactly:
 *   - push* on a FULL deque THROWS a [lite-o1] error, as a byte-identical no-op
 *     (store + head + count unchanged -- the throw precedes every write). Cold path.
 *   - push* of a value that is not a CLEAN number THROWS [lite-o1]. Rejected:
 *     `typeof v !== 'number'` (null, undefined, string, Symbol, BigInt, object)
 *     AND NaN (`v !== v`). The typeof guard runs FIRST so a Symbol / BigInt never
 *     reaches arithmetic (`+`/`>>>`/template literals THROW a raw TypeError on
 *     those -- the recurring cross-package footgun); the cold builder names the
 *     value via `String(v)`, which is Symbol/BigInt-safe. +Infinity / -Infinity
 *     are CLEAN numbers (typeof number, not NaN) and are ACCEPTED.
 *   - pop* / peek* on an EMPTY deque return `undefined`, NEVER throw (mirrors
 *     has()'s never-throw query contract). The sentinel is unambiguous because
 *     every stored value is a real number, never `undefined`.
 *
 * clear() is O(1) and touches NOTHING: `head = 0; count = 0`. The stale numbers
 * left in the store are unreachable (every read is bounded by `count`), and being
 * numbers they retain no references -- so there is no retention risk and no reason
 * to zero the buffer (mirrors SparseSet.clear()).
 *
 * NOTE: a RingLog / overwrite-oldest preset (pushBack that evicts the front when
 * full instead of throwing) is a DEFERRED future variant -- see decisions/0005.
 */
export class RingDeque {
    /**
     * @param {number} capacity  requested max elements; an integer in [1, 2^31].
     *                           Rounded UP to the next power of two.
     */
    constructor(capacity) {
        // typeof guard BEFORE any coercion: Number.isInteger never coerces (false
        // on a Symbol/BigInt), and String(x) in the cold message is Symbol-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > MAX_CAPACITY) {
            throw new RangeError(
                '[lite-o1] RingDeque capacity must be an integer in [1, 2^31], got ' + String(capacity));
        }
        const cap = _roundPow2(capacity);
        this._store = new Float64Array(cap); // the ring buffer (numeric slots)
        this._cap = cap;                     // power-of-two capacity (rounded)
        this._mask = cap - 1;                // wrap mask: (i & MASK) is the physical slot
        this._head = 0;                      // index of the front element
        this._count = 0;                     // number of live elements
    }

    /** Number of live elements. O(1). */
    get size() { return this._count; }

    /** Max elements this ring can hold (power-of-two, rounded up from requested). O(1). */
    get capacity() { return this._cap; }

    /**
     * Push v onto the FRONT. O(1). Fails closed: a non-clean value throws via
     * _bad; a full deque throws via _full (byte-identical no-op). Guard typeof
     * FIRST so a Symbol / BigInt never reaches the arithmetic below.
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {RingDeque} this
     */
    pushFront(v) {
        if (typeof v !== 'number' || v !== v) return this._bad(v); // v !== v -> NaN
        if (this._count === this._cap) return this._full();
        const h = (this._head - 1) & this._mask; // -1 & MASK wraps to the top slot
        this._store[h] = v;
        this._head = h;
        this._count++;
        return this;
    }

    /**
     * Push v onto the BACK. O(1). Fail-closed identical to pushFront.
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {RingDeque} this
     */
    pushBack(v) {
        if (typeof v !== 'number' || v !== v) return this._bad(v); // v !== v -> NaN
        if (this._count === this._cap) return this._full();
        this._store[(this._head + this._count) & this._mask] = v;
        this._count++;
        return this;
    }

    /**
     * Remove and return the FRONT element. O(1). Returns `undefined` on an empty
     * deque (never throws) -- unambiguous because every stored value is a number.
     * @returns {number|undefined}
     */
    popFront() {
        if (this._count === 0) return undefined;
        const v = this._store[this._head];
        this._head = (this._head + 1) & this._mask;
        this._count--;
        return v;
    }

    /**
     * Remove and return the BACK element. O(1). Returns `undefined` on empty.
     * @returns {number|undefined}
     */
    popBack() {
        if (this._count === 0) return undefined;
        this._count--;
        return this._store[(this._head + this._count) & this._mask];
    }

    /** Peek the FRONT element without removing it. O(1). `undefined` on empty. */
    peekFront() {
        if (this._count === 0) return undefined;
        return this._store[this._head];
    }

    /** Peek the BACK element without removing it. O(1). `undefined` on empty. */
    peekBack() {
        if (this._count === 0) return undefined;
        return this._store[(this._head + this._count - 1) & this._mask];
    }

    /**
     * Empty the deque in O(1). Resets head + count only -- the store is left
     * UNTOUCHED. The stale numbers are unreachable (reads are bounded by count)
     * and retain no references, so there is nothing to zero (mirrors SparseSet).
     */
    clear() { this._head = 0; this._count = 0; }

    /**
     * Iterate live elements FRONT -> BACK, alloc-free. O(size). A HOISTED callback
     * makes this a zero-allocation drain.
     * @param {(value:number, index:number, deque:RingDeque)=>void} fn
     */
    forEach(fn) {
        const store = this._store;
        const mask = this._mask;
        const head = this._head;
        const count = this._count;
        for (let i = 0; i < count; i++) fn(store[(head + i) & mask], i, this);
    }

    /** Iterate live elements FRONT -> BACK. O(size). */
    *[Symbol.iterator]() {
        const store = this._store;
        const mask = this._mask;
        const head = this._head;
        const count = this._count;
        for (let i = 0; i < count; i++) yield store[(head + i) & mask];
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _bad(v) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or
        // BigInt, which would turn a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] RingDeque value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] RingDeque full (capacity ' + this._cap + ')');
    }
}

/**
 * Largest disjoint-set universe UnionFind can honor. Every parent / root index
 * is stored in a Uint32Array slot, so an element must fit a uint32; the fixed
 * count `n` is an integer in [1, 2^32-1] (0xFFFFFFFF), leaving every legal
 * element in [0, n) inside the uint32 range.
 */
const MAX_NODES = 0xFFFFFFFF; // 2^32 - 1

/**
 * UnionFind -- a zero-GC near-O(1) disjoint-set forest over TWO flat
 * `Uint32Array` columns (parent + subtree size), with a fixed element count `n`.
 *
 * find / union / connected / componentSize are ALL O(1)-AMORTIZED (inverse
 * Ackermann alpha(n) <= 4 for any n that fits this universe -- effectively a
 * small constant) and allocate ZERO bytes after construction. The two classic
 * near-constant tricks are both applied:
 *
 *   - PATH HALVING on find: every other node on the walk to the root is
 *     re-pointed at its grandparent (`parent[x] = parent[parent[x]]`), so the
 *     tree flattens as a side effect of querying it -- iterative, NO recursion
 *     and NO stack array, so the hot body allocates nothing.
 *   - UNION BY SIZE: the smaller-rooted tree is attached under the larger, so
 *     the forest never grows taller than log n before halving flattens it.
 *
 * Together these bound any single op at O(alpha(n)) amortized. HONESTY: a single
 * find is NOT worst-case O(1) -- it is worst-case O(log n), at most 31 links
 * (union by size bounds the depth; ADR 0007, Amendment 2026-12-12); the alpha(n)
 * guarantee is amortized. The witness reports the amortized throughput
 * staying flat while a no-compression / no-union-by-size foil degrades.
 *
 * Elements are [0, n); `count` is the live component count, maintained in O(1)
 * (decremented once per real merge -- NO scan). A bad element is a
 * non-integer / out-of-range / non-number value (typeof-guarded BEFORE the
 * coercing `>>>`, so a Symbol / BigInt never reaches arithmetic); `null` is not
 * zero -- `(null >>> 0) === null` is false, so null is bad. The QUERIES answer a
 * bad element with a sentinel and never throw, matching the sibling queries:
 * find -> -1, connected -> false (if either element is bad), componentSize -> 0.
 * The MUTATOR union() fails closed: a bad element throws a [lite-o1]-tagged
 * RangeError via _oob before any write.
 *
 * `reset()` and `forEachRoots(fn)` are the documented O(n) full-scan exceptions
 * (a single bulk pass over the existing arrays -- they still allocate NOTHING but
 * are NOT per-op hot paths); `roots()` is a convenience generator that ALLOCATES
 * per protocol (like `[Symbol.iterator]`) and is kept OUT of the zero-alloc claim.
 */
export class UnionFind {
    /**
     * @param {number} n  fixed element count; an integer in [1, 2^32-1].
     *                    Elements are [0, n).
     */
    constructor(n) {
        // Number.isInteger never coerces (false on a Symbol / BigInt), and
        // String(n) in the cold message is Symbol/BigInt-safe -- so a bad type
        // fails closed with a [lite-o1] error, never a raw TypeError.
        if (!Number.isInteger(n) || n < 1 || n > MAX_NODES) {
            throw new RangeError(
                '[lite-o1] UnionFind n must be an integer in [1, 2^32-1], got ' + String(n));
        }
        const parent = new Uint32Array(n); // parent[i] = i's parent (i itself iff root)
        for (let i = 0; i < n; i++) parent[i] = i;
        this._parent = parent;
        this._size = new Uint32Array(n).fill(1); // size[root] = elements in that tree
        this._count = n;                          // live component count (O(1)-maintained)
        this._n = n;                              // fixed universe (the capacity getter)
    }

    /** Live component count. O(1) -- maintained, never scanned. */
    get count() { return this._count; }

    /** Fixed element universe [0, n). O(1). (No `size` getter -- would collide
     *  with the "live element count" meaning the other members give `size`.) */
    get capacity() { return this._n; }

    /**
     * Return the root of x's component. O(1)-AMORTIZED. Path-halving flattens the
     * walk in place (no recursion, no stack array -- zero allocation). A bad
     * element returns -1 (never a root: roots are [0, n)) and never throws. The
     * `typeof` short-circuits BEFORE `>>>` runs, because `>>>` coerces its operand
     * first and that coercion THROWS on a Symbol or BigInt; `(x >>> 0) !== x` then
     * rejects every non-uint32 number, and `x >= n` rejects an in-range uint32
     * past the universe. -0 is element 0.
     * @param {number} x
     * @returns {number} the component root, or -1 for a bad element
     */
    find(x) {
        if (typeof x !== 'number' || (x >>> 0) !== x || x >= this._n) return -1;
        const parent = this._parent;
        while (parent[x] !== x) {
            parent[x] = parent[parent[x]]; // path halving: point x at its grandparent
            x = parent[x];
        }
        return x;
    }

    /**
     * Merge the components of a and b. O(1)-AMORTIZED. Returns `true` iff a real
     * merge happened (they were in different components), `false` if already
     * joined. Union by size: the smaller-rooted tree is attached under the larger.
     * Fails closed on either bad element (typeof-guarded before any coercion).
     * @param {number} a
     * @param {number} b
     * @returns {boolean} true iff a and b were merged this call
     */
    union(a, b) {
        if (typeof a !== 'number' || (a >>> 0) !== a || a >= this._n) return this._oob(a);
        if (typeof b !== 'number' || (b >>> 0) !== b || b >= this._n) return this._oob(b);
        let ra = this.find(a);
        let rb = this.find(b);
        if (ra === rb) return false;
        const size = this._size;
        if (size[ra] < size[rb]) { const t = ra; ra = rb; rb = t; } // attach smaller under larger
        this._parent[rb] = ra;
        size[ra] += size[rb];
        this._count--; // exactly one component disappears per real merge
        return true;
    }

    /**
     * True iff a and b are in the same component. O(1)-AMORTIZED. Both elements
     * are guarded via find: false if either is bad, never a throw. The `ra >= 0`
     * test keeps two bad elements (-1 === -1) from reading as connected.
     * @param {number} a
     * @param {number} b
     * @returns {boolean}
     */
    connected(a, b) {
        const ra = this.find(a);
        return ra >= 0 && ra === this.find(b);
    }

    /**
     * Size of the component containing x. O(1)-AMORTIZED. x is guarded via find:
     * a bad element returns 0 (a real size is >= 1), never a throw, and never
     * reads _size[-1].
     * @param {number} x
     * @returns {number} the component size, or 0 for a bad element
     */
    componentSize(x) {
        const r = this.find(x);
        return r < 0 ? 0 : this._size[r];
    }

    /**
     * Re-singleton every element: parent[i] = i, size[i] = 1, count = n. This is
     * the HONEST O(n) exception -- a single bulk pass over the existing arrays. It
     * allocates NOTHING (no new store), but it is O(n), NOT a zero-alloc-per-op
     * hot path; named reset() (not clear()) to flag that cost.
     */
    reset() {
        const parent = this._parent;
        const size = this._size;
        const n = this._n;
        for (let i = 0; i < n; i++) { parent[i] = i; size[i] = 1; }
        this._count = n;
    }

    /**
     * Invoke fn(root, uf) for every current root, alloc-free. O(n) FULL SCAN --
     * a documented exception, EXCLUDED from the zero-alloc-per-op claims (it is a
     * bulk primitive, not a hot op). A HOISTED callback keeps it allocation-free.
     * @param {(root:number, uf:UnionFind)=>void} fn
     */
    forEachRoots(fn) {
        const parent = this._parent;
        const n = this._n;
        for (let i = 0; i < n; i++) if (parent[i] === i) fn(i, this);
    }

    /**
     * Yield every current root. O(n) scan. ALLOCATES a generator + a {value,done}
     * object per step by protocol -- kept OUT of the zero-alloc claims (use
     * forEachRoots for the alloc-free scan).
     */
    *roots() {
        const parent = this._parent;
        const n = this._n;
        for (let i = 0; i < n; i++) if (parent[i] === i) yield i;
    }

    // ---- cold path only: throw builder for union() (string concat lives here, off the hot body) ----

    /** @private */
    _oob(x) {
        // String(x) -- NOT '+ x' / a template literal: those THROW on a Symbol or
        // BigInt, which would turn a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] node out of range [0, ' + this._n + '): ' + String(x));
    }
}

/**
 * Largest monotonic sequence number a MonoDeque can assign. Sequence numbers are
 * stored in a `Float64Array` slot, so they must stay integer-exact: 2^53 is the
 * last integer with no larger integer sharing its double, so once the counter
 * would pass it, push THROWS rather than silently alias two windows to one seq.
 */
const MAX_SEQ = 2 ** 53; // 2^53 (Number.MAX_SAFE_INTEGER + 1)

/**
 * MonoDeque -- a zero-GC, O(1)-AMORTIZED monotonic deque for sliding-window
 * minimum / maximum, over TWO parallel `Float64Array` columns (value + monotonic
 * seq) inside RingDeque's head + count power-of-two ring (wrap by `& MASK`).
 *
 * The window is CALLER-DRIVEN, a primitive, not a policy: `push(v)` appends the
 * next element (assigning it a monotonically increasing seq) and `evictOlderThan(seq)`
 * drops the front elements the caller has slid past. That split lets one MonoDeque
 * serve any windowing rule (count-based, time-based, event-based) -- the deque
 * owns the monotone invariant, the caller owns which seqs are still in the window.
 *
 * `kind` ('min' | 'max') is FROZEN at construction: one monotone invariant per
 * instance. For 'min' the stored values are STRICTLY INCREASING front -> back, so
 * `value()` (the front) is the window minimum; for 'max' they are strictly
 * decreasing and the front is the maximum. The seqs are always strictly increasing
 * front -> back (FIFO insertion order).
 *
 * push is O(1) AMORTIZED, NOT worst-case: a single push can pop O(k) dominated back
 * entries (its worst case), but every element is pushed once and popped at most
 * once, so the pops charged across a run of pushes total at most that run's length.
 * The witness observes the amortized ops/ms stay FLAT while a naive window-rescan
 * foil (O(W) per element) collapses, and it reports the MAX single-op time so a
 * hidden worst-case spike would show as a tall bar. `value()` / `frontSeq()` /
 * `evictOlderThan()` are cheap (front-only) reads/writes.
 *
 * Numeric-only value policy IDENTICAL to RingDeque: a pushed value must be
 * `typeof 'number'` AND not NaN (`+/-Infinity` accepted); everything else is
 * rejected fail-closed. The typeof guard runs FIRST so a Symbol / BigInt never
 * reaches the arithmetic (`>>>` / `+` / template literals THROW on those); the cold
 * builders name the value via `String(v)`, which is Symbol/BigInt-safe.
 *
 * Fail closed, mirroring the suite: `push` on a FULL ring throws `[lite-o1]` as a
 * byte-identical no-op (a full ring can only be full of NON-dominated entries, so
 * the dominated-pop loop wrote nothing before the throw); a value that is not a
 * clean number throws `[lite-o1]`; a seq that would pass MAX_SEQ (2^53) THROWS
 * rather than lose integer precision. `value()` / `frontSeq()` on an EMPTY deque
 * return `undefined`, NEVER throw. `evictOlderThan(seq)` validates its seq arg
 * fail-closed (typeof-number guard, NaN rejected).
 *
 * `forEach(fn)` (front -> back, alloc-free, fn is (value, seq, deque)) and
 * `[Symbol.iterator]()` (the ONE documented per-protocol allocator -- yields a
 * `[value, seq]` tuple + a `{value, done}` per step) are the O(k) exceptions,
 * EXCLUDED from the zero-alloc-per-op claims, the witness, and the perf gate.
 */
export class MonoDeque {
    /**
     * @param {number} capacity  max simultaneously-live elements; an integer in
     *                           [1, 2^31], rounded UP to the next power of two.
     * @param {'min'|'max'} kind the frozen monotone invariant.
     */
    constructor(capacity, kind) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false
        // on a Symbol / BigInt), and String(x) in the cold message is Symbol-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > MAX_CAPACITY) {
            throw new RangeError(
                '[lite-o1] MonoDeque capacity must be an integer in [1, 2^31], got ' + String(capacity));
        }
        if (kind !== 'min' && kind !== 'max') {
            throw new RangeError(
                '[lite-o1] MonoDeque kind must be "min" or "max", got ' + String(kind));
        }
        const cap = _roundPow2(capacity);
        this._val = new Float64Array(cap);   // value column (the ring)
        this._seq = new Float64Array(cap);   // parallel monotonic-seq column
        this._cap = cap;                     // power-of-two capacity (rounded)
        this._mask = cap - 1;                // wrap mask: (i & MASK) is the physical slot
        this._head = 0;                      // index of the front (the extreme)
        this._count = 0;                     // number of live entries
        this._min = kind === 'min';          // hot-path branch (min vs max invariant)
        this._kind = kind;                   // frozen kind ('min' | 'max')
        this._nextSeq = 0;                   // next seq to assign
    }

    /** The frozen monotone invariant, 'min' or 'max'. O(1). */
    get kind() { return this._kind; }

    /** Number of live entries. O(1). */
    get size() { return this._count; }

    /** Max simultaneously-live entries (power-of-two, rounded up). O(1). */
    get capacity() { return this._cap; }

    /**
     * Append v with the next monotonic seq, after popping every DOMINATED back
     * entry (for 'min': back.value >= v; for 'max': back.value <= v) so the front
     * stays the window extreme. O(1) AMORTIZED (each element pushed and popped at
     * most once). Guard typeof FIRST so a Symbol / BigInt never reaches arithmetic.
     * Fails closed: a non-clean value throws via _bad; a seq past MAX_SEQ throws via
     * _seqOverflow; a FULL ring throws via _full as a byte-identical no-op.
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {number} the seq assigned to this element
     */
    push(v) {
        if (typeof v !== 'number' || v !== v) return this._bad(v); // v !== v -> NaN
        // >= (not >): `_nextSeq++` SATURATES at 2^53 (2^53 + 1 === 2^53 as a double),
        // so once the counter reaches MAX_SEQ it can never grow past it -- a `>` test
        // would be dead code that re-hands the DUPLICATE seq 2^53 forever. Throwing
        // AT 2^53 keeps the last assigned seq 2^53-1: every seq stays exact + distinct.
        // The guard precedes every store / counter write, so the throw is a no-op.
        if (this._nextSeq >= MAX_SEQ) return this._seqOverflow();
        const val = this._val;
        const mask = this._mask;
        const head = this._head;
        let count = this._count;
        // Pop dominated back entries. Only count shrinks -- no store is touched --
        // so a rejected (full) push below is byte-identical: count === cap can only
        // hold when the loop popped nothing (any pop would leave count < cap).
        if (this._min) {
            while (count > 0 && val[(head + count - 1) & mask] >= v) count--;
        } else {
            while (count > 0 && val[(head + count - 1) & mask] <= v) count--;
        }
        if (count === this._cap) return this._full(); // byte-identical: no pop ran
        const i = (head + count) & mask;
        val[i] = v;
        this._seq[i] = this._nextSeq;
        this._count = count + 1;
        return this._nextSeq++; // return the assigned seq, then advance
    }

    /**
     * Drop every FRONT entry whose stored seq is <= the given seq (the caller's
     * window slide). O(1) AMORTIZED (each element evicted at most once). Fails
     * closed: a non-number / NaN seq throws via _badSeq (typeof-guarded FIRST).
     * @param {number} seq  the caller's slide threshold
     */
    evictOlderThan(seq) {
        if (typeof seq !== 'number' || seq !== seq) return this._badSeq(seq); // seq !== seq -> NaN
        const seqs = this._seq;
        const mask = this._mask;
        let head = this._head;
        let count = this._count;
        while (count > 0 && seqs[head] <= seq) { head = (head + 1) & mask; count--; }
        this._head = head;
        this._count = count;
    }

    /**
     * The current window extreme (the front value). O(1) worst-case. `undefined`
     * on an empty deque -- NEVER throws (unambiguous: every stored value is a real
     * number, never undefined).
     * @returns {number|undefined}
     */
    value() {
        if (this._count === 0) return undefined;
        return this._val[this._head];
    }

    /**
     * The seq of the current extreme (the front seq). O(1) worst-case. `undefined`
     * on an empty deque.
     * @returns {number|undefined}
     */
    frontSeq() {
        if (this._count === 0) return undefined;
        return this._seq[this._head];
    }

    /**
     * Empty the deque in O(1): resets head + count + the seq counter, touches NO
     * store. The stale numbers are unreachable (reads are bounded by count) and
     * retain no references, so there is nothing to zero (mirrors RingDeque). After
     * clear() the seq counter restarts at 0.
     */
    clear() { this._head = 0; this._count = 0; this._nextSeq = 0; }

    /**
     * Iterate live entries FRONT -> BACK, alloc-free. O(k) -- the documented
     * exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback
     * keeps it allocation-free.
     * @param {(value:number, seq:number, deque:MonoDeque)=>void} fn
     */
    forEach(fn) {
        const val = this._val;
        const seqs = this._seq;
        const mask = this._mask;
        const head = this._head;
        const count = this._count;
        for (let i = 0; i < count; i++) {
            const j = (head + i) & mask;
            fn(val[j], seqs[j], this);
        }
    }

    /**
     * Iterate live entries FRONT -> BACK as [value, seq] tuples. O(k). The ONE
     * documented per-protocol ALLOCATOR (a tuple + a {value, done} per step) --
     * kept OUT of the zero-alloc claims (use forEach for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const val = this._val;
        const seqs = this._seq;
        const mask = this._mask;
        const head = this._head;
        const count = this._count;
        for (let i = 0; i < count; i++) {
            const j = (head + i) & mask;
            yield [val[j], seqs[j]];
        }
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _bad(v) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or
        // BigInt, which would turn a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] MonoDeque value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] MonoDeque full (capacity ' + this._cap + ')');
    }

    /** @private */
    _seqOverflow() {
        throw new RangeError('[lite-o1] MonoDeque seq ceiling 2^53 reached; call clear() to reuse');
    }

    /** @private */
    _badSeq(seq) {
        throw new TypeError(
            '[lite-o1] MonoDeque evictOlderThan seq must be a number and not NaN, got ' + String(seq));
    }
}

/**
 * MinStack -- a zero-GC, WORST-CASE O(1) fixed-capacity numeric stack that also
 * reports the current minimum OR maximum of every live element in O(1), over TWO
 * parallel `Float64Array` columns (value + a running-extreme prefix).
 *
 * push / pop / peek / extreme / clear / iterate are ALL O(1) WORST-CASE (no
 * amortization asterisk, no per-op spike). The stack allocates no storage after
 * construction. A number handed back can still allocate: with a fraction, or a number
 * outside the small-integer range, pop / peek / extreme can make one heap number per
 * call. The trick is the second column: `ext[i]` holds the extreme of
 * everything at or below index `i`, so it is carried forward on every push in a
 * single comparison and read straight off the top on every query:
 *
 *     value[n] = v
 *     ext[n]   = (n === 0) ? v : min-or-max(v, ext[n-1])   // one compare, no loop
 *
 * `extreme()` is then `ext[n-1]` -- a pure pointer read, unaffected by how many
 * elements share the extreme (unlike a MonoDeque, whose push is only AMORTIZED
 * O(1): a MinStack never pops a run, so there is no worst-case pop-storm to expose).
 * `pop()` just decrements the top pointer; the prefix below it is already correct.
 *
 * `kind` ('min' | 'max') is FROZEN at construction (a ctor-cached `_min` boolean
 * drives the hot compare, so the body does NO per-call kind-string test) -- one
 * extreme per instance. Capacity is EXACT: a stack has a linear top pointer, no
 * wrap and no `& MASK`, so there is no power-of-two rounding -- `capacity` is the
 * integer you constructed with.
 *
 * Numeric-only value policy IDENTICAL to RingDeque / MonoDeque: a pushed value must
 * be `typeof 'number'` AND not NaN (`+/-Infinity` accepted); everything else --
 * null, undefined, string, Symbol, BigInt, object (incl. one with a numeric
 * `valueOf`) -- is rejected fail-closed. The typeof guard runs FIRST so a Symbol /
 * BigInt never reaches arithmetic (`<`/`>`/template literals THROW on those); the
 * cold `_bad` builder names the value via `String(v)`, which is Symbol/BigInt-safe.
 *
 * Fail closed, mirroring the suite: `push` on a FULL stack throws `[lite-o1]` as a
 * BYTE-IDENTICAL no-op (the full check precedes every store), and a non-clean value
 * throws `[lite-o1]`. `pop()` / `peek()` / `extreme()` on an EMPTY stack return
 * `undefined`, NEVER throw (unambiguous: every stored value is a real number).
 *
 * `forEach(fn)` (TOP -> BOTTOM, i.e. pop order, alloc-free, fn is
 * (value, index, stack)) and `[Symbol.iterator]()` (TOP -> BOTTOM, the ONE
 * documented per-protocol allocator -- yields a `{value, done}` per step) are the
 * O(k) scan exceptions, EXCLUDED from the zero-alloc-per-op claims.
 *
 * HONEST RISK: the `ext[]` column DOUBLES the backing memory. The [1, 2^31]
 * ceiling is honest only as a TYPE bound (a legal index still fits a Float64 slot);
 * a 2^31 MinStack is ~32 GiB of typed array (two 16 GiB columns), not a size any
 * host will actually allocate. The ceiling is a fail-closed guard, not a promise.
 */
export class MinStack {
    /**
     * @param {number} capacity  EXACT max elements; an integer in [1, 2^31]. NOT
     *                           rounded (a stack has no wrap, so no power-of-two).
     * @param {'min'|'max'} kind the frozen extreme this instance reports.
     */
    constructor(capacity, kind) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false
        // on a Symbol / BigInt), and String(x) in the cold message is Symbol-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > MAX_CAPACITY) {
            throw new RangeError(
                '[lite-o1] MinStack capacity must be an integer in [1, 2^31], got ' + String(capacity));
        }
        if (kind !== 'min' && kind !== 'max') {
            throw new RangeError(
                '[lite-o1] MinStack kind must be "min" or "max", got ' + String(kind));
        }
        this._val = new Float64Array(capacity); // value column (the stack)
        this._ext = new Float64Array(capacity); // running extreme at/below each index
        this._cap = capacity;                   // EXACT capacity (no power-of-two rounding)
        this._n = 0;                            // live count == the top pointer
        this._min = kind === 'min';             // hot-path branch (min vs max), ctor-frozen
        this._kind = kind;                      // frozen kind ('min' | 'max')
    }

    /** The frozen extreme this instance reports, 'min' or 'max'. O(1). */
    get kind() { return this._kind; }

    /** Number of live elements. O(1). */
    get size() { return this._n; }

    /** Max elements this stack was sized for (EXACT, not rounded). O(1). */
    get capacity() { return this._cap; }

    /**
     * Push v onto the top, carrying the running extreme forward in ONE compare.
     * O(1) WORST-CASE. Guard typeof FIRST so a Symbol / BigInt never reaches the
     * arithmetic below. Fails closed: a non-clean value throws via _bad; a FULL
     * stack throws via _full as a byte-identical no-op (the full check precedes
     * every store). `_min` is the ctor-frozen kind flag, so no kind-string compare
     * runs per call.
     * The extreme is chosen with v read back from its Float64Array slot, so the merged result
     * stays a double. Chosen with v itself, a push that left the extreme unchanged could make
     * one heap number, when that extreme was not a small whole number. A number the caller
     * computes fresh can still become a heap number at the call when push is not inlined.
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {MinStack} this
     */
    push(v) {
        if (typeof v !== 'number' || v !== v) return this._bad(v); // v !== v -> NaN
        const n = this._n;
        if (n === this._cap) return this._full();
        const val = this._val;
        val[n] = v;
        const w = val[n]; // v as a double, see above
        // ext[n] = extreme of everything at/below n: one compare against the prior
        // prefix (or w itself at the base). No loop -> worst-case O(1).
        const ext = this._ext;
        ext[n] = n === 0 ? w
            : (this._min ? (w < ext[n - 1] ? w : ext[n - 1])
                         : (w > ext[n - 1] ? w : ext[n - 1]));
        this._n = n + 1;
        return this;
    }

    /**
     * Remove and return the TOP element. O(1) worst-case. Returns `undefined` on an
     * empty stack (never throws) -- the prefix below the new top is already correct,
     * so no extreme recompute is needed.
     * @returns {number|undefined}
     */
    pop() {
        const n = this._n;
        if (n === 0) return undefined;
        this._n = n - 1;
        return this._val[n - 1];
    }

    /** Peek the TOP value without removing it. O(1). `undefined` on empty. */
    peek() {
        const n = this._n;
        if (n === 0) return undefined;
        return this._val[n - 1];
    }

    /**
     * The current extreme (min or max, per the frozen kind) of every live element.
     * O(1) WORST-CASE -- a single read of the running-extreme prefix at the top.
     * `undefined` on an empty stack, NEVER throws.
     * @returns {number|undefined}
     */
    extreme() {
        const n = this._n;
        if (n === 0) return undefined;
        return this._ext[n - 1];
    }

    /**
     * Empty the stack in O(1): resets the top pointer only, touches NO store. The
     * stale numbers are unreachable (reads are bounded by count) and retain no
     * references, so there is nothing to zero (mirrors RingDeque / MonoDeque).
     */
    clear() { this._n = 0; }

    /**
     * Iterate live elements TOP -> BOTTOM (pop order), alloc-free. O(k) -- the
     * documented exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED
     * callback keeps it allocation-free. `index` is the position in pop order
     * (0 == the top).
     * @param {(value:number, index:number, stack:MinStack)=>void} fn
     */
    forEach(fn) {
        const val = this._val;
        const n = this._n;
        let idx = 0;
        for (let i = n - 1; i >= 0; i--) fn(val[i], idx++, this);
    }

    /**
     * Iterate live elements TOP -> BOTTOM (pop order). O(k). The ONE documented
     * per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the
     * zero-alloc claims (use forEach for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const val = this._val;
        for (let i = this._n - 1; i >= 0; i--) yield val[i];
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _bad(v) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or
        // BigInt, which would turn a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] MinStack value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] MinStack full (capacity ' + this._cap + ')');
    }
}

/**
 * RandomSet -- a zero-GC O(1) integer set (a dense + sparse Uint32Array pair)
 * that ALSO samples a uniform-random live member in WORST-CASE O(1).
 *
 * add / has / delete / clear / iterate are the SparseSet contract, DUPLICATED
 * verbatim: membership is the same single cross-checked double indirection
 *
 *     sparse[k] < n  &&  dense[sparse[k]] === k
 *
 * so `clear()` is O(1) (resets the count, zeroes no store) and iteration walks the
 * dense prefix alloc-free. The dense array's insertion-order packing is exactly
 * what makes uniform sampling O(1): a uniform index into `[0, n)` picks a uniform
 * member with no scan, no rejection loop, no reservoir.
 *
 * Two random ops sit on top of that substrate:
 *   - `sample()` -- return a uniform-random live member WITHOUT removing it. A pure
 *     peek of the set (it DOES advance the per-instance RNG word `_s` -- that IS the
 *     RNG state). WORST-CASE O(1), zero-alloc, `undefined` on an empty set, never throws.
 *   - `removeRandom()` -- remove AND return a uniform-random live member, via the
 *     same swap-last-into-hole that `delete` uses (so the sparse/dense cross-check
 *     stays exact). WORST-CASE O(1), zero-alloc, `undefined` on empty, never throws.
 *
 * The RNG is a per-instance 32-bit LCG (full period 2^32) advanced ONCE per draw as
 * `s = (Math.imul(s, 1812433253) + 1013904223) | 0`, mapped to an index by the HIGH
 * bits -- `idx = floor((s >>> 0) / 2^32 * n)` -- NOT `s % n`: the low bits of a power-of-two
 * LCG are weak (short period), so a modulo would repeat a short cycle. The high bits
 * carry the good entropy. NO rejection sampling is used (it would break the
 * worst-case-O(1) guarantee), so the multiply pick carries a relative column bias up
 * to n / 2^32 (near 1 as n nears 2^32; 0 for powers of two), DISCLOSED, not coded
 * around (see ADR 0011). Statistical, not cryptographic.
 *
 * Keep the `| 0`: `_s` is an int32. A uint32 word >= 2^31 is a heap number on Node, and
 * passing it to Math.imul allocates below TurboFan. Only the float is formed from
 * `s >>> 0`; the final `>>> 0` in the code is floor for a non-negative product below
 * 2^32 (n <= 2^32 and (s >>> 0) / 2^32 < 1).
 *
 * Known limit: with more than 2^31 live members (over 16 GiB of arrays) a drawn index
 * can be >= 2^31, and on such a draw sample() allocates on Node. The answer is still right.
 *
 * Seeds: the seed is a POSITIONAL 3rd ctor arg, folded to uint32 and mixed ONCE in
 * the ctor (fmix32 of the seed XOR a per-class constant) into the int32 instance word `_s`.
 * There is NO module-level RNG state, so two RandomSets never share a stream and a
 * given seed is fully reproducible: two instances with the SAME seed (e.g. two
 * default-seeded ones) produce IDENTICAL sample()/removeRandom() sequences. Because
 * every seed is mixed, a counter is a fine seed source (seeds q and q + 1 give
 * unrelated streams), and the same seed in another class gives an unrelated stream.
 *
 * Universe is [0, universe); at most `capacity` entries are live at once. Fail
 * closed exactly like SparseSet: an out-of-range or non-integer key is ABSENT
 * (has returns false, never throws); adding one, or adding past capacity, throws a
 * [lite-o1]-tagged error. `null` is not zero -- (null >>> 0) === null is false, so
 * null is rejected. `-0` aliases element 0 via the uint32 coercion, not rejected.
 * The seed is validated fail-closed at the ctor door: a non-integer / non-number
 * throws [lite-o1] (typeof-guarded FIRST so a Symbol / BigInt never reaches `>>>`),
 * and any integer is coerced into the uint32 domain with `>>> 0`, then mixed.
 */
export class RandomSet {
    /**
     * @param {number} universe        exclusive key ceiling; integer in [1, 2^32].
     * @param {number} [capacity=universe]  max live entries; integer in [1, universe].
     * @param {number} [seed=0x9e3779b1]    RNG seed; any integer (coerced to uint32, then mixed).
     */
    constructor(universe, capacity = universe, seed = 0x9e3779b1) {
        if (!Number.isInteger(universe) || universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + universe);
        }
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + capacity);
        }
        // typeof guard BEFORE any coercion: Number.isInteger never coerces (false on
        // a Symbol / BigInt), and String(seed) in the cold message is Symbol-safe.
        // Any integer is accepted and folded into the uint32 RNG domain via >>> 0.
        if (typeof seed !== 'number' || !Number.isInteger(seed)) {
            throw new RangeError(
                '[lite-o1] seed must be an integer, got ' + String(seed));
        }
        this._universe = universe;
        this._cap = capacity;
        this._dense = new Uint32Array(capacity);  // dense[i] = the i-th member key
        this._sparse = new Uint32Array(universe); // sparse[k] = index into _dense (valid iff cross-check holds)
        this._n = 0;
        // per-instance int32 RNG word = the MIXED seed (fmix32 + a per-class constant; never module state)
        this._s = _cuFmix32((seed ^ 0x52616e64) | 0);
    }

    /** Number of live members. O(1). */
    get size() { return this._n; }

    /** Max live members this set was sized for. O(1). */
    get capacity() { return this._cap; }

    /**
     * True iff k is present. O(1): one branchless key check + one cross-checked
     * indirection. A bad key (negative, fractional, NaN, null, Symbol, BigInt,
     * >= universe) is ABSENT, never a throw and never slot 0. The `typeof`
     * short-circuits BEFORE `>>>` runs, because `>>>` coerces its operand first
     * and that coercion THROWS on a Symbol or BigInt; `(k >>> 0) !== k` then
     * rejects every non-uint32 number in one test.
     */
    has(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return false;
        const i = this._sparse[k];
        return i < this._n && this._dense[i] === k;
    }

    /**
     * Add k. O(1). Idempotent -- re-adding a present key is a no-op. Fails closed:
     * a bad key throws via _oob; a new key when full throws via _full.
     * @returns {RandomSet} this
     */
    add(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return this._oob(k);
        const i = this._sparse[k];
        if (i < this._n && this._dense[i] === k) return this; // already present
        if (this._n === this._cap) return this._full();
        const j = this._n++;
        this._dense[j] = k;
        this._sparse[k] = j;
        return this;
    }

    /**
     * Delete k by swapping the last dense entry into its slot and fixing that
     * entry's back-pointer. O(1). A bad or absent key returns false (never throws).
     * @returns {boolean} true iff k was present and removed.
     */
    delete(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return false;
        const i = this._sparse[k];
        if (i >= this._n || this._dense[i] !== k) return false;
        const last = --this._n;
        const moved = this._dense[last];
        this._dense[i] = moved;
        this._sparse[moved] = i;
        return true;
    }

    /**
     * Empty the set in O(1). Resets the live count only -- the dense and sparse
     * stores are left BYTE-IDENTICAL; the stale sparse entries fail the has()
     * cross-check, so they can never read as present. The RNG word `_s` is NOT
     * reset (clear empties the set, it does not reseed the stream).
     */
    clear() { this._n = 0; }

    /**
     * Iterate present keys in insertion order, alloc-free. O(size).
     * @param {(key:number, set:RandomSet)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        for (let i = 0; i < this._n; i++) fn(d[i], this);
    }

    /** Iterate present keys in insertion order. O(size). */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._n; i++) yield d[i];
    }

    /**
     * Return a uniform-random live member WITHOUT removing it. WORST-CASE O(1),
     * zero-alloc. `undefined` on an EMPTY set, NEVER throws (mirrors the query
     * contract). Advances the per-instance RNG word `_s` ONCE (that IS the RNG state --
     * a pure peek of the SET's membership, but not of the RNG). The index is the
     * HIGH bits of the advanced word mapped into [0, n): idx = floor((s >>> 0) / 2^32 * n),
     * NOT s % n (the LCG's low bits are weak); relative bias up to n / 2^32.
     * @returns {number|undefined}
     */
    sample() {
        const n = this._n;
        if (n === 0) return undefined;
        const s = (Math.imul(this._s, 1812433253) + 1013904223) | 0; // int32: keep | 0
        this._s = s;
        return this._dense[(s >>> 0) / 4294967296 * n >>> 0];
    }

    /**
     * Remove AND return a uniform-random live member. WORST-CASE O(1), zero-alloc.
     * `undefined` on an EMPTY set, NEVER throws. Advances `_s` once, picks a uniform
     * index by the HIGH bits (as sample() does), reads the key there, then swaps
     * the last dense entry into the hole and fixes ITS back-pointer -- the exact
     * swap delete() uses, so the sparse/dense cross-check invariant stays intact.
     * @returns {number|undefined}
     */
    removeRandom() {
        const n = this._n;
        if (n === 0) return undefined;
        const s = (Math.imul(this._s, 1812433253) + 1013904223) | 0; // int32: keep | 0
        this._s = s;
        const idx = (s >>> 0) / 4294967296 * n >>> 0;
        const key = this._dense[idx];
        const last = this._n = n - 1;
        const moved = this._dense[last];
        this._dense[idx] = moved;
        this._sparse[moved] = idx;
        return key;
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _oob(k) {
        // String(k) -- NOT '+ k' / template literal: those THROW on a Symbol,
        // which would turn a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] key out of universe [0, ' + this._universe + '): ' + String(k));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] RandomSet full (capacity ' + this._cap + ')');
    }
}

/**
 * Largest frequency a live key can reach. Counts live in a `Uint32Array` slot, so
 * the ceiling is 2^32-2 (NOT 2^32-1): the increment hot body writes `freq + 1`, so
 * capping the reachable value at 2^32-2 keeps that bump inside the uint32 domain --
 * a bump that WOULD exceed maxFrequency throws `[lite-o1]` rather than wrap. There
 * is no 0-is-absent sentinel on `_freq`: the dense/sparse cross-check (not a freq
 * value) decides liveness, so a live key's frequency is simply >= 1.
 */
const MAX_FREQ = 0xFFFFFFFE; // 2^32 - 2

/**
 * NIL for the intrusive KEY-list pointers (`_nk` / `_pk` / `_bHead` / `_bTail`),
 * which store DENSE indices in [0, capacity). 0 is a valid dense index, so the
 * sentinel is the top uint32 value -- never a legal index (a dense index reaches
 * 0xFFFFFFFF only at capacity 2^32, a size no host can allocate). Buckets are
 * 1-based instead, so bucket 0 is the NIL for the bucket-list pointers.
 */
const FREQ_NIL = 0xFFFFFFFF; // 2^32 - 1

/**
 * FreqO1 -- a zero-GC, WORST-CASE O(1) frequency structure: the standalone
 * primitive behind O(1) LFU eviction. Integer keys [0, universe) are tracked with
 * an access COUNT; the least-frequently-used key (lowest count, FIFO tie-break) is
 * peeked or popped in O(1) with NO scan.
 *
 * The layout is the classic O(1)-LFU bucket forest, made pointer-free over PRIVATE
 * `Uint32Array` columns (no public SlotPool -- ADR 0003's deferral stands; FreqO1
 * owns its own node pool and stays self-contained + tree-shakeable):
 *
 *   - KEYS ride SparseSet's dense + sparse cross-check substrate -- `_dense[i]` is
 *     the key at dense index i (i in [0, _n)), `_sparse[k]` maps k back, membership
 *     is `_sparse[k] < _n && _dense[_sparse[k]] === k`. The dense index i IS the
 *     stable node identity used by the intrusive lists. clear() then resets a single
 *     count in O(1), zeroing no store (the cross-check voids stale entries).
 *   - Per KEY (indexed by dense index i): `_freq[i]` (its count, >= 1), `_bkt[i]`
 *     (the bucket it sits in), and `_nk[i]` / `_pk[i]` (an intrusive DOUBLY-linked
 *     list of dense indices WITHIN a bucket, FIFO oldest -> newest; NIL = FREQ_NIL).
 *   - Per BUCKET (a 1-based pool, bucket 0 = NIL): `_bFreq[b]` (the frequency this
 *     bucket represents), `_bPrev[b]` / `_bNext[b]` (buckets in a doubly-linked list
 *     sorted ASCENDING by frequency), and `_bHead[b]` / `_bTail[b]` (the FIFO oldest
 *     / newest key node, for O(1) head-pop + O(1) tail-append). `_head` is the head
 *     of the bucket list -- the MIN-frequency bucket -- so peekMin/popMin are O(1).
 *
 * The bucket pool is a bump pointer (`_bBump`) plus a free stack (`_bFree`), the
 * same discipline SparseSet uses for keys: allocate from the free stack, else bump;
 * free by pushing back; clear() resets `_bBump = 1` and empties the free stack in
 * O(1) (a bucket's fields are always re-initialised on allocation, so stale bytes
 * never leak). SIZING: the non-empty buckets partition the live keys by frequency,
 * so at REST there are <= _n <= capacity of them; a single increment TRANSIENTLY
 * creates the target bucket BEFORE freeing an emptied source, peaking at _n + 1 <=
 * capacity + 1. The pool therefore holds capacity + 1 usable buckets -- so
 * exhaustion CANNOT happen under the contract; `_poolExhausted` is a fail-closed
 * guard, defense in depth, never reached.
 *
 * Lean LFU surface -- NO decrement, NO peekMax, NO delete(k):
 *   - add(k) ensures k is tracked at frequency 1 if absent (idempotent no-op if
 *     already present -- it does NOT bump); increment(k) records one access (insert
 *     at 1 if absent, else freq += 1); frequencyOf(k) reads the count (0 if
 *     absent/bad, NEVER throws -- 0 = not tracked is the correct frequency);
 *     has(k) is membership (a bad key is absent, never throws); peekMin() /
 *     popMin() read / remove the LFU key. All WORST-CASE O(1), zero-alloc.
 *
 * Fail closed, mirroring the suite: a bad key (non-integer, NaN, null, Symbol,
 * BigInt, >= universe) throws `[lite-o1]` on the MUTATORS add / increment
 * (typeof-guarded BEFORE the coercing `>>>`, so a Symbol / BigInt never reaches
 * arithmetic; `null` is not zero), but is merely ABSENT for the QUERIES has /
 * frequencyOf (never throw). add / increment of a NEW key past capacity throw a
 * byte-identical no-op; an increment past maxFrequency throws a byte-identical
 * no-op. peekMin() / popMin() on an EMPTY structure return `undefined`, never throw.
 */
export class FreqO1 {
    /**
     * @param {number} universe   exclusive key ceiling; integer in [1, 2^32].
     * @param {number} [capacity=universe]  max simultaneously-live keys; integer in [1, universe].
     * @param {number} [maxFreq=2**32-2]    the frequency ceiling; integer in [1, 2^32-2].
     */
    constructor(universe, capacity = universe, maxFreq = MAX_FREQ) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on
        // a Symbol / BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof universe !== 'number' || !Number.isInteger(universe) ||
            universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + String(universe));
        }
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + String(capacity));
        }
        if (typeof maxFreq !== 'number' || !Number.isInteger(maxFreq) ||
            maxFreq < 1 || maxFreq > MAX_FREQ) {
            throw new RangeError(
                '[lite-o1] maxFreq must be an integer in [1, 2^32-2], got ' + String(maxFreq));
        }
        this._universe = universe;
        this._cap = capacity;
        this._maxFreq = maxFreq;
        // ---- key substrate (dense + sparse cross-check; dense index = node id) ----
        this._dense = new Uint32Array(capacity);  // dense[i] = the i-th live key
        this._sparse = new Uint32Array(universe); // sparse[k] = dense index (valid iff cross-check)
        this._freq = new Uint32Array(capacity);   // freq[i] = frequency of dense[i] (>= 1)
        this._bkt = new Uint32Array(capacity);    // bkt[i]  = bucket (1-based) dense[i] sits in
        this._nk = new Uint32Array(capacity);     // nk[i]/pk[i] = next/prev dense index in the
        this._pk = new Uint32Array(capacity);     //   bucket's FIFO key list (NIL = FREQ_NIL)
        this._n = 0;                              // live key count
        // ---- bucket pool (1-based; index 0 = NIL; capacity+1 usable, see sizing) ----
        const bCap = capacity + 1;               // max simultaneously-live buckets (transient peak)
        this._bCap = bCap;
        this._bFreq = new Uint32Array(bCap + 1);  // bFreq[b] = frequency this bucket represents
        this._bPrev = new Uint32Array(bCap + 1);  // bucket list (ascending by frequency), NIL = 0
        this._bNext = new Uint32Array(bCap + 1);
        this._bHead = new Uint32Array(bCap + 1);  // bHead[b] = FIFO oldest key node (dense index)
        this._bTail = new Uint32Array(bCap + 1);  // bTail[b] = FIFO newest key node (dense index)
        this._bFree = new Uint32Array(bCap);      // free stack of returned bucket ids
        this._bFreeTop = 0;                       // free-stack pointer
        this._bBump = 1;                          // next never-allocated bucket id (1-based bump)
        this._head = 0;                           // head of the bucket list = MIN-freq bucket (0 = empty)
    }

    /** Number of live keys. O(1). */
    get size() { return this._n; }

    /** Max simultaneously-live keys this structure was sized for. O(1). */
    get capacity() { return this._cap; }

    /** Exclusive key ceiling; keys are [0, universe). O(1). */
    get universe() { return this._universe; }

    /** The frequency ceiling; an increment past it throws [lite-o1]. O(1). */
    get maxFrequency() { return this._maxFreq; }

    /**
     * True iff k is tracked. O(1): the SparseSet cross-check. A bad key (negative,
     * fractional, NaN, null, Symbol, BigInt, >= universe) is ABSENT, never a throw.
     * The `typeof` short-circuits BEFORE `>>>` runs (which coerces + THROWS on a
     * Symbol / BigInt); `(k >>> 0) !== k` then rejects every non-uint32 number.
     */
    has(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return false;
        const i = this._sparse[k];
        return i < this._n && this._dense[i] === k;
    }

    /**
     * k's current frequency, or 0 if k is absent or a bad key. O(1). NEVER throws
     * (mirrors the never-throw query contract): 0 = "not tracked" IS the correct
     * frequency semantics -- an untracked key has been accessed zero times.
     * @returns {number}
     */
    frequencyOf(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return 0;
        const i = this._sparse[k];
        return (i < this._n && this._dense[i] === k) ? this._freq[i] : 0;
    }

    /**
     * Ensure k is tracked at frequency 1 if absent; IDEMPOTENT no-op if already
     * present (it does NOT bump -- use increment for that). O(1). Fails closed: a
     * bad key throws via _oob; a NEW key when full throws via _full (byte-identical
     * no-op -- the throw precedes every write).
     * @returns {FreqO1} this
     */
    add(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return this._oob(k);
        const si = this._sparse[k];
        if (si < this._n && this._dense[si] === k) return this; // present -> no-op
        if (this._n === this._cap) return this._full();
        this._insertOne(k);
        return this;
    }

    /**
     * Record one access to k: insert at frequency 1 if absent, else frequency += 1.
     * O(1) WORST-CASE (the bucket surgery is a fixed number of pointer writes -- no
     * run, no scan). Fails closed: a bad key throws via _oob; a NEW key past
     * capacity throws via _full; a bump that would pass maxFrequency throws via
     * _freqCeil. Every throw precedes all state writes -> a byte-identical no-op.
     * @returns {FreqO1} this
     */
    increment(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return this._oob(k);
        const si = this._sparse[k];
        if (si < this._n && this._dense[si] === k) {
            // present: bump frequency f -> f+1.
            const f = this._freq[si];
            if (f >= this._maxFreq) return this._freqCeil(); // byte-identical no-op
            const nf = f + 1;
            const b = this._bkt[si];
            // Find or create the target bucket (frequency f+1), which is the bucket
            // directly AFTER b in ascending order iff it already exists.
            let t = this._bNext[b];
            if (t === 0 || this._bFreq[t] !== nf) {
                // Allocate BEFORE any mutation -> if the pool guard fires (it cannot
                // under the contract), the whole increment is a byte-identical no-op.
                t = this._allocBucket(nf);
                const nx = this._bNext[b];
                this._bPrev[t] = b;
                this._bNext[t] = nx;
                this._bNext[b] = t;
                if (nx !== 0) this._bPrev[nx] = t;
            }
            // Unlink si from b's key list.
            const p = this._pk[si];
            const nx2 = this._nk[si];
            if (p === FREQ_NIL) this._bHead[b] = nx2; else this._nk[p] = nx2;
            if (nx2 === FREQ_NIL) this._bTail[b] = p; else this._pk[nx2] = p;
            // Move si into t (append at tail -> FIFO newest at this frequency).
            this._freq[si] = nf;
            this._bkt[si] = t;
            const tt = this._bTail[t];
            this._pk[si] = tt;
            this._nk[si] = FREQ_NIL;
            if (tt === FREQ_NIL) this._bHead[t] = si; else this._nk[tt] = si;
            this._bTail[t] = si;
            // If b is now empty, unlink it from the bucket list and free it.
            if (this._bHead[b] === FREQ_NIL) {
                const bp = this._bPrev[b];
                const bn = this._bNext[b];
                if (bp === 0) this._head = bn; else this._bNext[bp] = bn;
                if (bn !== 0) this._bPrev[bn] = bp;
                this._bFree[this._bFreeTop++] = b;
            }
            return this;
        }
        // absent: insert at frequency 1 (same as add).
        if (this._n === this._cap) return this._full();
        this._insertOne(k);
        return this;
    }

    /**
     * The least-frequently-used key (lowest frequency; FIFO tie-break -- the
     * earliest-inserted key in that frequency bucket) WITHOUT removing it. O(1) --
     * the FIFO head of the min-frequency bucket, which is the head of the bucket
     * list. `undefined` on an empty structure, NEVER throws.
     * @returns {number|undefined}
     */
    peekMin() {
        if (this._n === 0) return undefined;
        return this._dense[this._bHead[this._head]];
    }

    /**
     * Remove AND return the least-frequently-used key (same selection as peekMin).
     * O(1) WORST-CASE. `undefined` on an empty structure, NEVER throws. The victim's
     * dense slot is filled by the swap-last-into-hole delete uses (with the moved
     * node's intrusive pointers fixed up), so the cross-check + the bucket lists stay
     * exact; an emptied min-bucket is unlinked and returned to the pool.
     * @returns {number|undefined}
     */
    popMin() {
        if (this._n === 0) return undefined;
        const b = this._head;
        const victim = this._bHead[b];      // FIFO oldest node in the min bucket
        const key = this._dense[victim];
        // Unlink victim (the head) from bucket b.
        const nx = this._nk[victim];
        this._bHead[b] = nx;
        if (nx === FREQ_NIL) {
            // b is now empty: it was the head (min), so its prev is 0 -- unlink + free.
            this._bTail[b] = FREQ_NIL;
            const bn = this._bNext[b];
            this._head = bn;
            if (bn !== 0) this._bPrev[bn] = 0;
            this._bFree[this._bFreeTop++] = b;
        } else {
            this._pk[nx] = FREQ_NIL;
        }
        // Swap-remove the victim's dense slot (mirrors delete's swap-last).
        const last = --this._n;
        if (victim !== last) {
            const mk = this._dense[last];
            this._dense[victim] = mk;
            this._sparse[mk] = victim;
            this._freq[victim] = this._freq[last];
            const mb = this._bkt[last];
            this._bkt[victim] = mb;
            const mp = this._pk[last];
            const mn = this._nk[last];
            this._pk[victim] = mp;
            this._nk[victim] = mn;
            if (mp === FREQ_NIL) this._bHead[mb] = victim; else this._nk[mp] = victim;
            if (mn === FREQ_NIL) this._bTail[mb] = victim; else this._pk[mn] = victim;
        }
        return key;
    }

    /**
     * Empty the structure in O(1): reset the live count, the bucket-list head, and
     * the bucket pool (bump + free stack) -- four scalars, touching NO backing
     * array. Stale dense/sparse entries fail the has() cross-check, and every bucket
     * re-initialises its fields on allocation, so no store is ever zeroed (mirrors
     * SparseSet.clear()).
     */
    clear() {
        this._n = 0;
        this._head = 0;
        this._bBump = 1;
        this._bFreeTop = 0;
    }

    /**
     * Iterate live keys in DENSE STORAGE order (insertion order, permuted by a
     * popMin swap-remove) -- the same alloc-free discipline SparseSet / RandomSet
     * use, NOT frequency order. O(size). Re-reads `_n` each step, so a re-entrant
     * popMin from inside fn self-terminates rather than reading out of bounds.
     * @param {(key:number, frequency:number, freq:FreqO1)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        const f = this._freq;
        for (let i = 0; i < this._n; i++) fn(d[i], f[i], this);
    }

    /**
     * Iterate live keys in dense storage order (same order as forEach). O(size).
     * The ONE per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the
     * zero-alloc claims; use forEach for the alloc-free scan.
     */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._n; i++) yield d[i];
    }

    // ---- private helpers (hot: node/bucket surgery; cold: throw builders) ------

    /**
     * Insert a brand-new key at frequency 1: append it to the frequency-1 bucket
     * (which, if it exists, is always the head of the bucket list) or create that
     * bucket at the front. Assumes k is validated, absent, and _n < capacity. The
     * bucket alloc (if any) precedes the dense write, so a pool-guard throw leaves
     * `_n` untouched -- a byte-identical no-op. O(1).
     * @private
     */
    _insertOne(k) {
        let b = this._head;
        if (b === 0 || this._bFreq[b] !== 1) {
            // no frequency-1 bucket yet -> create one at the FRONT (freq 1 is the min).
            b = this._allocBucket(1);
            this._bPrev[b] = 0;
            this._bNext[b] = this._head;
            if (this._head !== 0) this._bPrev[this._head] = b;
            this._head = b;
        }
        const i = this._n++;
        this._dense[i] = k;
        this._sparse[k] = i;
        this._freq[i] = 1;
        this._bkt[i] = b;
        // append i to b's key list tail (FIFO newest).
        const tail = this._bTail[b];
        this._pk[i] = tail;
        this._nk[i] = FREQ_NIL;
        if (tail === FREQ_NIL) this._bHead[b] = i; else this._nk[tail] = i;
        this._bTail[b] = i;
    }

    /**
     * Allocate a bucket carrying `freq`: pop the free stack, else bump. Re-inits the
     * bucket's key-list head/tail to empty. O(1). Fails closed via _poolExhausted if
     * both are spent -- which CANNOT happen (the pool holds capacity + 1 usable
     * buckets, >= the transient peak); the guard is defense in depth.
     * @private
     * @returns {number} the bucket id (1-based)
     */
    _allocBucket(freq) {
        let b;
        if (this._bFreeTop > 0) b = this._bFree[--this._bFreeTop];
        else if (this._bBump <= this._bCap) b = this._bBump++;
        else return this._poolExhausted();
        this._bFreq[b] = freq;
        this._bHead[b] = FREQ_NIL;
        this._bTail[b] = FREQ_NIL;
        return b;
    }

    /** @private */
    _oob(k) {
        // String(k) -- NOT '+ k' / a template literal: those THROW on a Symbol,
        // which would turn a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] key out of universe [0, ' + this._universe + '): ' + String(k));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] FreqO1 full (capacity ' + this._cap + ')');
    }

    /** @private */
    _freqCeil() {
        throw new RangeError('[lite-o1] FreqO1 frequency ceiling ' + this._maxFreq + ' reached');
    }

    /** @private -- unreachable under the contract (pool sized to the transient peak). */
    _poolExhausted() {
        throw new RangeError('[lite-o1] FreqO1 bucket pool exhausted (capacity ' + this._cap + ')');
    }
}

/**
 * Largest priority CEILING a BucketQueue can honor. The per-bucket `_bHead` /
 * `_bTail` arrays are length `ceiling + 1`, so the ceiling is bounded to 2^31-1 --
 * the last integer for which `ceiling + 1` is a legal `Uint32Array` length (2^31).
 * This is a TYPE bound, not a practical size: a ceiling near 2^31 is an ~8 GiB
 * bucket column, an O(ceiling) space cost no host allocates (the documented
 * space co-headline). The ceiling is a fail-closed guard, not a recommendation.
 */
const MAX_CEILING = 0x7FFFFFFF; // 2^31 - 1

/**
 * NIL for BucketQueue's intrusive pointers (`_nk` / `_pk` / `_bHead` / `_bTail`),
 * which store DENSE indices in [0, capacity). 0 is a valid dense index, so the
 * sentinel is the top uint32 value -- never a legal index (a dense index reaches
 * 0xFFFFFFFF only at capacity 2^32, a size no host allocates). It is also always
 * `>= _n`, so the same `head >= _n` test that voids stale post-clear heads also
 * treats a NIL head as an empty bucket.
 */
const BQ_NIL = 0xFFFFFFFF; // 2^32 - 1

/**
 * BucketQueue (a "Dial" / bucket priority queue) -- a zero-GC, AMORTIZED O(1)
 * monotone integer priority queue over PRIVATE `Uint32Array` columns and a STATIC
 * bucket-per-priority array. It is the standalone primitive behind Dial's algorithm
 * (Dijkstra with a bucketed frontier over small integer priorities): insert a key at
 * an integer priority, decreaseKey it downward, and extractMin drains keys in
 * NON-DECREASING priority order.
 *
 * MONOTONE contract (this is what buys the amortized O(1)): the extract order is
 * non-decreasing and the internal `cursor` -- the frontier priority -- NEVER rewinds.
 * An insert at a priority BELOW the cursor, or a decreaseKey to a new priority below
 * the cursor, THROWS `[lite-o1]` fail-closed (a byte-identical no-op). Because the
 * cursor only moves forward, its total travel across a full drain is at most
 * `ceiling + 1`, so the per-extractMin bucket scan amortizes to O(1) even though a
 * single extractMin is O(gap) worst-case (the honest amortized-not-worst-case
 * asterisk, like MonoDeque / UnionFind).
 *
 * Layout (all PRIVATE, no public SlotPool -- ADR 0003's deferral stands):
 *   - KEYS ride SparseSet's dense + sparse cross-check -- `_dense[i]` is the key at
 *     dense index i, `_sparse[k]` maps k back, membership is
 *     `_sparse[k] < _n && _dense[_sparse[k]] === k`. The dense index i IS the stable
 *     node identity the intrusive lists use, so `clear()` is O(1).
 *   - Per KEY (indexed by dense index i): `_prio[i]` (its priority == its bucket
 *     index), and `_nk[i]` / `_pk[i]` (an intrusive DOUBLY-linked FIFO list of dense
 *     indices WITHIN a bucket, oldest -> newest; NIL = BQ_NIL).
 *   - Per BUCKET (a STATIC array indexed by priority 0..ceiling, NO free-list):
 *     `_bHead[p]` / `_bTail[p]` (the FIFO oldest / newest key node in bucket p, for
 *     O(1) head-pop + O(1) tail-append). `_cur` is the monotone cursor: extractMin /
 *     peekMin advance it FORWARD over emptied buckets to the min non-empty bucket.
 *
 * O(1) CLEAR over static buckets: `clear()` resets two scalars (`_n = 0`, `_cur = 0`)
 * and zeroes NO store -- but the static `_bHead` / `_bTail` retain stale dense indices
 * from the prior generation. They are voided by the SAME `i < _n` cross-check that
 * voids stale sparse entries: a bucket p is non-empty iff `_bHead[p] < _n &&
 * _prio[_bHead[p]] === p`. A stale head is either `>= _n` (never re-used) or points to
 * a node no longer at priority p, so it reads as empty; and a head that passes both
 * tests was provably (re-)inserted into bucket p this generation, so it is genuinely
 * the current head. This makes the static buckets safe with no per-bucket reset.
 *
 * Surface: `insert(key, prio) -> this` (throws on a bad key / bad prio / prio below
 * the cursor / full; an already-present key is an IDEMPOTENT no-op -- lower it with
 * decreaseKey); `decreaseKey(key, newPrio) -> this` (throws on a bad key / bad prio /
 * newPrio below the cursor; an ABSENT key, or a newPrio that is not a strict decrease,
 * is a documented no-op -- the conventional relaxation semantics); `extractMin() ->
 * key|undefined` (removes the min-priority key, FIFO on ties; advances the cursor;
 * `undefined` on empty, NEVER throws); `peekMin() -> key|undefined`; `priorityOf(key)
 * -> number` (the priority, or -1 if absent / bad -- NEVER throws); `has(key) ->
 * boolean`; `size` / `capacity` / `universe` / `ceiling` / `cursor` getters;
 * `clear() -> void`; `forEach(fn)` + `[Symbol.iterator]` (DENSE STORAGE order, NOT
 * priority order).
 *
 * KEY / PRIORITY model: keys are integers [0, universe); priorities are integers
 * [0, ceiling]. Both guards are typeof-first (`typeof x !== 'number' ||
 * (x >>> 0) !== x || x >= bound`) so a Symbol / BigInt never reaches the coercing
 * `>>>`; the cold throw builders name the offender with `String(x)`. `null` is not
 * zero (`(null >>> 0) === null` is false). Fail closed on the MUTATORS (insert /
 * decreaseKey throw), ABSENT on the QUERIES (has / priorityOf never throw).
 *
 * Pool sizing (why exhaustion is impossible under contract, yet still fails closed):
 * at most `capacity` keys are live at once, one node slot per key (`_dense` / `_prio`
 * / `_nk` / `_pk` are all capacity-sized), so the `_n === _cap` guard rejects a NEW
 * key past capacity as a byte-identical no-op and no node slot is ever over-allocated.
 * The buckets are static (0..ceiling), so there is no bucket free-list to exhaust.
 */
export class BucketQueue {
    /**
     * @param {number} universe        exclusive key ceiling; integer in [1, 2^32].
     * @param {number} ceiling         inclusive max priority; integer in [0, 2^31-1].
     *                                  Priorities are [0, ceiling]; space is O(ceiling).
     * @param {number} [capacity=universe]  max simultaneously-live keys; integer in [1, universe].
     */
    constructor(universe, ceiling, capacity = universe) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on
        // a Symbol / BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof universe !== 'number' || !Number.isInteger(universe) ||
            universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + String(universe));
        }
        if (typeof ceiling !== 'number' || !Number.isInteger(ceiling) ||
            ceiling < 0 || ceiling > MAX_CEILING) {
            throw new RangeError(
                '[lite-o1] ceiling must be an integer in [0, 2^31-1], got ' + String(ceiling));
        }
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + String(capacity));
        }
        this._universe = universe;
        this._ceiling = ceiling;
        this._ceilP1 = ceiling + 1;               // prio is valid iff prio < _ceilP1 (i.e. <= ceiling)
        this._cap = capacity;
        // ---- key substrate (dense + sparse cross-check; dense index = node id) ----
        this._dense = new Uint32Array(capacity);  // dense[i] = the i-th live key
        this._sparse = new Uint32Array(universe); // sparse[k] = dense index (valid iff cross-check)
        this._prio = new Uint32Array(capacity);   // prio[i] = priority of dense[i] == its bucket index
        this._nk = new Uint32Array(capacity);     // nk[i]/pk[i] = next/prev dense index in the
        this._pk = new Uint32Array(capacity);     //   bucket's FIFO key list (NIL = BQ_NIL)
        this._n = 0;                              // live key count
        // ---- static buckets (one per priority 0..ceiling; NO free-list) ----
        this._bHead = new Uint32Array(this._ceilP1).fill(BQ_NIL); // FIFO oldest node in bucket p
        this._bTail = new Uint32Array(this._ceilP1).fill(BQ_NIL); // FIFO newest node in bucket p
        this._cur = 0;                            // monotone cursor: the frontier priority (never rewinds)
    }

    /** Number of live keys. O(1). */
    get size() { return this._n; }

    /** Max simultaneously-live keys this queue was sized for. O(1). */
    get capacity() { return this._cap; }

    /** Exclusive key ceiling; keys are [0, universe). O(1). */
    get universe() { return this._universe; }

    /** Inclusive priority ceiling; priorities are [0, ceiling]. O(1). */
    get ceiling() { return this._ceiling; }

    /** The monotone cursor (frontier priority); never rewinds. O(1). */
    get cursor() { return this._cur; }

    /**
     * True iff k is tracked. O(1): the SparseSet cross-check. A bad key (negative,
     * fractional, NaN, null, Symbol, BigInt, >= universe) is ABSENT, never a throw.
     * The `typeof` short-circuits BEFORE `>>>` runs (which coerces + THROWS on a
     * Symbol / BigInt); `(k >>> 0) !== k` then rejects every non-uint32 number.
     */
    has(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return false;
        const i = this._sparse[k];
        return i < this._n && this._dense[i] === k;
    }

    /**
     * k's current priority, or -1 if k is absent or a bad key. O(1). NEVER throws
     * (mirrors the never-throw query contract). -1 is the unambiguous "not tracked"
     * sentinel: every real priority is a non-negative integer in [0, ceiling].
     * @returns {number}
     */
    priorityOf(k) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return -1;
        const i = this._sparse[k];
        return (i < this._n && this._dense[i] === k) ? this._prio[i] : -1;
    }

    /**
     * Insert key k at integer priority p. O(1). Fails closed, ALL guards preceding
     * every write (a byte-identical no-op on any reject): a bad key throws via _oob;
     * a bad priority (not a uint32 in [0, ceiling]) throws via _badPrio; a priority
     * BELOW the monotone cursor throws via _rewind; a NEW key when full throws via
     * _full. An already-present key is an IDEMPOTENT no-op (the priority arg is still
     * validated) -- use decreaseKey to lower a tracked key.
     * @param {number} k  a key integer in [0, universe)
     * @param {number} p  a priority integer in [0, ceiling], p >= cursor
     * @returns {BucketQueue} this
     */
    insert(k, p) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return this._oob(k);
        if (typeof p !== 'number' || (p >>> 0) !== p || p >= this._ceilP1) return this._badPrio(p);
        if (p < this._cur) return this._rewind(p);
        const si = this._sparse[k];
        if (si < this._n && this._dense[si] === k) return this; // present -> idempotent no-op
        if (this._n === this._cap) return this._full();
        this._insertOne(k, p);
        return this;
    }

    /**
     * Lower key k's priority to newPrio. O(1). Fails closed (all guards precede every
     * write): a bad key throws via _oob; a bad newPrio throws via _badPrio; a newPrio
     * BELOW the cursor throws via _rewind. An ABSENT key is a documented no-op (there
     * is no priority to relax -- mirrors the family's never-throw-on-a-benign-absent
     * discipline), and a newPrio that is NOT a strict decrease (>= the key's current
     * priority) is a documented no-op (the conventional relaxation semantics: a
     * decrease-key only ever lowers, never raises).
     * @param {number} k        a key integer in [0, universe)
     * @param {number} newPrio  the new priority, <= current AND >= cursor
     * @returns {BucketQueue} this
     */
    decreaseKey(k, newPrio) {
        if (typeof k !== 'number' || (k >>> 0) !== k || k >= this._universe) return this._oob(k);
        if (typeof newPrio !== 'number' || (newPrio >>> 0) !== newPrio || newPrio >= this._ceilP1) {
            return this._badPrio(newPrio);
        }
        if (newPrio < this._cur) return this._rewind(newPrio);
        const i = this._sparse[k];
        if (i >= this._n || this._dense[i] !== k) return this; // absent -> vacuous no-op
        const old = this._prio[i];
        if (newPrio >= old) return this;                       // not a strict decrease -> no-op
        // unlink i from bucket `old`.
        const p = this._pk[i];
        const nx = this._nk[i];
        if (p === BQ_NIL) this._bHead[old] = nx; else this._nk[p] = nx;
        if (nx === BQ_NIL) this._bTail[old] = p; else this._pk[nx] = p;
        // relink i at the TAIL of bucket newPrio (FIFO newest). Emptiness of the target
        // is decided by the cross-check BEFORE _prio[i] is rewritten (so h === i cannot
        // confuse the test -- i was in bucket `old`, not newPrio).
        const h = this._bHead[newPrio];
        const empty = h >= this._n || this._prio[h] !== newPrio;
        this._prio[i] = newPrio;
        if (empty) {
            this._bHead[newPrio] = i;
            this._bTail[newPrio] = i;
            this._pk[i] = BQ_NIL;
            this._nk[i] = BQ_NIL;
        } else {
            const t = this._bTail[newPrio];
            this._pk[i] = t;
            this._nk[i] = BQ_NIL;
            this._nk[t] = i;
            this._bTail[newPrio] = i;
        }
        return this;
    }

    /**
     * The minimum-priority key (FIFO tie-break -- earliest-inserted in that bucket)
     * WITHOUT removing it. O(1) AMORTIZED (the cursor advance over emptied buckets is
     * charged once across the whole drain). Advances the monotone cursor to the min
     * non-empty bucket. `undefined` on an empty queue, NEVER throws.
     * @returns {number|undefined}
     */
    peekMin() {
        if (this._n === 0) return undefined;
        let c = this._cur;
        // Advance over empty buckets. A bucket is empty iff its head is not a live
        // node at priority c (NIL / stale-beyond-live via `h >= _n`, or stale-wrong-
        // priority via `_prio[h] !== c`). _n > 0 guarantees the loop terminates.
        // `h` is read inside each step, once per bucket: carried from step to step, a
        // head that can be 0xFFFFFFFF (NIL) is a heap number in Maglev code.
        for (;; c++) {
            const h = this._bHead[c];
            if (h < this._n && this._prio[h] === c) { this._cur = c; return this._dense[h]; }
        }
    }

    /**
     * Remove AND return the minimum-priority key (same selection as peekMin). O(1)
     * AMORTIZED. Advances the cursor FORWARD only (monotone, never rewinds).
     * `undefined` on an empty queue, NEVER throws. The victim's dense slot is filled by
     * the swap-last-into-hole delete uses (with the moved node's intrusive pointers +
     * bucket head/tail fixed up), so the cross-check + the bucket lists stay exact.
     * @returns {number|undefined}
     */
    extractMin() {
        if (this._n === 0) return undefined;
        let c = this._cur, victim;
        for (;; c++) {                       // the head is read per step, as in peekMin
            const h = this._bHead[c];
            if (h < this._n && this._prio[h] === c) { victim = h; break; } // FIFO oldest node in the min bucket
        }
        this._cur = c;
        const key = this._dense[victim];
        // Unlink victim (the head) from bucket c.
        const nx = this._nk[victim];
        this._bHead[c] = nx;
        if (nx === BQ_NIL) this._bTail[c] = BQ_NIL; else this._pk[nx] = BQ_NIL;
        // Swap-remove the victim's dense slot (mirrors FreqO1.popMin / SparseSet.delete).
        const last = --this._n;
        if (victim !== last) {
            const mk = this._dense[last];
            const mp = this._prio[last];
            this._dense[victim] = mk;
            this._sparse[mk] = victim;
            this._prio[victim] = mp;
            const mpr = this._pk[last];
            const mnx = this._nk[last];
            this._pk[victim] = mpr;
            this._nk[victim] = mnx;
            if (mpr === BQ_NIL) this._bHead[mp] = victim; else this._nk[mpr] = victim;
            if (mnx === BQ_NIL) this._bTail[mp] = victim; else this._pk[mnx] = victim;
        }
        return key;
    }

    /**
     * Empty the queue in O(1): reset the live count and the monotone cursor -- two
     * scalars, touching NO backing array. Stale dense/sparse entries fail the has()
     * cross-check, and stale static bucket heads/tails fail the `head < _n &&
     * _prio[head] === p` bucket cross-check, so no store is ever zeroed (mirrors
     * SparseSet.clear() / FreqO1.clear()). After clear() the cursor restarts at 0.
     */
    clear() {
        this._n = 0;
        this._cur = 0;
    }

    /**
     * Iterate live keys in DENSE STORAGE order (insertion order, permuted by an
     * extractMin swap-remove) -- the same alloc-free discipline SparseSet / FreqO1
     * use, NOT priority order. O(size). Re-reads `_n` each step, so a re-entrant
     * extractMin from inside fn self-terminates rather than reading out of bounds.
     * @param {(key:number, priority:number, queue:BucketQueue)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        const p = this._prio;
        for (let i = 0; i < this._n; i++) fn(d[i], p[i], this);
    }

    /**
     * Iterate live keys in dense storage order (same order as forEach). O(size).
     * The ONE per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the
     * zero-alloc claims; use forEach for the alloc-free scan.
     */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._n; i++) yield d[i];
    }

    // ---- private helpers (hot: node/bucket surgery; cold: throw builders) ------

    /**
     * Insert a brand-new key k at priority p: append it to bucket p's FIFO tail
     * (newest), creating the list if the bucket is empty. Assumes k is validated,
     * absent, p >= cursor, and _n < capacity. Bucket emptiness is decided by the
     * cross-check (`h >= j` catches NIL / never-reused / stale-beyond-live; `_prio[h]
     * !== p` catches a stale head re-used at a different priority). O(1).
     * @private
     */
    _insertOne(k, p) {
        const j = this._n;
        const h = this._bHead[p];
        this._dense[j] = k;
        this._sparse[k] = j;
        this._prio[j] = p;
        if (h >= j || this._prio[h] !== p) {
            // empty bucket (NIL / stale): j is the sole node.
            this._bHead[p] = j;
            this._bTail[p] = j;
            this._pk[j] = BQ_NIL;
            this._nk[j] = BQ_NIL;
        } else {
            // non-empty: append j at the tail (FIFO newest at this priority).
            const t = this._bTail[p];
            this._pk[j] = t;
            this._nk[j] = BQ_NIL;
            this._nk[t] = j;
            this._bTail[p] = j;
        }
        this._n = j + 1;
    }

    /** @private */
    _oob(k) {
        // String(k) -- NOT '+ k' / a template literal: those THROW on a Symbol,
        // which would turn a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] key out of universe [0, ' + this._universe + '): ' + String(k));
    }

    /** @private */
    _badPrio(p) {
        throw new RangeError('[lite-o1] priority out of range [0, ' + this._ceiling + ']: ' + String(p));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] BucketQueue full (capacity ' + this._cap + ')');
    }

    /** @private */
    _rewind(p) {
        throw new RangeError('[lite-o1] BucketQueue priority ' + String(p) +
            ' is below the monotone cursor ' + this._cur + ' (extract order must be non-decreasing)');
    }
}

/**
 * NIL for TimerWheel's intrusive per-slot FIFO pointers (`_next` / `_prev` /
 * `_sHead` / `_sTail`), which store DENSE indices in [0, capacity). 0 is a valid
 * dense index, so the sentinel is the top uint32 value -- never a legal index (a
 * dense index reaches 0xFFFFFFFF only at capacity 2^32, a size no host allocates).
 * It is also always `>= _size`, so the same `head >= _size` test that voids stale
 * post-clear heads also treats a NIL head as an empty slot.
 */
const TW_NIL = 0xFFFFFFFF; // 2^32 - 1

/**
 * Largest tick a TimerWheel's monotone `now` may reach. `now` is a plain double
 * counter; 2^53 is the last integer with no larger integer sharing its double, so
 * once `now + ticks` would reach 2^53 the wheel THROWS rather than let `now` alias
 * two ticks to one value (the `(now + delay) & MASK` slot math would then misfile).
 */
const TW_MAX_TICK = 2 ** 53; // 2^53 (Number.MAX_SAFE_INTEGER + 1)

/**
 * TimerWheel -- a zero-GC, WORST-CASE O(1) BOUNDED "simple" timing wheel
 * (Varghese-Lauck 1987, the single-wheel variant -- NOT the hashed / multi-level
 * "rounds" wheel) over PRIVATE `Uint32Array` columns and a STATIC per-slot ring.
 *
 * A timing wheel schedules integer timer ids against a monotone tick clock: a ring
 * of S slots (S a power of two, MASK = S-1), where scheduling id with delay d files
 * it into slot `(now + d) & MASK` and it lives there until fired or canceled. `now`
 * is a monotone tick counter. It is the standalone primitive behind O(1) timer
 * scheduling (discrete-event simulation, connection-timeout wheels, rate limiters,
 * game-loop cooldowns) where a binary-heap timer queue would be O(log n) per op.
 *
 * BOUNDED delay range -- the honest co-headline. Delay is capped at `slots - 1`:
 * that is the documented range ceiling (exactly parallel to BucketQueue's priority
 * ceiling), and space is O(capacity + slots). A "simple" wheel holds exactly one
 * rotation's timers; a delay >= slots would wrap onto a slot already holding
 * nearer-future timers and is REJECTED fail-closed. For unbounded delays a
 * hierarchical / hashed wheel is the right tool (a deferred future member -- see
 * decisions/0014); a simple wheel is FOR a bounded delay horizon.
 *
 * DRAIN-BEFORE-ADVANCE contract -- this is what keeps every hot op worst-case O(1)
 * with NO max-single-op line (there is NO cursor and NO absolute-deadline column):
 *   - `slot[now & MASK]` IS the due set (the timers due at the current tick).
 *   - `drainDue(fn)` fires + removes EXACTLY the timers present in that slot at ENTRY,
 *     O(due), with SNAPSHOT semantics (fn is (id, wheel), HOISTED so the drain loop
 *     itself allocates nothing -- fn is user code, the one documented exception). A
 *     timer (re)scheduled DURING a callback DEFERS to a later drainDue (it never fires
 *     in the same drain, whatever its position or sibling count -- so a self-reschedule
 *     at delay 0 fires exactly once this drain then defers, and the drain always
 *     terminates; the periodic idiom is reschedule at delay >= 1, a future slot). A
 *     timer canceled DURING a callback before it fires does NOT fire. Re-entrant
 *     schedule / cancel / clear from inside a callback are all supported (see drainDue:
 *     the due list is moved into a reserved DRAINING identity at entry, then
 *     head-drained); re-entrant ADVANCE is the one exception -- it throws `[lite-o1]`
 *     fail-closed (advancing mid-drain would strand the un-fired due timers).
 *   - A callback that THROWS aborts the drain: the error propagates unchanged, that timer
 *     counts as fired, and the un-fired remainder stays DUE (re-linked at the front of
 *     the due slot, so it fires first there on the next drainDue); advance() refuses
 *     until it is drained. A nested drainDue from inside a callback throws `[lite-o1]`
 *     only when it would re-use the DRAINING identity; harmless nested calls stay no-ops.
 *   - `advance(ticks)` is FAIL-CLOSED: every slot being LEFT BEHIND must be empty
 *     (drained), else it THROWS `[lite-o1]` as a byte-identical no-op (the check
 *     precedes the `now` mutation). This prevents a silent misfire on lap and is why
 *     there is no cursor: a slot always holds exactly one rotation's timers, so the
 *     slot index alone is unambiguous. `advance(1)` is worst-case O(1) (one emptiness
 *     check + a counter add); `advance(k)` is O(k) emptiness checks.
 *
 * Layout (all PRIVATE, no public SlotPool -- ADR 0003's deferral stands):
 *   - IDS ride SparseSet's dense + sparse cross-check -- `_dense[i]` is the id at
 *     dense index i, `_sparse[id]` maps back, membership is
 *     `_sparse[id] < _size && _dense[_sparse[id]] === id`. The dense index i IS the
 *     stable node identity the intrusive lists use, so `clear()` is O(1).
 *   - Per NODE (dense index i): `_slotOf[i]` (which slot the node is in, for cancel's
 *     head/tail fixup) and `_next[i]` / `_prev[i]` (an intrusive doubly-linked FIFO
 *     list of dense indices WITHIN a slot; NIL = TW_NIL).
 *   - Per SLOT (`_sHead` / `_sTail`, a STATIC array of length slots + 1, NO free-list):
 *     indices 0..slots-1 are the wheel; index `slots` is a reserved DRAINING list
 *     identity drainDue relabels the due slot into for snapshot semantics (see drainDue).
 *     `_sHead[s]` / `_sTail[s]` are the FIFO oldest / newest node in slot s; a slot s is
 *     non-empty iff `_sHead[s] < _size && _slotOf[_sHead[s]] === s`.
 *
 * O(1) `clear()` over STATIC slots via the dense cross-check: resets `_size`, `_now` and
 * `_torn`, zeroing NO store. The static `_sHead` / `_sTail` retain stale dense
 * indices from the prior generation and are voided by the SAME `i < _size`
 * cross-check that voids stale sparse entries (the SparseSet gem extended to the slot
 * heads -- identical to BucketQueue's static buckets).
 *
 * ID / DELAY / TICKS model: ids are integers `[0, universe)`; delay is an integer
 * `[0, slots-1]`; ticks is an integer `[0, 2^32-1]`. Every guard is typeof-first
 * (`typeof x !== 'number' || (x >>> 0) !== x || x >= bound`) so a Symbol / BigInt
 * never reaches the coercing `>>>` (which throws a raw `TypeError`) on EITHER the id
 * or the delay/ticks arg; the cold throw builders name the offender with `String(x)`.
 * `null` is not zero. `-0` aliases id 0 and delay 0 via the uint32 coercion. Fail
 * closed on the MUTATORS (schedule / advance throw), ABSENT / never-throw on the
 * QUERIES (has / cancel).
 *
 * Pool sizing (why exhaustion is impossible under contract, yet still fails closed):
 * at most `capacity` ids are live at once, one node slot per id (`_dense` / `_slotOf`
 * / `_next` / `_prev` are all capacity-sized), so the `_size === _capacity` guard
 * rejects a NEW id past capacity as a byte-identical no-op and no node slot is ever
 * over-allocated. The slots are static (0..slots-1), so there is no slot free-list to
 * exhaust.
 */
export class TimerWheel {
    /**
     * @param {number} universe        exclusive id ceiling; integer in [1, 2^32]. Ids are [0, universe).
     * @param {number} slots           number of wheel slots; integer in [1, 2^31], ROUNDED UP to
     *                                  the next power of two. Delay is [0, slots-1] (the rounded value).
     * @param {number} [capacity=universe]  max simultaneously-live timers; integer in [1, universe].
     */
    constructor(universe, slots, capacity = universe) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on
        // a Symbol / BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof universe !== 'number' || !Number.isInteger(universe) ||
            universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + String(universe));
        }
        if (typeof slots !== 'number' || !Number.isInteger(slots) ||
            slots < 1 || slots > MAX_CAPACITY) {
            throw new RangeError(
                '[lite-o1] slots must be an integer in [1, 2^31], got ' + String(slots));
        }
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + String(capacity));
        }
        const s = _roundPow2(slots);
        this._universe = universe;
        this._slots = s;                          // power-of-two slot count (rounded)
        this._mask = s - 1;                       // wrap mask: (tick & MASK) is the slot
        this._cap = capacity;
        // ---- id substrate (dense + sparse cross-check; dense index = node id) ----
        this._dense = new Uint32Array(capacity);  // dense[i] = the i-th live timer id
        this._sparse = new Uint32Array(universe); // sparse[id] = dense index (valid iff cross-check)
        this._slotOf = new Uint32Array(capacity); // slotOf[i] = slot dense[i] sits in
        this._next = new Uint32Array(capacity);   // next[i]/prev[i] = next/prev dense index in the
        this._prev = new Uint32Array(capacity);   //   slot's FIFO list (NIL = TW_NIL)
        this._size = 0;                           // live timer count
        // ---- static slots (one per slot 0..slots-1; NO free-list) ----
        // Length s + 1: slots 0..s-1 are the wheel; index s is the reserved DRAINING list
        // identity drainDue relabels the due slot into (snapshot semantics, see drainDue).
        this._sHead = new Uint32Array(s + 1).fill(TW_NIL); // FIFO oldest node in slot s
        this._sTail = new Uint32Array(s + 1).fill(TW_NIL); // FIFO newest node in slot s
        this._now = 0;                            // monotone tick counter
        this._torn = false;
    }

    /** Number of live timers. O(1). */
    get size() { return this._size; }

    /** Max simultaneously-live timers this wheel was sized for. O(1). */
    get capacity() { return this._cap; }

    /** Exclusive id ceiling; ids are [0, universe). O(1). */
    get universe() { return this._universe; }

    /** Number of wheel slots (power-of-two, rounded up); delay is [0, slots-1]. O(1). */
    get slots() { return this._slots; }

    /** The monotone tick counter. O(1). */
    get now() { return this._now; }

    /**
     * True iff id is scheduled. O(1): the SparseSet cross-check. A bad id (negative,
     * fractional, NaN, null, Symbol, BigInt, >= universe) is ABSENT, never a throw.
     * The `typeof` short-circuits BEFORE `>>>` runs (which coerces + THROWS on a
     * Symbol / BigInt); `(id >>> 0) !== id` then rejects every non-uint32 number.
     */
    has(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return false;
        const i = this._sparse[id];
        return i < this._size && this._dense[i] === id;
    }

    /**
     * Schedule id to fire `delay` ticks from now: file it into slot
     * `(now + delay) & MASK`. O(1) WORST-CASE, zero-alloc. Fails closed, ALL guards
     * preceding every write (a byte-identical no-op on any reject): a bad id throws
     * via _oob; a bad delay (not a uint32 in [0, slots-1]) throws via _badDelay; a
     * NEW id when full throws via _full. An already-present id is an IDEMPOTENT no-op
     * (the delay arg is still validated) -- reschedule = cancel then schedule (mirrors
     * BucketQueue.insert). Guard typeof FIRST on BOTH args so a Symbol / BigInt never
     * reaches the coercing `>>>`.
     * @param {number} id     a timer id integer in [0, universe)
     * @param {number} delay  ticks from now, an integer in [0, slots-1]
     * @returns {TimerWheel} this
     */
    schedule(id, delay) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return this._oob(id);
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= this._slots) return this._badDelay(delay);
        const si = this._sparse[id];
        if (si < this._size && this._dense[si] === id) return this; // present -> idempotent no-op
        if (this._size === this._cap) return this._full();
        this._scheduleOne(id, delay);
        return this;
    }

    /**
     * Cancel id. O(1) WORST-CASE, zero-alloc. Unlink it from its slot FIFO (fixing
     * _sHead / _sTail via _slotOf) then swap the last dense node into its hole (fixing
     * that node's intrusive pointers + slot head/tail), so the cross-check + the slot
     * lists stay exact. Returns true iff id was scheduled; a bad / absent id returns
     * false and NEVER throws (mirrors the query contract). Guard typeof FIRST.
     * @param {number} id
     * @returns {boolean} true iff id was scheduled and removed.
     */
    cancel(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return false;
        const i = this._sparse[id];
        if (i >= this._size || this._dense[i] !== id) return false;
        this._removeNode(i);
        return true;
    }

    /**
     * Fire + remove EXACTLY the set of timers present in the due slot (`slot[now & MASK]`)
     * at the moment drainDue is ENTERED, calling fn(id, wheel) per timer in FIFO order.
     * O(due), zero-alloc. SNAPSHOT semantics; re-entrant schedule / cancel / clear from
     * inside a callback are supported (advance is the one exception -- see below):
     *   - A timer (re)scheduled DURING a callback DEFERS to a later drainDue -- it never
     *     fires in the same drain, regardless of position or sibling count. (So a
     *     self-reschedule at delay 0 fires exactly ONCE this drain, then defers -> the
     *     drain always terminates. The periodic idiom is reschedule at delay >= 1, which
     *     lands in a different, future slot.)
     *   - A timer canceled DURING a callback before it fires does NOT fire.
     *   - A `clear()` during a callback self-terminates the drain (the head-drain loop's
     *     `i >= _size || _slotOf[i] !== draining` guard); the wheel is fully reusable.
     *   - `advance()` during a callback THROWS `[lite-o1]` fail-closed (advancing while a
     *     drain is in flight would strand the un-fired due timers -- see advance()).
     *   - A callback that THROWS: the error propagates out of drainDue UNCHANGED (same
     *     value, same identity). The throwing timer was removed before fn ran, so it counts
     *     as FIRED. The un-fired remainder of this drain stays DUE: it is re-linked at the
     *     FRONT of the due slot (ahead of any delay-0 schedule made during the failed
     *     drain), so it fires first in that slot on the next drainDue, and advance()
     *     REFUSES `[lite-o1]` (drain-before-advance) until that slot is drained. cancel /
     *     has / size / clear see the remainder as ordinary scheduled timers.
     *   - A drainDue from INSIDE a callback THROWS `[lite-o1]` only when it would re-use the
     *     DRAINING identity (the due slot holds a new delay-0 timer while the outer drain
     *     still has un-fired ones); that error reaches the outer drain, which restores its
     *     own remainder as above. A harmless nested call stays as it was: an empty due slot
     *     is a no-op, and a nested call from the LAST pending timer's callback (nothing
     *     left to clobber) drains normally.
     *   - STACK OVERFLOW: a drain that runs out of stack while it moves timers between its lists
     *     stops the wheel. From then on drainDue() and advance() THROW `[lite-o1]` until clear();
     *     schedule / cancel / has / forEach still work. A timer whose callback could not be
     *     entered counts as FIRED. See _tornState.
     *
     * Mechanism (zero-alloc): at entry the due slot's whole FIFO list is MOVED into a
     * reserved DRAINING list identity (`_sHead`/`_sTail` are sized slots + 1; index
     * `_slots` is DRAINING) and every node in it is relabeled `_slotOf = DRAINING`, so the
     * REAL due slot goes empty -- new schedules during fn land in the now-empty real slot
     * (naturally deferred), and cancel() of a still-pending draining node operates on the
     * DRAINING list correctly. The DRAINING list is then HEAD-DRAINED: re-reading its head
     * each step (never a captured index) makes it robust to a re-entrant cancel of ANY
     * not-yet-fired node (including the immediately-following one), and because the
     * DRAINING list only ever SHRINKS during the walk, termination is guaranteed. Both
     * passes are O(due). HOISTED fn keeps the loop alloc-free (fn is user code -- the one
     * documented exception). Empty / stale-after-clear due slots are a no-op via the
     * `h < _size && _slotOf[h] === slot` cross-check. A throw from fn is caught only to
     * run the cold _restoreDrain (re-link the DRAINING remainder at the front of the real
     * slot, relabel it, reset DRAINING to NIL) and is then rethrown as-is.
     * @param {(id:number, wheel:TimerWheel)=>void} fn
     */
    drainDue(fn) {
        if (this._torn) return this._tornState();
        // Array fields are read once into locals to keep the bytecode small. V8 inlines
        // _removeNode into a caller's loop only while the bytecode sum of that loop stays
        // within 920 (Node 26.8.2). See test/WheelLoopBudget.test.js.
        const slotOf = this._slotOf;
        const sHead = this._sHead;
        const sTail = this._sTail;
        const slot = this._now & this._mask;
        const draining = this._slots;               // the reserved DRAINING list identity
        let h = sHead[slot];
        if (h >= this._size || slotOf[h] !== slot) return; // empty / stale -> no-op
        // The short test is false in a normal drain, so the full test stays out of the hot
        // loop, in _drainLive.
        if (sHead[draining] < this._size && this._drainLive()) return this._drainBusy();
        // Move the due list into the DRAINING identity + relabel each node (O(due)), so the
        // REAL slot goes empty and re-entrant schedules during fn defer to a later drain.
        // The walk ends at the stored tail, not at NIL: a cursor that ends at 0xFFFFFFFF is a
        // heap number in Maglev code. The slot is live here, so its head and tail are the two
        // ends of one chain; a wrong tail would make this loop endless.
        const z = sTail[slot];
        this._torn = true;
        for (let n = h; ; n = this._next[n]) { slotOf[n] = draining; if (n === z) break; }
        sHead[draining] = h;
        sTail[draining] = z;
        sHead[slot] = TW_NIL;
        sTail[slot] = TW_NIL;
        this._torn = false;
        // Head-drain the DRAINING list. Re-reading the head each step is robust to a
        // re-entrant cancel of any pending node; the list only shrinks, so it terminates.
        // Two guards SELF-TERMINATE a re-entrant clear() (which bulk-zeros _size, touching
        // NEITHER _sHead[draining] NOR _slotOf), each catching a distinct case -- both
        // required:
        //   - `i >= _size` catches a PURE clear(): _size drops to 0 while the abandoned
        //     draining head keeps its draining label, so the label term alone would still
        //     fire it and drive `--_size` NEGATIVE (fail-open). It also ends the loop on an
        //     empty list: TW_NIL is 0xFFFFFFFF, never below _size.
        //   - `_slotOf[i] !== draining` catches clear() + REPOPULATE in the same callback:
        //     new schedules lift _size back above the stale head index, so `i >= _size` no
        //     longer trips, but that dense index now holds a fresh REAL-slot node -- firing
        //     it would run a just-scheduled timer a tick early (breaking the deferral
        //     contract). A genuine draining head always has _slotOf === draining (the entry
        //     relabel sets it; _removeNode's swap-last copies _slotOf[last], and
        //     _sHead[draining] is only ever set to a draining-labeled node), so neither
        //     term false-trips a normal / re-entrant-cancel drain. Mirrors forEach's
        //     re-read-_size self-terminate discipline.
        try {
            for (;;) {
                const i = sHead[draining];
                if (i >= this._size || slotOf[i] !== draining) break;
                const id = this._dense[i];
                this._removeNode(i);   // unlink from the DRAINING list + swap-remove dense
                fn(id, this);          // fired AFTER removal -> a re-entrant cancel(id) is inert
            }
        } catch (e) {
            if (!this._torn) { this._torn = true; this._restoreDrain(slot); }
            throw e;
        }
    }

    /**
     * True iff the head of the DRAINING list is a live node that still carries the DRAINING
     * label, so the list holds un-fired timers. Cold: drainDue calls it only when the stored
     * head is below `_size`, which is not so in a normal drain. It is so in a drain started
     * from inside a callback while the outer drain still has un-fired timers. After a drain
     * that was cut while it moved timers, `_torn` refuses first (see _tornState).
     * @private
     */
    _drainLive() {
        const h = this._sHead[this._slots];
        return h < this._size && this._slotOf[h] === this._slots;
    }

    /**
     * Advance the tick clock by `ticks` (default 1). FAIL-CLOSED: every slot being
     * LEFT BEHIND (`slot[(now + i) & MASK]` for i in 0..ticks-1) must be EMPTY
     * (drained), else it THROWS `[lite-o1]` as a BYTE-IDENTICAL no-op -- the emptiness
     * scan precedes the `now` mutation, so a rejected advance leaves `now` unchanged.
     * `advance(1)` is worst-case O(1) (one emptiness check + a counter add);
     * `advance(k)` is O(k) checks. `ticks` must be a clean non-negative uint32 (typeof
     * FIRST). `now + ticks` is capped at 2^53 via a `>=` ceiling guard (throwing rather
     * than lose Float precision -- the MonoDeque saturating-counter lesson). Calling
     * advance() from INSIDE a drainDue callback (an in-flight drain) THROWS `[lite-o1]`
     * fail-closed: the due slot's un-fired timers are relabeled DRAINING (not visible to
     * the real-slot emptiness scan), so permitting advance would silently strand them and
     * defeat drain-before-advance. (schedule / cancel / clear from inside a callback stay
     * supported -- only advance is fail-closed mid-drain.) A wheel stopped by a stack overflow
     * also refuses, until clear() (see _tornState).
     * @param {number} [ticks=1]
     * @returns {TimerWheel} this
     */
    advance(ticks = 1) {
        if (typeof ticks !== 'number' || (ticks >>> 0) !== ticks) return this._badTicks(ticks);
        if (this._torn) return this._tornState();
        const now = this._now;
        // >= (not >): keep `now` strictly below 2^53 so every tick stays integer-exact
        // and the `(now + delay) & MASK` slot math never aliases two ticks. Primed by a
        // white-box test that `now + ticks === 2^53` throws (a `>` would be off-by-one).
        if (now + ticks >= TW_MAX_TICK) return this._tickCeil();
        const size = this._size;
        // FAIL-CLOSED against an IN-FLIGHT drain: a live draining-labeled head at the
        // reserved DRAINING identity (index _slots) means un-fired due timers are pending
        // but hidden from the real-slot scan below -- advancing would strand them. After
        // any drain, completed or aborted by a throw (the catch restores), _sHead[_slots]
        // is TW_NIL. After a drain that was cut while it moved timers, `_torn` refuses above:
        // this test cannot see every timer such a drain leaves. A stale head from a pure clear()
        // has dh >= _size or _slotOf[dh] !== _slots (won't false-trip); during fn on a
        // non-last draining node it points to the next live draining node (throws -- right);
        // on the LAST draining node it is TW_NIL (permitted -- nothing left to strand).
        const dh = this._sHead[this._slots];
        if (dh !== TW_NIL && dh < size && this._slotOf[dh] === this._slots) return this._draining();
        const mask = this._mask;
        // Every slot being left behind must be empty (a live head node at that slot).
        for (let i = 0; i < ticks; i++) {
            const slot = (now + i) & mask;
            const h = this._sHead[slot];
            if (h < size && this._slotOf[h] === slot) return this._undrained();
        }
        this._now = now + ticks;
        return this;
    }

    /**
     * Empty the wheel in O(1): reset the live count, the tick clock and `_torn` -- three
     * scalars, touching NO backing array. Stale dense/sparse entries fail the has() cross-check,
     * and stale static slot heads/tails fail the `head < _size && _slotOf[head] === s`
     * slot cross-check, so no store is ever zeroed (mirrors SparseSet / BucketQueue
     * clear()). After clear() the tick clock restarts at 0. A wheel stopped by a stack
     * overflow works again.
     */
    clear() {
        this._size = 0;
        this._now = 0;
        this._torn = false;
    }

    /**
     * Iterate live timers in DENSE STORAGE order (insertion order, permuted by a
     * cancel / drain swap-remove) -- NOT time order. O(size). Re-reads `_size` each
     * step, so a re-entrant cancel from inside fn self-terminates rather than reading
     * out of bounds. A HOISTED callback keeps it allocation-free (the documented O(k)
     * exception, excluded from the zero-alloc-per-op claims). fn is (id, slot, wheel).
     * @param {(id:number, slot:number, wheel:TimerWheel)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        const so = this._slotOf;
        for (let i = 0; i < this._size; i++) fn(d[i], so[i], this);
    }

    /**
     * Iterate live timer ids in dense storage order (same order as forEach). O(size).
     * The ONE per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the
     * zero-alloc claims; use forEach for the alloc-free scan.
     */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._size; i++) yield d[i];
    }

    // ---- private helpers (hot: node/slot surgery; cold: throw builders) ---------

    /**
     * Schedule a brand-new id at `delay`: append it to slot `(now + delay) & MASK`'s
     * FIFO tail (newest), creating the list if the slot is empty. Assumes id is
     * validated, absent, and _size < capacity. Slot emptiness is decided by the
     * cross-check (`h >= j` catches NIL / never-reused / stale-beyond-live; `_slotOf[h]
     * !== slot` catches a stale head re-used at a different slot). O(1).
     * @private
     */
    _scheduleOne(id, delay) {
        const slot = (this._now + delay) & this._mask;
        const j = this._size;
        const h = this._sHead[slot];
        this._dense[j] = id;
        this._sparse[id] = j;
        this._slotOf[j] = slot;
        if (h >= j || this._slotOf[h] !== slot) {
            // empty slot (NIL / stale): j is the sole node.
            this._sHead[slot] = j;
            this._sTail[slot] = j;
            this._prev[j] = TW_NIL;
            this._next[j] = TW_NIL;
        } else {
            // non-empty: append j at the tail (FIFO newest in this slot).
            const t = this._sTail[slot];
            this._prev[j] = t;
            this._next[j] = TW_NIL;
            this._next[t] = j;
            this._sTail[slot] = j;
        }
        this._size = j + 1;
    }

    /**
     * Remove the node at dense index i: unlink it from its list (the slot in `_slotOf[i]`,
     * which may be a real wheel slot OR the DRAINING identity), fixing that list's
     * head/tail, then swap the last live node into index i (fixing that moved node's
     * intrusive pointers + its list head/tail). O(1). Because the moved node's list is
     * read from `_slotOf[last]`, it repairs the DRAINING list too, so a swap during a
     * head-drain leaves the DRAINING head/tail correct.
     * @private
     */
    _removeNode(i) {
        // Fields in locals: smaller bytecode, so V8 can inline this (see drainDue).
        const dense = this._dense;
        const slotOf = this._slotOf;
        const next = this._next;
        const prev = this._prev;
        const sHead = this._sHead;
        const sTail = this._sTail;
        // Unlink i from its list (real slot or DRAINING).
        const slot = slotOf[i];
        const p = prev[i];
        const nx = next[i];
        if (p === TW_NIL) sHead[slot] = nx; else next[p] = nx;
        if (nx === TW_NIL) sTail[slot] = p; else prev[nx] = p;
        // Swap-remove the dense slot (mirrors BucketQueue.extractMin / SparseSet.delete).
        const last = --this._size;
        if (i === last) return;
        const mk = dense[last];
        const ms = slotOf[last];
        dense[i] = mk;
        this._sparse[mk] = i;
        slotOf[i] = ms;
        const mp = prev[last];
        const mn = next[last];
        prev[i] = mp;
        next[i] = mn;
        if (mp === TW_NIL) sHead[ms] = i; else next[mp] = i;
        if (mn === TW_NIL) sTail[ms] = i; else prev[mn] = i;
    }

    /** @private */
    _oob(id) {
        // String(id) -- NOT '+ id' / a template literal: those THROW on a Symbol,
        // which would turn a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] id out of universe [0, ' + this._universe + '): ' + String(id));
    }

    /** @private */
    _badDelay(delay) {
        throw new RangeError('[lite-o1] delay out of range [0, ' + (this._slots - 1) + ']: ' + String(delay));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] TimerWheel full (capacity ' + this._cap + ')');
    }

    /** @private */
    _badTicks(ticks) {
        throw new RangeError('[lite-o1] ticks must be an integer in [0, 2^32-1], got ' + String(ticks));
    }

    /** @private */
    _tickCeil() {
        throw new RangeError('[lite-o1] TimerWheel tick ceiling 2^53 reached; call clear() to reuse');
    }

    /** @private */
    _undrained() {
        throw new RangeError('[lite-o1] TimerWheel advance would skip an undrained due slot; ' +
            'drainDue() before advance() (drain-before-advance)');
    }

    /** @private */
    _drainBusy() {
        throw new RangeError('[lite-o1] TimerWheel drainDue() while an earlier drain is unfinished; ' +
            'a drainDue from inside a callback must wait for the outer drain to return');
    }

    /** @private */
    _restoreDrain(slot) {
        const draining = this._slots;
        const size = this._size;
        const h = this._sHead[draining];
        if (h === TW_NIL || h >= size || this._slotOf[h] !== draining) { this._torn = false; return; }
        const t = this._sTail[draining];
        const rh = this._sHead[slot];
        const live = rh < size && this._slotOf[rh] === slot;
        // Ends at the DRAINING tail, not at NIL (see the relabel walk of the drain).
        for (let n = h; ; n = this._next[n]) { this._slotOf[n] = slot; if (n === t) break; }
        if (live) { this._next[t] = rh; this._prev[rh] = t; } else this._sTail[slot] = t;
        this._sHead[slot] = h;
        this._sHead[draining] = TW_NIL;
        this._sTail[draining] = TW_NIL;
        this._torn = false;
    }

    /**
     * Cold: the refusal of a stopped wheel. `_torn` is set right before a chain walk (the
     * relabel walk of drainDue, the put-back walk of _restoreDrain). It is cleared only when
     * the walk and its head / tail stores are finished, or by clear(); never by a `finally`.
     * A stack overflow can cut a walk, or the call of _restoreDrain itself, and then `_torn`
     * stays set. No user code runs in between, so without an overflow no caller finds it set.
     * A test of the lists is not enough: after a cut, cancel() can move the DRAINING head onto
     * a node that is not relabeled yet. The list then looks finished while it still holds
     * timers, and a later walk may never meet its tail. schedule / cancel / has / forEach walk
     * no chain, so they stay usable on a stopped wheel.
     * @private
     */
    _tornState() {
        throw new RangeError('[lite-o1] TimerWheel is stopped: an earlier drainDue() ran out of stack and its ' +
            'timer lists may be incomplete; read the timers with forEach() if needed, then call clear()');
    }

    /** @private */
    _draining() {
        throw new RangeError('[lite-o1] TimerWheel advance() during an in-flight drainDue; ' +
            'advance only between drains (would strand the un-fired due timers)');
    }
}

/**
 * NIL for HierarchicalTimerWheel's intrusive per-list pointers (`_next` / `_prev` /
 * `_head` / `_tail`), which store DENSE indices in [0, capacity). Identical role to
 * TimerWheel's TW_NIL: 0 is a valid dense index, so the sentinel is the top uint32
 * value -- never a legal index -- and it is always `>= _size`, so the same
 * `head >= _size` test that voids stale post-clear heads treats a NIL head as empty.
 */
const HTW_NIL = 0xFFFFFFFF; // 2^32 - 1

/**
 * Largest tick a HierarchicalTimerWheel's monotone `now` may reach (identical to
 * TW_MAX_TICK). `now` is a plain double; 2^53 is the last integer with no larger
 * integer sharing its double, so once `now + ticks` would reach 2^53 the wheel
 * THROWS rather than let two ticks alias one value (the low-bit slot math would
 * then misfile) or lose the integer precision a stored `_expiry` relies on.
 */
const HTW_MAX_TICK = 2 ** 53; // 2^53 (Number.MAX_SAFE_INTEGER + 1)

// ---- hybrid geometry: 1x256 + 3x64 (the Linux tvec shape), total range 2^26 ----
// Level 0 is 256 slots (8 bits) scanned every tick -- the hot path; levels 1..3 are
// 64 slots each (6 bits), covering [2^8, 2^14), [2^14, 2^20), [2^20, 2^26). The four
// list-head bases pack every level into ONE flat head/tail array (see the class doc).
const HTW_L0_SLOTS = 256;          // level-0 slot count (mask 0xFF, shift 0)
const HTW_L1_BASE = 256;           // flat base of level 1 (64 slots, mask 0x3F, shift 8)
const HTW_L2_BASE = 320;           // flat base of level 2 (64 slots, mask 0x3F, shift 14)
const HTW_L3_BASE = 384;           // flat base of level 3 (64 slots, mask 0x3F, shift 20)
const HTW_HEADS = 448;             // total slot heads = 256 + 3*64
const HTW_DRAINING = 448;          // reserved DRAINING list identity (index HTW_HEADS)
const HTW_L0_MAX = 256;            // delta < this -> level 0 (2^8)
const HTW_L1_MAX = 16384;          // delta < this -> level 1 (2^14)
const HTW_L2_MAX = 1048576;        // delta < this -> level 2 (2^20)
const HTW_MAX_DELTA = 67108864;    // exclusive delay ceiling: 2^26 (delta in [0, 2^26))

/**
 * HierarchicalTimerWheel -- a zero-GC, AMORTIZED O(1) CASCADING timing wheel: the
 * multi-level sibling of TimerWheel, over PRIVATE `Uint32Array` columns and a STATIC
 * per-list ring. Where a simple TimerWheel holds exactly ONE rotation's timers (delay
 * bounded to slots-1), this wheel nests four levels in the Linux `tvec` shape and
 * CASCADES coarse timers down to finer levels as time advances, so it schedules a
 * bounded but far larger delay horizon (delay in [0, 2^26)) with the SAME zero-alloc
 * substrate -- one node per timer, moved between intrusive lists by index only.
 *
 * GEOMETRY (hybrid 1x256 + 3x64, total range 2^26 ticks):
 *   - Level 0: 256 slots, mask 0xFF, shift 0. Scanned EVERY drainDue tick -- the hot
 *     path. A wide root keeps each per-tick drain list short.
 *   - Level 1: 64 slots, mask 0x3F, shift 8.  Covers delay in [2^8,  2^14).
 *   - Level 2: 64 slots, mask 0x3F, shift 14. Covers delay in [2^14, 2^20).
 *   - Level 3: 64 slots, mask 0x3F, shift 20. Covers delay in [2^20, 2^26).
 * All 448 (= 256 + 3*64) list heads live in ONE flat `_head` / `_tail` array plus a
 * reserved DRAINING identity at index 448 (drainDue's snapshot list, exactly as
 * TimerWheel). Level/slot selection for a timer expiring at absolute tick `expiry`
 * with `delta = expiry - now` in [0, 2^26):
 *     delta < 2^8  -> L0, slot =  expiry        & 0xFF
 *     delta < 2^14 -> L1, slot = (expiry >>> 8)  & 0x3F
 *     delta < 2^20 -> L2, slot = (expiry >>> 14) & 0x3F
 *     else         -> L3, slot = (expiry >>> 20) & 0x3F
 * (`expiry` is a Float64 up to 2^53; a bitwise op takes ToUint32(expiry) = expiry mod
 * 2^32, whose low <= 26 bits are exactly the bits the masks read -- so the slot math is
 * correct even past 2^31. `delta` is compared as a plain number, no coercion.)
 *
 * CASCADE (the zero-GC crux): when the level-0 cursor WRAPS (every 256 ticks) the
 * level-1 bucket now coming due is cascaded DOWN; if level 1 also wrapped, level 2 is
 * cascaded; if level 2 wrapped, level 3. On cascade, the due outer bucket is walked and
 * every timer is RE-FILED at its now-correct finer level/slot BY INDEX ONLY -- node
 * pointer surgery between intrusive lists, ZERO allocation. A timer in L1's due bucket
 * always has delta < 256 by then, so it re-files into L0; an L2 timer into L1 or L0; an
 * L3 timer into L2/L1/L0 -- cascade always moves to a FINER (different) list, so the
 * emptied source list can be cleared and the walk always terminates.
 *
 * DRAIN-BEFORE-CASCADE (TimerWheel's drain-before-advance, extended): `drainDue(fn)`
 * fires + removes EXACTLY the timers in the level-0 due list `slot[now & 0xFF]` at
 * ENTRY (SNAPSHOT semantics, O(due), fn HOISTED so the loop allocates nothing).
 * `advance(ticks)` steps the clock; each level-0 slot LEFT BEHIND must be EMPTY
 * (drained) or it THROWS `[lite-o1]` fail-closed. Because a rotation is fully drained
 * before the wrap that cascades the next level down, cascade never buries an un-fired
 * due timer. HONESTY: advance is AMORTIZED O(1) per tick -- a cascade tick is O(levels)
 * <= 4 list moves plus the moved bucket's timers (each timer cascades at most
 * levels-1 times over its whole life). That per-wrap SPIKE is the teaching feature, not
 * a defect (the witness prints it beside a typical tick); it is not smoothed away.
 *
 * RE-ENTRANCY: inside a fired callback, schedule / cancel (incl. self) / clear are
 * LEGAL and safe (the due list is moved into the reserved DRAINING identity at entry,
 * then head-drained -- a (re)scheduled timer lands in the now-empty real slot and
 * DEFERS to a later drain; a canceled not-yet-fired timer does not fire). A re-entrant
 * `advance()` (nested time-advance, whether from inside a drainDue callback or a nested
 * advance) THROWS `[lite-o1]`: a `_busy` flag guards the whole drain + cascade + advance
 * region and is restored in `finally`. A callback that THROWS aborts the drain: the error
 * propagates unchanged, that timer counts as fired, and the un-fired remainder stays DUE
 * (re-linked at the front of the level-0 due slot, so it fires first there on the next
 * drainDue); advance() refuses until it is drained. A nested drainDue from inside a
 * callback throws `[lite-o1]` only when it would re-use the DRAINING identity; harmless
 * nested calls stay no-ops.
 *
 * Layout (all PRIVATE, mirrors TimerWheel's substrate; diverges only where the
 * multi-level heads require it -- `_listOf` names a FLAT list index, and `_expiry`
 * stores the absolute tick needed to re-file on cascade):
 *   - IDS ride SparseSet's dense + sparse cross-check (`_dense[i]` is the id at dense
 *     index i; `_sparse[id]` maps back; the dense index i IS the node identity the
 *     intrusive lists use, so `clear()` is O(1)).
 *   - Per NODE (dense index i): `_listOf[i]` (the flat list it sits in: 0..447, or the
 *     DRAINING identity 448), `_next[i]` / `_prev[i]` (an intrusive doubly-linked FIFO
 *     of dense indices within a list; NIL = HTW_NIL), and `_expiry[i]` (absolute
 *     expiry tick, a Float64 so it stays integer-exact to 2^53).
 *   - Per LIST (`_head` / `_tail`, a STATIC array of length HTW_HEADS + 1): a list L is
 *     non-empty iff `_head[L] < _size && _listOf[_head[L]] === L` (the SparseSet
 *     cross-check extended to the list heads -- identical to TimerWheel's slot heads),
 *     so `clear()` resets three scalars and zeroes NO store.
 *
 * ID / DELAY / TICKS model: ids are integers [0, universe); delay is an integer
 * [0, 2^26); ticks is an integer [0, 2^32-1]. Every guard is typeof-first
 * (`typeof x !== 'number' || (x >>> 0) !== x || x >= bound`) so a Symbol / BigInt never
 * reaches the coercing `>>>`; the cold builders name the offender with `String(x)`.
 * `null` is not zero. `-0` aliases id 0 / delay 0 via the uint32 coercion. Fail closed
 * on the MUTATORS (schedule / advance throw a BYTE-IDENTICAL no-op -- every guard
 * precedes the first write), ABSENT / never-throw on the QUERIES (has / cancel).
 */
export class HierarchicalTimerWheel {
    /**
     * @param {number} universe            exclusive id ceiling; integer in [1, 2^32]. Ids are [0, universe).
     * @param {number} [capacity=universe] max simultaneously-live timers; integer in [1, universe].
     */
    constructor(universe, capacity = universe) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on a
        // Symbol / BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof universe !== 'number' || !Number.isInteger(universe) ||
            universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + String(universe));
        }
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + String(capacity));
        }
        this._universe = universe;
        this._cap = capacity;
        // ---- id substrate (dense + sparse cross-check; dense index = node id) ----
        this._dense = new Uint32Array(capacity);   // dense[i] = the i-th live timer id
        this._sparse = new Uint32Array(universe);  // sparse[id] = dense index (valid iff cross-check)
        this._listOf = new Uint32Array(capacity);  // listOf[i] = flat list dense[i] sits in (0..447 or DRAINING)
        this._next = new Uint32Array(capacity);    // next[i]/prev[i] = next/prev dense index in the
        this._prev = new Uint32Array(capacity);    //   list's FIFO order (NIL = HTW_NIL)
        this._expiry = new Float64Array(capacity); // expiry[i] = absolute expiry tick (integer-exact to 2^53)
        this._size = 0;                            // live timer count
        // ---- static lists (0..447 = the 4 levels; index 448 = DRAINING) ----
        this._head = new Uint32Array(HTW_HEADS + 1).fill(HTW_NIL); // FIFO oldest node per list
        this._tail = new Uint32Array(HTW_HEADS + 1).fill(HTW_NIL); // FIFO newest node per list
        this._now = 0;                             // monotone tick counter
        this._torn = false;
        this._busy = false;                        // guards the drain + cascade + advance region
    }

    /** Number of live timers. O(1). */
    get size() { return this._size; }

    /** Max simultaneously-live timers this wheel was sized for. O(1). */
    get capacity() { return this._cap; }

    /** Exclusive id ceiling; ids are [0, universe). O(1). */
    get universe() { return this._universe; }

    /** The monotone tick counter. O(1). */
    get now() { return this._now; }

    /** Largest schedulable delay (2^26 - 1); delay is [0, maxDelay]. O(1). */
    get maxDelay() { return HTW_MAX_DELTA - 1; }

    /**
     * True iff id is scheduled. O(1): the SparseSet cross-check. A bad id (negative,
     * fractional, NaN, null, Symbol, BigInt, >= universe) is ABSENT, never a throw. The
     * `typeof` short-circuits BEFORE `>>>` runs (which coerces + THROWS on a Symbol /
     * BigInt); `(id >>> 0) !== id` then rejects every non-uint32 number.
     */
    has(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return false;
        const i = this._sparse[id];
        return i < this._size && this._dense[i] === id;
    }

    /**
     * Schedule id to fire `delay` ticks from now: file it at level/slot chosen from
     * `delay` (== delta at schedule time) and `expiry = now + delay`. O(1) worst-case,
     * zero-alloc. Fails closed, ALL guards preceding every write (a byte-identical
     * no-op on any reject): a bad id throws via _oob; a bad delay (not a uint32 in
     * [0, 2^26)) throws via _badDelay; a NEW id when full throws via _full; an expiry
     * that would reach 2^53 throws via _tickCeil (keeping `_expiry` integer-exact). An
     * already-present id is an IDEMPOTENT no-op (the delay arg is still validated) --
     * reschedule = cancel then schedule (mirrors TimerWheel). Guard typeof FIRST on
     * BOTH args so a Symbol / BigInt never reaches the coercing `>>>`.
     * @param {number} id     a timer id integer in [0, universe)
     * @param {number} delay  ticks from now, an integer in [0, 2^26)
     * @returns {HierarchicalTimerWheel} this
     */
    schedule(id, delay) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return this._oob(id);
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= HTW_MAX_DELTA) return this._badDelay(delay);
        const si = this._sparse[id];
        if (si < this._size && this._dense[si] === id) return this; // present -> idempotent no-op
        if (this._size === this._cap) return this._full();
        // Keep `now + delay` strictly below 2^53 so the stored expiry stays integer-exact
        // and the low-bit slot math never aliases (the MonoDeque saturating-counter lesson).
        if (this._now + delay >= HTW_MAX_TICK) return this._tickCeil();
        const j = this._size;
        const expiry = this._now + delay;
        this._dense[j] = id;
        this._sparse[id] = j;
        this._expiry[j] = expiry;
        this._fileByDelta(j, delay, expiry); // delta === delay for a fresh schedule
        this._size = j + 1;
        return this;
    }

    /**
     * Cancel id. O(1) worst-case, zero-alloc. Unlink it from its list (fixing that
     * list's head/tail via _listOf) then swap the last dense node into its hole (fixing
     * that node's intrusive pointers + its list head/tail), so the cross-check + the
     * lists stay exact. Returns true iff id was scheduled; a bad / absent id returns
     * false and NEVER throws (mirrors the query contract). Guard typeof FIRST.
     * @param {number} id
     * @returns {boolean} true iff id was scheduled and removed.
     */
    cancel(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return false;
        const i = this._sparse[id];
        if (i >= this._size || this._dense[i] !== id) return false;
        this._removeNode(i);
        return true;
    }

    /**
     * Fire + remove EXACTLY the set of timers present in the level-0 due list
     * (`slot[now & 0xFF]`) at the moment drainDue is ENTERED, calling fn(id, wheel) per
     * timer in FIFO order. O(due), zero-alloc. SNAPSHOT semantics identical to
     * TimerWheel: at entry the due list is MOVED into the reserved DRAINING identity and
     * every node relabeled `_listOf = DRAINING`, so the REAL slot goes empty (a
     * re-entrant (re)schedule during fn lands there and DEFERS), then the DRAINING list
     * is HEAD-DRAINED (re-reading the head each step is robust to a re-entrant cancel of
     * any pending node, and the list only shrinks so it terminates). `_busy` is set
     * across the drain so a re-entrant advance() throws; a re-entrant clear()
     * self-terminates via the `i >= _size || _listOf[i] !== DRAINING` guard. fn is user
     * code -- the one documented alloc exception.
     *   - A callback that THROWS: the error propagates out of drainDue UNCHANGED (same
     *     value, same identity). The throwing timer was removed before fn ran, so it counts
     *     as FIRED. The un-fired remainder of this drain stays DUE: the catch (beside the
     *     `finally` that resets `_busy`, and run before it) re-links it at the FRONT of the
     *     level-0 due slot (ahead of any delay-0 schedule made during the failed drain), so
     *     it fires first in that slot on the next drainDue, and advance() REFUSES
     *     `[lite-o1]` (drain-before-cascade) until that slot is drained. cancel / has /
     *     size / clear see the remainder as ordinary scheduled timers.
     *   - A drainDue from INSIDE a callback THROWS `[lite-o1]` only when it would re-use the
     *     DRAINING identity (the due slot holds a new delay-0 timer while the outer drain
     *     still has un-fired ones); that error reaches the outer drain, which restores its
     *     own remainder as above. A harmless nested call stays as it was: an empty due slot
     *     is a no-op, and a nested call from the LAST pending timer's callback (nothing
     *     left to clobber) drains normally.
     *   - STACK OVERFLOW: a drain that runs out of stack while it moves timers between its lists
     *     stops the wheel. From then on drainDue() and advance() THROW `[lite-o1]` until clear();
     *     schedule / cancel / has / forEach still work. A timer whose callback could not be
     *     entered counts as FIRED. See TimerWheel._tornState.
     * @param {(id:number, wheel:HierarchicalTimerWheel)=>void} fn
     */
    drainDue(fn) {
        if (this._torn) return this._tornState();
        // Fields in locals: smaller bytecode, for V8 inlining (see TimerWheel.drainDue).
        const listOf = this._listOf;
        const head = this._head;
        const tail = this._tail;
        const slot = this._now & 0xFF;             // level-0 due list
        const draining = HTW_DRAINING;
        let h = head[slot];
        if (h >= this._size || listOf[h] !== slot) return; // empty / stale -> no-op
        // False in a normal drain; the full test is in _drainLive (see TimerWheel.drainDue).
        if (head[draining] < this._size && this._drainLive()) return this._drainBusy();
        this._torn = true;
        for (let n = h; n !== HTW_NIL; n = this._next[n]) listOf[n] = draining;
        head[draining] = h;
        tail[draining] = tail[slot];
        head[slot] = HTW_NIL;
        tail[slot] = HTW_NIL;
        this._torn = false;
        const wasBusy = this._busy;
        this._busy = true; // block a re-entrant advance() across the fired callbacks
        try {
            for (;;) {
                const i = head[draining]; // NIL is never below _size: an empty list ends here
                if (i >= this._size || listOf[i] !== draining) break;
                const id = this._dense[i];
                this._removeNode(i);   // unlink from the DRAINING list + swap-remove dense
                fn(id, this);          // fired AFTER removal -> a re-entrant cancel(id) is inert
            }
        } catch (e) {
            if (!this._torn) { this._torn = true; this._restoreDrain(slot); }
            throw e;
        } finally {
            this._busy = wasBusy;
        }
    }

    /**
     * True iff the DRAINING head is live and still labeled DRAINING (see
     * TimerWheel._drainLive). Read the list, never `_busy`: `_busy` is also true in a harmless
     * nested drain.
     * @private
     */
    _drainLive() {
        const h = this._head[HTW_DRAINING];
        return h < this._size && this._listOf[h] === HTW_DRAINING;
    }

    /**
     * Advance the tick clock by `ticks` (default 1). Per tick: the level-0 slot being
     * LEFT BEHIND (`now & 0xFF`) must be EMPTY (drained) or it THROWS `[lite-o1]`
     * (drain-before-advance / drain-before-cascade); then `now` increments, and if that
     * increment WRAPS level 0 (`(now & 0xFF) === 0`) the next level's now-due bucket is
     * cascaded down (nested: level 2 if level 1 also wrapped, level 3 if level 2 also
     * wrapped). advance(1) is worst-case O(1) on a normal tick and O(levels + bucket) on
     * a cascade tick -- the teaching SPIKE (roughly 1 tick in 256), amortized O(1) over a
     * timer's life. `advance(1)` is a BYTE-IDENTICAL no-op on the undrained throw (the
     * emptiness check precedes every mutation); `advance(k)` commits the drained prefix
     * (the wheel stays a valid representation at each intermediate `now`). Fails closed:
     * a non-uint32 `ticks` throws via _badTicks; `now + ticks` reaching 2^53 throws via
     * _tickCeil; a re-entrant advance (nested, or from inside a drainDue callback, seen
     * via `_busy`) throws via _advancing. A cascade that runs out of stack stops the wheel at
     * the new `now`: drainDue() and advance() then refuse until clear() (see _tornState).
     * @param {number} [ticks=1]
     * @returns {HierarchicalTimerWheel} this
     */
    advance(ticks = 1) {
        if (typeof ticks !== 'number' || (ticks >>> 0) !== ticks) return this._badTicks(ticks);
        if (this._torn) return this._tornState();
        if (this._busy) return this._advancing(); // nested / in-flight-drain advance is fail-closed
        if (this._now + ticks >= HTW_MAX_TICK) return this._tickCeil();
        this._busy = true;
        try {
            for (let t = 0; t < ticks; t++) {
                const slot = this._now & 0xFF;
                const h = this._head[slot];
                if (h < this._size && this._listOf[h] === slot) return this._undrained();
                const now = this._now + 1;
                this._now = now;
                if ((now & 0xFF) === 0) {
                    this._torn = true;
                    // level 0 wrapped -> cascade level 1's now-due bucket down (and deeper
                    // on a nested wrap). A cascaded timer always re-files into a FINER level.
                    const i1 = (now >>> 8) & 0x3F;
                    this._cascade(HTW_L1_BASE + i1);
                    if (i1 === 0) {
                        const i2 = (now >>> 14) & 0x3F;
                        this._cascade(HTW_L2_BASE + i2);
                        if (i2 === 0) {
                            this._cascade(HTW_L3_BASE + ((now >>> 20) & 0x3F));
                        }
                    }
                    this._torn = false;
                }
            }
        } finally {
            this._busy = false;
        }
        return this;
    }

    /**
     * Empty the wheel in O(1): reset the live count, the tick clock and `_torn` -- three
     * scalars, touching NO backing array. Stale dense/sparse entries fail the has() cross-check,
     * and stale static list heads/tails fail the `head < _size && _listOf[head] === L`
     * cross-check, so no store is ever zeroed (mirrors TimerWheel). After clear() the
     * tick clock restarts at 0, and a wheel stopped by a stack overflow works again. Legal
     * from inside a drainDue callback.
     */
    clear() {
        this._size = 0;
        this._now = 0;
        this._torn = false;
    }

    /**
     * Iterate live timers in DENSE STORAGE order (insertion order, permuted by a
     * cancel / drain / cascade swap-remove) -- NOT time order. O(size). Re-reads `_size`
     * each step, so a re-entrant cancel from inside fn self-terminates. A HOISTED
     * callback keeps it allocation-free (the documented O(k) exception). fn is
     * (id, expiry, wheel).
     * @param {(id:number, expiry:number, wheel:HierarchicalTimerWheel)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        const e = this._expiry;
        for (let i = 0; i < this._size; i++) fn(d[i], e[i], this);
    }

    /**
     * Iterate live timer ids in dense storage order (same order as forEach). O(size).
     * The ONE per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the
     * zero-alloc claims; use forEach for the alloc-free scan.
     */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._size; i++) yield d[i];
    }

    // ---- private helpers (hot: node/list surgery + cascade; cold: throw builders) ----

    /**
     * File node j into the level/slot chosen from `delta` (the level) and `expiry` (the
     * slot within that level). Used by schedule (delta === delay) and by cascade
     * (delta === expiry - now). O(1). See the class doc for the selection table.
     * @private
     */
    _fileByDelta(j, delta, expiry) {
        let list;
        if (delta < HTW_L0_MAX) list = expiry & 0xFF;
        else if (delta < HTW_L1_MAX) list = HTW_L1_BASE + ((expiry >>> 8) & 0x3F);
        else if (delta < HTW_L2_MAX) list = HTW_L2_BASE + ((expiry >>> 14) & 0x3F);
        else list = HTW_L3_BASE + ((expiry >>> 20) & 0x3F);
        this._linkTail(j, list);
    }

    /**
     * Append node j to the FIFO tail of flat list `list`, creating the list if empty.
     * The list is empty iff its stored tail is NIL / stale-beyond-live (`t >= _size`) or
     * points at a node re-used in a different list (`_listOf[t] !== list`) -- the same
     * cross-check that voids stale heads after clear(). O(1). j is labeled LAST: in a cascade
     * a stale tail left by clear() can be j itself, and an earlier label would make the test
     * read j as a live tail (and link j to itself).
     * @private
     */
    _linkTail(j, list) {
        const t = this._tail[list];
        if (t >= this._size || this._listOf[t] !== list) {
            // empty list (NIL / stale): j is the sole node.
            this._head[list] = j;
            this._tail[list] = j;
            this._prev[j] = HTW_NIL;
            this._next[j] = HTW_NIL;
        } else {
            // non-empty: append j at the tail (FIFO newest in this list).
            this._prev[j] = t;
            this._next[j] = HTW_NIL;
            this._next[t] = j;
            this._tail[list] = j;
        }
        this._listOf[j] = list;
    }

    /**
     * Cascade flat list `srcList` DOWN: re-file every timer in it at its now-correct
     * finer level/slot BY INDEX ONLY, then empty the source. O(bucket), zero-alloc. The
     * source head is captured, then the source list is DETACHED (head/tail -> NIL)
     * BEFORE re-filing, so re-filing (always into a FINER, different list) cannot corrupt
     * the walk; `nx` is captured before each node's pointers are overwritten. An empty /
     * stale source is a no-op via the cross-check.
     * @private
     */
    _cascade(srcList) {
        let n = this._head[srcList];
        if (n >= this._size || this._listOf[n] !== srcList) return; // empty / stale -> no-op
        this._head[srcList] = HTW_NIL; // detach the whole list first (re-file targets are finer)
        this._tail[srcList] = HTW_NIL;
        const now = this._now;
        while (n !== HTW_NIL) {
            const nx = this._next[n];                     // capture before _linkTail overwrites it
            const e = this._expiry[n];
            this._fileByDelta(n, e - now, e);
            n = nx;
        }
    }

    /**
     * Remove the node at dense index i: unlink it from its list (`_listOf[i]`, a real
     * level list OR the DRAINING identity), fixing that list's head/tail, then swap the
     * last live node into index i (fixing the moved node's intrusive pointers + its list
     * head/tail + its expiry). O(1). Because the moved node's list is read from
     * `_listOf[last]`, it repairs the DRAINING list too, so a swap during a head-drain
     * leaves the DRAINING head/tail correct (mirrors TimerWheel._removeNode).
     * @private
     */
    _removeNode(i) {
        // Fields in locals: smaller bytecode, for V8 inlining (see TimerWheel.drainDue).
        const dense = this._dense;
        const listOf = this._listOf;
        const next = this._next;
        const prev = this._prev;
        const expiry = this._expiry;
        const head = this._head;
        const tail = this._tail;
        const list = listOf[i];
        const p = prev[i];
        const nx = next[i];
        if (p === HTW_NIL) head[list] = nx; else next[p] = nx;
        if (nx === HTW_NIL) tail[list] = p; else prev[nx] = p;
        const last = --this._size;
        if (i === last) return;
        const mk = dense[last];
        const ml = listOf[last];
        dense[i] = mk;
        this._sparse[mk] = i;
        listOf[i] = ml;
        expiry[i] = expiry[last];
        const mp = prev[last];
        const mn = next[last];
        prev[i] = mp;
        next[i] = mn;
        if (mp === HTW_NIL) head[ml] = i; else next[mp] = i;
        if (mn === HTW_NIL) tail[ml] = i; else prev[mn] = i;
    }

    /** @private */
    _oob(id) {
        // String(id) -- NOT '+ id' / a template literal: those THROW on a Symbol.
        throw new RangeError('[lite-o1] id out of universe [0, ' + this._universe + '): ' + String(id));
    }

    /** @private */
    _badDelay(delay) {
        throw new RangeError('[lite-o1] delay out of range [0, ' + (HTW_MAX_DELTA - 1) + ']: ' + String(delay));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] HierarchicalTimerWheel full (capacity ' + this._cap + ')');
    }

    /** @private */
    _badTicks(ticks) {
        throw new RangeError('[lite-o1] ticks must be an integer in [0, 2^32-1], got ' + String(ticks));
    }

    /** @private */
    _tickCeil() {
        throw new RangeError('[lite-o1] HierarchicalTimerWheel tick ceiling 2^53 reached; call clear() to reuse');
    }

    /** @private */
    _undrained() {
        throw new RangeError('[lite-o1] HierarchicalTimerWheel advance would skip an undrained due slot; ' +
            'drainDue() before advance() (drain-before-advance)');
    }

    /** @private */
    _drainBusy() {
        throw new RangeError('[lite-o1] HierarchicalTimerWheel drainDue() while an earlier drain is unfinished; ' +
            'a drainDue from inside a callback must wait for the outer drain to return');
    }

    /** @private */
    _restoreDrain(slot) {
        const draining = HTW_DRAINING;
        const size = this._size;
        const h = this._head[draining];
        if (h === HTW_NIL || h >= size || this._listOf[h] !== draining) { this._torn = false; return; }
        const t = this._tail[draining];
        const rh = this._head[slot];
        const live = rh < size && this._listOf[rh] === slot;
        for (let n = h; n !== HTW_NIL; n = this._next[n]) this._listOf[n] = slot;
        if (live) { this._next[t] = rh; this._prev[rh] = t; } else this._tail[slot] = t;
        this._head[slot] = h;
        this._head[draining] = HTW_NIL;
        this._tail[draining] = HTW_NIL;
        this._torn = false;
    }

    /**
     * Cold: the refusal of a stopped wheel (see TimerWheel._tornState). Here `_torn` also covers
     * the cascades of a wrap tick in advance(): a cut there leaves timers in the outer bucket,
     * or in no list, after `now` has moved.
     * @private
     */
    _tornState() {
        throw new RangeError('[lite-o1] HierarchicalTimerWheel is stopped: an earlier drainDue() or advance() ' +
            'ran out of stack and its timer lists may be incomplete; read the timers with forEach() if needed, then call clear()');
    }

    /** @private */
    _advancing() {
        throw new RangeError('[lite-o1] HierarchicalTimerWheel advance() during an in-flight drain/advance; ' +
            'advance only between drains (would strand the un-fired due timers)');
    }
}

/**
 * RingLog -- a zero-GC, WORST-CASE O(1) fixed-capacity LOSSY ring log over ONE
 * `Float64Array` (numeric values only). "Keep the last N": push never blocks and
 * never throws on full -- a push into a full log OVERWRITES the oldest entry and
 * RETURNS it. This INVERTS RingDeque's fail-closed-on-full policy (decisions/0005
 * flagged this overwrite-oldest preset as the deferred variant; decisions/0016
 * realizes it as a distinct class). It mirrors RingDeque's substrate EXACTLY -- one
 * `Float64Array`, a `_head` (index of the OLDEST live entry) + `_count`
 * representation, power-of-two capacity, branchless `& MASK` wrap -- and offers a
 * READ-ONLY snapshot surface (get / oldest / newest / forEach / iterate). There is
 * deliberately NO popOldest / drain: a RingLog is a rolling window you READ, not a
 * queue you CONSUME (reach for RingDeque to drain / fail-closed).
 *
 * The physical slot for logical offset `i` from the oldest is:
 *
 *     buf[(head + i) & MASK]      MASK = capacity - 1
 *
 * `capacity` is a power of two (the requested capacity ROUNDS UP; the getter reports
 * the rounded value), so the wrap is a single `& MASK` -- no branch, no division.
 *
 * push(v) is the signature op -- WORST-CASE O(1), branchless, and its RETURN VALUE
 * is the feature:
 *   - NOT full (`_count < cap`): append at `(head + count) & MASK`, count++,
 *     return `undefined` (nothing evicted yet).
 *   - FULL (`_count === cap`): read the oldest at `head` as the evicted value,
 *     overwrite that slot with `v`, advance `head = (head + 1) & MASK` (count stays
 *     == cap -- `v` is now the newest, the oldest advanced), and RETURN the evicted
 *     value. This makes push a rolling aggregate hook (subtract-evicted, add-new).
 * Because a full push is a single overwrite (never a run), push is WORST-CASE O(1)
 * -- RingLog joins the worst-case cohort: NO amortized spike, NO max-single-op line.
 *
 * Fail closed on the VALUE, never on capacity: a push of a non-clean value (not a
 * number, or NaN) throws `[lite-o1]` as a byte-identical no-op (no store touched, no
 * counter moved -- the throw precedes every write); `+/-Infinity` are clean numbers
 * and are ACCEPTED. The typeof guard runs FIRST so a Symbol / BigInt never reaches
 * arithmetic (`>>>` / `+` / a template literal THROW a raw TypeError on those); the
 * cold builder names the value via `String(v)`, Symbol/BigInt-safe. null is never
 * coerced to 0.
 *
 * The reads never throw: get(i) is OLDEST-relative (i=0 oldest .. size-1 newest) and
 * returns `undefined` for a non-integer or out-of-range i (never throws, mirrors the
 * suite's never-throw query contract); oldest() / newest() return `undefined` on an
 * empty log. The sentinel is unambiguous because every stored value is a real number.
 *
 * clear() is O(1) and touches NOTHING: `head = 0; count = 0`. The stale numbers left
 * in the buffer are unreachable (every read is bounded by `count`) and being numbers
 * retain no references, so there is nothing to zero (mirrors RingDeque / SparseSet).
 *
 * Object payloads are the caller's problem: push an integer handle and keep the
 * payload in a parallel SoA column keyed by that handle (mirrors the whole family).
 */
export class RingLog {
    /**
     * @param {number} capacity  requested max entries; an integer in [1, 2^31].
     *                           Rounded UP to the next power of two.
     */
    constructor(capacity) {
        // typeof guard BEFORE any coercion: Number.isInteger never coerces (false
        // on a Symbol/BigInt), and String(x) in the cold message is Symbol-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > MAX_CAPACITY) {
            throw new RangeError(
                '[lite-o1] RingLog capacity must be an integer in [1, 2^31], got ' + String(capacity));
        }
        const cap = _roundPow2(capacity);
        this._buf = new Float64Array(cap); // the ring buffer (numeric slots)
        this._cap = cap;                   // power-of-two capacity (rounded)
        this._mask = cap - 1;              // wrap mask: (i & MASK) is the physical slot
        this._head = 0;                    // index of the OLDEST live entry
        this._count = 0;                   // number of live entries
    }

    /** Number of live entries. O(1). */
    get size() { return this._count; }

    /** Max entries this log can hold (power-of-two, rounded up from requested). O(1). */
    get capacity() { return this._cap; }

    /** True iff the log is full (every further push overwrites the oldest). O(1). */
    get isFull() { return this._count === this._cap; }

    /**
     * Append v as the NEWEST entry. WORST-CASE O(1), branchless, zero allocation.
     * Returns the EVICTED oldest value when the log was FULL (v overwrote it), or
     * `undefined` while the log is still filling (nothing evicted). Fail closed on
     * the value: a non-clean value throws via _bad (a byte-identical no-op); a full
     * log NEVER throws -- it overwrites. Guard typeof FIRST so a Symbol / BigInt
     * never reaches the arithmetic below.
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {number|undefined}  the evicted oldest value, or undefined until full
     */
    push(v) {
        if (typeof v !== 'number' || v !== v) return this._bad(v); // v !== v -> NaN
        if (this._count === this._cap) {
            const h = this._head;
            const ev = this._buf[h];               // the oldest, about to be evicted
            this._buf[h] = v;                      // overwrite it with the newest
            this._head = (h + 1) & this._mask;     // oldest advances one slot
            return ev;                             // count stays == cap
        }
        this._buf[(this._head + this._count) & this._mask] = v;
        this._count++;
        return undefined;
    }

    /**
     * The entry at OLDEST-relative index i (i=0 oldest .. size-1 newest). O(1).
     * Returns `undefined` for a non-integer or out-of-range i -- NEVER throws
     * (mirrors the never-throw query contract). typeof-first so a Symbol / BigInt
     * never reaches the arithmetic.
     * @param {number} i
     * @returns {number|undefined}
     */
    get(i) {
        if (typeof i !== 'number' || (i | 0) !== i || i < 0 || i >= this._count) return undefined;
        return this._buf[(this._head + i) & this._mask];
    }

    /** The OLDEST live entry without removing it. O(1). `undefined` on empty. */
    oldest() {
        if (this._count === 0) return undefined;
        return this._buf[this._head];
    }

    /** The NEWEST live entry without removing it. O(1). `undefined` on empty. */
    newest() {
        if (this._count === 0) return undefined;
        return this._buf[(this._head + this._count - 1) & this._mask];
    }

    /**
     * Empty the log in O(1). Resets head + count only -- the buffer is left
     * UNTOUCHED. The stale numbers are unreachable (reads are bounded by count) and
     * retain no references, so there is nothing to zero (mirrors RingDeque).
     */
    clear() { this._head = 0; this._count = 0; }

    /**
     * Iterate live entries OLDEST -> NEWEST, alloc-free. O(size). A HOISTED callback
     * makes this a zero-allocation scan.
     * @param {(value:number, index:number, log:RingLog)=>void} fn
     */
    forEach(fn) {
        const buf = this._buf;
        const mask = this._mask;
        const head = this._head;
        const count = this._count;
        for (let i = 0; i < count; i++) fn(buf[(head + i) & mask], i, this);
    }

    /** Iterate live entries OLDEST -> NEWEST. O(size). Allocates per protocol. */
    *[Symbol.iterator]() {
        const buf = this._buf;
        const mask = this._mask;
        const head = this._head;
        const count = this._count;
        for (let i = 0; i < count; i++) yield buf[(head + i) & mask];
    }

    // ---- cold path only: throw builder (string concat lives here, off the hot body) ----

    /** @private */
    _bad(v) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or
        // BigInt, which would turn a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] RingLog value must be a number and not NaN, got ' + String(v));
    }
}

// ---- CuckooMap internals (module-level, cold-shared, no mutable module state) ----

/** Largest requested CuckooMap capacity: keeps total slots (8*B) under 2^31. */
const CUCKOO_MAX_CAP = 0x40000000; // 2^30
/** Largest live epoch of the stamp column: the clear() that would pass it restarts at 1. */
const CUCKOO_EPOCH_MAX = 0xffff; // 2^16 - 1 = the largest value a Uint16 stamp holds; never raise it alone
/** 53-bit safe-integer key ceiling: |k| <= 2^53 (Number.isSafeInteger range). */
const CUCKOO_KEY_MAX = 9007199254740991; // 2^53 - 1
/** Max fresh seeds a single set() will try before it fails closed. */
const CUCKOO_RESEED_TRIES = 32;

/**
 * MurmurHash3 32-bit finalizer (fmix32). Pure and branch-free. COLD PATH ONLY: it mixes the
 * seeds in the constructors of CuckooMap, RandomSet, AliasTable and Reservoir, and in the
 * CuckooMap re-seed. The hot CuckooMap hash does not call it: _h1, _h2 and _evict each hold
 * the same steps written out (see _h1 for the reason).
 * The result is a SIGNED int32 (`| 0`). On a pointer-compressed engine (Chrome, Electron:
 * 31-bit Smis) a result outside [-2^30, 2^30) can be a heap number at a call V8 does not
 * inline, so do not call this from a hot method. Constants are plain hex (ASCII-safe).
 * @param {number} h  an int32
 * @returns {number}  a well-mixed SIGNED int32
 */
function _cuFmix32(h) {
    h = h ^ (h >>> 16);
    h = Math.imul(h, 0x85ebca6b);
    h = h ^ (h >>> 13);
    h = Math.imul(h, 0xc2b2ae35);
    h = h ^ (h >>> 16);
    return h | 0;
}

/**
 * CuckooMap -- a zero-GC, bounded-probe exact map from GENERAL INTEGER keys to numbers.
 *
 * The suite's first GENERAL-KEY exact dictionary: keys are ANY safe integer (|k| <= 2^53,
 * Number.isSafeInteger range), NOT a dense [0, universe) like SparseSet -- that is the
 * whole point. It buys O(capacity) space over a sparse / large integer key domain, versus
 * SparseSet's O(universe) space over a dense one. Values are any finite number plus
 * +/-Infinity (typeof 'number', not NaN), stored in a Float64 column. Keys and values are
 * numbers ONLY -- the zero-GC law forbids storing object / string references.
 *
 * Algorithm: BUCKETIZED cuckoo hashing, 2 tables x 4 slots. A lookup probes AT MOST 8
 * slots ALWAYS (2 candidate buckets x 4 slots) -> HARD bounded-probe WORST-CASE O(1) for
 * get / has / delete. Insert is AMORTIZED O(1): a set that fills a home bucket kicks a
 * resident to its alternate bucket (the eviction chain, bounded by MaxLoop), and on a
 * MaxLoop dead end performs ONE in-place RE-SEED OPERATION (up to CUCKOO_RESEED_TRIES = 32
 * candidate seed tries, each a fresh per-instance seed + re-insert of every live entry into
 * the SAME-SIZE tables) -- an O(capacity) rehash. That re-seed is the member's MAX-SINGLE-OP
 * line, the thematic sibling of HierarchicalTimerWheel's cascade spike: it WEARS its worst
 * single op rather than hiding it behind the flat average.
 *
 * Capacity: FIXED, fail closed. The constructor rounds the bucket count up (power of two)
 * so the requested capacity fits UNDER a 0.90 load ceiling; the `capacity` getter reports
 * the usable capacity. A set() that would exceed the ceiling, or whose eviction chain
 * cannot place the key even after the re-seed, THROWS [lite-o1] -- fail closed. The
 * load-ceiling reject is a BYTE-IDENTICAL no-op (the check precedes every write).
 *
 * Sentinel discipline: 0 is a LEGAL key and any finite number a legal value. Emptiness is
 * signalled ONLY by the stamp column: a slot is live iff _stamp[i] === _epoch; 0 is the dead
 * stamp and never a live epoch -- NEVER by a key / value being 0 ("null is not zero"). Every
 * slot read compares the stamp first. Deletion writes the dead stamp 0 -- cuckoo needs no
 * tombstones (a lookup only ever visits the two home buckets).
 *
 * Fail closed on every unverified state: set() typeof-guards BOTH the key and the value
 * FIRST (a Symbol / BigInt / object never reaches arithmetic or coercion), and a rejected
 * mutation is a byte-identical no-op. get / has / delete NEVER throw (a bad / absent key
 * reads as undefined / false).
 *
 * The only allocators written in this class are the constructor, the per-protocol
 * [Symbol.iterator], and the rare O(capacity) re-seed (its snapshot arrays).
 *
 * Apart from that re-seed, once V8 has optimised them (TurboFan), set / get / has / delete,
 * evictions included, allocate nothing, except heap numbers in two cases. Which ones depends
 * on the calling loop, and the place inside V8 was not found:
 *   - get() of a value outside the small-integer range (a fraction, a large number, -0, an
 *     infinity).
 *   - any of the four methods, given a large key, or set() given a large or fractional value,
 *     that the calling loop computes or reads from a Float64Array. Small integers, and
 *     numbers that already exist as heap numbers (elements of an array that also holds
 *     objects), do not.
 * The small-integer range is 32 bits on 64-bit Node and 31 bits on Chrome / Electron.
 * forEach() passes each key and value to the callback: when V8 does not inline that
 * callback, one outside the small-integer range can be a heap number too.
 */
export class CuckooMap {
    /**
     * @param {number} capacity   requested max live entries; an integer in [1, 2^30]. The
     *                            usable `capacity` getter reports the value after rounding
     *                            the table up to fit under the 0.90 load ceiling.
     * @param {number} [seed]     OPTIONAL uint32 seed (for reproducible placement / tests);
     *                            defaults to a deterministic function of the table size.
     */
    constructor(capacity, seed) {
        // typeof guard BEFORE any coercion: Number.isInteger never coerces (false on a
        // Symbol / BigInt), and String(x) in the cold message is Symbol / BigInt-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > CUCKOO_MAX_CAP) {
            throw new RangeError(
                '[lite-o1] CuckooMap capacity must be an integer in [1, 2^30], got ' + String(capacity));
        }
        // Smallest power-of-two bucket count B so floor(8*B * 0.9) >= capacity.
        const minB = Math.ceil((capacity * 10) / 72); // capacity / 7.2, exact-enough integer
        let B = 1;
        while (B < minB) B *= 2;
        const total = B * 8;                       // 2 tables x B buckets x 4 slots
        this._B = B;                               // buckets per table (power of two)
        this._mask = B - 1;                        // bucket index mask (B is a power of two)
        this._fourB = B * 4;                       // slot base of table 1 (table 0 is [0, 4B))
        this._cap = Math.floor((total * 9) / 10);  // usable capacity = floor(0.9 * total)
        this._stamp = new Uint16Array(total);      // stamp column: live iff _stamp[i] === _epoch; 0 = dead
        this._epoch = 1;                           // live epoch, in [1, CUCKOO_EPOCH_MAX]; 0 is never live
        this._keys = new Float64Array(total);      // key column (safe integers, exact in f64)
        this._vals = new Float64Array(total);      // value column (any clean number)
        // MaxLoop ~ 8 * log2(cap): the eviction-chain bound before an in-place re-seed.
        this._maxLoop = 8 * Math.max(1, Math.ceil(Math.log2(this._cap + 1)));
        this._size = 0;
        // Per-instance seeds, kept as SIGNED int32 fields: small integers on 64-bit Node; on a
        // pointer-compressed engine a seed outside [-2^30, 2^30) makes the field a double field.
        // The hash reads them straight into int32 math and never passes them to a call. Default is
        // deterministic (reproducible); an optional uint32 override is accepted (coerced to its
        // int32 bit pattern).
        let s;
        if (seed === undefined) {
            s = _cuFmix32(total | 0);
        } else {
            if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
                throw new RangeError(
                    '[lite-o1] CuckooMap seed must be a uint32 integer in [0, 2^32-1], got ' + String(seed));
            }
            s = seed | 0; // same 32 bits, signed
        }
        this._seed = s | 0;
        this._seed2 = _cuFmix32((s ^ 0x85ebca6b) | 0);
        // Scratch for the floating entry of a stalled eviction chain (see _evict / _reseed).
        this._pk = 0;
        this._pv = 0;
    }

    /** Number of live entries. O(1). */
    get size() { return this._size; }

    /** Usable capacity (max live entries under the 0.90 load ceiling). O(1). */
    get capacity() { return this._cap; }

    /** Current per-instance hash seed as a uint32 (changes on an in-place re-seed). O(1). */
    get seed() { return this._seed >>> 0; }

    /** Current load factor: size / capacity, in [0, 1]. O(1). */
    get load() { return this._size / this._cap; }

    /**
     * @private table-0 bucket index for key k (a safe integer). |k| is split into its low 32
     * bits and its high 21 bits; the low bits and the seed go through the fmix32 steps, the high
     * bits and the sign are folded in, and the steps run again. All of it is int32 math. Two
     * decorrelated sub-hashes come from the two per-instance seeds (proven
     * non-colliding-in-practice by the differential fuzz).
     *
     * THREE COPIES of this hash exist -- here, in _h2 and in _evict -- and they MUST STAY EQUAL,
     * the seed apart: a lookup only finds a key that _evict moved if all three agree. They are
     * written out because a shared helper has to return the int32 hash, and V8 allocates a heap
     * number for an int32 outside the small-integer range at every call it does not inline. Here
     * only the masked bucket index, a small integer, is returned.
     *
     * The `+` in `+k` matters. `a` is assigned twice; started from the untyped argument, V8 keeps
     * it as a tagged value and allocates a heap number for each large negative key. `+k` starts
     * it as a plain double.
     */
    _h1(k) {
        let a = +k, neg = 0;
        if (a < 0) { a = -a; neg = 1; }
        const lo = a >>> 0;                 // low 32 bits of |k|
        let h = this._seed ^ lo;
        h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        h = h ^ (h >>> 16) ^ Math.imul(((a - lo) / 4294967296) | 0, 0x9e3779b1) ^ neg; // high 21 bits (exact) + sign
        h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        return (h ^ (h >>> 16)) & this._mask;
    }

    /** @private table-1 bucket index for key k: the hash of _h1 with _seed2. Keep the copies equal. */
    _h2(k) {
        let a = +k, neg = 0;
        if (a < 0) { a = -a; neg = 1; }
        const lo = a >>> 0;                 // low 32 bits of |k|
        let h = this._seed2 ^ lo;
        h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        h = h ^ (h >>> 16) ^ Math.imul(((a - lo) / 4294967296) | 0, 0x9e3779b1) ^ neg; // high 21 bits (exact) + sign
        h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        return (h ^ (h >>> 16)) & this._mask;
    }

    /**
     * Insert / update k -> v. AMORTIZED O(1), zero-alloc on the common path. Returns this.
     * Guards typeof of BOTH k and v FIRST (a Symbol / BigInt / object never coerces); a bad
     * key or value throws [lite-o1] a byte-identical no-op. An UPDATE of a present key
     * overwrites the value (no eviction, size unchanged). A NEW key past the 0.90 load
     * ceiling throws [lite-o1] as a byte-identical no-op (the check precedes every write). A
     * full home-bucket pair triggers the bounded eviction chain, then -- if it stalls -- one
     * in-place re-seed (the O(capacity) max-single-op spike); if even that cannot place the
     * key, set throws [lite-o1] fail-closed.
     * @param {number} k  a safe integer, |k| <= 2^53
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {this}
     */
    set(k, v) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return this._badKey(k);
        if (typeof v !== 'number' || v !== v) return this._badVal(v); // v !== v -> NaN
        const stamp = this._stamp, keys = this._keys, vals = this._vals, fourB = this._fourB, epoch = this._epoch;
        const b1 = this._h1(k), b2 = this._h2(k);
        let empty = -1;
        // Scan table 0 bucket b1 (4 slots): update-in-place on a match, note first empty.
        let base = b1 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (stamp[idx] === epoch) { if (keys[idx] === k) { vals[idx] = v; return this; } }
            else if (empty < 0) empty = idx;
        }
        // Scan table 1 bucket b2 (4 slots): same.
        base = fourB + b2 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (stamp[idx] === epoch) { if (keys[idx] === k) { vals[idx] = v; return this; } }
            else if (empty < 0) empty = idx;
        }
        // Not present: this is a NEW key. Fail closed at the load ceiling (byte-identical).
        if (this._size >= this._cap) return this._full(k);
        if (empty >= 0) { stamp[empty] = epoch; keys[empty] = k; vals[empty] = v; this._size++; return this; }
        // Both home buckets full: kick a resident down its alternate bucket chain.
        if (this._evict(k, v, b1, b2)) return this;
        // Chain stalled at MaxLoop: one in-place re-seed of the floating entry + rebuild.
        return this._reseed(k, this._pk, this._pv);
    }

    /**
     * The value bound to k, or `undefined` if k is absent / not a safe integer. WORST-CASE
     * O(1): at most 8 slot reads (2 home buckets x 4). NEVER throws; typeof-guarded FIRST so
     * a Symbol / BigInt never reaches arithmetic.
     * @param {number} k
     * @returns {number|undefined}
     */
    get(k) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return undefined;
        const stamp = this._stamp, keys = this._keys, vals = this._vals, fourB = this._fourB, epoch = this._epoch;
        let base = this._h1(k) * 4;
        if (stamp[base] === epoch && keys[base] === k) return vals[base];
        if (stamp[base + 1] === epoch && keys[base + 1] === k) return vals[base + 1];
        if (stamp[base + 2] === epoch && keys[base + 2] === k) return vals[base + 2];
        if (stamp[base + 3] === epoch && keys[base + 3] === k) return vals[base + 3];
        base = fourB + this._h2(k) * 4;
        if (stamp[base] === epoch && keys[base] === k) return vals[base];
        if (stamp[base + 1] === epoch && keys[base + 1] === k) return vals[base + 1];
        if (stamp[base + 2] === epoch && keys[base + 2] === k) return vals[base + 2];
        if (stamp[base + 3] === epoch && keys[base + 3] === k) return vals[base + 3];
        return undefined;
    }

    /**
     * True iff k is present. WORST-CASE O(1), at most 8 slot reads. NEVER throws; a bad key
     * is absent. typeof-guarded FIRST.
     * @param {number} k
     * @returns {boolean}
     */
    has(k) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return false;
        const stamp = this._stamp, keys = this._keys, fourB = this._fourB, epoch = this._epoch;
        let base = this._h1(k) * 4;
        if (stamp[base] === epoch && keys[base] === k) return true;
        if (stamp[base + 1] === epoch && keys[base + 1] === k) return true;
        if (stamp[base + 2] === epoch && keys[base + 2] === k) return true;
        if (stamp[base + 3] === epoch && keys[base + 3] === k) return true;
        base = fourB + this._h2(k) * 4;
        if (stamp[base] === epoch && keys[base] === k) return true;
        if (stamp[base + 1] === epoch && keys[base + 1] === k) return true;
        if (stamp[base + 2] === epoch && keys[base + 2] === k) return true;
        if (stamp[base + 3] === epoch && keys[base + 3] === k) return true;
        return false;
    }

    /**
     * Remove k. WORST-CASE O(1): writes the dead stamp (0) in one of the 8 home slots and
     * decrements size. Returns true iff k was present. NEVER throws; a bad / absent key
     * returns false. No tombstone is needed (a lookup only ever visits the two home buckets).
     * @param {number} k
     * @returns {boolean}
     */
    delete(k) {
        if (typeof k !== 'number' || !Number.isSafeInteger(k)) return false;
        const stamp = this._stamp, keys = this._keys, fourB = this._fourB, epoch = this._epoch;
        let base = this._h1(k) * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (stamp[idx] === epoch && keys[idx] === k) { stamp[idx] = 0; this._size--; return true; }
        }
        base = fourB + this._h2(k) * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (stamp[idx] === epoch && keys[idx] === k) { stamp[idx] = 0; this._size--; return true; }
        }
        return false;
    }

    /**
     * Empty the map. O(1): bumps the live epoch and resets size; no slot is written. Stamps of
     * older epochs read dead; the key / value columns stay untouched (unreachable: every read
     * compares the stamp first; no references). The epoch stays in [1, 65535]: the clear that
     * would pass it refills _stamp with 0 and restarts at 1 -- one O(capacity) refill per 65535
     * clears.
     */
    clear() { if (this._epoch === CUCKOO_EPOCH_MAX) { this._stamp.fill(0); this._epoch = 1; } else this._epoch++; this._size = 0; }

    /**
     * Iterate live entries in DENSE SLOT order, alloc-free. O(capacity). A HOISTED callback
     * makes this a zero-allocation scan.
     * @param {(key:number, value:number, map:CuckooMap)=>void} fn
     */
    forEach(fn) {
        const stamp = this._stamp, keys = this._keys, vals = this._vals, total = stamp.length;
        // _epoch is re-read per slot (never hoisted): fn may clear() the map mid-walk.
        for (let i = 0; i < total; i++) if (stamp[i] === this._epoch) fn(keys[i], vals[i], this);
    }

    /** Iterate [key, value] tuples in dense slot order. O(capacity). Allocates per protocol. */
    *[Symbol.iterator]() {
        const stamp = this._stamp, keys = this._keys, vals = this._vals, total = stamp.length;
        // _epoch is re-read per slot (never hoisted): the consumer may clear() between yields.
        for (let i = 0; i < total; i++) if (stamp[i] === this._epoch) yield [keys[i], vals[i]];
    }

    // ---- private insert machinery -----------------------------------------

    /**
     * @private
     * The cuckoo eviction chain. Places (k, v) starting from table-0 bucket b1: at each step
     * it scans the current bucket for an empty slot (place + size++ + true), else kicks a
     * resident (rotating which slot, for spread), carries the displaced entry to ITS
     * alternate table / bucket, and repeats up to MaxLoop. On MaxLoop it stores the still-
     * homeless entry in _pk/_pv (a REAL pre-existing entry, distinct from the new key) and
     * returns false so the caller can re-seed. Zero-alloc once optimised: all state is number
     * locals, and the carried entry's hash is written out in the loop (the third copy, see _h1),
     * so inside the loop no carried key, value or hash crosses a call.
     * @returns {boolean} true iff placed within MaxLoop
     */
    _evict(k, v, b1, b2) {
        const stamp = this._stamp, keys = this._keys, vals = this._vals, fourB = this._fourB, maxLoop = this._maxLoop;
        const epoch = this._epoch;
        // Caller guarantees BOTH home buckets (table-0 b1, table-1 b2) are full, so begin the
        // chain by kicking from table-0 b1; each displaced resident is carried to ITS OWN
        // alternate table / bucket. `b2` is unused here (documented in the signature for the
        // caller's intent) because the new key's table-1 bucket was already probed full.
        // `+k` / `+v` keep the carried entry in plain doubles: started from the untyped arguments,
        // V8 keeps ck / cv tagged and allocates a heap number for each large or fractional one moved.
        let ck = +k, cv = +v, ti = 0, bb = b1;
        for (let n = 0; n < maxLoop; n++) {
            const base = ti === 0 ? bb * 4 : fourB + bb * 4;
            for (let s = 0; s < 4; s++) {
                const idx = base + s;
                if (stamp[idx] !== epoch) { stamp[idx] = epoch; keys[idx] = ck; vals[idx] = cv; this._size++; return true; }
            }
            // No empty slot: kick a resident (rotate slot by n) and carry it onward.
            const vidx = base + (n & 3);
            const tk = keys[vidx], tv = vals[vidx];
            keys[vidx] = ck; vals[vidx] = cv; // stamp[vidx] stays live
            ck = tk; cv = tv;
            ti ^= 1; // hop to the carried entry's alternate table
            // the hash of _h1 / _h2, written out: keep the three copies equal
            let ea = ck, eneg = 0;
            if (ea < 0) { ea = -ea; eneg = 1; }
            const elo = ea >>> 0;
            let eh = (ti === 0 ? this._seed : this._seed2) ^ elo;
            eh = Math.imul(eh ^ (eh >>> 16), 0x85ebca6b);
            eh = Math.imul(eh ^ (eh >>> 13), 0xc2b2ae35);
            eh = eh ^ (eh >>> 16) ^ Math.imul(((ea - elo) / 4294967296) | 0, 0x9e3779b1) ^ eneg;
            eh = Math.imul(eh ^ (eh >>> 16), 0x85ebca6b);
            eh = Math.imul(eh ^ (eh >>> 13), 0xc2b2ae35);
            bb = (eh ^ (eh >>> 16)) & this._mask;
        }
        this._pk = ck; this._pv = cv; // still homeless: hand to the re-seed
        return false;
    }

    /**
     * @private
     * Full insert used ONLY by the re-seed rebuild: place (k, v) via empty-slot-then-evict.
     * Returns false (leaving a floating entry in _pk/_pv) if the chain stalls at MaxLoop, so
     * the re-seed can abandon this seed and try another. Never recurses into _reseed.
     * @returns {boolean}
     */
    _place(k, v) {
        const stamp = this._stamp, keys = this._keys, vals = this._vals, fourB = this._fourB, epoch = this._epoch;
        const b1 = this._h1(k), b2 = this._h2(k);
        let base = b1 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (stamp[idx] !== epoch) { stamp[idx] = epoch; keys[idx] = k; vals[idx] = v; this._size++; return true; }
        }
        base = fourB + b2 * 4;
        for (let s = 0; s < 4; s++) {
            const idx = base + s;
            if (stamp[idx] !== epoch) { stamp[idx] = epoch; keys[idx] = k; vals[idx] = v; this._size++; return true; }
        }
        return this._evict(k, v, b1, b2);
    }

    /**
     * @private
     * The MAX-SINGLE-OP line: an in-place O(capacity) re-seed. The eviction chain for the new
     * key stalled at MaxLoop, leaving `floatK`/`floatV` homeless (a real pre-existing entry)
     * while the new key `newK` is stored somewhere in the chain. Gather every live entry plus
     * the floating one, then try fresh seeds (up to CUCKOO_RESEED_TRIES = 32 seed tries) until
     * all of them (the originals + the new key) re-place into the same-size tables. On success
     * size becomes oldSize + 1. If NO seed succeeds within CUCKOO_RESEED_TRIES, restore the
     * LOGICAL pre-set contents (the originals, excluding newK) under the original seed and throw
     * [lite-o1] fail-closed -- size intact, every prior key survives (see decisions/0017 for why
     * this rare path restores logical, not byte, state; the reachable load-ceiling reject IS
     * byte-identical). If even the RESTORE cannot re-place a live entry (an unverified state that
     * would silently drop a key + undercount size), it fails CLOSED with a LOUD [lite-o1]
     * invariant error rather than proceeding.
     * @returns {this}
     */
    _reseed(newK, floatK, floatV) {
        const stamp = this._stamp, keys = this._keys, vals = this._vals, total = stamp.length, epoch = this._epoch;
        const oldSeed = this._seed, oldSeed2 = this._seed2;
        const cnt = this._size + 1;                 // live entries + the floating one
        const sk = new Float64Array(cnt);           // snapshot (sanctioned re-seed allocation)
        const sv = new Float64Array(cnt);
        let m = 0;
        for (let i = 0; i < total; i++) if (stamp[i] === epoch) { sk[m] = keys[i]; sv[m] = vals[i]; m++; }
        sk[m] = floatK; sv[m] = floatV; m++;        // m === cnt
        for (let attempt = 1; attempt <= CUCKOO_RESEED_TRIES; attempt++) {
            this._seed = _cuFmix32((oldSeed + Math.imul(attempt, 0x9e3779b1)) | 0);
            this._seed2 = _cuFmix32((this._seed ^ 0x85ebca6b) | 0);
            stamp.fill(0); this._size = 0;
            let ok = true;
            for (let j = 0; j < cnt; j++) if (!this._place(sk[j], sv[j])) { ok = false; break; }
            if (ok) return this;                    // every entry (incl. newK) placed
        }
        // Total failure (astronomically rare at the 0.90 ceiling): restore the logical
        // originals (every prior key, EXCLUDING the rejected newK) under the original seed.
        this._seed = oldSeed; this._seed2 = oldSeed2;
        stamp.fill(0); this._size = 0;
        for (let j = 0; j < cnt; j++) {
            if (sk[j] !== newK && !this._place(sk[j], sv[j])) {
                // A live entry could not be re-placed during restore -- an unverified state
                // (silent key drop + size undercount). Fail CLOSED, loudly, rather than
                // proceed: this invariant cannot hold if the originals fit before.
                throw new Error(
                    '[lite-o1] CuckooMap invariant: reseed restore failed to re-place a live entry');
            }
        }
        return this._fail(newK);
    }

    // ---- cold path only: throw builders (string concat off the hot body) ----

    /** @private */
    _badKey(k) {
        throw new TypeError(
            '[lite-o1] CuckooMap key must be a safe integer in [-(2^53-1), 2^53-1], got ' + String(k));
    }

    /** @private */
    _badVal(v) {
        throw new TypeError(
            '[lite-o1] CuckooMap value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _full(k) {
        throw new RangeError(
            '[lite-o1] CuckooMap at capacity ' + this._cap + ' (0.90 load ceiling), cannot set key ' + String(k));
    }

    /** @private */
    _fail(k) {
        throw new RangeError(
            '[lite-o1] CuckooMap could not place key ' + String(k) + ' after an in-place re-seed (load too high)');
    }
}

// ---- SparseTable internals (module-level, cold-shared, no mutable module state) ----

/**
 * Largest source length SparseTable admits. Keeps the flat sparse table
 * n*(floor(log2 n)+1) cells under 2^31 Float64 slots even at the ceiling (2^26 * 27 <
 * 2^31), so no single typed array overflows. A TYPE bound (a 2^26-element source is
 * already ~537 MB of table), not a size any host materializes -- the fail-closed guard,
 * not a promise (mirrors MinStack's 2^31 ceiling note).
 */
const SPARSETABLE_MAX_LEN = 0x4000000; // 2^26

/**
 * SparseTable -- a zero-GC, WORST-CASE O(1) STATIC range-minimum / range-maximum table
 * (the classic idempotent-operation sparse table / "StaticRMQ"). The suite's FIRST static
 * build-once/immutable member.
 *
 * THE HONESTY CONTRACT (the load-bearing decision -- see decisions/0018): the QUERY is the
 * hot op and it is TRUE WORST-CASE O(1), zero-alloc -- one floor-log2 (via clz32) + exactly
 * two table reads + one compare, INDEPENDENT of the range width. The O(n log n) BUILD and the
 * O(n log n) table SPACE are a DISCLOSED CO-HEADLINE (the same shape as BucketQueue's
 * O(ceiling) space, TimerWheel's O(slots), HierarchicalTimerWheel's O(capacity)): they are
 * paid ONCE at construction and are EXCLUDED from the per-op claim. The witness gates the
 * QUERY as the hot op; build is never in the measured window. Because the query is worst-case
 * O(1) (not amortized), there is NO max-single-op line (unlike the amortized cohort
 * MonoDeque / UnionFind / BucketQueue / HierarchicalTimerWheel / CuckooMap) -- the flat query
 * line IS the worst-case claim.
 *
 * Layout (flat SoA, zero pointer chasing): ONE internal Float64Array COPY of the n source
 * values (so a later mutation of the caller's array can NEVER invalidate a query -- the table
 * is genuinely immutable + self-contained), plus ONE flat Float64Array `_table` of length
 * n*(K+1) where K = floor(log2(n)) (levels 0..K), indexed MANUALLY as table[level*n + i] =
 * the extreme over the span [i, i+2^level). Level 0 is the source itself; level j combines two
 * level-(j-1) spans of 2^(j-1). The exact SPACE co-headline: n*(floor(log2 n)+1) table cells +
 * n source cells = n*(floor(log2 n)+2) Float64 slots.
 *
 * `kind` ('min' | 'max') is FROZEN at construction (one extreme per instance; run two
 * instances for both -- mirrors MinStack / MonoDeque). A ctor-cached boolean drives the hot
 * compare, so query() does NO per-call kind-string test.
 *
 * Build-once, query-only: there are NO mutators (no set / update / push) and NO clear()
 * (immutable -- a clear would be nonsensical; see the ADR). Fail closed at CONSTRUCTION (a
 * non-array source, an empty source, a bad length, or a non-numeric / NaN element throw
 * [lite-o1] -- nothing half-built escapes, a byte-identical no-op). NEVER-throw QUERY: query /
 * at with a bad l / r / i return `undefined` and never throw (the family "queries never throw"
 * law -- like get / has / peek). The only allocators are the constructor and the per-protocol
 * [Symbol.iterator]; query / at / forEach allocate ZERO bytes.
 *
 * Value contract (LOCKED, IDENTICAL to RingDeque / MonoDeque / MinStack / RingLog): every
 * source element must be typeof 'number' AND not NaN; +/-Infinity accepted; null / undefined /
 * string / object (incl. numeric valueOf) / Symbol / BigInt / NaN reject. The typeof guard
 * runs FIRST so a Symbol / BigInt never reaches coercion; messages via String(x).
 */
export class SparseTable {
    /**
     * @param {number[]|Float64Array|Int32Array|Uint32Array|Float32Array|Int8Array|Uint8Array|Int16Array|Uint16Array|Uint8ClampedArray}
     *        source  the values to index; a real Array or a numeric TypedArray, length in
     *                [1, 2^26]. COPIED into an internal Float64Array (the table is immutable).
     * @param {'min'|'max'} kind  the frozen extreme this instance reports.
     */
    constructor(source, kind) {
        // Shape guard FIRST: a real Array or an ArrayBuffer view (numeric TypedArray). A
        // DataView / BigInt typed array is admitted here but fails the per-element number
        // check below; null / a primitive is rejected outright. String(x) is Symbol-safe.
        if (source === null || typeof source !== 'object' ||
            !(Array.isArray(source) || ArrayBuffer.isView(source))) {
            throw new TypeError(
                '[lite-o1] SparseTable source must be an Array or a numeric TypedArray, got ' + String(source));
        }
        const len = source.length;
        if (!Number.isInteger(len) || len < 1 || len > SPARSETABLE_MAX_LEN) {
            throw new RangeError(
                '[lite-o1] SparseTable source length must be an integer in [1, 2^26], got ' + String(len));
        }
        if (kind !== 'min' && kind !== 'max') {
            throw new RangeError(
                '[lite-o1] SparseTable kind must be "min" or "max", got ' + String(kind));
        }
        // Copy + validate every element: typeof FIRST so a Symbol / BigInt element never
        // reaches coercion; NaN rejected (v !== v); +/-Infinity accepted. Nothing half-built
        // escapes -- validation throws before _table is allocated or any this.* is assigned;
        // the source-copy scratch buffer is a discarded local (byte-identical no-op).
        const src = new Float64Array(len);
        for (let i = 0; i < len; i++) {
            const v = source[i];
            if (typeof v !== 'number' || v !== v) this._badElem(v, i); // v !== v -> NaN
            src[i] = v;
        }
        // K = floor(log2(len)) via clz32 (branchless, no Math.log). Levels 0..K.
        const K = 31 - Math.clz32(len);
        const table = new Float64Array(len * (K + 1));
        const min = kind === 'min';
        // Level 0 IS the source: table[0*len + i] = the extreme over [i, i+1) = src[i].
        for (let i = 0; i < len; i++) table[i] = src[i];
        // Level j covers [i, i+2^j): fold two adjacent level-(j-1) spans of 2^(j-1). Only i
        // with a FULL 2^j window inside [0, len) are filled (i < len - 2^j + 1); the tail
        // cells stay 0 and are NEVER read (a query of width w picks level floor(log2 w), whose
        // two windows [l, l+2^k) and [r-2^k+1, r+1) are always fully in range).
        for (let j = 1; j <= K; j++) {
            const span = 1 << (j - 1);
            const base = j * len;
            const prev = (j - 1) * len;
            const lim = len - (1 << j) + 1;
            for (let i = 0; i < lim; i++) {
                const a = table[prev + i];
                const b = table[prev + i + span];
                table[base + i] = min ? (a < b ? a : b) : (a > b ? a : b);
            }
        }
        this._src = src;         // immutable Float64 copy of the source (query-independent)
        this._table = table;     // flat sparse table, table[level*len + i]
        this._len = len;         // number of source elements
        this._k = K;             // max level = floor(log2(len))
        this._min = min;         // hot-path branch (min vs max), ctor-frozen
        this._kind = kind;       // frozen kind ('min' | 'max')
    }

    /** Number of source elements. O(1). */
    get length() { return this._len; }

    /** The frozen extreme this instance reports, 'min' or 'max'. O(1). */
    get kind() { return this._kind; }

    /**
     * The extreme (min or max, per the frozen kind) over the INCLUSIVE range [l, r]. WORST-CASE
     * O(1), zero-alloc: one floor-log2 (via clz32) + exactly TWO table reads + one compare,
     * INDEPENDENT of the range width -- the idempotent-overlap trick (min/max are idempotent, so
     * the two overlapping half-windows of width 2^k that cover [l, r] give the exact answer even
     * where they overlap). Returns `undefined` for a bad l / r (non-number, non-safe index, out
     * of [0, length), or l > r) and NEVER throws (the family "queries never throw" law). typeof
     * FIRST so a Symbol / BigInt never reaches the arithmetic. `_min` is the ctor-frozen kind
     * flag, so no kind-string compare runs per call.
     * @param {number} l  inclusive left index in [0, length)
     * @param {number} r  inclusive right index in [l, length)
     * @returns {number|undefined}
     */
    query(l, r) {
        const len = this._len;
        if (typeof l !== 'number' || (l | 0) !== l || l < 0 || l >= len) return undefined;
        if (typeof r !== 'number' || (r | 0) !== r || r < l || r >= len) return undefined;
        const table = this._table;
        const k = 31 - Math.clz32(r - l + 1);  // floor(log2(width)); width >= 1 so k >= 0
        const base = k * len;
        const a = table[base + l];
        const b = table[base + (r - (1 << k) + 1)];
        return this._min ? (a < b ? a : b) : (a > b ? a : b);
    }

    /**
     * The single source element at index i. O(1). Returns `undefined` for a non-integer or
     * out-of-range i and NEVER throws (symmetry with query's never-throw contract; typeof FIRST
     * so a Symbol / BigInt never coerces).
     * @param {number} i
     * @returns {number|undefined}
     */
    at(i) {
        if (typeof i !== 'number' || (i | 0) !== i || i < 0 || i >= this._len) return undefined;
        return this._src[i];
    }

    /**
     * Iterate the SOURCE values in index order, alloc-free. O(length) -- the documented scan
     * exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback keeps it
     * allocation-free.
     * @param {(value:number, index:number, table:SparseTable)=>void} fn
     */
    forEach(fn) {
        const src = this._src;
        const len = this._len;
        for (let i = 0; i < len; i++) fn(src[i], i, this);
    }

    /**
     * Iterate the SOURCE values in index order. O(length). The ONE documented per-protocol
     * ALLOCATOR (a {value, done} per step) -- kept OUT of the zero-alloc claims (use forEach
     * for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const src = this._src;
        const len = this._len;
        for (let i = 0; i < len; i++) yield src[i];
    }

    // ---- cold path only: throw builder (string concat lives here, off the hot body) ----

    /** @private */
    _badElem(v, i) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or BigInt,
        // turning a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] SparseTable source[' + i + '] must be a number and not NaN, got ' + String(v));
    }
}

// ---- BitSet internals (module-level, cold-shared, no mutable module state) ----

/**
 * Largest bit-capacity BitSet admits. 2^25 = 33,554,432 bits (4 MiB of data words). The
 * ceiling is chosen so a fan-out-32 three-level popcount summary keeps EVERY index inside
 * the SMI / uint32 range (so no boxing on the hot path -- the SPARSETABLE_MAX_LEN 2^26
 * precedent): the data words W = MAX_BITS/32 = 2^20; level-1 summary = W/32 = 2^15 words;
 * level-2 = 2^10 words; level-3 (the top) = 32 words -- a FIXED 32-word top scan. The largest
 * bit index (2^25 - 1), the largest data-word index (2^20), and the largest summary index
 * (2^15) all stay below 2^31, so `i >>> 5`, `1 << (i & 31)`, and clz32/ctz32 stay SMI-safe.
 * A TYPE bound (a fail-closed guard), not a size any host is obliged to allocate.
 */
const BITSET_MAX_BITS = 0x2000000; // 2^25

/** Trailing-zero count of a NONZERO int32 (isolate the lowest set bit, then clz32). */
function _bitsetCtz32(x) {
    // x & -x isolates the lowest set bit (works for a negative int32 top-bit too); clz32 of
    // that lone bit gives 31 - its position, so 31 - clz32 is the trailing-zero count.
    return 31 - Math.clz32(x & -x);
}

/**
 * _bitsetCtz32 of the NONZERO word w[j]. The load sits inside, as int32: a raw uint32 word of 2^31 or more
 * that crosses a call is a heap number in Maglev code.
 */
function _bitsetCtzAt(w, j) {
    const x = w[j] | 0;
    return 31 - Math.clz32(x & -x);
}

/** Index of the HIGHEST set bit of a NONZERO int32 / uint32 (the reverse-cursor twin of _bitsetCtz32). */
function _bitsetMsb32(x) {
    // Callers pass int32-aliased masks (w | 0) so x stays a Smi on Node; clz32 applies ToUint32: exact.
    return 31 - Math.clz32(x);
}

/** Population count (number of set bits) of an int32, treated as 32 unsigned bits. */
function _bitsetPopcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return (Math.imul(x, 0x01010101) >>> 24);
}

/**
 * BitSet -- a zero-GC, FIXED-capacity, WORST-CASE O(1) multi-word dense bitset over MANY
 * Uint32 words (N >> 32), the suite's canonical membership / flag structure for visited sets,
 * dirty masks, replay windows, and permission bitmaps at scale. The fourteenth member.
 *
 * Per-bit test / set / unset / toggle are `words[i >>> 5]` + one mask op -- ONE load, ONE
 * store, no branch past the range guard, no allocation: WORST-CASE O(1) (the flat per-bit line
 * IS the claim -- BitSet joins the worst-case cohort SparseSet / RandomSet / RingLog /
 * SparseTable, so there is NO max-single-op line). firstSet / nextSet and their reverse twins
 * lastSet / prevSet (a mirrored <= 31-word top scan + clz32 descent) are WORST-CASE O(1) via a
 * 3-LEVEL popcount SUMMARY (fan-out 32): each summary bit records whether the word below it is
 * non-empty, so find-first is a FIXED <= 32-word top scan + a 3-hop clz32/ctz32 descent
 * (L3 -> L2 -> L1 -> data), never an O(words) scan. The summary is kept coherent after every
 * set / unset / toggle (a word transitioning empty<->non-empty propagates up only while the
 * level below flips 0<->non-0) AND rebuilt after every bulk op.
 *
 * Bulk set-algebra (and / or / xor / andNot, in place, capacity-match-or-throw) + the read-only
 * relations intersects / isSubsetOf / equals (summary-guided, EARLY EXIT at the first deciding
 * word) + the four counts intersectionSize / unionSize / differenceSize / symmetricDifferenceSize
 * (one flat popcount pass, no temporary set) + popcount / setAll / clear / forEach / iterate are
 * O(words) -- a DISCLOSED CO-HEADLINE (the same shape as SparseTable's O(n log n) build), NOT part
 * of the per-bit O(1) claim, and STILL 0 B/op (the bulk ops write into the existing words, the
 * relations and counts only read, allocating nothing -- the torture gate checks the allocation
 * claim (0 B/op) separately from the O(words) time claim).
 *
 * NON-OVERLAP (settled by the 2026-09-22 audit): BitSet is the MULTI-WORD, arbitrary-N
 * structure. @zakkster/lite-fastbit32 stays the SINGLE 32-flag word; @zakkster/lite-scheduler's
 * FastBitScheduler stays the bit-bucket scheduler; lite-o1's own BucketQueue stays the priority
 * queue. BitSet reuses fastbit32's branchless word-op idiom by DESIGN-PARITY ONLY -- never a
 * runtime dependency (the zero-deps law; the SlotPool / NodePool borrow-without-depend
 * precedent). Membership / flags only -- it must never drift into scheduling.
 *
 * Fail closed: the constructor throws [lite-o1] (BEFORE any store is allocated) on a non-integer
 * / < 1 / > 2^25 / NaN capacity; set / unset / toggle throw [lite-o1] on an out-of-range index;
 * and / or / xor / andNot and the 7 two-set methods (intersects / isSubsetOf / equals /
 * intersectionSize / unionSize / differenceSize / symmetricDifferenceSize) throw [lite-o1] on a
 * non-BitSet or a capacity mismatch. NEVER-throw QUERIES: test returns false and firstSet /
 * nextSet / lastSet / prevSet return -1 on a bad / absent index (the family "queries never
 * throw" law -- like has / peek / get). null is not zero: `(i >>> 0) !== i` rejects a
 * negative / fractional / non-uint32 index, and the typeof guard runs FIRST so a Symbol / BigInt
 * never reaches the coercing `>>>`.
 */
export class BitSet {
    /**
     * @param {number} nbits  fixed bit-capacity; an integer in [1, 2^25]. Bits are [0, nbits).
     */
    constructor(nbits) {
        // Number.isInteger never coerces (false on a Symbol / BigInt / NaN); String(nbits) in the
        // cold message is Symbol / BigInt-safe. Thrown BEFORE any typed array is allocated, so a
        // bad capacity leaves nothing half-built (a byte-identical no-op).
        if (!Number.isInteger(nbits) || nbits < 1 || nbits > BITSET_MAX_BITS) {
            throw new RangeError(
                '[lite-o1] BitSet nbits must be an integer in [1, 2^25], got ' + String(nbits));
        }
        const W = (nbits + 31) >>> 5;   // ceil(nbits / 32) data words
        const L1 = (W + 31) >>> 5;      // level-1 summary: one BIT per data word
        const L2 = (L1 + 31) >>> 5;     // level-2 summary: one bit per L1 word
        const L3 = (L2 + 31) >>> 5;     // level-3 summary (the top): one bit per L2 word
        this._nbits = nbits;
        this._w = new Uint32Array(W);   // data words: bit i lives at _w[i >>> 5], mask 1 << (i & 31)
        this._s1 = new Uint32Array(L1); // _s1 bit j set iff _w[j] != 0
        this._s2 = new Uint32Array(L2); // _s2 bit j set iff _s1[j] != 0
        this._s3 = new Uint32Array(L3); // _s3 bit j set iff _s2[j] != 0 (top: <= 32 words)
    }

    /** Fixed bit-capacity (nbits); bits are [0, capacity). O(1). */
    get capacity() { return this._nbits; }

    /** Number of set bits. O(words) -- a disclosed co-headline (a full popcount), not O(1). */
    get size() { return this.popcount(); }

    /**
     * True iff bit i is set. WORST-CASE O(1): one word load + one mask test, no branch past the
     * guard, zero allocation. A bad index (negative, fractional, NaN, null, Symbol, BigInt, or
     * >= capacity) is ABSENT (returns false), NEVER a throw and NEVER bit 0 -- the typeof guard
     * short-circuits BEFORE `>>>` coerces (which THROWS on a Symbol / BigInt), and
     * `(i >>> 0) !== i` rejects every non-uint32 number in one test.
     * @param {number} i
     * @returns {boolean}
     */
    test(i) {
        if (typeof i !== 'number' || (i >>> 0) !== i || i >= this._nbits) return false;
        return (this._w[i >>> 5] & (1 << (i & 31))) !== 0;
    }

    /**
     * Set bit i. WORST-CASE O(1). Fail closed: a bad index throws [lite-o1] via _oob. When the
     * affected word transitions from EMPTY to non-empty, the summary bit for that word is
     * propagated up (only while the level below flips 0 -> non-0).
     * @param {number} i
     * @returns {BitSet} this
     */
    set(i) {
        if (typeof i !== 'number' || (i >>> 0) !== i || i >= this._nbits) return this._oob(i);
        const iw = i >>> 5;
        const w = this._w[iw];
        const m = 1 << (i & 31);
        if ((w & m) === 0) {
            this._w[iw] = w | m;
            if (w === 0) this._markNonEmpty(iw); // word went empty -> non-empty
        }
        return this;
    }

    /**
     * Unset (clear) a SINGLE bit i -- the per-bit companion to set(i). WORST-CASE O(1). Fail
     * closed: a bad index throws [lite-o1] via _oob (the mutator contract -- null is not zero,
     * NEVER a silent whole-set wipe; that is the no-arg clear()). When the affected word
     * transitions to EMPTY, the summary bit for that word is cleared up the levels.
     * @param {number} i
     * @returns {BitSet} this
     */
    unset(i) {
        if (typeof i !== 'number' || (i >>> 0) !== i || i >= this._nbits) return this._oob(i);
        const iw = i >>> 5;
        const w = this._w[iw];
        const m = 1 << (i & 31);
        if ((w & m) !== 0) {
            const nw = w & ~m;
            this._w[iw] = nw;
            if (nw === 0) this._markEmpty(iw); // word went non-empty -> empty
        }
        return this;
    }

    /**
     * WHOLE-SET reset (the cohort clear() surface -- takes NO argument; matches SparseSet /
     * RingDeque / every member's clear()). Zeroes every data + summary word IN PLACE. O(words),
     * 0 B/op (no store is reallocated). To clear a single bit use unset(i).
     * @returns {BitSet} this
     */
    clear() {
        this._w.fill(0);
        this._s1.fill(0);
        this._s2.fill(0);
        this._s3.fill(0);
        return this;
    }

    /**
     * Toggle bit i. WORST-CASE O(1). Fail closed: a bad index throws [lite-o1] via _oob. Updates
     * the summary when the affected word crosses the empty<->non-empty boundary.
     * @param {number} i
     * @returns {BitSet} this
     */
    toggle(i) {
        if (typeof i !== 'number' || (i >>> 0) !== i || i >= this._nbits) return this._oob(i);
        const iw = i >>> 5;
        const w = this._w[iw];
        const nw = w ^ (1 << (i & 31));
        this._w[iw] = nw;
        if (w === 0) this._markNonEmpty(iw);      // empty -> non-empty
        else if (nw === 0) this._markEmpty(iw);   // non-empty -> empty
        return this;
    }

    /**
     * The index of the FIRST (lowest) set bit, or -1 if none. WORST-CASE O(1) via the summary:
     * a fixed <= 32-word top scan + a 3-hop clz32/ctz32 descent, NEVER an O(words) scan. Never
     * throws.
     * @returns {number} the first set bit index, or -1
     */
    firstSet() {
        const j = this._firstWordFrom(0);
        if (j < 0) return -1;
        return (j << 5) + _bitsetCtzAt(this._w, j);
    }

    /**
     * The index of the first set bit at index >= `from`, or -1 if none. WORST-CASE O(1) (the
     * from-word's remaining bits, then the summary descent). A bad `from` (non-number, non-uint32,
     * or >= capacity) returns -1 and NEVER throws (the family query contract). typeof FIRST so a
     * Symbol / BigInt never reaches the coercing `>>>`.
     * @param {number} from  inclusive lower bound
     * @returns {number} the next set bit index >= from, or -1
     */
    nextSet(from) {
        if (typeof from !== 'number' || (from >>> 0) !== from || from >= this._nbits) return -1;
        const iw = from >>> 5;
        // Bits of the from-word at position >= (from & 31): 0xFFFFFFFF << (from & 31) is a clean
        // mask (from & 31 in [0, 31], never a 32-shift).
        const word = this._w[iw] & (0xFFFFFFFF << (from & 31));
        if (word !== 0) return (iw << 5) + _bitsetCtz32(word);
        const j = this._firstWordFrom(iw + 1);
        if (j < 0) return -1;
        return (j << 5) + _bitsetCtzAt(this._w, j);
    }

    /**
     * The index of the LAST (highest) set bit, or -1 if none -- the mirror of firstSet().
     * WORST-CASE O(1) via the summary: a bounded reverse descent (a <= 31-word top scan + a 3-hop
     * clz32 walk), NEVER an O(words) scan. Never throws.
     * @returns {number} the last set bit index, or -1
     */
    lastSet() {
        const j = this._lastWordTo(this._w.length - 1);
        if (j < 0) return -1;
        return (j << 5) + _bitsetMsb32(this._w[j] | 0);
    }

    /**
     * The index of the last set bit at index <= `from` (INCLUSIVE), or -1 if none -- the mirror of
     * nextSet(from). WORST-CASE O(1) (the from-word's bits at or below `from`, then the reverse
     * summary descent). A bad `from` (non-number, non-uint32, or >= capacity) returns -1 and NEVER
     * throws (the family query contract). typeof FIRST so a Symbol / BigInt never reaches `>>>`.
     * @param {number} from  inclusive upper bound
     * @returns {number} the previous set bit index <= from, or -1
     */
    prevSet(from) {
        if (typeof from !== 'number' || (from >>> 0) !== from || from >= this._nbits) return -1;
        const iw = from >>> 5;
        // Bits of the from-word at position <= (from & 31): 0xFFFFFFFF >>> (31 - (from & 31)) is a
        // clean mask (the shift is in [0, 31], never a 32-shift).
        const word = this._w[iw] & (0xFFFFFFFF >>> (31 - (from & 31)));
        if (word !== 0) return (iw << 5) + _bitsetMsb32(word);
        const j = this._lastWordTo(iw - 1);
        if (j < 0) return -1;
        return (j << 5) + _bitsetMsb32(this._w[j] | 0);
    }

    /**
     * In-place bitwise AND with another SAME-capacity BitSet. O(words), 0 B/op (writes into the
     * existing words). Rebuilds the summary. Fail closed: a non-BitSet or a capacity mismatch
     * throws [lite-o1] via _mismatch.
     * @param {BitSet} other
     * @returns {BitSet} this
     */
    and(other) {
        this._matchOrThrow(other);
        const a = this._w, b = other._w;
        for (let i = 0; i < a.length; i++) a[i] = a[i] & b[i];
        this._rebuildSummary();
        return this;
    }

    /**
     * In-place bitwise OR with another SAME-capacity BitSet. O(words), 0 B/op. Rebuilds the
     * summary. Fail closed on a non-BitSet / capacity mismatch.
     * @param {BitSet} other
     * @returns {BitSet} this
     */
    or(other) {
        this._matchOrThrow(other);
        const a = this._w, b = other._w;
        for (let i = 0; i < a.length; i++) a[i] = a[i] | b[i];
        this._rebuildSummary();
        return this;
    }

    /**
     * In-place bitwise XOR with another SAME-capacity BitSet. O(words), 0 B/op. Rebuilds the
     * summary. Fail closed on a non-BitSet / capacity mismatch. Bits beyond capacity in the last
     * word stay 0 (both operands share the same capacity, so both mask them off).
     * @param {BitSet} other
     * @returns {BitSet} this
     */
    xor(other) {
        this._matchOrThrow(other);
        const a = this._w, b = other._w;
        for (let i = 0; i < a.length; i++) a[i] = a[i] ^ b[i];
        this._rebuildSummary();
        return this;
    }

    /**
     * In-place bitwise AND-NOT (this = this AND NOT other) with another SAME-capacity BitSet.
     * O(words), 0 B/op. Rebuilds the summary. Fail closed on a non-BitSet / capacity mismatch.
     * @param {BitSet} other
     * @returns {BitSet} this
     */
    andNot(other) {
        this._matchOrThrow(other);
        const a = this._w, b = other._w;
        for (let i = 0; i < a.length; i++) a[i] = a[i] & ~b[i];
        this._rebuildSummary();
        return this;
    }

    /**
     * True iff some bit is set in BOTH this and `other` (a SAME-capacity BitSet). Read-only, early
     * exit, 0 B/op. Summary-guided: descends _s3 -> _s2 -> _s1 -> data only where both sets have
     * a non-empty word, so sparse operands read a handful of words; O(words) worst case. Fail
     * closed: a non-BitSet or a capacity mismatch throws [lite-o1] via _mismatch.
     * @param {BitSet} other
     * @returns {boolean}
     */
    intersects(other) {
        this._matchOrThrow(other);
        const a3 = this._s3, b3 = other._s3, a2 = this._s2, b2 = other._s2;
        const a1 = this._s1, b1 = other._s1, x = this._w, y = other._w;
        for (let t = 0; t < a3.length; t++) {
            let m3 = a3[t] & b3[t];
            while (m3 !== 0) {
                const j2 = (t << 5) + _bitsetCtz32(m3);
                m3 &= m3 - 1;
                let m2 = a2[j2] & b2[j2];
                while (m2 !== 0) {
                    const j1 = (j2 << 5) + _bitsetCtz32(m2);
                    m2 &= m2 - 1;
                    let m1 = a1[j1] & b1[j1];
                    while (m1 !== 0) {
                        const iw = (j1 << 5) + _bitsetCtz32(m1);
                        m1 &= m1 - 1;
                        if ((x[iw] & y[iw]) !== 0) return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * True iff every bit set in this is also set in `other` (this is a SUBSET of other; a
     * SAME-capacity BitSet). Read-only, early exit, 0 B/op. Summary-guided: a summary bit of this
     * that other lacks is an immediate false, and only this set's non-empty words are visited;
     * O(words) worst case. Fail closed on a non-BitSet / capacity mismatch.
     * @param {BitSet} other
     * @returns {boolean}
     */
    isSubsetOf(other) {
        this._matchOrThrow(other);
        const a3 = this._s3, b3 = other._s3, a2 = this._s2, b2 = other._s2;
        const a1 = this._s1, b1 = other._s1, x = this._w, y = other._w;
        for (let t = 0; t < a3.length; t++) {
            let m3 = a3[t] | 0; // int32 mask: a helper argument stays a Smi on Node
            if ((m3 & ~b3[t]) !== 0) return false;
            while (m3 !== 0) {
                const j2 = (t << 5) + _bitsetCtz32(m3);
                m3 &= m3 - 1;
                let m2 = a2[j2] | 0;
                if ((m2 & ~b2[j2]) !== 0) return false;
                while (m2 !== 0) {
                    const j1 = (j2 << 5) + _bitsetCtz32(m2);
                    m2 &= m2 - 1;
                    let m1 = a1[j1] | 0;
                    if ((m1 & ~b1[j1]) !== 0) return false;
                    while (m1 !== 0) {
                        const iw = (j1 << 5) + _bitsetCtz32(m1);
                        m1 &= m1 - 1;
                        if ((x[iw] & ~y[iw]) !== 0) return false;
                    }
                }
            }
        }
        return true;
    }

    /**
     * True iff this and `other` (a SAME-capacity BitSet) hold exactly the same bits. Read-only,
     * early exit, 0 B/op. Summary-guided: relies on the class invariant that the summary is
     * coherent with the data (equal sets have equal summaries), so a differing summary word is an
     * immediate false and only non-empty words are compared; O(words) worst case. Fail closed on
     * a non-BitSet / capacity mismatch.
     * @param {BitSet} other
     * @returns {boolean}
     */
    equals(other) {
        this._matchOrThrow(other);
        const a3 = this._s3, b3 = other._s3, a2 = this._s2, b2 = other._s2;
        const a1 = this._s1, b1 = other._s1, x = this._w, y = other._w;
        for (let t = 0; t < a3.length; t++) {
            let m3 = a3[t] | 0; // int32 on both sides: a helper argument stays a Smi on Node
            if (m3 !== (b3[t] | 0)) return false;
            while (m3 !== 0) {
                const j2 = (t << 5) + _bitsetCtz32(m3);
                m3 &= m3 - 1;
                let m2 = a2[j2] | 0;
                if (m2 !== (b2[j2] | 0)) return false;
                while (m2 !== 0) {
                    const j1 = (j2 << 5) + _bitsetCtz32(m2);
                    m2 &= m2 - 1;
                    let m1 = a1[j1] | 0;
                    if (m1 !== (b1[j1] | 0)) return false;
                    while (m1 !== 0) {
                        const iw = (j1 << 5) + _bitsetCtz32(m1);
                        m1 &= m1 - 1;
                        if (x[iw] !== y[iw]) return false;
                    }
                }
            }
        }
        return true;
    }

    /**
     * |this AND other| -- the size of the intersection with a SAME-capacity BitSet, WITHOUT
     * materializing it. Read-only, one pass, O(words), 0 B/op. Fail closed on a non-BitSet /
     * capacity mismatch.
     * @param {BitSet} other
     * @returns {number}
     */
    intersectionSize(other) {
        this._matchOrThrow(other);
        const x = this._w, y = other._w;
        let c = 0;
        for (let i = 0; i < x.length; i++) c += _bitsetPopcount32(x[i] & y[i]);
        return c;
    }

    /**
     * |this OR other| -- the size of the union with a SAME-capacity BitSet. Read-only, one pass,
     * O(words), 0 B/op. Fail closed on a non-BitSet / capacity mismatch.
     * @param {BitSet} other
     * @returns {number}
     */
    unionSize(other) {
        this._matchOrThrow(other);
        const x = this._w, y = other._w;
        let c = 0;
        for (let i = 0; i < x.length; i++) c += _bitsetPopcount32(x[i] | y[i]);
        return c;
    }

    /**
     * |this AND NOT other| -- the size of this minus a SAME-capacity BitSet. Read-only, one pass,
     * O(words), 0 B/op. Fail closed on a non-BitSet / capacity mismatch.
     * @param {BitSet} other
     * @returns {number}
     */
    differenceSize(other) {
        this._matchOrThrow(other);
        const x = this._w, y = other._w;
        let c = 0;
        for (let i = 0; i < x.length; i++) c += _bitsetPopcount32(x[i] & ~y[i]);
        return c;
    }

    /**
     * |this XOR other| -- the size of the symmetric difference with a SAME-capacity BitSet (the
     * Hamming distance). Read-only, one pass, O(words), 0 B/op. Fail closed on a non-BitSet /
     * capacity mismatch.
     * @param {BitSet} other
     * @returns {number}
     */
    symmetricDifferenceSize(other) {
        this._matchOrThrow(other);
        const x = this._w, y = other._w;
        let c = 0;
        for (let i = 0; i < x.length; i++) c += _bitsetPopcount32(x[i] ^ y[i]);
        return c;
    }

    /** Number of set bits. O(words), 0 B/op (a disclosed co-headline, not the per-bit claim). */
    popcount() {
        const w = this._w;
        let c = 0;
        for (let i = 0; i < w.length; i++) c += _bitsetPopcount32(w[i] | 0);
        return c;
    }

    /**
     * Set EVERY bit in [0, capacity). O(words), 0 B/op. Bits beyond capacity in the last word
     * stay 0 (so popcount / iteration / bulk ops stay exact), then the summary is rebuilt.
     * @returns {BitSet} this
     */
    setAll() {
        const w = this._w;
        const nbits = this._nbits;
        const full = nbits >>> 5;      // number of fully-set words
        const rem = nbits & 31;        // remaining bits in the last (partial) word
        for (let i = 0; i < full; i++) w[i] = 0xFFFFFFFF;
        if (rem !== 0) w[full] = 0xFFFFFFFF >>> (32 - rem); // low `rem` bits only
        this._rebuildSummary();
        return this;
    }

    /**
     * Invoke fn(index, bitset) for every set bit in ASCENDING order, alloc-free. O(popcount)
     * over the summary (each set bit is reached in worst-case O(1)). A HOISTED callback keeps it
     * allocation-free -- the documented scan exception, EXCLUDED from the per-op claims.
     * @param {(index:number, bitset:BitSet)=>void} fn
     */
    forEach(fn) {
        for (let i = this.firstSet(); i !== -1; i = this.nextSet(i + 1)) fn(i, this);
    }

    /**
     * Iterate the set-bit indices in ASCENDING order, alloc-free per step (the summary descent
     * allocates nothing; the generator protocol itself yields a {value, done} per step -- kept
     * OUT of the zero-alloc claims, use forEach for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        for (let i = this.firstSet(); i !== -1; i = this.nextSet(i + 1)) yield i;
    }

    // ---- summary maintenance (private; pure integer surgery, zero allocation) ----

    /**
     * Mark data word `iw` as NON-EMPTY in the summary, propagating up only while the level below
     * flips 0 -> non-0. @private
     */
    _markNonEmpty(iw) {
        const i1 = iw >>> 5;
        const before1 = this._s1[i1];
        this._s1[i1] = before1 | (1 << (iw & 31));
        if (before1 !== 0) return; // _s1[i1] already non-empty -> higher levels already marked
        const i2 = i1 >>> 5;
        const before2 = this._s2[i2];
        this._s2[i2] = before2 | (1 << (i1 & 31));
        if (before2 !== 0) return;
        const i3 = i2 >>> 5;
        this._s3[i3] = this._s3[i3] | (1 << (i2 & 31));
    }

    /**
     * Mark data word `iw` as EMPTY in the summary, propagating up only while the level below
     * becomes wholly 0. @private
     */
    _markEmpty(iw) {
        const i1 = iw >>> 5;
        this._s1[i1] &= ~(1 << (iw & 31));
        if (this._s1[i1] !== 0) return; // still non-empty -> higher levels unchanged
        const i2 = i1 >>> 5;
        this._s2[i2] &= ~(1 << (i1 & 31));
        if (this._s2[i2] !== 0) return;
        const i3 = i2 >>> 5;
        this._s3[i3] &= ~(1 << (i2 & 31));
    }

    /**
     * Smallest data-word index j >= `sw` with _w[j] != 0, or -1. WORST-CASE O(1): the summary
     * makes this a bounded descent (a <= 32-word top scan + a 3-hop clz32/ctz32 walk), never an
     * O(words) loop. @private
     */
    _firstWordFrom(sw) {
        const s1 = this._s1, s2 = this._s2, s3 = this._s3;
        if (sw >= this._w.length) return -1;
        // Level 1: the _s1 word covering `sw`, bits >= (sw & 31). (sw & 31 in [0,31] -> clean mask.)
        const i1 = sw >>> 5;
        const word1 = s1[i1] & (0xFFFFFFFF << (sw & 31));
        if (word1 !== 0) return (i1 << 5) + _bitsetCtz32(word1);
        // Climb via _s2: the next non-empty _s1 word strictly above i1 within its _s2 word.
        const i2 = i1 >>> 5;
        const bit1 = i1 & 31;
        if (bit1 !== 31) {
            const word2 = s2[i2] & (0xFFFFFFFF << (bit1 + 1));
            if (word2 !== 0) {
                const ni1 = (i2 << 5) + _bitsetCtz32(word2);
                return (ni1 << 5) + _bitsetCtzAt(s1, ni1);
            }
        }
        // Climb via _s3: the next non-empty _s2 word strictly above i2 within its _s3 word.
        const i3 = i2 >>> 5;
        const bit2 = i2 & 31;
        if (bit2 !== 31) {
            const word3 = s3[i3] & (0xFFFFFFFF << (bit2 + 1));
            if (word3 !== 0) {
                const ni2 = (i3 << 5) + _bitsetCtz32(word3);
                const ni1 = (ni2 << 5) + _bitsetCtzAt(s2, ni2);
                return (ni1 << 5) + _bitsetCtzAt(s1, ni1);
            }
        }
        // Top: scan the remaining _s3 words (<= 32 total, so this stays a FIXED bounded scan).
        for (let t = i3 + 1; t < s3.length; t++) {
            const word3 = s3[t] | 0;
            if (word3 !== 0) {
                const ni2 = (t << 5) + _bitsetCtz32(word3);
                const ni1 = (ni2 << 5) + _bitsetCtzAt(s2, ni2);
                return (ni1 << 5) + _bitsetCtzAt(s1, ni1);
            }
        }
        return -1;
    }

    /**
     * Largest data-word index j <= `sw` with _w[j] != 0, or -1 (the reverse mirror of
     * _firstWordFrom). WORST-CASE O(1): a bounded reverse descent (a <= 31-word top scan + a 3-hop
     * clz32 walk), never an O(words) loop. @private
     */
    _lastWordTo(sw) {
        if (sw < 0) return -1;
        const s1 = this._s1, s2 = this._s2, s3 = this._s3;
        // Level 1: the _s1 word covering `sw`, bits <= (sw & 31). (31 - (sw & 31) in [0,31] -> clean mask.)
        const i1 = sw >>> 5;
        const word1 = s1[i1] & (0xFFFFFFFF >>> (31 - (sw & 31)));
        if (word1 !== 0) return (i1 << 5) + _bitsetMsb32(word1);
        // Climb via _s2: the last non-empty _s1 word strictly below i1 within its _s2 word. The
        // strictly-below mask 0xFFFFFFFF >>> (32 - bit1) only runs for bit1 != 0 (never a 32-shift).
        const i2 = i1 >>> 5;
        const bit1 = i1 & 31;
        if (bit1 !== 0) {
            const word2 = s2[i2] & (0xFFFFFFFF >>> (32 - bit1));
            if (word2 !== 0) {
                const ni1 = (i2 << 5) + _bitsetMsb32(word2);
                return (ni1 << 5) + _bitsetMsb32(s1[ni1] | 0);
            }
        }
        // Climb via _s3: the last non-empty _s2 word strictly below i2 within its _s3 word.
        const i3 = i2 >>> 5;
        const bit2 = i2 & 31;
        if (bit2 !== 0) {
            const word3 = s3[i3] & (0xFFFFFFFF >>> (32 - bit2));
            if (word3 !== 0) {
                const ni2 = (i3 << 5) + _bitsetMsb32(word3);
                const ni1 = (ni2 << 5) + _bitsetMsb32(s2[ni2] | 0);
                return (ni1 << 5) + _bitsetMsb32(s1[ni1] | 0);
            }
        }
        // Top: scan the _s3 words below i3 (<= 31, so this stays a FIXED bounded scan).
        for (let t = i3 - 1; t >= 0; t--) {
            const word3 = s3[t] | 0;
            if (word3 !== 0) {
                const ni2 = (t << 5) + _bitsetMsb32(word3);
                const ni1 = (ni2 << 5) + _bitsetMsb32(s2[ni2] | 0);
                return (ni1 << 5) + _bitsetMsb32(s1[ni1] | 0);
            }
        }
        return -1;
    }

    /**
     * Recompute all three summary levels from the data words. O(words), zero allocation -- used
     * by setAll and by every bulk op (a stale summary after a bulk write is a silent firstSet
     * corruption, so the summary is rebuilt, not patched). @private
     */
    _rebuildSummary() {
        const w = this._w, s1 = this._s1, s2 = this._s2, s3 = this._s3;
        s1.fill(0); s2.fill(0); s3.fill(0);
        for (let j = 0; j < w.length; j++) if (w[j] !== 0) s1[j >>> 5] |= (1 << (j & 31));
        for (let j = 0; j < s1.length; j++) if (s1[j] !== 0) s2[j >>> 5] |= (1 << (j & 31));
        for (let j = 0; j < s2.length; j++) if (s2[j] !== 0) s3[j >>> 5] |= (1 << (j & 31));
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _oob(i) {
        // String(i) -- NOT '+ i' / a template literal: those THROW on a Symbol / BigInt,
        // turning a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] BitSet index out of range [0, ' + this._nbits + '): ' + String(i));
    }

    /** @private */
    _matchOrThrow(other) {
        if (!(other instanceof BitSet) || other._nbits !== this._nbits) this._mismatch(other);
    }

    /** @private */
    _mismatch(other) {
        const got = other instanceof BitSet ? other._nbits : String(other);
        throw new RangeError(
            '[lite-o1] BitSet bulk op requires a same-capacity BitSet (' + this._nbits + '), got ' + got);
    }
}

// ---- AliasTable internals (module-level, cold-shared, no mutable module state) ----

/**
 * Largest outcome count AliasTable admits. 2^26 = 67,108,864 outcomes. The ceiling keeps
 * every column index (`_prob` / `_alias` slot, the `_scratch` worklist index) inside the SMI /
 * uint32 range (so no boxing on the hot path -- the SPARSETABLE_MAX_LEN 2^26 precedent). A TYPE
 * bound (a fail-closed guard thrown BEFORE any table is built), not a size any host materializes
 * (a 2^26-outcome table is already ~1.3 GB of typed arrays -- mirrors MinStack's 2^31 note).
 */
const ALIASTABLE_MAX_N = 0x4000000; // 2^26

/**
 * AliasTable -- a zero-GC, WORST-CASE O(1) STATIC alias-method weighted sampler (the alias method
 * is Walker 1974; the O(n) build is Vose's): build a table from a fixed weight vector ONCE (an
 * O(n) precompute), then draw an outcome index in [0, n) by WEIGHT in worst-case O(1). The
 * complement to RandomSet (which draws UNIFORMLY): loot tables, weighted load-balancing,
 * Monte-Carlo, and procedural generation all reach for this and otherwise hand-roll an O(n)
 * cumulative scan. The suite's SECOND static build-once / immutable member.
 *
 * THE HONESTY CONTRACT (rides the SparseTable static-member precedent -- see decisions/0018 +
 * decisions/0020): `sample()` is the hot op and it is TRUE WORST-CASE O(1), zero-alloc -- one
 * LCG advance + one accept-word multiply + one Float64 compare + one Uint32 read, INDEPENDENT of
 * n and of the weight distribution. The O(n) BUILD and the 2n Float64/Uint32 SPACE are a
 * DISCLOSED CO-HEADLINE (the same shape as SparseTable's O(n log n) build, BucketQueue's
 * O(ceiling) space): paid ONCE at construction and EXCLUDED from the per-op claim. Because the
 * sample is worst-case O(1) (not amortized), there is NO max-single-op line -- the flat sample
 * line IS the worst-case claim.
 *
 * Layout (flat SoA, pointer-free): `_prob` (Float64Array(n)) holds each column's accept
 * probability n*p_i clamped into [0, 1); `_alias` (Uint32Array(n)) holds each column's fallback
 * outcome; `_w` (Float64Array(n)) is an OWNED COPY of the caller's input weights (so a later
 * caller mutation can NEVER change an already-built table -- the SparseTable copy-not-reference
 * discipline, and the store `weightOf` reads). The Vose build partitions the scaled weights into
 * small (<1) / large (>=1) worklists over ONE PRE-ALLOCATED Int32Array scratch (a small stack
 * growing from the front, a large stack from the back -- no per-step allocation); the scratch +
 * the scaled-weight temporary are discarded build locals, never instance fields.
 *
 * PRNG: a per-instance 32-bit LCG (full period 2^32) advanced ONCE per sample() as
 * `s = (Math.imul(s, 1812433253) + 1013904223) | 0`, DUPLICATED inline (RandomSet's idiom) so
 * there is NO shared mutable module state and tree shaking stays intact. The new word's HIGH bits
 * pick a column (`floor((s >>> 0) / 2^32 * n)`, NOT `s % n` -- the LCG's low bits are weak); the accept
 * uniform is the SAME word scrambled by one more multiply, `Math.imul(s, 0x9E3779B1) >>> 0` read as
 * a fraction of 2^32, compared against `_prob[col]`. The column pick is a multiply, not a rejection
 * loop, so it carries a relative column bias up to n / 2^32 (near 1 as n nears 2^32; 0 for powers
 * of two), DISCLOSED, not coded around. Statistical, not cryptographic.
 *
 * Keep the `| 0`: `_s` is an int32. A uint32 word >= 2^31 is a heap number on Node, and passing
 * it to Math.imul allocates below TurboFan. Only the float is formed from `s >>> 0`; the final
 * `>>> 0` in the code is floor for a non-negative product below 2^32 (n <= 2^32 and
 * (s >>> 0) / 2^32 < 1).
 *
 * Seeds: the seed is a 2nd ctor arg with a fixed default, folded to uint32 and mixed ONCE in the
 * ctor (fmix32 of the seed XOR a per-class constant) into the int32 start word; `clear()` restores that
 * mixed start word, and the `seed` getter returns the CALLER's seed (uint32), not the mixed word.
 * Two tables with the SAME seed (e.g. two default-seeded ones) produce IDENTICAL sample sequences.
 * Because every seed is mixed, a counter is a fine seed source (seeds q and q + 1 give unrelated
 * streams), and the same seed in another class gives an unrelated stream.
 *
 * Build-once, sample-only: there are NO mutators (no reweight / update -- a reweight is an O(n)
 * rebuild, disclosed as future work; see the ADR) and no per-outcome writes. Fail closed at
 * CONSTRUCTION (a non-array weights, an empty vector, a bad length, a non-numeric / NaN /
 * +/-Infinity / negative weight, or an all-zero vector throw [lite-o1] -- nothing half-built
 * escapes, thrown BEFORE any table is allocated). NEVER-throw QUERY: sample() returns only an
 * integer in [0, n) for any PRNG state and never throws; weightOf(i) returns the original input
 * weight (0 for a bad / out-of-range index) and never throws (the family "queries never throw"
 * law). The only allocator is the constructor; sample / weightOf / forEach allocate ZERO bytes.
 *
 * Value contract (typeof FIRST, IDENTICAL to SparseTable): every weight must be typeof 'number'
 * AND finite AND >= 0, with at least one strictly > 0; NaN / +/-Infinity / negative / null /
 * string / object (incl. numeric valueOf) / Symbol / BigInt reject. The typeof guard runs FIRST
 * so a Symbol / BigInt never reaches coercion; messages via String(x).
 */
export class AliasTable {
    /**
     * @param {number[]|Float64Array|Float32Array|Int8Array|Uint8Array|Uint8ClampedArray|Int16Array|Uint16Array|Int32Array|Uint32Array}
     *        weights  the outcome weights; a real Array or a numeric TypedArray, length in
     *                 [1, 2^26]. COPIED into an owned Float64Array (the table is immutable).
     * @param {number} [seed=0x9e3779b1]  RNG seed; any integer (coerced to uint32, then mixed).
     */
    constructor(weights, seed = 0x9e3779b1) {
        // Shape guard FIRST: a real Array or an ArrayBuffer view (numeric TypedArray). A
        // DataView / BigInt typed array is admitted here but fails the per-element number check
        // below; null / a primitive is rejected outright. String(x) is Symbol/BigInt-safe.
        if (weights === null || typeof weights !== 'object' ||
            !(Array.isArray(weights) || ArrayBuffer.isView(weights))) {
            throw new TypeError(
                '[lite-o1] AliasTable weights must be an Array or a numeric TypedArray, got ' + String(weights));
        }
        const n = weights.length;
        if (!Number.isInteger(n) || n < 1 || n > ALIASTABLE_MAX_N) {
            throw new RangeError(
                '[lite-o1] AliasTable weights length must be an integer in [1, 2^26], got ' + String(n));
        }
        // typeof guard BEFORE any coercion: Number.isInteger never coerces (false on a Symbol /
        // BigInt), and String(seed) in the cold message is Symbol-safe. Any integer is folded
        // into the uint32 RNG domain via >>> 0.
        if (typeof seed !== 'number' || !Number.isInteger(seed)) {
            throw new RangeError('[lite-o1] seed must be an integer, got ' + String(seed));
        }
        // Copy + validate every weight (typeof FIRST so a Symbol / BigInt element never reaches
        // coercion; NaN / +/-Infinity / negative reject). Sum + require at least one > 0.
        // Nothing half-built escapes -- validation throws before _prob / _alias are allocated or
        // any this.* is assigned; the weights copy is a local until the build succeeds.
        const w = new Float64Array(n);
        let sum = 0;
        let anyPositive = false;
        for (let i = 0; i < n; i++) {
            const v = weights[i];
            if (typeof v !== 'number' || v !== v || v === Infinity || v === -Infinity || v < 0) {
                this._badWeight(v, i); // v !== v -> NaN
            }
            w[i] = v;
            sum += v;
            if (v > 0) anyPositive = true;
        }
        if (!anyPositive) this._allZero();
        // Vose build: scaled[i] = n * p_i = w[i] * n / sum. Partition into small (<1) / large
        // (>=1) over ONE pre-allocated Int32Array scratch -- a small stack from the front (sp), a
        // large stack from the back (lp); sp + lp only ever decreases, so they never overlap.
        const prob = new Float64Array(n);
        const alias = new Uint32Array(n);
        const scaled = new Float64Array(n); // discarded build local
        const scratch = new Int32Array(n);  // discarded build local (the two worklists)
        const inv = n / sum;
        let sp = 0; // small-stack size (indices [0, sp))
        let lp = 0; // large-stack size (indices [n-lp, n))
        for (let i = 0; i < n; i++) {
            const s = w[i] * inv;
            scaled[i] = s;
            if (s < 1) scratch[sp++] = i;
            else scratch[n - 1 - lp++] = i;
        }
        while (sp > 0 && lp > 0) {
            const l = scratch[--sp];
            const g = scratch[n - 1 - --lp];
            prob[l] = scaled[l];
            alias[l] = g;
            const rem = (scaled[g] + scaled[l]) - 1; // g donates (1 - scaled[l]) to fill column l
            scaled[g] = rem;
            if (rem < 1) scratch[sp++] = g;
            else scratch[n - 1 - lp++] = g;
        }
        // Whatever remains (float residue on either stack) is a full column: accept always.
        while (lp > 0) prob[scratch[n - 1 - --lp]] = 1;
        while (sp > 0) prob[scratch[--sp]] = 1;
        this._n = n;              // outcome count (the size getter)
        this._prob = prob;        // per-column accept probability in [0, 1] (Float64)
        this._alias = alias;      // per-column fallback outcome (Uint32)
        this._w = w;              // owned copy of the input weights (weightOf reads this)
        this._seed = seed >>> 0;  // the caller's seed (uint32; the seed getter returns it)
        this._s0 = _cuFmix32((seed ^ 0x416c6961) | 0); // mixed start word, int32 (clear() restores it)
        this._s = this._s0;       // per-instance int32 RNG word (never module state)
    }

    /** Number of outcomes; sample() returns an index in [0, size). O(1). */
    get size() { return this._n; }

    /** The caller's seed (uint32), not the mixed RNG word (clear() restores that word). O(1). */
    get seed() { return this._seed; }

    /**
     * Draw an outcome index in [0, n) by WEIGHT. WORST-CASE O(1), zero-alloc, NEVER throws for
     * any PRNG state. ONE LCG advance: the new word's HIGH bits pick a column
     * (floor((s >>> 0) / 2^32 * n), NOT s % n -- the LCG's low bits are weak; relative column bias up to
     * n / 2^32), and the same word scrambled, Math.imul(s, 0x9E3779B1) >>> 0 read as a fraction of
     * 2^32, is the uniform in [0, 1) compared against _prob[col]; below it accept the column, else
     * fall through to its alias. Advances the per-instance RNG word `_s` (that IS the state).
     * @returns {number} an integer in [0, n)
     */
    sample() {
        const s = (Math.imul(this._s, 1812433253) + 1013904223) | 0; // the one advance (int32: keep | 0)
        this._s = s;
        const col = (s >>> 0) / 4294967296 * this._n >>> 0;          // high bits pick the column
        return ((Math.imul(s, 0x9E3779B1) >>> 0) / 4294967296) < this._prob[col] ? col : this._alias[col];
    }

    /**
     * The ORIGINAL input weight of outcome i (from the owned Float64 copy). O(1). Returns 0 for a
     * non-integer / out-of-range i and NEVER throws (the family "queries never throw" law -- a
     * zero-weight outcome is never sampled anyway; typeof FIRST so a Symbol / BigInt never coerces).
     * @param {number} i
     * @returns {number}
     */
    weightOf(i) {
        if (typeof i !== 'number' || (i | 0) !== i || i < 0 || i >= this._n) return 0;
        return this._w[i];
    }

    /**
     * Reset the PRNG to its mixed start word (the state the constructor derived from the seed).
     * O(1). The table is IMMUTABLE, so there is nothing else to reset; after clear() the sample()
     * sequence restarts exactly (reproducibility).
     * @returns {AliasTable} this
     */
    clear() { this._s = this._s0; return this; }

    /**
     * Iterate the ORIGINAL input weights in outcome order, alloc-free. O(n) -- the documented
     * scan exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback keeps it
     * allocation-free.
     * @param {(weight:number, index:number, table:AliasTable)=>void} fn
     */
    forEach(fn) {
        const w = this._w;
        const n = this._n;
        for (let i = 0; i < n; i++) fn(w[i], i, this);
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _badWeight(v, i) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or BigInt,
        // turning a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] AliasTable weight[' + i + '] must be a finite number >= 0, got ' + String(v));
    }

    /** @private */
    _allZero() {
        throw new RangeError(
            '[lite-o1] AliasTable requires at least one strictly-positive weight (all weights were 0)');
    }
}

/**
 * NIL for CoarseTimerWheel's intrusive per-bucket pointers (`_next` / `_prev` / `_head` /
 * `_tail`), which store DENSE indices in [0, capacity). Identical role to TimerWheel's
 * TW_NIL: 0 is a valid dense index, so the sentinel is the top uint32 value -- never a legal
 * index -- and it is always `>= _size`, so a NIL head reads as empty under the same guards.
 */
const COARSEWHEEL_NIL = 0xFFFFFFFF; // 2^32 - 1

/**
 * Largest tick a CoarseTimerWheel's monotone `now` may reach (identical to TW_MAX_TICK).
 * `now` and the stored `_fireAt` are plain doubles; 2^53 is the last integer with no larger
 * integer sharing its double, so once `now + delay` (or a rounded-up fire tick) would reach
 * 2^53 the wheel THROWS rather than lose the integer precision the level/bucket math relies
 * on (the `Math.floor(now / g)` / `Math.ceil(deadline / g)` selection is exact only while
 * both operands are integer-exact -- division by a power of two never rounds below 2^53).
 */
const COARSEWHEEL_MAX_TICK = 2 ** 53; // 2^53 (Number.MAX_SAFE_INTEGER + 1)

// ---- coarse geometry: 9 levels x 64 buckets, per-level clock shift 3n (gran 8^n) --------
// Level n granularity g_n = 8^n = 2^(3n) (L0 = 1 EXACT, L8 = 2^24); each level's 64 buckets
// span g_n x 64 = 2^(3n+6) ticks. All 576 (= 9 x 64) bucket heads live in ONE flat
// `_head` / `_tail` array plus a reserved DRAINING identity at index 576 (drainDue's
// snapshot list, exactly as TimerWheel). A per-bucket non-empty BITMAP of 18 x Uint32
// (576 bits) makes "find the next level/bucket to service" a find-first-set (the BitSet
// firstSet idiom, design-parity NOT a runtime dep), so no empty bucket is ever scanned.
const COARSEWHEEL_LEVELS = 9;         // levels 0..8
const COARSEWHEEL_BUCKETS = 64;       // buckets per level (6-bit index)
const COARSEWHEEL_HEADS = 576;        // total bucket heads = 9 * 64
const COARSEWHEEL_DRAINING = 576;     // reserved DRAINING list identity (index HEADS)
// Horizon: MAX_DELAY = 62 x 2^24 = 0x3E000000 (~0.97 x 2^30), NOT the full 2^30 L8 span.
// The never-early round-up-then-verify select places a top-level timer at bucket-delta
// delta_8 = ceil((now + delay) / 2^24) - floor(now / 2^24), which must land in [0, 63]. At
// the full 2^30 span a delay near 2^30 yields delta_8 = 64 (up to 65 at an unlucky clock
// phase), which would alias the CURRENT top bucket and fire ~64 granules EARLY, and there is
// no L9 to escalate into. Capping at 62 x 2^24 guarantees delta_8 <= 63 at EVERY phase
// (ceil((g8 - 1 + MAX_DELAY - 1) / g8) = 63), so escalation never falls off L8 and drain /
// peekNext / advance stay pure-bitmap worst-case O(1). This is exactly Linux 4.8's
// WHEEL_TIMEOUT_MAX = CUTOFF - LVL_GRAN(top) phase margin (see decisions/0022, call 2).
const COARSEWHEEL_MAX_DELAY = 0x3E000000; // 62 * 2^24 = 1,040,187,392 (delay in [0, this))

/**
 * Smallest set-bit position >= `start` within a level's 64-bit occupancy (lo = buckets
 * 0..31, hi = buckets 32..63), or -1 if none at or above start. A FIXED two-word scan +
 * one ctz32 -- worst-case O(1), no allocation. `0xFFFFFFFF << k` for k in [0, 31] is a clean
 * mask (never a 32-shift; the start >= 32 branch subtracts 32 first). The BitSet firstSet
 * idiom applied to one wheel level (design-parity, not a runtime dep).
 * @private
 */
function _cwFirstSetGE(lo, hi, start) {
    if (start < 32) {
        const m = lo & (0xFFFFFFFF << start);
        if (m !== 0) return _bitsetCtz32(m);
        if (hi !== 0) return 32 + _bitsetCtz32(hi);
        return -1;
    }
    const m = hi & (0xFFFFFFFF << (start - 32));
    if (m !== 0) return 32 + _bitsetCtz32(m);
    return -1;
}

/**
 * CoarseTimerWheel -- a zero-GC, WORST-CASE O(1), NEAR-UNBOUNDED, APPROXIMATE-fire timing
 * wheel: the NON-CASCADING Linux-4.8 coarse-bucket sibling of TimerWheel /
 * HierarchicalTimerWheel, over PRIVATE `Uint32Array` columns + a per-bucket occupancy bitmap.
 * The sixteenth member.
 *
 * The two shipped wheels are EXACT: TimerWheel is bounded worst-case O(1); HierarchicalTimer-
 * Wheel is bounded 2^26 AMORTIZED O(1) and CASCADES (its co-headline is a max-single-op
 * spike). CoarseTimerWheel is the third, genuinely distinct point in the design space --
 * NEAR-UNBOUNDED (delay in [0, ~0.97 x 2^30)) and WORST-CASE O(1) with NO cascade and NO
 * max-single-op line -- by trading PRECISION for range: a fire time is APPROXIMATE, bounded,
 * and ONE-SIDED (LATE by at most gran(level) - 1, NEVER early; L0 is exact). That approximate
 * fire is the disclosed co-headline (the way TimerWheel's is a bounded delay ceiling), the
 * FIRST concession from exactness the suite has made -- so it is a HEADLINE, not a footnote.
 * For EXACT far-future deadlines reach for a min-heap (`@zakkster/lite-logn`).
 *
 * MODEL (Linux 4.8 "Reinventing the timer wheel", Gleixner 2016): cascading is DELETED
 * because ~93% of timers are cancelled / re-armed before they expire, so cascade work is
 * wasted and its cost unpredictable. A far-future timer sits in a COARSE bucket and fires IN
 * PLACE -- never cascaded, never re-filed. The classic hashed-with-rounds wheel (Netty
 * `HashedWheelTimer`, Varghese-Lauck) is REJECTED: its per-tick drain scans a slot list
 * decrementing a rounds counter, so it is EXPECTED O(1) but WORST-CASE O(n) -- it cannot wear
 * the suite's witnessed-flat identity (see decisions/0022).
 *
 * GEOMETRY: 9 levels x 64 buckets, per-level clock shift 3n (granularity g_n = 8^n): L0 = 1
 * (EXACT), L1 = 8, ..., L8 = 2^24. A level n >= 1 is reached only when level n-1's granule-delta
 * exceeds 63, i.e. by delays >= 62 x g_{n-1} + 2 (NOT 64 x g_{n-1}: the 63-granule window can
 * open one tick before a granule boundary), so the worst-case relative error is
 * (g_n - 1) / (62 x g_{n-1} + 2) < 8/62 = 4/31 (~12.9%) -- one-sided (late); L0 is exact. The
 * bound is tight: now = 2 x g_{n-1} - 1, delay = 62 x g_{n-1} + 2 is exactly g_n - 1 late
 * (12.9032% at L8). Only 64 buckets per level are available, so a 12.5% bound (delta 64-65)
 * would alias the current or next bucket and could fire up to 64 granules EARLY. Horizon
 * MAX_DELAY = 62 x 2^24 (~0.97 x 2^30); the tick clock is capped at 2^53. The horizon is a
 * phase margin below the full 2^30 L8 span so the top level never overflows its 64 buckets
 * (see the COARSEWHEEL_MAX_DELAY note).
 *
 * FIRE-TIME BOUND (strict, one-sided, never-early -- round-up-then-verify select). schedule
 * ROUNDS the deadline (now + delay) UP to the finest level granularity whose granule-delta
 * `ceil(deadline / g_n) - floor(now / g_n)` lands in [0, 63], escalating to the next coarser
 * level otherwise. The applied fire tick F = ceil(deadline / g_n) x g_n satisfies
 * `now + delay <= F < now + delay + g_n` -- NEVER before the deadline, LATE by at most
 * g_n - 1. (The naive Linux `(d + gran) >> shift` index can alias a bucket one rotation off,
 * firing ~64 granules late; round-up-then-verify gives the tight [start, start + gran) bound.)
 * Because every escalation keeps delta <= 63 < 64 (the horizon guarantees it even at L8), a
 * bucket's FIRST visit after scheduling IS its fire tick -- no aliasing -- so drain / peekNext
 * / advance never need to read `_fireAt` to disambiguate (they stay pure-bitmap O(1)).
 *
 * DRAIN-BEFORE-ADVANCE (TimerWheel's contract, MINUS the cascade). At tick `now` the DUE set
 * is, FINEST-FIRST, each level n where `now % g_n === 0` at bucket `(now / g_n) % 64`.
 *   - `drainDue(fn)` fires + removes EXACTLY the timers in those due buckets at ENTRY,
 *     O(due + levels), with SNAPSHOT semantics (each due bucket is moved into the reserved
 *     DRAINING identity + relabeled, so the REAL bucket goes empty and a (re)schedule during
 *     fn DEFERS to a later drain), head-drained (robust to a re-entrant cancel; the list only
 *     shrinks, so it terminates). fn is HOISTED user code -- the one documented alloc exception.
 *     A cross-level tie fires FINEST-FIRST (L0 before L1 ...); within a bucket, FIFO.
 *     A callback that THROWS aborts the drain: the error propagates unchanged, that timer
 *     counts as fired, and the un-fired remainder stays DUE (re-linked at the front of its
 *     own bucket, bit set again, so it fires first IN THAT BUCKET on the next drainDue; the
 *     re-drain stays finest-first, and coarser buckets the failed drain never reached stay
 *     due in place); advance() refuses until it is drained. A nested drainDue from inside a
 *     callback throws `[lite-o1]` only when it would re-use the DRAINING identity; harmless
 *     nested calls stay no-ops.
 *   - `advance(ticks)` is FAIL-CLOSED and WORST-CASE O(1) for ANY k: it validates via the
 *     BITMAP (peekNext = the next due tick across all 9 levels by find-first-set) that no due
 *     timer lies in [now, now + ticks) -- else it THROWS `[lite-o1]` as a byte-identical no-op
 *     (the check precedes the `now` mutation). There is NO per-tick loop and NO cascade, so
 *     there is NO O(levels + bucket) spike -- CoarseTimerWheel joins TimerWheel / SparseTable /
 *     BitSet in the worst-case cohort and prints NO max-single-op line. A re-entrant advance
 *     (nested, or from inside a drainDue callback via `_busy`) THROWS `[lite-o1]`.
 *
 * Layout (all PRIVATE, flat pointer-free SoA; mirrors TimerWheel's substrate):
 *   - IDS ride SparseSet's dense + sparse cross-check (`_dense[i]` = the id at dense index i,
 *     `_sparse[id]` maps back; the dense index i IS the node identity the intrusive lists use,
 *     so `clear()` is O(1)).
 *   - Per NODE (dense index i): `_bucketOf[i]` (which of the 576 buckets, or DRAINING, it sits
 *     in), `_next[i]` / `_prev[i]` (an intrusive doubly-linked FIFO of dense indices within a
 *     bucket; NIL = COARSEWHEEL_NIL), and `_fireAt[i]` (the rounded absolute fire tick, a
 *     Float64 integer-exact to 2^53 -- WRITTEN by schedule, READ only by `fireTimeOf`; drain /
 *     peekNext / advance never touch it).
 *   - Per BUCKET (`_head` / `_tail`, length HEADS + 1): index 576 is the DRAINING identity; a
 *     bucket b is non-empty iff its `_bits` bit is set (`_bits[b >>> 5] & (1 << (b & 31))`).
 *   - `_bits` (Uint32Array(18)): the per-bucket occupancy bitmap; level n occupies words
 *     [2n, 2n + 2). `clear()` is O(1): a fixed 18-word `_bits` fill, then reset `_size` / `_now` /
 *     `_torn`.
 *
 * ID / DELAY / TICKS model: ids are integers [0, universe); delay is an integer
 * [0, MAX_DELAY); ticks is an integer [0, 2^32-1]. Every guard is typeof-first
 * (`typeof x !== 'number' || (x >>> 0) !== x || x >= bound`) so a Symbol / BigInt never
 * reaches the coercing `>>>`; the cold builders name the offender with `String(x)`. `null` is
 * not zero. Fail closed on the MUTATORS (schedule / advance throw a BYTE-IDENTICAL no-op --
 * every guard precedes the first write); ABSENT / never-throw on the QUERIES (has / cancel /
 * peekNext / fireTimeOf). NO payload storage (schedule ids; keep payloads in a parallel column).
 */
export class CoarseTimerWheel {
    /**
     * @param {number} universe            exclusive id ceiling; integer in [1, 2^32]. Ids are [0, universe).
     * @param {number} [capacity=universe] max simultaneously-live timers; integer in [1, universe].
     */
    constructor(universe, capacity = universe) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on a
        // Symbol / BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof universe !== 'number' || !Number.isInteger(universe) ||
            universe < 1 || universe > MAX_UNIVERSE) {
            throw new RangeError(
                '[lite-o1] universe must be an integer in [1, 2^32], got ' + String(universe));
        }
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > universe) {
            throw new RangeError(
                '[lite-o1] capacity must be an integer in [1, ' + universe + '], got ' + String(capacity));
        }
        this._universe = universe;
        this._cap = capacity;
        // ---- id substrate (dense + sparse cross-check; dense index = node id) ----
        this._dense = new Uint32Array(capacity);    // dense[i] = the i-th live timer id
        this._sparse = new Uint32Array(universe);   // sparse[id] = dense index (valid iff cross-check)
        this._bucketOf = new Uint32Array(capacity); // bucketOf[i] = flat bucket [0..575] or DRAINING
        this._next = new Uint32Array(capacity);     // next[i]/prev[i] = next/prev dense index in the
        this._prev = new Uint32Array(capacity);     //   bucket's FIFO order (NIL = COARSEWHEEL_NIL)
        this._fireAt = new Float64Array(capacity);  // fireAt[i] = rounded absolute fire tick (<= 2^53)
        this._size = 0;                             // live timer count
        // ---- static buckets (0..575 = the 9 levels; index 576 = DRAINING) ----
        this._head = new Uint32Array(COARSEWHEEL_HEADS + 1).fill(COARSEWHEEL_NIL); // FIFO oldest per bucket
        this._tail = new Uint32Array(COARSEWHEEL_HEADS + 1).fill(COARSEWHEEL_NIL); // FIFO newest per bucket
        this._bits = new Uint32Array(18);           // per-bucket occupancy bitmap (576 bits)
        this._now = 0;                              // monotone tick counter
        this._torn = false;
        this._busy = false;                         // guards the drain region (re-entrant advance)
    }

    /** Number of live timers. O(1). */
    get size() { return this._size; }

    /** Max simultaneously-live timers this wheel was sized for. O(1). */
    get capacity() { return this._cap; }

    /** Exclusive id ceiling; ids are [0, universe). O(1). */
    get universe() { return this._universe; }

    /** The monotone tick counter. O(1). */
    get now() { return this._now; }

    /** Largest schedulable delay (MAX_DELAY - 1 = 62 x 2^24 - 1); delay is [0, maxDelay]. O(1). */
    get maxDelay() { return COARSEWHEEL_MAX_DELAY - 1; }

    /**
     * True iff id is scheduled. O(1): the SparseSet cross-check. A bad id (negative,
     * fractional, NaN, null, Symbol, BigInt, >= universe) is ABSENT, never a throw. The
     * `typeof` short-circuits BEFORE `>>>` runs (which coerces + THROWS on a Symbol / BigInt);
     * `(id >>> 0) !== id` then rejects every non-uint32 number.
     */
    has(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return false;
        const i = this._sparse[id];
        return i < this._size && this._dense[i] === id;
    }

    /**
     * Schedule id to fire APPROXIMATELY `delay` ticks from now: place it at the finest level
     * whose rounded-up granule-delta lands in [0, 63], firing at F = ceil((now + delay) / g_n)
     * x g_n -- NEVER before now + delay, LATE by at most g_n - 1 (L0 exact). O(1) worst-case,
     * zero-alloc. Fails closed, ALL guards preceding every write (a byte-identical no-op on any
     * reject): a bad id throws via _oob; a bad delay (not a uint32 in [0, MAX_DELAY)) throws via
     * _badDelay; a NEW id when full throws via _full; a deadline / fire tick that would reach
     * 2^53 throws via _tickCeil. An already-present id is an IDEMPOTENT no-op (the delay arg is
     * still validated) -- reschedule = cancel then schedule. Guard typeof FIRST on BOTH args.
     * @param {number} id     a timer id integer in [0, universe)
     * @param {number} delay  ticks from now, an integer in [0, MAX_DELAY)
     * @returns {CoarseTimerWheel} this
     */
    schedule(id, delay) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return this._oob(id);
        if (typeof delay !== 'number' || (delay >>> 0) !== delay || delay >= COARSEWHEEL_MAX_DELAY) return this._badDelay(delay);
        const si = this._sparse[id];
        if (si < this._size && this._dense[si] === id) return this; // present -> idempotent no-op
        if (this._size === this._cap) return this._full();
        const now = this._now;
        if (now + delay >= COARSEWHEEL_MAX_TICK) return this._tickCeil();
        const deadline = now + delay;
        // Round-up-then-verify select: the finest level whose granule-delta is <= 63. Division
        // by g_n = 2^(3n) never rounds below 2^53, so floor/ceil are integer-exact. Escalation
        // (delta > 63 -> coarser) always finds a level by n = 8 (the horizon guarantees it).
        let n = 0;
        let g = 1;
        let clockF = deadline;
        for (; n < COARSEWHEEL_LEVELS; n++) {
            g = 1 << (3 * n);
            const cf = Math.ceil(deadline / g);
            if (cf - Math.floor(now / g) <= 63) { clockF = cf; break; }
        }
        const fireAt = clockF * g;
        if (fireAt >= COARSEWHEEL_MAX_TICK) return this._tickCeil();
        const flat = n * COARSEWHEEL_BUCKETS + (clockF % 64);
        const j = this._size;
        this._dense[j] = id;
        this._sparse[id] = j;
        this._fireAt[j] = fireAt;
        this._linkTail(j, flat);
        this._size = j + 1;
        return this;
    }

    /**
     * Cancel id. O(1) worst-case, zero-alloc. Unlink it from its bucket FIFO (fixing the
     * bucket head/tail + its occupancy bit) then swap the last dense node into its hole. Returns
     * true iff id was scheduled; a bad / absent id returns false and NEVER throws (mirrors the
     * query contract). Guard typeof FIRST.
     * @param {number} id
     * @returns {boolean} true iff id was scheduled and removed.
     */
    cancel(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return false;
        const i = this._sparse[id];
        if (i >= this._size || this._dense[i] !== id) return false;
        this._removeNode(i);
        return true;
    }

    /**
     * The next tick at which any scheduled timer is due, or -1 when empty. O(1) via the bitmap:
     * a find-first-set across the 9 levels (each a fixed two-word ctz scan). Useful for a
     * NOHZ-style caller that sleeps to the next deadline. Never throws. On a wheel stopped by a
     * stack overflow the bitmap may be incomplete, so peekNext() returns the current tick while
     * timers remain (the caller wakes up and drainDue() refuses), and -1 when none remain.
     * @returns {number} the next due (rounded fire) tick, or -1
     */
    peekNext() {
        if (this._torn) return this._peekTorn();
        return this._peekNextTick();
    }

    /**
     * The applied (rounded) absolute fire tick for a scheduled id, or -1 for an absent / bad id.
     * O(1), never throws. Lets a caller SEE the coarse rounding (fireTimeOf(id) - (now at
     * schedule + delay) is the one-sided lateness, in [0, gran(level) - 1]).
     * @param {number} id
     * @returns {number} the rounded fire tick, or -1
     */
    fireTimeOf(id) {
        if (typeof id !== 'number' || (id >>> 0) !== id || id >= this._universe) return -1;
        const i = this._sparse[id];
        if (i >= this._size || this._dense[i] !== id) return -1;
        return this._fireAt[i];
    }

    /**
     * Fire + remove EXACTLY the timers due at the current tick, FINEST-FIRST across levels
     * (each level n with `now % g_n === 0`, bucket `(now / g_n) % 64`), calling fn(id, wheel)
     * per timer in FIFO order. O(due + levels), zero-alloc. SNAPSHOT semantics identical to
     * TimerWheel: each due bucket is MOVED into the reserved DRAINING identity and its nodes
     * relabeled, so the REAL bucket goes empty (a re-entrant (re)schedule during fn lands there
     * and DEFERS to a later drain), then head-drained (re-reading the head each step is robust
     * to a re-entrant cancel; the list only shrinks so it terminates). `_busy` is set across the
     * drain so a re-entrant advance() throws; a re-entrant clear() self-terminates via the
     * `i >= _size || _bucketOf[i] !== DRAINING` guard. A timer scheduled after that clear()
     * waits for its own tick. fn is user code -- the one documented alloc exception.
     *   - A callback that THROWS: the error propagates out of drainDue UNCHANGED (same value,
     *     same identity). The throwing timer was removed before fn ran, so it counts as FIRED.
     *     The un-fired remainder of the bucket being drained stays DUE: it is re-linked at the
     *     FRONT of that same bucket (ahead of any delay-0 schedule made during the failed drain
     *     that landed there) and its occupancy bit is set again, so it fires first IN ITS OWN
     *     BUCKET on the next drainDue, and advance() REFUSES `[lite-o1]` (drain-before-advance)
     *     until it is drained. "First" is first in its own due list: the re-drain stays
     *     FINEST-FIRST, so finer levels due at that tick fire before a restored coarser-level
     *     remainder -- including a level-0 delay-0 reschedule made during the failed drain --
     *     and coarser buckets the failed drain never reached stay due in place with their bits
     *     set. cancel / has / size / clear see the remainder as ordinary scheduled timers.
     *   - A drainDue from INSIDE a callback THROWS `[lite-o1]` only when it would re-use the
     *     DRAINING identity (a due bucket holds a new delay-0 timer while the outer drain still
     *     has un-fired ones); that error reaches the outer drain, which restores its own
     *     remainder as above. A harmless nested call stays as it was: empty due buckets are a
     *     no-op, and a nested call from the LAST pending timer's callback (nothing left to
     *     clobber) drains normally.
     *   - STACK OVERFLOW: a drain that runs out of stack while it moves timers between its lists
     *     stops the wheel. From then on drainDue() and advance() THROW `[lite-o1]` until clear();
     *     schedule / cancel / has / forEach still work. A timer whose callback could not be
     *     entered counts as FIRED. See TimerWheel._tornState.
     * @param {(id:number, wheel:CoarseTimerWheel)=>void} fn
     */
    drainDue(fn) {
        const now = this._now;
        const wasBusy = this._busy;
        this._busy = true; // block a re-entrant advance() across the fired callbacks
        try {
            // Finest-first: once `now` is not a multiple of g_n, no coarser level is due either
            // (g_{n+1} is a multiple of g_n), so break.
            for (let n = 0; n < COARSEWHEEL_LEVELS; n++) {
                const g = 1 << (3 * n);
                if (now % g !== 0) break;
                const bucket = Math.floor(now / g) % 64;
                this._drainBucket(n * COARSEWHEEL_BUCKETS + bucket, fn);
                // fn called clear(): the clock restarted, the old tick's coarser buckets are not due.
                if (this._now !== now) break;
            }
        } finally {
            this._busy = wasBusy;
        }
    }

    /**
     * Advance the tick clock by `ticks` (default 1). WORST-CASE O(1) for ANY k (no per-tick
     * loop, no cascade): it validates via the bitmap that no due timer lies in [now, now + ticks)
     * -- i.e. peekNext() is empty or >= now + ticks -- else it THROWS `[lite-o1]` as a
     * BYTE-IDENTICAL no-op (the check precedes the `now` mutation; drain-before-advance). Fails
     * closed: a non-uint32 `ticks` throws via _badTicks; `now + ticks` reaching 2^53 throws via
     * _tickCeil; a re-entrant advance (nested, or from inside a drainDue callback, seen via
     * `_busy`) throws via _advancing. A wheel stopped by a stack overflow also refuses, until
     * clear() (see TimerWheel._tornState).
     * @param {number} [ticks=1]
     * @returns {CoarseTimerWheel} this
     */
    advance(ticks = 1) {
        if (typeof ticks !== 'number' || (ticks >>> 0) !== ticks) return this._badTicks(ticks);
        if (this._torn) return this._tornState();
        if (this._busy) return this._advancing(); // nested / in-flight-drain advance is fail-closed
        const now = this._now;
        if (now + ticks >= COARSEWHEEL_MAX_TICK) return this._tickCeil();
        const nx = this._peekNextTick();
        if (nx !== -1 && nx < now + ticks) return this._undrained();
        this._now = now + ticks;
        return this;
    }

    /**
     * Empty the wheel in O(1): clear the 18-word occupancy bitmap (a FIXED fill, NOT an
     * O(horizon) sweep), then reset the live count, the tick clock and `_torn` (three scalars).
     * The fill is the only call here, so it goes first: if the stack ends there, nothing has
     * changed. Stale dense/sparse entries fail the has() cross-check and the zeroed bitmap voids
     * every stale bucket head, so no per-bucket store is zeroed. After clear() the tick clock
     * restarts at 0, and a wheel stopped by a stack overflow works again. Legal from inside a
     * drainDue callback.
     */
    clear() {
        this._bits.fill(0);
        this._size = 0;
        this._now = 0;
        this._torn = false;
    }

    /**
     * Iterate live timers in DENSE STORAGE order (insertion order, permuted by a cancel / drain
     * swap-remove) -- NOT time order. O(size). Re-reads `_size` each step, so a re-entrant cancel
     * from inside fn self-terminates. A HOISTED callback keeps it allocation-free (the documented
     * O(k) exception). fn is (id, fireAt, wheel).
     * @param {(id:number, fireAt:number, wheel:CoarseTimerWheel)=>void} fn
     */
    forEach(fn) {
        const d = this._dense;
        const f = this._fireAt;
        for (let i = 0; i < this._size; i++) fn(d[i], f[i], this);
    }

    /**
     * Iterate live timer ids in dense storage order (same order as forEach). O(size). The ONE
     * per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the zero-alloc claims;
     * use forEach for the alloc-free scan.
     */
    *[Symbol.iterator]() {
        const d = this._dense;
        for (let i = 0; i < this._size; i++) yield d[i];
    }

    // ---- private helpers (hot: bucket surgery + bitmap; cold: throw builders) -------------

    /**
     * The next due (rounded fire) tick across all 9 levels, or -1 when no timer is in a REAL
     * bucket. For each non-empty level the soonest occupied bucket at or after the level's
     * current clock position is found by find-first-set (cyclic over the level's 64 bits); its
     * fire tick is (clockNow + offset) x g_n. WORST-CASE O(1) (a fixed <= 9-level scan). Because
     * every timer's granule-delta is <= 63, a bucket's first visit IS its fire tick, so the
     * bitmap alone is exact -- no `_fireAt` read.
     * @private
     */
    _peekNextTick() {
        if (this._size === 0) return -1;
        const now = this._now;
        const bits = this._bits;
        let best = -1;
        for (let n = 0; n < COARSEWHEEL_LEVELS; n++) {
            const wi = n << 1;                 // two words per level
            const lo = bits[wi] | 0;           // int32: both words cross a call
            const hi = bits[wi + 1] | 0;
            if (lo === 0 && hi === 0) continue;
            const g = 1 << (3 * n);
            const clockNow = Math.floor(now / g);
            const curPos = clockNow % 64;
            let p = _cwFirstSetGE(lo, hi, curPos);
            let offset;
            if (p !== -1) {
                offset = p - curPos;
            } else {
                p = _cwFirstSetGE(lo, hi, 0);  // wrap: level non-empty, so p >= 0
                offset = p - curPos + 64;
            }
            const fire = (clockNow + offset) * g;
            if (best === -1 || fire < best) best = fire;
        }
        return best;
    }

    /**
     * Append node j to the FIFO tail of REAL bucket `flat` (in [0, 575]), setting the occupancy
     * bit + creating the list if the bucket was empty (decided by the bit, so a stale post-clear
     * head is naturally voided). O(1).
     * @private
     */
    _linkTail(j, flat) {
        this._bucketOf[j] = flat;
        const wi = flat >>> 5;
        const mask = 1 << (flat & 31);
        if ((this._bits[wi] & mask) === 0) {
            // empty bucket: j is the sole node.
            this._bits[wi] |= mask;
            this._head[flat] = j;
            this._tail[flat] = j;
            this._prev[j] = COARSEWHEEL_NIL;
            this._next[j] = COARSEWHEEL_NIL;
        } else {
            // non-empty: append j at the tail (FIFO newest in this bucket).
            const t = this._tail[flat];
            this._prev[j] = t;
            this._next[j] = COARSEWHEEL_NIL;
            this._next[t] = j;
            this._tail[flat] = j;
        }
    }

    /**
     * Drain REAL bucket `flat` (in [0, 575]): move its whole FIFO into the DRAINING identity +
     * relabel each node, clear the real bucket's occupancy bit, then HEAD-DRAIN firing fn(id,
     * this) per timer (fired AFTER removal so a re-entrant cancel(id) is inert; a (re)schedule
     * during fn lands in the now-empty real bucket and DEFERS). Empty buckets (bit clear) are a
     * no-op. A live DRAINING list at entry (a nested drainDue from inside a callback while the
     * outer drain still has un-fired timers) throws `[lite-o1]` via the cold _drainBusy. A throw
     * from fn is caught only to run the cold _restoreDrain (re-link the DRAINING remainder at the
     * front of `flat`, relabel it, set the bucket's bit again, reset DRAINING to NIL) and is then
     * rethrown as-is. A stopped wheel refuses here, before the bit test: a stack overflow can
     * leave timers in a bucket whose bit is clear (see TimerWheel._tornState). The refusal is
     * not in drainDue because an outer drain goes on to coarser buckets when a callback catches
     * the error of a nested one. O(due). @private
     */
    _drainBucket(flat, fn) {
        if (this._torn) return this._tornState();
        const wi = flat >>> 5;
        const mask = 1 << (flat & 31);
        if ((this._bits[wi] & mask) === 0) return; // empty -> no-op
        // Fields in locals: smaller bytecode, for V8 inlining (see TimerWheel.drainDue).
        const bucketOf = this._bucketOf;
        const head = this._head;
        const tail = this._tail;
        const draining = COARSEWHEEL_DRAINING;
        // False in a normal drain; the full test is in _drainLive (see TimerWheel.drainDue).
        if (head[draining] < this._size && this._drainLive()) return this._drainBusy();
        const h = head[flat];
        // The walk ends at the stored tail, not at NIL: a cursor that ends at 0xFFFFFFFF is a
        // heap number in Maglev code. The bucket's bit is set here, so its head and tail are the
        // two ends of one chain; a wrong tail would make this loop endless.
        const z = tail[flat];
        this._torn = true;
        for (let n = h; ; n = this._next[n]) { bucketOf[n] = draining; if (n === z) break; }
        head[draining] = h;
        tail[draining] = z;
        this._bits[wi] &= ~mask;               // real bucket goes empty
        head[flat] = COARSEWHEEL_NIL;
        tail[flat] = COARSEWHEEL_NIL;
        this._torn = false;
        try {
            for (;;) {
                const i = head[draining]; // NIL is never below _size: an empty list ends here
                if (i >= this._size || bucketOf[i] !== draining) break;
                const id = this._dense[i];
                this._removeNode(i);   // unlink from the DRAINING list + swap-remove dense
                fn(id, this);          // fired AFTER removal -> a re-entrant cancel(id) is inert
            }
        } catch (e) {
            if (!this._torn) { this._torn = true; this._restoreDrain(flat); }
            throw e;
        }
    }

    /**
     * True iff the DRAINING head is live and still labeled DRAINING (see TimerWheel._drainLive).
     * Read the list, never `_busy`: `_busy` is also true in a harmless nested drain.
     * @private
     */
    _drainLive() {
        const h = this._head[COARSEWHEEL_DRAINING];
        return h < this._size && this._bucketOf[h] === COARSEWHEEL_DRAINING;
    }

    /**
     * Remove the node at dense index i: unlink it from its bucket (`_bucketOf[i]`, a real bucket
     * OR the DRAINING identity), fixing that bucket's head/tail (and clearing its occupancy bit
     * if it went empty AND it is a real bucket), then swap the last live node into index i
     * (fixing the moved node's intrusive pointers + head/tail + fireAt). O(1). Because the moved
     * node's bucket is read from `_bucketOf[last]`, it repairs the DRAINING list too, so a swap
     * during a head-drain leaves the DRAINING head/tail correct (mirrors TimerWheel._removeNode).
     * @private
     */
    _removeNode(i) {
        // Fields in locals: smaller bytecode, for V8 inlining (see TimerWheel.drainDue).
        const dense = this._dense;
        const bucketOf = this._bucketOf;
        const next = this._next;
        const prev = this._prev;
        const fireAt = this._fireAt;
        const head = this._head;
        const tail = this._tail;
        const flat = bucketOf[i];
        const p = prev[i];
        const nx = next[i];
        if (p === COARSEWHEEL_NIL) head[flat] = nx; else next[p] = nx;
        if (nx === COARSEWHEEL_NIL) tail[flat] = p; else prev[nx] = p;
        // A real bucket that just lost its only node clears its occupancy bit (DRAINING has none).
        if (p === COARSEWHEEL_NIL && nx === COARSEWHEEL_NIL && flat < COARSEWHEEL_HEADS) {
            this._bits[flat >>> 5] &= ~(1 << (flat & 31));
        }
        const last = --this._size;
        if (i === last) return;
        const mk = dense[last];
        const mb = bucketOf[last];
        dense[i] = mk;
        this._sparse[mk] = i;
        bucketOf[i] = mb;
        fireAt[i] = fireAt[last];
        const mp = prev[last];
        const mn = next[last];
        prev[i] = mp;
        next[i] = mn;
        if (mp === COARSEWHEEL_NIL) head[mb] = i; else next[mp] = i;
        if (mn === COARSEWHEEL_NIL) tail[mb] = i; else prev[mn] = i;
    }

    /** @private */
    _oob(id) {
        // String(id) -- NOT '+ id' / a template literal: those THROW on a Symbol.
        throw new RangeError('[lite-o1] id out of universe [0, ' + this._universe + '): ' + String(id));
    }

    /** @private */
    _badDelay(delay) {
        throw new RangeError('[lite-o1] delay out of range [0, ' + (COARSEWHEEL_MAX_DELAY - 1) + ']: ' + String(delay));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] CoarseTimerWheel full (capacity ' + this._cap + ')');
    }

    /** @private */
    _badTicks(ticks) {
        throw new RangeError('[lite-o1] ticks must be an integer in [0, 2^32-1], got ' + String(ticks));
    }

    /** @private */
    _tickCeil() {
        throw new RangeError('[lite-o1] CoarseTimerWheel tick ceiling 2^53 reached; call clear() to reuse');
    }

    /** @private */
    _undrained() {
        throw new RangeError('[lite-o1] CoarseTimerWheel advance would skip an undrained due bucket; ' +
            'drainDue() before advance() (drain-before-advance)');
    }

    /** @private */
    _drainBusy() {
        throw new RangeError('[lite-o1] CoarseTimerWheel drainDue() while an earlier drain is unfinished; ' +
            'a drainDue from inside a callback must wait for the outer drain to return');
    }

    /** @private */
    _restoreDrain(flat) {
        const draining = COARSEWHEEL_DRAINING;
        const size = this._size;
        const h = this._head[draining];
        if (h === COARSEWHEEL_NIL || h >= size || this._bucketOf[h] !== draining) { this._torn = false; return; }
        const t = this._tail[draining];
        const wi = flat >>> 5;
        const m = 1 << (flat & 31);
        const rh = this._head[flat];
        const live = (this._bits[wi] & m) !== 0;
        // Ends at the DRAINING tail, not at NIL (see the relabel walk of the drain).
        for (let n = h; ; n = this._next[n]) { this._bucketOf[n] = flat; if (n === t) break; }
        if (live) { this._next[t] = rh; this._prev[rh] = t; } else this._tail[flat] = t;
        this._head[flat] = h;
        this._bits[wi] |= m;
        this._head[draining] = COARSEWHEEL_NIL;
        this._tail[draining] = COARSEWHEEL_NIL;
        this._torn = false;
    }

    /** Cold: the refusal of a stopped wheel (see TimerWheel._tornState). @private */
    _tornState() {
        throw new RangeError('[lite-o1] CoarseTimerWheel is stopped: an earlier drainDue() ran out of stack and its ' +
            'timer lists may be incomplete; read the timers with forEach() if needed, then call clear()');
    }

    /** Cold: the peekNext() answer of a stopped wheel. @private */
    _peekTorn() {
        return this._size === 0 ? -1 : this._now;
    }

    /** @private */
    _advancing() {
        throw new RangeError('[lite-o1] CoarseTimerWheel advance() during an in-flight drain/advance; ' +
            'advance only between drains (would strand the un-fired due timers)');
    }
}

/**
 * WindowFold's FROZEN operator enum (names -> ints). EXACTLY four associative operators, each a
 * monoid with a compile-time identity: SUM -> 0, MIN -> +Infinity, MAX -> -Infinity,
 * PRODUCT -> 1. The ctor maps a name to its int, cached as `_op` to drive a switch-free combine
 * (no per-op operator-string test, no lambda -- the MonoDeque frozen-`kind` pattern). The bitwise
 * trio (AND / OR / XOR) now SHIPS in the uint32-lane sibling `WindowFoldUint32` (a Float64
 * aggregate lane cannot honestly carry 32-bit bitwise semantics); MINMAX / SUMSQ (extra lanes) /
 * COUNT (a `size` read) / GCD (a per-combine loop, not O(1)) are DROPPED (see decisions/0023).
 * A plain object is fine: the ctor validates via `typeof WINDOWFOLD_OPS[op] === 'number'`, so an
 * inherited key ('constructor' etc.) reads as a function and is rejected fail-closed.
 */
const WINDOWFOLD_OPS = { SUM: 0, MIN: 1, MAX: 2, PRODUCT: 3 };

/** Per-op identity, indexed by the frozen `_op` int. Returned verbatim by query() on an empty window. */
const WINDOWFOLD_IDENT = [0, Infinity, -Infinity, 1];

/** Largest element count a WindowFold ring can honor (2^31 slots per column; identical to MAX_CAPACITY). */
const WINDOWFOLD_MAX_CAPACITY = 0x80000000; // 2^31

/**
 * WindowFold -- a zero-GC, WORST-CASE O(1) GENERAL FIFO sliding-window aggregator (DABA-Lite --
 * the De-Amortized Banker's Aggregator, Tangwongsan/Hirzel/Schneider, IBM Research,
 * arXiv:2009.13768) over TWO parallel `Float64Array` columns (raw value + partial aggregate) in
 * one power-of-two ring. The seventeenth member.
 *
 * Where MonoDeque does sliding min/max in AMORTIZED O(1) via a monotonic deque, WindowFold folds
 * ANY of FOUR frozen associative operators -- SUM, MIN, MAX, PRODUCT -- over the live window in
 * TRUE WORST-CASE O(1): each push / evict / query does at most TWO `combine` calls, with NO branch
 * on the window size, NO closure, and 0 B/op. SWAG (sliding-window aggregation) needs only a
 * MONOID (an associative operator + an identity); the monotonic-deque discard trick is specific to
 * order-dominating idempotent operators and does not generalize, so this is the GENERAL member
 * (it also does min/max worst-case; MonoDeque stays the lower-constant amortized min/max specialist).
 *
 * MODEL (DABA-Lite -- a de-amortized banker's two-stacks). The window is two logical stacks over
 * the ring at monotone logical positions [F, E): a FRONT region [F, s) holding SUFFIX aggregates
 * (`_agg[i] = combine([i, s))`, so `_agg[F]` is the whole front aggregate) and a BACK region
 * [s, E) folded into a single running accumulator `_bsum`. `query()` is
 * `combine(_agg[F], _bsum)`. The classic two-stacks would FLIP (reverse the back into a fresh
 * front) when the front empties -- an O(window) evict spike. DABA-Lite DE-AMORTIZES that flip into
 * two phases spread ONE step per operation:
 *   - REVERSE: rebuild the frozen back segment [s, e0) right-to-left into suffix aggregates
 *     (one combine per push/evict), while new pushes accumulate into a fresh `_bsum`.
 *   - MERGE: fold the old front's suffix aggregates into the new right boundary (one combine per
 *     push/evict), so the two stacks become one.
 * A flip is triggered as soon as `|back| >= |front|`, which bounds the frozen segment to the
 * front's size so the reversal ALWAYS completes before the front drains (evict-only is the tightest
 * case: `|back| == |front|` at trigger, one reverse step per evict, done exactly as the front
 * empties). During a phase `query()` reads at most THREE stored aggregates (the old-front top, a
 * frozen middle aggregate, and `_bsum`) -- still <= 2 combines. Because the flip is de-amortized,
 * there is NO O(window) evict spike, so WindowFold prints NO max-single-op line (it joins MinStack /
 * TimerWheel / SparseTable / BitSet / CoarseTimerWheel in the worst-case cohort). See decisions/0023.
 *
 * OPERATOR (frozen at construction, the MonoDeque `kind` pattern). `op` is one of the four names
 * 'SUM' | 'MIN' | 'MAX' | 'PRODUCT', validated fail-closed and cached as the int `_op` (0..3) that
 * drives a SWITCH-FREE combine, written in place at each site as an int branch on `_op` (no
 * operator-string test, no lambda, no helper call), always as older OP newer. The
 * identity (0 / +Infinity / -Infinity / 1) is cached as `_ident` and returned verbatim by query()
 * on an EMPTY window -- `null` is not zero: an empty SUM window IS 0, an empty MIN window IS
 * +Infinity, never undefined.
 *
 * CALLER-DRIVEN PRIMITIVE (the MonoDeque style, not a fixed-width policy): `push(v)` appends the
 * next value, `evict()` drops the oldest, `query()` reads the current window aggregate. The caller
 * owns which elements are in the window (count-based, time-based, event-based).
 *
 * Numeric-only value policy IDENTICAL to RingDeque / MonoDeque: a pushed value must be
 * `typeof 'number'` AND not NaN (`+/-Infinity` accepted); everything else is rejected fail-closed.
 * The typeof guard runs FIRST so a Symbol / BigInt never reaches the arithmetic (`+`/`*`/template
 * literals THROW on those); the cold `_bad` builder names the value via `String(v)`, Symbol-safe.
 *
 * Fail closed, mirroring the suite: `push` on a FULL ring throws `[lite-o1]` as a BYTE-IDENTICAL
 * no-op (every guard precedes the first store); a non-clean value throws `[lite-o1]`; the monotone
 * position counter is capped at 2^53 (the MonoDeque MAX_SEQ precedent) -- once `_E` would reach it
 * push THROWS rather than lose integer precision (call clear() to reuse). `evict()` on an EMPTY
 * window is a no-op (never throws). `query()` NEVER throws.
 *
 * `forEach(fn)` (front -> back, alloc-free, fn is (value, index, fold)) and `[Symbol.iterator]()`
 * (front -> back, the ONE documented per-protocol allocator -- yields a `{value, done}` per step)
 * are the O(k) scan exceptions, EXCLUDED from the zero-alloc-per-op claims, the witness, and the
 * perf gate. Capacity ROUNDS UP to the next power of two (the RingDeque / MonoDeque ring precedent).
 */
export class WindowFold {
    /**
     * @param {number} capacity  max simultaneously-live elements; an integer in [1, 2^31],
     *                           rounded UP to the next power of two.
     * @param {'SUM'|'MIN'|'MAX'|'PRODUCT'} op  the frozen associative operator.
     */
    constructor(capacity, op) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on a Symbol /
        // BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > WINDOWFOLD_MAX_CAPACITY) {
            throw new RangeError(
                '[lite-o1] WindowFold capacity must be an integer in [1, 2^31], got ' + String(capacity));
        }
        // op must be one of the four frozen names. `typeof WINDOWFOLD_OPS[op] === 'number'` rejects a
        // non-string (undefined lookup) AND an inherited key ('constructor' -> a function), fail-closed.
        const opId = typeof op === 'string' ? WINDOWFOLD_OPS[op] : undefined;
        if (typeof opId !== 'number') {
            throw new RangeError(
                '[lite-o1] WindowFold op must be one of "SUM" | "MIN" | "MAX" | "PRODUCT", got ' + String(op));
        }
        const cap = _roundPow2(capacity);
        this._val = new Float64Array(cap);   // raw pushed values (read by the reverse pass + scans)
        this._agg = new Float64Array(cap);   // partial aggregates (suffix aggs in the front region)
        this._cap = cap;                     // power-of-two capacity (rounded)
        this._mask = cap - 1;                // wrap mask: (pos & MASK) is the physical slot
        this._op = opId;                     // frozen operator int (0 SUM / 1 MIN / 2 MAX / 3 PRODUCT)
        this._opName = op;                   // frozen operator name (for the `op` getter)
        this._ident = WINDOWFOLD_IDENT[opId];// operator identity (empty-window query result)
        // ---- DABA-Lite state (monotone logical positions; ring-indexed by & MASK) ----
        this._F = 0;                         // front position (next to evict)
        this._E = 0;                         // end position (next push slot); size = _E - _F
        this._s = 0;                         // front/back split: front [F, s), back [s, E)
        this._bsum = this._ident;            // running aggregate of the back region [s, E)
        this._job = 0;                       // 0 idle, 1 reverse phase, 2 merge phase
        // reverse-phase cursors
        this._e0 = 0;                        // frozen back end at flip start
        this._aggMid = this._ident;          // frozen aggregate of [s, e0) during reverse
        this._c = 0;                         // reverse cursor (walks e0-1 down to s)
        this._revAcc = this._ident;          // running suffix accumulator during reverse
        // merge-phase cursors
        this._m = 0;                         // old-front / new-front boundary
        this._p = 0;                         // merge frontier (walks F up to m)
        this._aggS2 = this._ident;           // frozen aggregate of [m, s) during merge
    }

    /** The frozen operator name, 'SUM' | 'MIN' | 'MAX' | 'PRODUCT'. O(1). */
    get op() { return this._opName; }

    /** Number of live elements in the window. O(1). */
    get size() { return this._E - this._F; }

    /** Max simultaneously-live elements (power-of-two, rounded up). O(1). */
    get capacity() { return this._cap; }

    /**
     * The current window aggregate. O(1) WORST-CASE (<= 2 combines), zero-alloc. Returns the
     * operator IDENTITY on an EMPTY window -- NEVER undefined, NEVER throws. During a de-amortized
     * flip the window reads at most three stored aggregates (old-front top + a frozen middle + the
     * back sum); idle / merge read `_agg[F]` (the whole front) + the back sum.
     * Why the combine is in place, not a helper: a helper called from the rare reverse / merge branch falls
     * below V8's min_inlining_frequency, stays a real call, and its boxed double return merges into the
     * idle return.
     * Residual: a non-Smi result still boxes once per call when query() itself is not inlined.
     * @returns {number}
     */
    query() {
        if (this._F === this._E) return this._ident;
        const F = this._F;
        const op = this._op;
        const job = this._job;
        let x;
        if (job === 1 || (job === 2 && F === this._p)) {
            // reverse: front [F, s) + frozen mid; merge not yet past F: agg[F] rel m + frozen S2.
            const one = job === 1;
            x = F < (one ? this._s : this._m) ? this._agg[F & this._mask] : this._ident;
            const y = one ? this._aggMid : this._aggS2;
            x = op === 0 ? x + y : op === 1 ? (x < y ? x : y) : op === 2 ? (x > y ? x : y) : x * y; // SUM, MIN, MAX, PRODUCT
        } else {
            // idle, or merge past F: agg[F] is rel s = the whole front aggregate.
            x = F < this._s ? this._agg[F & this._mask] : this._ident;
        }
        const y = this._bsum;
        return op === 0 ? x + y : op === 1 ? (x < y ? x : y) : op === 2 ? (x > y ? x : y) : x * y; // SUM, MIN, MAX, PRODUCT
    }

    /**
     * Append v as the newest window element (folded into the running back sum), then advance the
     * de-amortized flip by one step. O(1) WORST-CASE (<= 2 combines), zero-alloc. Guard typeof FIRST
     * so a Symbol / BigInt never reaches the arithmetic. Fails closed, ALL guards preceding every
     * store (a byte-identical no-op on any reject): a non-clean value throws via _bad; a position
     * counter that would reach 2^53 throws via _seqOverflow; a FULL ring throws via _full.
     * The combine reads v back from the Float64Array slot: the typed load keeps its result Float64 (the tagged
     * parameter made the phi tagged: a HeapNumber per push when MIN / MAX kept the accumulator, and per
     * non-Smi SUM / PRODUCT result when push's code was shared across ops). A non-Smi v the caller computes fresh still
     * boxes at the call site when push is not inlined into its caller (the caller's choice).
     * @param {number} v  a clean number (not NaN; +/-Infinity accepted)
     * @returns {WindowFold} this
     */
    push(v) {
        if (typeof v !== 'number' || v !== v) return this._bad(v); // v !== v -> NaN
        const E = this._E;
        if (E >= MAX_SEQ) return this._seqOverflow();
        if (E - this._F === this._cap) return this._full();
        const i = E & this._mask;
        this._val[i] = v;
        const op = this._op, x = this._bsum, y = this._val[i];
        this._bsum = op === 0 ? x + y : op === 1 ? (x < y ? x : y) : op === 2 ? (x > y ? x : y) : x * y; // SUM, MIN, MAX, PRODUCT
        this._E = E + 1;
        this._advance();
        return this;
    }

    /**
     * Drop the OLDEST window element (slide the front forward), then advance the de-amortized flip
     * by one step. O(1) WORST-CASE, zero-alloc. An EMPTY window is a no-op (never throws).
     * @returns {WindowFold} this
     */
    evict() {
        if (this._F === this._E) return this;
        this._F++;
        this._advance();
        return this;
    }

    /**
     * Empty the window in O(1): resets the positions + running sum + flip state, touches NO store.
     * The stale numbers are unreachable (reads are bounded by [F, E)) and retain no references, so
     * there is nothing to zero (mirrors RingDeque / MonoDeque). After clear() the position counter
     * restarts at 0.
     */
    clear() {
        this._F = 0; this._E = 0; this._s = 0;
        this._bsum = this._ident;
        this._job = 0;
        this._e0 = 0; this._aggMid = this._ident; this._c = 0; this._revAcc = this._ident;
        this._m = 0; this._p = 0; this._aggS2 = this._ident;
    }

    /**
     * One step of the de-amortized flip (called once per push / evict). Triggers a new flip when the
     * back has caught the front, then does one REVERSE or MERGE combine. WORST-CASE O(1). @private
     */
    _advance() {
        const mask = this._mask;
        if (this._job === 0) {
            // trigger a flip as soon as |back| >= |front| (bounds the reversal to the front's size).
            const front = this._s - this._F;
            const back = this._E - this._s;
            if (back > 0 && back >= front) {
                this._e0 = this._E;
                this._aggMid = this._bsum;
                this._bsum = this._ident;
                this._c = this._e0 - 1;
                this._revAcc = this._ident;
                this._job = 1;
            }
        }
        // One step of either phase, one element per step, through ONE shared combine x OP y:
        // REVERSE rebuilds [s, e0) right-to-left into suffix aggregates: x = the element, y = _revAcc.
        // MERGE folds the old front's aggregates into the new right boundary: x = _agg[p], y = _aggS2.
        // Why one copy, in place: two copies are over V8's 460-byte limit for inlining one function
        // (ADR 0023), and a helper that stays a real call returns its double as a heap number in Maglev code.
        const job = this._job;               // read once: _finishReverse changes it
        if (job !== 0) {
            const rev = job === 1;
            const k = rev ? this._c : this._p;
            const i = k & mask;
            const x = (rev ? this._val[i] : this._agg[i]), y = rev ? this._revAcc : this._aggS2;
            const op = this._op;
            const a = op === 0 ? x + y : op === 1 ? (x < y ? x : y) : op === 2 ? (x > y ? x : y) : x * y; // SUM, MIN, MAX, PRODUCT
            this._agg[i] = a;
            if (rev) {
                this._revAcc = a;
                this._c = k - 1;
                if (k - 1 < this._s) this._finishReverse();
            } else {
                this._p = k + 1;
                if (k + 1 >= this._m) this._job = 0;
            }
        }
        // an evict may have drained the old front while merging -> promote to a single stack.
        if (this._job === 2 && this._F >= this._m) this._job = 0;
    }

    /**
     * Reverse complete: the frozen [s, e0) segment is now a suffix stack rel e0. Promote the split
     * (the old back becomes the new front's newer half), then start the MERGE phase unless the old
     * front already drained (then it is already a single stack). @private
     */
    _finishReverse() {
        this._m = this._s;
        this._s = this._e0;
        this._aggS2 = this._aggMid;
        if (this._F < this._m) { this._job = 2; this._p = this._F; }
        else this._job = 0;
    }

    /**
     * Iterate live elements FRONT -> BACK (oldest -> newest), alloc-free. O(k) -- the documented
     * exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback keeps it
     * allocation-free. `index` is the position from the front (0 == oldest).
     * @param {(value:number, index:number, fold:WindowFold)=>void} fn
     */
    forEach(fn) {
        const val = this._val;
        const mask = this._mask;
        const F = this._F;
        const count = this._E - F;
        for (let i = 0; i < count; i++) fn(val[(F + i) & mask], i, this);
    }

    /**
     * Iterate live element values FRONT -> BACK (oldest -> newest). O(k). The ONE documented
     * per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the zero-alloc claims (use
     * forEach for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const val = this._val;
        const mask = this._mask;
        const F = this._F;
        const E = this._E;
        for (let i = F; i < E; i++) yield val[i & mask];
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _bad(v) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or BigInt, which
        // would turn a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] WindowFold value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] WindowFold full (capacity ' + this._cap + ')');
    }

    /** @private */
    _seqOverflow() {
        throw new RangeError('[lite-o1] WindowFold position ceiling 2^53 reached; call clear() to reuse');
    }
}

// ---- RankSelect internals (module-level, cold-shared, no mutable module state) ----

/**
 * Largest bit-capacity RankSelect admits. 2^25 = 33,554,432 bits (the BitSet BITSET_MAX_BITS
 * precedent). The ceiling keeps EVERY cs-poppy directory index inside the SMI / uint32 range
 * (so no boxing on the hot path): the data words W = 2^20, the basic-block index (512-bit
 * blocks) = 2^16, the lower-block index (2048-bit blocks) = 2^14, and the absolute rank
 * (<= 2^25) all stay below 2^31, so `i >>> 5`, `i >>> 9`, `i >>> 11`, and the packed 10-bit
 * L2 counts stay SMI-safe. A single 2^32-bit super-block covers the whole range, so L0 is a
 * single 0 (present for cs-poppy design parity + a future 64-bit RankSelect64). A TYPE bound
 * (a fail-closed guard), not a size any host is obliged to allocate.
 */
const RANKSELECT_MAX_BITS = 0x2000000; // 2^25

/**
 * select1 / select0 hybrid cut-over: when the sample bracket [lo, hi] spans <= this many lower
 * blocks, the L1 search is a forward linear scan from lo (sequential reads, no mispredicted
 * halving); wider brackets use the upper-mid binary search. Worst case per select:
 * max(RANKSELECT_LINEAR_T, ceil(log2 numLower)) L1 search reads (+ the l1 / l2 reads at the
 * landing block) + <= 3 L2 steps. The value 16 is NOMINAL: a PRELIMINARY interleaved A/B over T
 * in {0, 8, 16, 32} (2026-10-19, load ~3.8) was inconclusive within a ~7% noise floor; a
 * quiet-host re-run decides it.
 */
const RANKSELECT_LINEAR_T = 16;

/** Trailing-zero count of a NONZERO int32 (design-parity twin of BitSet's _bitsetCtz32). */
function _rsCtz32(x) {
    // x & -x isolates the lowest set bit (works for a negative int32 top-bit too); clz32 of
    // that lone bit gives 31 - its position, so 31 - clz32 is the trailing-zero count.
    return 31 - Math.clz32(x & -x);
}

/** Population count of an int32, treated as 32 unsigned bits (twin of BitSet's _bitsetPopcount32). */
function _rsPopcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return (Math.imul(x, 0x01010101) >>> 24);
}

/**
 * Position (0..31) of the r-th SET bit (0-indexed) in a NONZERO int32 word, given r <
 * popcount(word). Clears the r lowest set bits (`x & (x - 1)` drops the lowest, bounded <= 31
 * iterations -> worst-case O(1)) then ctz32 of the survivor. Pure, zero-alloc.
 */
function _rsSelectInWord(x, r) {
    for (let t = 0; t < r; t++) x &= x - 1; // drop the r lowest set bits
    return _rsCtz32(x);
}

/**
 * RankSelect -- a zero-GC, STATIC succinct rank/select bitvector index over a frozen bit pattern
 * (rank WORST-CASE O(1), select WORST-CASE O(log(nbits/2048)); cs-poppy: 512-bit basic blocks +
 * a select sampling layer), the suite's succinct primitive for wavelet trees, succinct tries,
 * monotone integer sets, compressed suffix arrays, and @zakkster/lite-loglogn's rank/select-backed
 * structures. The eighteenth member.
 *
 * `rank1(i)` counts the set bits in [0, i); `select1(k)` returns the position of the k-th set
 * bit (0-indexed). rank is TRUE WORST-CASE O(1): a fixed directory lookup (L0 + L1 + L2) plus a
 * bounded <= 16-word in-block popcount scan (the on-the-fly L3 per-word prefix). select is
 * WORST-CASE O(log(nbits/2048)): the select samples (one every 8192 set bits) bracket a search
 * over the L1 lower-block cumulative counts -- a forward linear scan when the bracket spans
 * <= RANKSELECT_LINEAR_T lower blocks (16, nominal), else a binary search (<= 14 iterations at
 * the 2^25 cap), so <= max(T, ceil(log2 numLower)) = 16 L1 search reads (+ the l1 / l2 reads at
 * the landing block) -- then <= 3 L2 steps pick the basic block, then a <= 16-word in-block scan
 * + a <= 32-step in-word select. (The former linear basic-block walk from the sample was
 * UNBOUNDED: 65,536 `_rankBB` calls (131,072 directory reads) for select1(1) on a 2^25-bit
 * vector holding only bits 0 and 2^25-1.)
 * rank0 / select0 come FREE from the same directory (clear count = 512*b - rank1), select0
 * with its own 8192-clear-bit sample layer. access(i) is one word load, WORST-CASE O(1).
 *
 * THE HONESTY CONTRACT (rides SparseTable ADR 0018 + AliasTable ADR 0020): rank1 / rank0 /
 * access are TRUE WORST-CASE O(1); select1 / select0 are WORST-CASE O(log(nbits/2048)) (a
 * disclosed logarithm, capped at <= 16 L1 search reads at the 2^25 cap, + the l1 / l2 reads at
 * the landing block); all zero-alloc. The
 * O(n) BUILD and the ~3.2% index SPACE (L1 + L2 + the select samples; ~3-6%, beating SDSL v5's
 * 6.25%) are a DISCLOSED CO-HEADLINE, paid ONCE at construction, EXCLUDED from the per-op claim
 * -- so there is NO max-single-op line (the flat rank line IS the worst-case claim; the witness
 * foil is a naive O(words) popcount scan).
 *
 * NON-OVERLAP (settled by ADR 0024): BitSet is the MUTABLE membership / flag structure
 * (test/set/unset/toggle + firstSet/nextSet, no rank/select). RankSelect is the IMMUTABLE
 * succinct INDEX over a frozen bit pattern, so it takes a RAW WORD ARRAY + an explicit nbits
 * (COPIED into a private Uint32Array), NOT a BitSet instance -- zero coupling to the mutable
 * member (the SparseTable / AliasTable copy-not-reference discipline). Build-once, query-only:
 * there are NO mutators (rebuild to change).
 *
 * Fail closed: the constructor throws [lite-o1] (BEFORE any store is allocated) on a
 * non-integer / < 1 / > 2^25 / NaN / null / Symbol nbits (the typeof-safe Number.isInteger
 * guard runs FIRST), then on a non-Array / non-TypedArray source. NEVER-throw QUERIES: rank1 /
 * rank0 return 0 and access returns undefined on a bad i; select1 / select0 return -1 on a bad
 * or overflow k (the family "queries never throw" law). null is not zero: the typeof guard runs
 * FIRST so a Symbol / BigInt never reaches the coercing arithmetic.
 */
export class RankSelect {
    /**
     * @param {number[]|Uint32Array|Int32Array|Uint16Array|Int16Array|Uint8Array|Int8Array|Uint8ClampedArray|Float32Array|Float64Array}
     *        source  the raw bit words (uint32 each); a real Array or a numeric TypedArray. The
     *                first ceil(nbits/32) elements are COPIED (coerced via `>>> 0`) into a private
     *                Uint32Array; bits at or above nbits are masked to 0. The index is immutable.
     * @param {number} nbits  the number of bits; an integer in [1, 2^25]. Bits are [0, nbits).
     */
    constructor(source, nbits) {
        // nbits FIRST, BEFORE any allocation: Number.isInteger never coerces (false on a Symbol /
        // BigInt / NaN / null); String(nbits) in the cold message is Symbol / BigInt-safe. Thrown
        // before any typed array exists, so a bad nbits leaves nothing half-built (the BitSet idiom).
        if (!Number.isInteger(nbits) || nbits < 1 || nbits > RANKSELECT_MAX_BITS) {
            throw new RangeError(
                '[lite-o1] RankSelect nbits must be an integer in [1, 2^25], got ' + String(nbits));
        }
        // Source shape: a real Array or an ArrayBuffer view (numeric TypedArray). String(x) is
        // Symbol / BigInt-safe. A DataView / BigInt typed array is admitted here but its elements
        // coerce through `>>> 0` below (BigInt would throw a raw TypeError -- not a supported source).
        if (source === null || typeof source !== 'object' ||
            !(Array.isArray(source) || ArrayBuffer.isView(source))) {
            throw new TypeError(
                '[lite-o1] RankSelect source must be an Array or a numeric TypedArray, got ' + String(source));
        }
        const W = (nbits + 31) >>> 5;              // ceil(nbits / 32) data words
        const words = new Uint32Array(W);
        const copyLen = source.length < W ? source.length : W;
        for (let i = 0; i < copyLen; i++) words[i] = source[i] >>> 0; // coerce each element to uint32
        const rem = nbits & 31;                    // mask the final partial word: bits >= nbits are 0
        if (rem !== 0) words[W - 1] = words[W - 1] & (((1 << rem) >>> 0) - 1);
        this._nbits = nbits;
        this._w = words;

        // cs-poppy directory geometry.
        const numBasic = (W + 15) >>> 4;           // ceil(W/16) 512-bit basic blocks = ceil(nbits/512)
        const numLower = (numBasic + 3) >>> 2;      // ceil(numBasic/4) 2048-bit lower blocks
        const numSuper = Math.max(1, Math.ceil(nbits / 4294967296)); // 2^32-bit super-blocks (== 1 here)
        // L0: absolute cumulative popcount at each super-block boundary (Float64). One super-block
        // covers the whole <= 2^25-bit range, so _l0[0] === 0; present for cs-poppy design parity.
        this._l0 = new Float64Array(numSuper);
        // L1: per-lower-block cumulative popcount within the super-block (Uint32). +1 sentinel slot
        // so rank1(nbits) at a lower-block boundary reads a valid entry (= size).
        this._l1 = new Uint32Array(numLower + 1);
        // L2: per-lower-block packed relative counts -- three 10-bit basic-block popcounts (the
        // first three of the four 512-bit basic blocks) in one Uint32 (30 bits). +1 sentinel.
        this._l2 = new Uint32Array(numLower + 1);

        // Build L1 / L2 + size in one pass over the lower blocks (O(n), the disclosed co-headline).
        let cum = 0;
        for (let lb = 0; lb < numLower; lb++) {
            this._l1[lb] = cum;                     // cumulative popcount up to this lower block's start
            let c0 = 0, c1 = 0, c2 = 0;
            for (let bb = 0; bb < 4; bb++) {
                const block = lb * 4 + bb;
                const ws = block << 4;              // first word of this basic block
                const we = (ws + 16) < W ? (ws + 16) : W;
                let bc = 0;
                for (let w = ws; w < we; w++) bc += _rsPopcount32(words[w] | 0);
                if (bb === 0) c0 = bc; else if (bb === 1) c1 = bc; else if (bb === 2) c2 = bc;
                cum += bc;
            }
            this._l2[lb] = (c0 | (c1 << 10) | (c2 << 20)) >>> 0;
        }
        this._l1[numLower] = cum;                   // sentinel: rank at the end of the last lower block
        this._l2[numLower] = 0;
        this._size = cum;                           // popcount, precomputed (the O(1) size getter)

        // Select sampling layers: _sel1 stores the basic block containing the (s*8192)-th SET bit;
        // _sel0 the basic block containing the (s*8192)-th CLEAR bit (clear counts derived from the
        // SAME directory -- no separate rank0 directory). Padding bits are already masked to 0 above.
        const size0 = nbits - cum;
        const numSamples1 = cum > 0 ? (((cum - 1) >>> 13) + 1) : 0;
        const numSamples0 = size0 > 0 ? (((size0 - 1) >>> 13) + 1) : 0;
        this._sel1 = new Uint32Array(numSamples1 > 0 ? numSamples1 : 1);
        this._sel0 = new Uint32Array(numSamples0 > 0 ? numSamples0 : 1);
        let cum1 = 0, next1 = 0, cum0 = 0, next0 = 0;
        for (let block = 0; block < numBasic; block++) {
            const ws = block << 4;
            const we = (ws + 16) < W ? (ws + 16) : W;
            let bc = 0;
            for (let w = ws; w < we; w++) bc += _rsPopcount32(words[w] | 0);
            const blockStart = block << 9;          // block * 512
            const blockEnd = blockStart + 512;
            const realBits = (blockEnd < nbits ? blockEnd : nbits) - blockStart; // real bits in this block
            const clear = realBits - bc;
            const end1 = cum1 + bc;
            while (next1 < numSamples1 && (next1 << 13) < end1) this._sel1[next1++] = block;
            cum1 = end1;
            const end0 = cum0 + clear;
            while (next0 < numSamples0 && (next0 << 13) < end0) this._sel0[next0++] = block;
            cum0 = end0;
        }
    }

    /** The number of bits (nbits); bits are [0, length). O(1). */
    get length() { return this._nbits; }

    /** The number of set bits (popcount, precomputed at build). O(1). */
    get size() { return this._size; }

    /** The cs-poppy directory byte footprint (the disclosed index overhead, ~3.2% of the data). O(1). */
    get indexBytes() {
        return this._l0.buffer.byteLength + this._l1.buffer.byteLength + this._l2.buffer.byteLength +
            this._sel1.buffer.byteLength + this._sel0.buffer.byteLength;
    }

    /**
     * The bit at index i (0 or 1). WORST-CASE O(1): one word load + one mask. Returns `undefined`
     * for a bad i (non-number, non-uint32, or >= length) and NEVER throws (typeof FIRST so a
     * Symbol / BigInt never reaches the coercing `>>>`).
     * @param {number} i
     * @returns {number|undefined}
     */
    access(i) {
        if (typeof i !== 'number' || (i >>> 0) !== i || i >= this._nbits) return undefined;
        return (this._w[i >>> 5] >>> (i & 31)) & 1;
    }

    /**
     * The number of SET bits in [0, i) -- rank1. WORST-CASE O(1): the L0 + L1 + L2 directory lookup
     * plus a bounded <= 16-word in-block popcount scan (the on-the-fly L3 per-word prefix) + one
     * partial-word popcount, INDEPENDENT of nbits. Returns 0 for a bad i (non-integer, negative,
     * NaN, null, Symbol) and clamps i > length to length (rank1(length) === size); NEVER throws
     * (typeof FIRST so a Symbol / BigInt never coerces).
     * @param {number} i  in [0, length]
     * @returns {number}
     */
    rank1(i) {
        if (typeof i !== 'number' || (i | 0) !== i || i < 0) return 0;
        const nbits = this._nbits;
        if (i >= nbits) i = nbits;              // clamp: rank1(length) === size
        if (i === 0) return 0;
        const w = this._w;
        const word = i >>> 5;
        const bitOff = i & 31;
        const lower = i >>> 11;
        let r = this._l0[0] + this._l1[lower];  // single super-block: _l0[0] === 0
        const p = this._l2[lower];
        const wl = (i >>> 9) & 3;               // which of the 4 basic blocks within the lower block
        if (wl >= 1) r += p & 1023;
        if (wl >= 2) r += (p >>> 10) & 1023;
        if (wl >= 3) r += (p >>> 20) & 1023;
        // On-the-fly L3: popcount the full words before `word` within its 512-bit basic block.
        const blockStartWord = (i >>> 9) << 4;
        for (let j = blockStartWord; j < word; j++) r += _rsPopcount32(w[j] | 0);
        if (bitOff !== 0) r += _rsPopcount32(w[word] & (((1 << bitOff) >>> 0) - 1));
        return r;
    }

    /**
     * The number of CLEAR bits in [0, i) -- rank0, FREE from the same directory (i - rank1(i)).
     * WORST-CASE O(1). Same bad-i contract as rank1 (returns 0, never throws).
     * @param {number} i  in [0, length]
     * @returns {number}
     */
    rank0(i) {
        if (typeof i !== 'number' || (i | 0) !== i || i < 0) return 0;
        const nbits = this._nbits;
        if (i >= nbits) i = nbits;
        return i - this.rank1(i);
    }

    /**
     * The position of the k-th SET bit (0-indexed) -- select1. WORST-CASE O(log(nbits/2048)): the
     * samples (one every 8192 set bits) bracket a search over the L1 lower-block cumulative counts
     * (linear when the bracket spans <= RANKSELECT_LINEAR_T lower blocks, else binary; <= 16 L1
     * search reads at the 2^25 cap, + the l1 / l2 reads at the landing block), then <= 3 L2 steps
     * + a <= 16-word in-block scan + a <= 32-step in-word select. Zero-alloc.
     * Returns -1 for a bad or overflow k (non-integer, negative, or >= size) and NEVER throws.
     * @param {number} k  in [0, size)
     * @returns {number} the position of the k-th set bit, or -1
     */
    select1(k) {
        if (typeof k !== 'number' || (k | 0) !== k || k < 0 || k >= this._size) return -1;
        // Sample-bracketed L1 search: lo = the lower block holding set bit #(s*8192), so
        // _l1[lo] <= k; hi = the lower block holding set bit #((s+1)*8192) (> k), else the last
        // lower block. Find the LARGEST lb in [lo, hi] with _l1[lb] <= k (_l1 is non-decreasing;
        // k < size = _l1[numLower], so lb < numLower). Narrow bracket (<= RANKSELECT_LINEAR_T):
        // forward linear scan; wide: upper-mid binary search (<= 14 iterations at the 2^25 cap).
        const l1 = this._l1, sel = this._sel1;
        const s = k >>> 13;
        let lo = sel[s] >>> 2;
        let hi = (s + 1 < sel.length) ? (sel[s + 1] >>> 2) : (l1.length - 2);
        if (hi - lo <= RANKSELECT_LINEAR_T) {
            while (lo < hi && l1[lo + 1] <= k) lo++;
        } else {
            while (lo < hi) {
                const mid = (lo + hi + 1) >>> 1;
                if (l1[mid] <= k) lo = mid; else hi = mid - 1;
            }
        }
        // <= 3 L2 steps inside lower block lo (single super-block: _l0[0] === 0).
        let r = l1[lo];
        const p = this._l2[lo];
        let block = lo << 2;
        let c = p & 1023;
        if (k >= r + c) {
            r += c; block++; c = (p >>> 10) & 1023;
            if (k >= r + c) {
                r += c; block++; c = (p >>> 20) & 1023;
                if (k >= r + c) { r += c; block++; }
            }
        }
        let rem = k - r;                        // 0-indexed within the target basic block
        const w = this._w, W = w.length;
        let wi = block << 4;
        const end = (wi + 16) < W ? (wi + 16) : W;
        for (; wi < end; wi++) {
            const pc = _rsPopcount32(w[wi] | 0);
            if (rem < pc) return (wi << 5) + _rsSelectInWord(w[wi] | 0, rem);
            rem -= pc;
        }
        return -1; // unreachable while the directory invariants hold
    }

    /**
     * The position of the k-th CLEAR bit (0-indexed) -- select0, FREE from the same directory (a
     * basic block's clear count is 512*b - rank1). WORST-CASE O(log(nbits/2048)): the _sel0
     * samples (one every 8192 clear bits) bracket a search over the L1 lower-block clear counts
     * (linear when the bracket spans <= RANKSELECT_LINEAR_T lower blocks, else binary; <= 16 L1
     * search reads at the 2^25 cap, + the l1 / l2 reads at the landing block), then <= 3 L2 steps
     * + a <= 16-word in-block scan. Zero-alloc. Padding bits in [length, ceil(length/32)*32) are
     * masked to 0 at build and NEVER counted (the in-word scan caps at the real bit count). Returns
     * -1 for a bad or overflow k (>= the clear-bit count) and NEVER throws.
     * @param {number} k  in [0, length - size)
     * @returns {number} the position of the k-th clear bit, or -1
     */
    select0(k) {
        const size0 = this._nbits - this._size;
        if (typeof k !== 'number' || (k | 0) !== k || k < 0 || k >= size0) return -1;
        // Same hybrid search over the CLEAR count at each lower-block start, (lb << 11) - _l1[lb]
        // (exact for lb <= numLower-1, whose start is < nbits), bracketed by the _sel0 samples.
        const l1 = this._l1, sel = this._sel0;
        const s = k >>> 13;
        let lo = sel[s] >>> 2;
        let hi = (s + 1 < sel.length) ? (sel[s + 1] >>> 2) : (l1.length - 2);
        if (hi - lo <= RANKSELECT_LINEAR_T) {
            while (lo < hi && ((lo + 1) << 11) - l1[lo + 1] <= k) lo++;
        } else {
            while (lo < hi) {
                const mid = (lo + hi + 1) >>> 1;
                if ((mid << 11) - l1[mid] <= k) lo = mid; else hi = mid - 1;
            }
        }
        // <= 3 L2 steps; per-basic-block clear = 512 - c (safe for a partial last block: the
        // target lies inside it, so k < z + realClear <= z + 512 - c).
        let z = (lo << 11) - l1[lo];
        const p = this._l2[lo];
        let block = lo << 2;
        let c = 512 - (p & 1023);
        if (k >= z + c) {
            z += c; block++; c = 512 - ((p >>> 10) & 1023);
            if (k >= z + c) {
                z += c; block++; c = 512 - ((p >>> 20) & 1023);
                if (k >= z + c) { z += c; block++; }
            }
        }
        let rem = k - z;                        // 0-indexed clear bit within the target basic block
        const w = this._w, W = w.length, nbits = this._nbits;
        let wi = block << 4;
        const end = (wi + 16) < W ? (wi + 16) : W;
        for (; wi < end; wi++) {
            const wordStart = wi << 5;
            const realBits = (wordStart + 32 < nbits ? wordStart + 32 : nbits) - wordStart;
            if (realBits <= 0) break;
            const realMask = realBits >= 32 ? 0xFFFFFFFF : (((1 << realBits) >>> 0) - 1);
            const clearInWord = realBits - _rsPopcount32(w[wi] & realMask);
            if (rem < clearInWord) return wordStart + _rsSelectInWord((~w[wi]) & realMask, rem);
            rem -= clearInWord;
        }
        return -1; // unreachable while the directory invariants hold
    }

    /**
     * Iterate the SET-bit indices in ASCENDING order, alloc-free. O(nbits) -- the documented scan
     * exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback keeps it
     * allocation-free. Padding bits are 0, so they are never emitted.
     * @param {(index:number, rankSelect:RankSelect)=>void} fn
     */
    forEach(fn) {
        const w = this._w, W = w.length;
        for (let wi = 0; wi < W; wi++) {
            let x = w[wi] | 0;
            const base = wi << 5;
            while (x !== 0) {
                fn(base + _rsCtz32(x), this);
                x &= x - 1;
            }
        }
    }

    /**
     * Iterate the SET-bit indices in ASCENDING order. O(nbits). The ONE documented per-protocol
     * ALLOCATOR (a {value, done} per step) -- kept OUT of the zero-alloc claims (use forEach for
     * the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const w = this._w, W = w.length;
        for (let wi = 0; wi < W; wi++) {
            let x = w[wi] | 0;
            const base = wi << 5;
            while (x !== 0) {
                yield base + _rsCtz32(x);
                x &= x - 1;
            }
        }
    }
}

/** Largest element COUNT (n) an EliasFano may hold; keeps every index SMI-safe (the upper
 * bitvector is n + numBuckets bits, guarded separately against RankSelect's 2^25 bit ceiling). */
const EF_MAX_N = 0x2000000; // 2^25
/** Largest universe (U, exclusive) an EliasFano may span; keeps every reconstructed value
 * (hi * 2^L + lo) < 2^48, well inside the SMI-safe 2^53 float-integer range. */
const EF_MAX_U = 0x1000000000000; // 2^48
/** The low-bit width cap: L is bit-packed into 32-bit words and read with 32-bit ops, so it is
 * capped at 31; a rare very-sparse sequence (natural L > 31) just widens the upper bitvector. */
const EF_MAX_L = 31;

/**
 * EliasFano -- a zero-GC, O(1)-TYPICAL-access, STATIC build-once SUCCINCT codec for a SORTED
 * (monotone non-decreasing) integer sequence, the nineteenth member. It stores n values from
 * [0, U) in ~2 + ceil(log2(U/n)) bits/element (near the information-theoretic minimum), built ON
 * TOP of the M18 RankSelect (COMPOSED, never forked): the upper bits (value >> L) are a unary-gap
 * bitvector indexed by a private RankSelect field; the lower L = max(0, floor(log2(U/n))) bits are
 * bit-packed into a flat Uint32Array.
 *
 * THE HONESTY CONTRACT (rides SparseTable ADR 0018 / RankSelect ADR 0024; ADR 0025):
 *   - `access(i)` is WORST-CASE O(log n), O(1) TYPICAL: one select1 (worst-case
 *     O(log(nbits/2048)), a sample-bracketed L1 search that resolves in O(1) steps when the
 *     upper bitvector is well-distributed) + one bit-packed low read -- (select1(i) - i) * 2^L |
 *     low(i), zero-alloc. The access line is the TYPICAL claim, not a worst-case bound.
 *   - `nextGEQ(x)` (successor-or-equal) is DATA-DEPENDENT: O(1) TYPICAL on well-distributed keys
 *     (buckets average ~1 element at L), O(log n) WORST-CASE on clustered keys (two select0 bucket
 *     seeks, each worst-case O(log(nbits/2048)), + a bounded in-bucket binary search). It is NOT
 *     a clean "expected O(1)" and NOT "worst-case O(1)" -- a third honesty category, disclosed as
 *     such. Zero-alloc.
 *   - The O(n) BUILD and the succinct SPACE are DISCLOSED CO-HEADLINES, paid ONCE at construction.
 *
 * Fail closed: `new EliasFano(source)` REQUIRES a SORTED numeric Array / TypedArray (U is inferred
 * as max + 1). A zero-alloc validation pass (typeof FIRST, BEFORE any typed array is allocated)
 * throws `[lite-o1]` on a decreasing pair, a negative / non-integer / NaN / BigInt value, or n / U
 * past EF_MAX_N / EF_MAX_U. It does NOT sort internally (that would hide caller bugs and allocate).
 * Build-once, query-only: there are NO mutators (rebuild to change). Queries NEVER throw: a bad i ->
 * access undefined; a bad x or x > max -> nextGEQ -1 (the family "queries never throw" law).
 */
export class EliasFano {
    /**
     * @param {number[]|Uint32Array|Int32Array|Uint16Array|Int16Array|Uint8Array|Int8Array|Uint8ClampedArray|Float32Array|Float64Array}
     *        source  a SORTED (monotone non-decreasing) sequence of n non-negative integers in
     *                [0, U). U is inferred as (last value + 1). The values are ENCODED (not
     *                referenced): a later mutation of the caller's array never changes the codec.
     */
    constructor(source) {
        // Source shape FIRST (typeof-safe; String(x) is Symbol / BigInt-safe), BEFORE any alloc.
        if (source === null || typeof source !== 'object' ||
            !(Array.isArray(source) || ArrayBuffer.isView(source))) {
            throw new TypeError(
                '[lite-o1] EliasFano source must be an Array or a numeric TypedArray, got ' + String(source));
        }
        const n = source.length;
        if (!Number.isInteger(n) || n < 0 || n > EF_MAX_N) {
            throw new RangeError('[lite-o1] EliasFano length must be an integer in [0, 2^25], got ' + String(n));
        }
        // Zero-alloc validation pass: monotone, non-negative, integer, < EF_MAX_U. Runs BEFORE any
        // typed array exists, so a bad source leaves nothing half-built (the BitSet / RankSelect idiom).
        let prev = 0;
        for (let i = 0; i < n; i++) {
            const v = source[i];
            // Number.isInteger never coerces (false on Symbol / BigInt / NaN / null); catches every bad shape.
            if (!Number.isInteger(v) || v < 0 || v >= EF_MAX_U) {
                throw new RangeError(
                    '[lite-o1] EliasFano value at ' + i + ' must be an integer in [0, 2^48), got ' + String(v));
            }
            if (i > 0 && v < prev) {
                throw new RangeError(
                    '[lite-o1] EliasFano source must be monotone non-decreasing; value at ' + i +
                    ' (' + v + ') < previous (' + prev + ')');
            }
            prev = v;
        }
        this._n = n;
        if (n === 0) {
            // Empty sequence: universe 0, no low store, a dummy 1-bit RankSelect (never queried --
            // access / nextGEQ short-circuit on n === 0). Keeps every field non-null.
            this._u = 0; this._l = 0; this._lowFactor = 1; this._lowMask = 0;
            this._numBuckets = 0; this._upperNbits = 1;
            this._low = new Uint32Array(0);
            this._rs = new RankSelect(new Uint32Array(1), 1);
            return;
        }
        const max = source[n - 1];            // sorted, so the last value is the maximum
        const U = max + 1;                    // inferred universe (exclusive)
        // L = max(0, floor(log2(U/n))), corrected for Math.log2 float error, capped at EF_MAX_L.
        let L = 0;
        if (U > n) {
            L = Math.floor(Math.log2(U / n));
            if (L < 0) L = 0;
            while (Math.pow(2, L + 1) <= U / n) L++;
            while (L > 0 && Math.pow(2, L) > U / n) L--;
            if (L > EF_MAX_L) L = EF_MAX_L;
        }
        const lowFactor = Math.pow(2, L);     // 2^L; float, exact for L <= 48
        const hiMax = Math.floor(max / lowFactor);
        const numBuckets = hiMax + 1;
        const upperNbits = n + numBuckets;    // n ones (one per element) + numBuckets zeros
        if (upperNbits > RANKSELECT_MAX_BITS) {
            throw new RangeError(
                '[lite-o1] EliasFano index too large: upper bitvector ' + upperNbits +
                ' bits exceeds the 2^25 ceiling (reduce n or the universe)');
        }
        this._u = U;
        this._l = L;
        this._lowFactor = lowFactor;
        this._lowMask = L === 0 ? 0 : ((0xFFFFFFFF >>> (32 - L)) >>> 0);
        this._numBuckets = numBuckets;
        this._upperNbits = upperNbits;

        // Low bits: n * L bits, bit-packed little-endian into a flat Uint32Array.
        const lowWords = L === 0 ? 0 : ((n * L + 31) >>> 5);
        const low = new Uint32Array(lowWords > 0 ? lowWords : 0);
        // Upper bits: set bit (hi_i + i) for element i. Built in a scratch Uint32Array that
        // RankSelect COPIES (the scratch is garbage after; the O(n) build is the disclosed co-headline).
        const upWords = new Uint32Array((upperNbits + 31) >>> 5);
        for (let i = 0; i < n; i++) {
            const v = source[i];
            const hi = Math.floor(v / lowFactor);
            const pos = hi + i;
            upWords[pos >>> 5] |= (1 << (pos & 31));
            if (L !== 0) {
                const lo = v - hi * lowFactor;    // in [0, 2^L)
                const p = i * L;
                const wi = p >>> 5, off = p & 31, rem = 32 - off;
                low[wi] |= (lo << off);
                if (L > rem) low[wi + 1] |= (lo >>> rem);
            }
        }
        this._low = low;
        this._rs = new RankSelect(upWords, upperNbits);
    }

    /** The number of stored values (n). O(1). */
    get length() { return this._n; }

    /** The number of stored values (n) -- alias of length (the static-member convention). O(1). */
    get size() { return this._n; }

    /** The inferred universe U (exclusive): every value is in [0, U); U = max + 1 (0 when empty). O(1). */
    get universe() { return this._u; }

    /** The average encoded bits per element ((upper bits + low bits) / n; 0 when empty). O(1). */
    get bitsPerElement() { return this._n > 0 ? (this._upperNbits + this._n * this._l) / this._n : 0; }

    /** The total backing byte footprint: the packed low store + the RankSelect (data words + directory). O(1). */
    get sizeBytes() {
        return this._low.buffer.byteLength + this._rs._w.buffer.byteLength + this._rs.indexBytes;
    }

    /**
     * The i-th value (ascending). WORST-CASE O(log n), O(1) TYPICAL: one select1 (worst-case
     * O(log(nbits/2048))) + one bit-packed low read -- (select1(i) - i) * 2^L + low(i). Returns
     * `undefined` for a bad i (non-number, non-uint32, or >= length) and NEVER throws (typeof FIRST
     * so a Symbol / BigInt never coerces).
     * @param {number} i
     * @returns {number|undefined}
     */
    access(i) {
        if (typeof i !== 'number' || (i >>> 0) !== i || i >= this._n) return undefined;
        return this._valueAt(i);
    }

    /**
     * The smallest stored value >= x (successor-or-equal). DATA-DEPENDENT: O(1) TYPICAL on
     * well-distributed keys, O(log n) WORST-CASE on clustered keys -- two select0 bucket seeks
     * (each worst-case O(log(nbits/2048))) plus a BOUNDED in-bucket binary search over the low
     * bits. Returns -1 when x > max (or the sequence is empty), and NEVER throws (typeof FIRST; a
     * bad x -> -1).
     * @param {number} x
     * @returns {number} the smallest value >= x, or -1
     */
    nextGEQ(x) {
        const n = this._n;
        if (n === 0 || typeof x !== 'number' || Number.isNaN(x)) return -1;
        const min = this._valueAt(0);
        if (x <= min) return min;                 // x <= min (incl. negatives) -> the minimum
        if (x > this._u - 1) return -1;           // x beyond the maximum
        const L = this._l;
        const lowFactor = this._lowFactor;
        const hx = Math.floor(x / lowFactor);     // target bucket
        const lx = x - hx * lowFactor;            // target low bits
        const rs = this._rs;
        // Elements with high < hx: rank1(select0(hx-1)) = select0(hx-1) - (hx-1). hx > min's high
        // is guaranteed here (x > min), and hx <= hiMax (x <= max), so both select0 calls are in range.
        const startIdx = hx === 0 ? 0 : (rs.select0(hx - 1) - (hx - 1));
        // Elements with high <= hx: rank1(select0(hx)) = select0(hx) - hx.
        const endIdx = rs.select0(hx) - hx;
        // Bounded in-bucket binary search: first low >= lx in [startIdx, endIdx) (lows are sorted).
        let lo = startIdx, hi = endIdx;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (this._readLow(mid) < lx) lo = mid + 1; else hi = mid;
        }
        if (lo < endIdx) return hx * lowFactor + this._readLow(lo); // found in bucket hx
        if (endIdx < n) return this._valueAt(endIdx);               // first element in a higher bucket
        return -1;
    }

    /**
     * Iterate the values in ASCENDING order, alloc-free. O(n) -- the documented scan exception,
     * EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback keeps it allocation-free.
     * @param {(value:number, eliasFano:EliasFano)=>void} fn
     */
    forEach(fn) {
        const n = this._n;
        for (let i = 0; i < n; i++) fn(this._valueAt(i), this);
    }

    /**
     * Iterate the values in ASCENDING order. O(n). The ONE documented per-protocol ALLOCATOR
     * (a {value, done} per step) -- kept OUT of the zero-alloc claims (use forEach for the
     * alloc-free scan).
     */
    *[Symbol.iterator]() {
        const n = this._n;
        for (let i = 0; i < n; i++) yield this._valueAt(i);
    }

    // ---- private (pure integer surgery, zero allocation) --------------------------------------

    /** The i-th value WITHOUT bounds validation (the hot core of access / forEach). @private */
    _valueAt(i) {
        const hi = this._rs.select1(i) - i;      // high bits: the i-th one is at position hi + i
        return hi * this._lowFactor + this._readLow(i);
    }

    /** The L bit-packed low bits of element i (0 when L === 0). Reads across at most two words. @private */
    _readLow(i) {
        const L = this._l;
        if (L === 0) return 0;
        const low = this._low;
        const p = i * L;
        const wi = p >>> 5, off = p & 31, got = 32 - off;
        let lo = low[wi] >>> off;
        if (got < L) lo |= (low[wi + 1] << got);
        return lo & this._lowMask;
    }
}

/**
 * Seen-count ceiling for Reservoir. `_n` counts items seen so far as a plain double; 2^53 is the
 * last integer with no larger integer sharing its double, so once `_n` would reach 2^53 the
 * reservoir THROWS rather than let the counter alias its neighbor (the MonoDeque / TimerWheel
 * saturating-counter lesson). The guard is `>=` so `_n` stays strictly below 2^53. 2^53 is where
 * the seen COUNTER stops being exact, not a limit of the generator: the index draw is 64-bit
 * (two 32-bit xoroshiro64* words; the draw's own resolution is disclosed in ADR 0026).
 */
const RESERVOIR_MAX_SEEN = 2 ** 53; // 2^53 (Number.MAX_SAFE_INTEGER + 1)

/** Largest reservoir size k the Float64 store + the integer-k check can honor (inclusive). */
const RESERVOIR_MAX_K = 2 ** 31; // 2^31

/**
 * Reservoir -- a zero-GC, WORST-CASE O(1) uniform k-sampler over an UNBOUNDED stream (Algorithm R,
 * due to Waterman and described by Vitter 1985). Feed items one at a time via add(); at every
 * moment the reservoir holds a uniform random sample of size min(seen, k) drawn from ALL items
 * seen so far (uniform as far as its 64-bit pseudo-random draw is -- statistical, not
 * cryptographic), in FIXED memory k -- the stream itself is never stored. The suite's THIRD
 * sampling member, and the non-overlap is exact: RandomSet draws uniformly from a MATERIALIZED
 * set (every member is retained); AliasTable draws from a STATIC WEIGHTED vector (build-once,
 * immutable); Reservoir draws uniformly from an UNBOUNDED stream and STORES NOTHING BUT THE
 * SAMPLE. Streaming telemetry, log sampling, online A/B bucketing, and Monte-Carlo over a
 * generator all reach for this and otherwise buffer the whole stream just to sample it.
 *
 * THE HONESTY CONTRACT: add() is the hot op and it is TRUE WORST-CASE O(1), zero-alloc -- one
 * xoroshiro64* step (a second one only when the item can be kept) + one compare + one conditional
 * store + one increment, INDEPENDENT of the number of items seen. There is NO rejection sampling
 * (it would break worst-case O(1)); the index is a 64-bit draw scaled by one multiply, so the
 * retention draw keeps a residual multiply bias, DISCLOSED in ADR 0026, not coded around. Because
 * add() is worst-case O(1) (not amortized), there is NO max-single-op line -- the flat add line IS
 * the worst-case claim.
 *
 * Algorithm R: `_n` is the total items seen. On add(v), during the FILL phase (`_n < k`) the value
 * is stored verbatim at `_store[_n]` and the RNG does NOT advance -- so two same-seed reservoirs
 * fed the same stream stay bit-identical. Once full (`_n >= k`) the generator yields a 32-bit high
 * word `hi`; with X = (n + 1) / 2^32, if `hi * X < k` a second word `lo` is drawn and the index is
 * `j = floor((hi + lo / 2^32) * X)`, a 64-bit draw of j in [0, n] inclusive (by the HIGH bits,
 * never a modulo); otherwise j >= k is already certain and the item is dropped without the second
 * word. If `j < k` it overwrites `_store[j]`; then `_n` increments. Algorithm R keeps the incoming
 * item with probability k / (n + 1) and every retained item's probability stays uniform -- the
 * classic invariant, here up to the resolution of the 64-bit draw.
 *
 * PRNG: a per-instance xoroshiro64* (Blackman + Vigna): 64 bits of state in two int32 words `_a`,
 * `_b` (period 2^64 - 1; the all-zero state is excluded), each output word `Math.imul(a,
 * 0x9E3779BB) >>> 0`, one step `b ^= a; a = rotl(a, 26) ^ b ^ (b << 9); b = rotl(b, 13)`.
 * DUPLICATED inline in add() (no helper call) so there is NO shared mutable module state and tree
 * shaking stays intact. Statistical, not cryptographic.
 *
 * Seeds: the seed is a 2nd ctor arg (default 0x9e3779b1), folded to uint32 and mixed ONCE in the
 * ctor (fmix32 of the seed XOR two per-class constants, one per state word). reset() restores
 * those mixed start words (replaying the exact draw sequence), while clear() empties the reservoir
 * WITHOUT reseeding (RandomSet's clear() policy); the `seed` getter returns the CALLER's seed
 * (uint32), not the mixed words. Because every seed is mixed, a counter is a fine seed source
 * (seeds q and q + 1 give unrelated streams), and the same seed in another class gives an
 * unrelated stream.
 *
 * Fail closed: the seen counter is capped at 2^53 via a `>=` ceiling guard in add() (throwing
 * rather than let `_n` alias its double neighbor -- a `>` would be off-by-one); 2^53 is where the
 * COUNTER stops being exact, not the draw. A seed whose mixed state were all zero would throw at
 * the ctor (it cannot happen: the two constants differ). Value contract
 * (typeof FIRST, IDENTICAL to RingDeque / MonoDeque / MinStack): a value must be typeof 'number'
 * AND not NaN (`v !== v`); +/-Infinity accepted; NaN / null / undefined / string / Symbol /
 * BigInt / object (incl. numeric valueOf) / boxed Number reject via a byte-identical no-op throw.
 * NEVER-throw QUERY: get(i) returns the reservoir slot at i (over the LIVE fill [0, size)) or
 * undefined for any bad i, and never throws.
 *
 * The only per-op allocator is [Symbol.iterator] (a {value, done} per step) -- use forEach for the
 * alloc-free scan; both walk only the LIVE reservoir [0, size), never the stream.
 */
export class Reservoir {
    /**
     * @param {number} k    reservoir size; an integer in [1, 2^31] (EXACT, NOT power-of-two rounded).
     * @param {number} [seed=0x9e3779b1]  RNG seed; any integer (coerced to uint32, then mixed).
     */
    constructor(k, seed = 0x9e3779b1) {
        // typeof / integer / range guard FIRST so a Symbol / BigInt never reaches arithmetic
        // (Number.isInteger never coerces -- false on a Symbol / BigInt). k is EXACT: there is no
        // ring and no & MASK, so it is NOT rounded to a power of two (the MinStack precedent).
        if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > RESERVOIR_MAX_K) {
            this._badK(k);
        }
        // typeof guard BEFORE any coercion: String(seed) in the cold message is Symbol/BigInt-safe.
        // Any integer is folded into the uint32 RNG domain via >>> 0. Thrown BEFORE _store is
        // allocated so nothing half-built escapes.
        if (typeof seed !== 'number' || !Number.isInteger(seed)) {
            this._badSeed(seed);
        }
        // Mix the seed into the two int32 state words, each with its own per-class constant. fmix32
        // is a bijection with fmix32(0) = 0 and the two constants differ, so the pair is never all
        // zero; the guard still fails closed (xoroshiro64* never leaves the all-zero state), thrown
        // BEFORE any field is assigned or _store is allocated.
        const a = _cuFmix32((seed ^ 0x52657376) | 0), b = _cuFmix32((seed ^ 0x6a09e667) | 0);
        if ((a | b) === 0) throw new RangeError('[lite-o1] Reservoir seed mixing produced an all-zero state');
        this._k = k;
        this._store = new Float64Array(k); // the reservoir; _store[0.._size) is the live sample
        this._n = 0;                       // total items seen so far (a Number)
        this._seed = seed >>> 0;           // the caller's seed (uint32; the seed getter returns it)
        this._a = a;                       // xoroshiro64* state word s0 (int32, never module state)
        this._b = b;                       // xoroshiro64* state word s1 (int32)
        this._a0 = a;                      // mixed start words: reset() restores _a / _b to these
        this._b0 = b;
    }

    /** Live reservoir fill = min(seen, k). O(1). */
    get size() { return this._n < this._k ? this._n : this._k; }

    /** Total items seen so far. O(1). */
    get seen() { return this._n; }

    /** Reservoir size k this instance was constructed for. O(1). */
    get capacity() { return this._k; }

    /** The caller's seed (uint32), not the mixed state words (reset() restores those). O(1). */
    get seed() { return this._seed; }

    /**
     * Feed one item into the stream. WORST-CASE O(1), zero-alloc. During the FILL phase (n < k)
     * v is stored verbatim and the RNG does NOT advance; once full one xoroshiro64* step yields the
     * high word hi, and only if hi * (n + 1) / 2^32 < k a second step yields lo and the 64-bit
     * draw j = floor((hi + lo / 2^32) * (n + 1) / 2^32) in [0, n] (never a modulo); if j < k it
     * overwrites that slot. Fails closed: a non-clean value throws via _badValue (a
     * byte-identical no-op -- nothing is stored, `_n` unchanged); the seen counter reaching 2^53
     * throws via _seenOverflow (a `>=` guard so the COUNTER `_n` stays exact).
     * @param {number} v  a number and not NaN (+/-Infinity accepted).
     * @returns {Reservoir} this
     */
    add(v) {
        if (typeof v !== 'number' || v !== v) return this._badValue(v); // v !== v -> NaN
        const n = this._n;
        if (n >= RESERVOIR_MAX_SEEN) return this._seenOverflow();
        const k = this._k;
        if (n < k) { this._store[n] = v; this._n = n + 1; return this; }
        let a = this._a, b = this._b;
        const hi = Math.imul(a, 0x9E3779BB) >>> 0, X = (n + 1) / 4294967296; // high draw word
        b ^= a; a = ((a << 26) | (a >>> 6)) ^ b ^ (b << 9); b = (b << 13) | (b >>> 19);
        if (hi * X < k) { // only then can j < k: draw the low word
            const j = Math.floor((hi + (Math.imul(a, 0x9E3779BB) >>> 0) / 4294967296) * X);
            b ^= a; a = ((a << 26) | (a >>> 6)) ^ b ^ (b << 9); b = (b << 13) | (b >>> 19);
            if (j < k) this._store[j] = v;
        }
        this._a = a;
        this._b = b;
        this._n = n + 1;
        return this;
    }

    /**
     * The reservoir SAMPLE slot at index i (0-relative over the LIVE fill [0, size)). O(1). Returns
     * undefined for a non-integer / out-of-range / bad i (Symbol / BigInt / -1 / 1.5 / >= size /
     * NaN) and NEVER throws (the family "queries never throw" law -- typeof FIRST so a Symbol /
     * BigInt never coerces). This reads the SAMPLE, not the stream.
     * @param {number} i
     * @returns {number|undefined}
     */
    get(i) {
        if (typeof i !== 'number' || (i | 0) !== i || i < 0) return undefined;
        const size = this._n < this._k ? this._n : this._k;
        if (i >= size) return undefined;
        return this._store[i];
    }

    /**
     * Empty the reservoir in O(1): resets the seen counter only -- the store is left BYTE-IDENTICAL
     * and the RNG words `_a` / `_b` are NOT reset (clear empties the reservoir, it does not reseed
     * the stream -- RandomSet's clear() policy). To restart the exact draw sequence use reset().
     */
    clear() { this._n = 0; }

    /**
     * Reset in O(1): empties the reservoir AND restores the RNG words `_a`, `_b` to their mixed
     * start words (the state the constructor derived from the seed), so the next add() sequence
     * replays the EXACT original draws (the reproducibility door). The store is left
     * BYTE-IDENTICAL; only `_n`, `_a` and `_b` change.
     */
    reset() { this._n = 0; this._a = this._a0; this._b = this._b0; }

    /**
     * Iterate the LIVE reservoir sample [0, size) in slot order, alloc-free. O(size) -- the
     * documented scan exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback
     * keeps it allocation-free.
     * @param {(value:number, index:number, reservoir:Reservoir)=>void} fn
     */
    forEach(fn) {
        const store = this._store;
        const size = this._n < this._k ? this._n : this._k;
        for (let i = 0; i < size; i++) fn(store[i], i, this);
    }

    /**
     * Iterate the LIVE reservoir sample [0, size) in slot order, yielding values. O(size). The ONE
     * documented per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the zero-alloc
     * claims (use forEach for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const store = this._store;
        const size = this._n < this._k ? this._n : this._k;
        for (let i = 0; i < size; i++) yield store[i];
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _badValue(v) {
        // String(v) -- NOT '+ v' / a template literal: those THROW on a Symbol or BigInt,
        // turning a fail-closed reject into a different crash.
        throw new RangeError('[lite-o1] Reservoir value must be a number and not NaN, got ' + String(v));
    }

    /** @private */
    _badK(k) {
        throw new RangeError('[lite-o1] Reservoir k must be an integer in [1, 2^31], got ' + String(k));
    }

    /** @private */
    _badSeed(s) {
        throw new RangeError('[lite-o1] seed must be an integer, got ' + String(s));
    }

    /** @private */
    _seenOverflow() {
        throw new RangeError('[lite-o1] Reservoir seen count ceiling 2^53 reached; call clear() to reuse');
    }
}

/**
 * WindowFoldUint32's FROZEN operator enum (names -> ints). EXACTLY three BITWISE / MASKING operators
 * over 32-bit register masks, each a monoid with a compile-time identity: OR -> 0, AND -> 0xFFFFFFFF,
 * XOR -> 0. The ctor maps a name to its int, cached as `_op` to drive a switch-free combine (no
 * per-op operator-string test, no lambda -- the WindowFold / MonoDeque frozen-`kind` pattern). This
 * is the bitwise trio WindowFold DEFERRED: a Float64 aggregate lane cannot honestly carry 32-bit
 * `& | ^` (they coerce to a 32-bit int, and AND's all-ones identity has no clean Float64 form), so
 * the register width forces this separate typed member (see decisions/0025). A plain object is fine:
 * the ctor validates via `typeof WINDOWFOLDU32_OPS[op] === 'number'`, so an inherited key
 * ('constructor' etc.) reads as a function and is rejected fail-closed.
 */
const WINDOWFOLDU32_OPS = { OR: 0, AND: 1, XOR: 2 };

/**
 * Per-op identity as a uint32, indexed by the frozen `_op` int: what query() returns on an empty window.
 * The ctor caches it as int32 (AND: -1).
 */
const WINDOWFOLDU32_IDENT = [0, 0xFFFFFFFF, 0];

/** Largest element count a WindowFoldUint32 ring can honor (2^31 slots per column; identical to MAX_CAPACITY). */
const WINDOWFOLDU32_MAX_CAPACITY = 0x80000000; // 2^31

/**
 * WindowFoldUint32 -- a zero-GC, WORST-CASE O(1) BITWISE / MASKING FIFO sliding-window engine
 * (DABA-Lite -- the De-Amortized Banker's Aggregator, Tangwongsan/Hirzel/Schneider, IBM Research,
 * arXiv:2009.13768) over TWO parallel `Uint32Array` columns (raw mask + partial aggregate) in one
 * power-of-two ring. The twenty-first and CLOSING member.
 *
 * THIS IS NOT A WINDOWFOLD CLONE. Where WindowFold folds arithmetic monoids over a Float64 lane,
 * WindowFoldUint32 folds the BITWISE trio -- sliding-window OR (union) / AND (intersection) / XOR
 * (parity) -- over 32-bit register masks. A Float64 aggregate lane cannot HONESTLY carry 32-bit
 * `& | ^`: JS bitwise ops coerce their operands to a SIGNED 32-bit int, and AND's all-ones identity
 * (0xFFFFFFFF) has no clean Float64 form. Register width forces a separate typed member -- the two
 * lanes are `Uint32Array`, the combine is bitwise on int32, and query() returns it UNSIGNED (`>>> 0`).
 *
 * MODEL (DABA-Lite -- IDENTICAL to WindowFold's de-amortized banker's two-stacks; see that class for
 * the full narrative). The window is two logical stacks over the ring at monotone logical positions
 * [F, E): a FRONT region [F, s) holding SUFFIX aggregates (`_agg[i] = combine([i, s))`) and a BACK
 * region [s, E) folded into a running accumulator `_bsum`. `query()` is `combine(_agg[F], _bsum)`.
 * The classic two-stacks FLIP (an O(window) evict spike) is DE-AMORTIZED into a REVERSE phase and a
 * MERGE phase spread ONE step per push / evict, triggered as soon as `|back| >= |front|`. There is
 * NO O(window) spike, so WindowFoldUint32 prints NO max-single-op line -- it stays in the worst-case
 * cohort (MinStack / TimerWheel / SparseTable / BitSet / CoarseTimerWheel / WindowFold).
 *
 * OPERATOR (frozen at construction, the WindowFold `kind` pattern). `op` is one of the three names
 * 'OR' | 'AND' | 'XOR', validated fail-closed and cached as the int `_op` (0..2) that drives a
 * SWITCH-FREE combine, written in place at each site as an int branch on `_op` (no operator-string
 * test, no lambda, no helper call). The accumulators (`_bsum`, `_revAcc`, `_aggMid`, `_aggS2`) and
 * the identity `_ident` hold the SIGNED int32 that a JS bitwise op yields; a store into a column
 * keeps the same 32 bits as a uint32. The fold is turned back into a uint32 (`>>> 0`) only at the
 * returns of query(), the empty window included. The identity query() returns on an EMPTY window is
 * 0 / 0xFFFFFFFF / 0 -- `null` is not zero: an empty AND window IS 0xFFFFFFFF (all ones; `_ident`
 * holds it as -1), an empty OR / XOR window IS 0, never undefined.
 *
 * VALUE CONTRACT (STRICT, fail-closed, NO coercion). A pushed mask must satisfy the family's
 * canonical inline uint32 guard `typeof mask === 'number' && (mask >>> 0) === mask`, which runs
 * typeof-FIRST so a Symbol / BigInt never reaches the coercion. It rejects a non-number, NaN, a
 * float (1.5), a NEGATIVE (-1 is NOT accepted as all-ones -- pass 0xFFFFFFFF explicitly), and any
 * value >= 2^32 (a 53-bit compound integer like 0x100000001) -- ALL throw `[lite-o1]` as a
 * byte-identical no-op (`-0` passes as 0). The input is NEVER coerced to make it acceptable; that
 * would silently truncate a compound integer and corrupt the aggregate, the fail-open the law forbids.
 * The `mask | 0` in push runs AFTER the guard, on a checked uint32: the same 32 bits, read as int32.
 *
 * Fail closed, mirroring the suite: `push` on a FULL ring throws `[lite-o1]` as a BYTE-IDENTICAL
 * no-op (every guard precedes the first store); a non-clean mask throws `[lite-o1]`; the monotone
 * position counter is capped at 2^53 (the WindowFold precedent) -- once `_E` would reach it push
 * THROWS rather than lose integer precision (call clear() to reuse). `evict()` on an EMPTY window is
 * a no-op (never throws). `query()` NEVER throws.
 *
 * `forEach(fn)` (front -> back, alloc-free, fn is (value, index, fold)) and `[Symbol.iterator]()`
 * (front -> back, the ONE documented per-protocol allocator) are the O(k) scan exceptions, EXCLUDED
 * from the zero-alloc-per-op claims, the witness, and the perf gate. Capacity ROUNDS UP to the next
 * power of two (the WindowFold ring precedent).
 */
export class WindowFoldUint32 {
    /**
     * @param {number} capacity  max simultaneously-live masks; an integer in [1, 2^31],
     *                           rounded UP to the next power of two.
     * @param {'OR'|'AND'|'XOR'} op  the frozen bitwise operator.
     */
    constructor(capacity, op) {
        // typeof guard BEFORE any coercion (Number.isInteger never coerces; false on a Symbol /
        // BigInt), and String(x) in the cold message is Symbol/BigInt-safe.
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) ||
            capacity < 1 || capacity > WINDOWFOLDU32_MAX_CAPACITY) {
            return this._badCapacity(capacity);
        }
        // op must be one of the three frozen names. `typeof WINDOWFOLDU32_OPS[op] === 'number'` rejects
        // a non-string (undefined lookup) AND an inherited key ('constructor' -> a function), fail-closed.
        const opId = typeof op === 'string' ? WINDOWFOLDU32_OPS[op] : undefined;
        if (typeof opId !== 'number') return this._badOp(op);
        const cap = _roundPow2(capacity);
        this._val = new Uint32Array(cap);    // raw pushed masks (read by the reverse pass + scans)
        this._agg = new Uint32Array(cap);    // partial aggregates (suffix aggs in the front region)
        this._cap = cap;                     // power-of-two capacity (rounded)
        this._mask = cap - 1;                // wrap mask: (pos & MASK) is the physical slot
        this._op = opId;                     // frozen operator int (0 OR / 1 AND / 2 XOR)
        this._opName = op;                   // frozen operator name (for the `op` getter)
        this._ident = WINDOWFOLDU32_IDENT[opId] | 0;// operator identity as int32 (AND: -1; query() returns it >>> 0)
        // ---- DABA-Lite state (monotone logical positions; ring-indexed by & MASK) ----
        this._F = 0;                         // front position (next to evict)
        this._E = 0;                         // end position (next push slot); size = _E - _F
        this._s = 0;                         // front/back split: front [F, s), back [s, E)
        this._bsum = this._ident;            // running aggregate of the back region [s, E)
        this._job = 0;                       // 0 idle, 1 reverse phase, 2 merge phase
        // reverse-phase cursors
        this._e0 = 0;                        // frozen back end at flip start
        this._aggMid = this._ident;          // frozen aggregate of [s, e0) during reverse
        this._c = 0;                         // reverse cursor (walks e0-1 down to s)
        this._revAcc = this._ident;          // running suffix accumulator during reverse
        // merge-phase cursors
        this._m = 0;                         // old-front / new-front boundary
        this._p = 0;                         // merge frontier (walks F up to m)
        this._aggS2 = this._ident;           // frozen aggregate of [m, s) during merge
    }

    /** The frozen operator name, 'OR' | 'AND' | 'XOR'. O(1). */
    get op() { return this._opName; }

    /** Number of live masks in the window. O(1). */
    get size() { return this._E - this._F; }

    /** Max simultaneously-live masks (power-of-two, rounded up). O(1). */
    get capacity() { return this._cap; }

    /**
     * The current window aggregate as an UNSIGNED uint32. O(1) WORST-CASE (<= 2 combines), zero-alloc.
     * Returns the operator IDENTITY on an EMPTY window -- NEVER undefined, NEVER throws. During a
     * de-amortized flip the window reads at most three stored aggregates (old-front top + a frozen
     * middle + the back sum); idle / merge read `_agg[F]` (the whole front) + the back sum.
     * The fold runs on int32; both returns turn it into the uint32 with `>>> 0`.
     * @returns {number}
     */
    query() {
        const F = this._F;
        if (F === this._E) return this._ident >>> 0;
        const op = this._op;
        const job = this._job;
        let x;
        if (job === 1 || (job === 2 && F === this._p)) {
            // reverse: front [F, s) + frozen mid; merge not yet past F: agg[F] rel m + frozen S2.
            const one = job === 1;
            x = F < (one ? this._s : this._m) ? this._agg[F & this._mask] | 0 : this._ident;
            const y = one ? this._aggMid : this._aggS2;
            x = op === 0 ? x | y : op === 1 ? x & y : x ^ y; // OR, AND, XOR
        } else {
            // idle, or merge past F: agg[F] is rel s = the whole front aggregate.
            x = F < this._s ? this._agg[F & this._mask] | 0 : this._ident;
        }
        const y = this._bsum;
        return (op === 0 ? x | y : op === 1 ? x & y : x ^ y) >>> 0; // OR, AND, XOR
    }

    /**
     * Append mask as the newest window element (folded into the running back sum), then advance the
     * de-amortized flip by one step. O(1) WORST-CASE (<= 2 combines), zero-alloc. The STRICT uint32
     * guard runs typeof FIRST so a Symbol / BigInt never reaches the coercion. Fails closed, ALL
     * guards preceding every store (a byte-identical no-op on any reject): a non-uint32 mask throws
     * via _badMask; a position counter that would reach 2^53 throws via _seqOverflow; a FULL ring
     * throws via _full. `mask | 0` comes after the guards: not a coercion of the input, but the same 32
     * bits as int32, the form the accumulators hold.
     * @param {number} mask  a uint32 (an integer in [0, 2^32-1]); NO coercion, -1 is REJECTED
     * @returns {WindowFoldUint32} this
     */
    push(mask) {
        if (typeof mask !== 'number' || (mask >>> 0) !== mask) return this._badMask(mask);
        if (this._E >= MAX_SEQ) return this._seqOverflow();
        if (this._E - this._F === this._cap) return this._full();
        this._val[this._E & this._mask] = mask;
        const op = this._op, x = this._bsum, y = mask | 0;
        this._bsum = (op === 0 ? x | y : op === 1 ? x & y : x ^ y); // OR, AND, XOR
        this._E++;
        this._advance();
        return this;
    }

    /**
     * Drop the OLDEST window mask (slide the front forward), then advance the de-amortized flip by one
     * step. O(1) WORST-CASE, zero-alloc. An EMPTY window is a no-op (never throws).
     * @returns {WindowFoldUint32} this
     */
    evict() {
        if (this._F === this._E) return this;
        this._F++;
        this._advance();
        return this;
    }

    /**
     * Empty the window in O(1): resets the positions + running sum + flip state, touches NO store.
     * The stale masks are unreachable (reads are bounded by [F, E)) and retain no references, so there
     * is nothing to zero (mirrors WindowFold). After clear() the position counter restarts at 0.
     */
    clear() {
        this._F = 0; this._E = 0; this._s = 0;
        this._bsum = this._ident;
        this._job = 0;
        this._e0 = 0; this._aggMid = this._ident; this._c = 0; this._revAcc = this._ident;
        this._m = 0; this._p = 0; this._aggS2 = this._ident;
    }

    /**
     * One step of the de-amortized flip (called once per push / evict). Triggers a new flip when the
     * back has caught the front, then does one REVERSE or MERGE combine. WORST-CASE O(1). @private
     */
    _advance() {
        const mask = this._mask;
        if (this._job === 0) {
            // trigger a flip as soon as |back| >= |front| (bounds the reversal to the front's size).
            const front = this._s - this._F;
            const back = this._E - this._s;
            if (back > 0 && back >= front) {
                this._e0 = this._E;
                this._aggMid = this._bsum;
                this._bsum = this._ident;
                this._c = this._e0 - 1;
                this._revAcc = this._ident;
                this._job = 1;
            }
        }
        // One step of either phase, one element per step, through ONE shared combine x OP y:
        // REVERSE rebuilds [s, e0) right-to-left into suffix aggregates: x = the element, y = _revAcc.
        // MERGE folds the old front's aggregates into the new right boundary: x = _agg[p], y = _aggS2.
        // Why one copy, in place: two copies are over V8's 460-byte limit for inlining one function
        // in WindowFold (ADR 0023), whose step this one mirrors. Both column loads are int32, like the
        // accumulators: a uint32 of 2^31 or more can be a heap number in Maglev code.
        const job = this._job;               // read once: _finishReverse changes it
        if (job !== 0) {
            const rev = job === 1;
            const k = rev ? this._c : this._p;
            const i = k & mask;
            const x = rev ? this._val[i] | 0 : this._agg[i] | 0, y = rev ? this._revAcc : this._aggS2;
            const op = this._op;
            const a = (op === 0 ? x | y : op === 1 ? x & y : x ^ y); // OR, AND, XOR
            this._agg[i] = a;
            if (rev) {
                this._revAcc = a;
                this._c = k - 1;
                if (k - 1 < this._s) this._finishReverse();
            } else {
                this._p = k + 1;
                if (k + 1 >= this._m) this._job = 0;
            }
        }
        // an evict may have drained the old front while merging -> promote to a single stack.
        if (this._job === 2 && this._F >= this._m) this._job = 0;
    }

    /**
     * Reverse complete: the frozen [s, e0) segment is now a suffix stack rel e0. Promote the split
     * (the old back becomes the new front's newer half), then start the MERGE phase unless the old
     * front already drained (then it is already a single stack). @private
     */
    _finishReverse() {
        this._m = this._s;
        this._s = this._e0;
        this._aggS2 = this._aggMid;
        if (this._F < this._m) { this._job = 2; this._p = this._F; }
        else this._job = 0;
    }

    /**
     * Iterate live masks FRONT -> BACK (oldest -> newest), alloc-free. O(k) -- the documented
     * exception, EXCLUDED from the zero-alloc-per-op claims. A HOISTED callback keeps it
     * allocation-free. `index` is the position from the front (0 == oldest).
     * @param {(value:number, index:number, fold:WindowFoldUint32)=>void} fn
     */
    forEach(fn) {
        const val = this._val;
        const mask = this._mask;
        const F = this._F;
        const count = this._E - F;
        for (let i = 0; i < count; i++) fn(val[(F + i) & mask], i, this);
    }

    /**
     * Iterate live mask values FRONT -> BACK (oldest -> newest). O(k). The ONE documented
     * per-protocol ALLOCATOR (a {value, done} per step) -- kept OUT of the zero-alloc claims (use
     * forEach for the alloc-free scan).
     */
    *[Symbol.iterator]() {
        const val = this._val;
        const mask = this._mask;
        const F = this._F;
        const E = this._E;
        for (let i = F; i < E; i++) yield val[i & mask];
    }

    // ---- cold path only: throw builders (string concat lives here, off the hot body) ----

    /** @private */
    _badMask(mask) {
        // String(mask) -- NOT '+ mask' / a template literal: those THROW on a Symbol or BigInt, which
        // would turn a fail-closed reject into a different crash.
        throw new TypeError(
            '[lite-o1] WindowFoldUint32 mask must be a uint32 (an integer in [0, 2^32-1]), got ' + String(mask));
    }

    /** @private */
    _badCapacity(capacity) {
        throw new RangeError(
            '[lite-o1] WindowFoldUint32 capacity must be an integer in [1, 2^31], got ' + String(capacity));
    }

    /** @private */
    _badOp(op) {
        throw new RangeError(
            '[lite-o1] WindowFoldUint32 op must be one of "OR" | "AND" | "XOR", got ' + String(op));
    }

    /** @private */
    _full() {
        throw new RangeError('[lite-o1] WindowFoldUint32 full (capacity ' + this._cap + ')');
    }

    /** @private */
    _seqOverflow() {
        throw new RangeError('[lite-o1] WindowFoldUint32 position ceiling 2^53 reached; call clear() to reuse');
    }
}
