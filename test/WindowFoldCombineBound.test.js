/**
 * @zakkster/lite-o1 -- WindowFold / WindowFoldUint32 per-op combine bound (node:test).
 *
 * Contract (ADR 0023 / ADR 0027, de-amortized two-stack flip): each op does <= 2 combines,
 * worst case, not amortized. This gate pins the exact maxima: push 2, evict 1 (tighter than
 * the ADRs' 2), query 2, for BOTH classes. Every query checked equals a naive refold.
 * Each flip step writes one _agg slot; the writes are counted too (`w`).
 *
 * TEST-ONLY: what is counted is OPERAND COERCIONS (`k`), so it does not matter whether a combine
 * is a method call or written in place. Proxies on _val / _agg and accessors on the accumulators
 * and _ident hand out a Cell whose Symbol.toPrimitive counts; stores unwrap it without counting.
 *   MIN / MAX  the compare coerces both operands and the select hands one Cell on: n = k / 2.
 *   others     a chain of j combines coerces j + 1 operands: n = k + raw - chains, where raw = 1
 *              for a U32 push (its mask is a plain number) and chains = 1 + w for a push, w for
 *              an evict, 1 for a query that returns a primitive (0 for a bare Cell: no combine).
 *
 * Scope: WindowFold SUM / MIN / MAX / PRODUCT and WindowFoldUint32 OR / AND / XOR at
 * W in {1,2,3,7,8,63,64,1023,1024}; fill-drain, steady and random scripts. The exact
 * maxima (push 2, evict 1, query 2) are asserted SEPARATELY per class so one class
 * cannot cover for the other. Controls: a catch-up subclass (_advance twice) for BOTH
 * classes exceeds evict 1, an evict with one extra in-place combine exceeds it too, and a
 * classic two-stacks reference reaches W per evict.
 * Seeded xorshift only; no Math.random, no clock.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { WindowFold, WindowFoldUint32 } from '../O1.js';

function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
// An operand that counts each time an operator coerces it.
class Cell {
    constructor(v, c) { this.v = v; this.c = c; }
    [Symbol.toPrimitive]() { this.c.k++; return this.v; }
}
const unwrap = (x) => (x instanceof Cell ? x.v : x);
const ACCS = ['_bsum', '_revAcc', '_aggMid', '_aggS2', '_ident'];
// k = operand coercions, w = writes to _agg; the caller resets both before each op.
function instrument(inst) {
    const c = { k: 0, w: 0 };
    const column = (ta, w) => new Proxy(ta, {
        get(t, p) { return new Cell(t[p], c); },
        set(t, p, v) { c.w += w; t[p] = unwrap(v); return true; },
    });
    for (const f of ['_val', '_agg']) assert.ok(ArrayBuffer.isView(inst[f]), f + ' is not a typed array (renamed?)');
    inst._val = column(inst._val, 0);
    inst._agg = column(inst._agg, 1);
    for (const f of ACCS) {
        let v = inst[f];
        assert.equal(typeof v, 'number', f + ' is not a number (renamed?)');
        Object.defineProperty(inst, f, { get() { return new Cell(v, c); }, set(x) { v = unwrap(x); } });
    }
    return c;
}
// Combines done since the last reset (formula in the header).
function combines(c, op, raw, chains) {
    return op === 'MIN' || op === 'MAX' ? c.k / 2 : c.k + raw - chains;
}

const WS = [1, 2, 3, 7, 8, 63, 64, 1023, 1024];
const F64OPS = { SUM: (a, b) => a + b, MIN: (a, b) => (a < b ? a : b), MAX: (a, b) => (a > b ? a : b), PRODUCT: (a, b) => a * b };
const U32OPS = { OR: (a, b) => (a | b) >>> 0, AND: (a, b) => (a & b) >>> 0, XOR: (a, b) => (a ^ b) >>> 0 };
const IDENT = { SUM: 0, MIN: Infinity, MAX: -Infinity, PRODUCT: 1, OR: 0, AND: 0xffffffff, XOR: 0 };

// 'p' / 'e' script: fill-drain cycles, steady full window, then random
function* script(W, seed) {
    const r = rng(seed);
    let live = 0;
    for (let cyc = 0; cyc < 4; cyc++) {
        while (live < W) { yield 'p'; live++; }
        while (live > 0) { yield 'e'; live--; }
    }
    while (live < W) { yield 'p'; live++; }
    for (let i = 0; i < 6 * W + 50; i++) { yield 'e'; yield 'p'; }
    for (let i = 0; i < 8 * W + 200; i++) {
        const push = live === 0 || (live < W && (r() & 1));
        if (push) { yield 'p'; live++; } else { yield 'e'; live--; }
    }
}

// Runs every (op, W, seed) of one class; returns the maxima and the op count.
function runClass(Cls, OPS, mk, isU32) {
    const out = { push: 0, evict: 0, query: 0, ops: 0 };
    for (const op of Object.keys(OPS)) for (const W of WS) for (const seed of (W >= 1023 ? [1] : [1, 2, 3])) {
        const r = rng(seed * 104729 + W);
        const gen = op === 'PRODUCT' ? (rr) => ((rr() & 1) ? 1 : -1) : mk;
        const wf = new Cls(W, op);
        const cnt = instrument(wf);
        const ref = [];
        const sparse = W >= 1023;   // naive refold is O(W): check every 13th op there
        for (const a of script(W, seed)) {
            cnt.k = 0; cnt.w = 0;
            if (a === 'p') {
                const v = gen(r); wf.push(v); ref.push(v);
                const n = combines(cnt, op, isU32 ? 1 : 0, 1 + cnt.w);
                if (n > out.push) out.push = n;
                assert.ok(n <= 2, Cls.name + '.' + op + ' W=' + W + ' push combines ' + n);
                assert.ok(cnt.w <= 1 && n === 1 + cnt.w, 'push: combines ' + n + ' != 1 + flip steps ' + cnt.w);
            } else {
                wf.evict(); ref.shift();
                const n = combines(cnt, op, 0, cnt.w);
                if (n > out.evict) out.evict = n;
                assert.ok(n <= 1, Cls.name + '.' + op + ' W=' + W + ' evict combines ' + n);
                assert.ok(cnt.w <= 1 && n === cnt.w, 'evict: combines ' + n + ' != flip steps ' + cnt.w);
            }
            cnt.k = 0;
            const res = wf.query();
            const nq = combines(cnt, op, 0, res instanceof Cell ? 0 : 1);
            const q = unwrap(res);
            if (nq > out.query) out.query = nq;
            assert.ok(nq <= 2, Cls.name + '.' + op + ' W=' + W + ' query combines ' + nq);
            if (!sparse || out.ops % 13 === 0) {
                let want = IDENT[op]; for (const v of ref) want = OPS[op](want, v);
                assert.equal(q, want, Cls.name + '.' + op + ' W=' + W + ' seed=' + seed);
            }
            out.ops++;
        }
    }
    return out;
}

test('WindowFold SUM/MIN/MAX/PRODUCT: push <= 2, evict <= 1, query <= 2, === naive; maxima EXACTLY 2 / 1 / 2', () => {
    const o = runClass(WindowFold, F64OPS, (r) => (r() % 2001) - 1000, false);
    assert.equal(o.push, 2, 'WindowFold max push combines');
    assert.equal(o.evict, 1, 'WindowFold max evict combines');
    assert.equal(o.query, 2, 'WindowFold max query combines');
    assert.ok(o.ops > 10000);
});

test('WindowFoldUint32 OR/AND/XOR: push <= 2, evict <= 1, query <= 2, === naive; maxima EXACTLY 2 / 1 / 2', () => {
    const o = runClass(WindowFoldUint32, U32OPS, (r) => r() >>> 0, true);
    assert.equal(o.push, 2, 'WindowFoldUint32 max push combines');
    assert.equal(o.evict, 1, 'WindowFoldUint32 max evict combines');
    assert.equal(o.query, 2, 'WindowFoldUint32 max query combines');
    assert.ok(o.ops > 10000);
});

// CONTROLS (same instrument() path): catch-up variants must exceed the evict bound
for (const [Cls, op, name] of [[WindowFold, 'SUM', 'WindowFold'], [WindowFoldUint32, 'XOR', 'WindowFoldUint32']]) {
    test('must-fail control: ' + name + ' catch-up (_advance x2) exceeds evict <= 1', () => {
        class CatchUp extends Cls { _advance() { super._advance(); super._advance(); } }
        const W = 64, m = new CatchUp(W, op), c = instrument(m);
        let mx = 0;
        for (let cyc = 0; cyc < 6; cyc++) {
            for (let i = 0; i < W; i++) m.push(i);
            for (let i = 0; i < W; i++) { c.k = 0; c.w = 0; m.evict(); mx = Math.max(mx, combines(c, op, 0, c.w)); }
        }
        assert.ok(mx > 1, 'control did not exceed 1: ' + mx);
    });
}

// CONTROLS: one harmless combine with _ident added to evict. The answers and the _agg writes stay
// the same, so only the coercion count can see it.
for (const [Cls, op, f] of [[WindowFold, 'SUM', F64OPS.SUM], [WindowFold, 'MIN', F64OPS.MIN], [WindowFoldUint32, 'XOR', U32OPS.XOR]]) {
    test('must-fail control: ' + Cls.name + ' ' + op + ' evict with one extra in-place combine exceeds evict <= 1', () => {
        class Extra extends Cls { evict() { super.evict(); this._bsum = f(this._bsum, this._ident); return this; } }
        const W = 64, m = new Extra(W, op), c = instrument(m), clean = new Cls(W, op);
        let mx = 0, mw = 0;
        for (let cyc = 0; cyc < 6; cyc++) {
            for (let i = 0; i < W; i++) { m.push(i); clean.push(i); }
            for (let i = 0; i < W; i++) {
                c.k = 0; c.w = 0; m.evict(); clean.evict();
                mx = Math.max(mx, combines(c, op, 0, c.w)); mw = Math.max(mw, c.w);
                assert.equal(unwrap(m.query()), clean.query(), 'the extra combine changed an answer');
            }
        }
        assert.equal(mw, 1, 'the control must not add a flip step');
        assert.ok(mx > 1, 'control did not exceed 1: ' + mx);
    });
}

// classic two-stacks reference: amortized flip on an empty front
class TwoStacks {
    constructor() { this.inV = []; this.inAgg = 0; this.outAgg = []; this.c = 0; }
    cmb(a, b) { this.c++; return a + b; }
    push(v) { this.inV.push(v); this.inAgg = this.cmb(this.inAgg, v); }
    evict() {
        if (this.outAgg.length === 0) {
            let acc = 0;
            for (let i = this.inV.length - 1; i >= 0; i--) { acc = this.cmb(this.inV[i], acc); this.outAgg.push(acc); }
            this.inV.length = 0; this.inAgg = 0;
        }
        this.outAgg.pop();
    }
}
for (const W of [64, 1024]) {
    test('must-fail control: two-stacks reference reaches W combines in one evict, W=' + W, () => {
        const t = new TwoStacks();
        let maxE = 0;
        for (let i = 0; i < W; i++) t.push(i);
        for (let i = 0; i < 4 * W; i++) { t.c = 0; t.evict(); if (t.c > maxE) maxE = t.c; t.push(i); }
        assert.ok(maxE >= W, 'two-stacks max per evict ' + maxE);
    });
}
