/**
 * @zakkster/lite-o1 -- WindowFold / WindowFoldUint32 per-op combine bound (node:test).
 *
 * Contract (ADR 0023 / ADR 0027, de-amortized two-stack flip): each op does <= 2 combines,
 * worst case, not amortized. This gate pins the exact maxima: push 2, evict 1 (tighter than
 * the ADRs' 2), WindowFoldUint32.query 2. Every query checked equals a naive refold.
 * Each flip step writes one _agg slot; writes are counted too, so an inlined step cannot hide.
 *
 * TEST-ONLY: combines are counted by wrapping the INSTANCE's private `_cmb` method.
 * WindowFold.query does NOT go through `_cmb` (its combine is inline, ADR 0023), so NO
 * query-combine count is claimed for WindowFold; only its query VALUE is checked.
 *
 * Scope: WindowFold SUM / MIN / MAX / PRODUCT and WindowFoldUint32 OR / AND / XOR at
 * W in {1,2,3,7,8,63,64,1023,1024}; fill-drain, steady and random scripts. The exact
 * maxima (push 2, evict 1, U32 query 2) are asserted SEPARATELY per class so one class
 * cannot cover for the other. Controls: a catch-up subclass (_advance twice) for BOTH
 * classes exceeds evict 1, and a classic two-stacks reference reaches W per evict.
 * Seeded xorshift only; no Math.random, no clock.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { WindowFold, WindowFoldUint32 } from '../O1.js';

function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
function instrument(inst) {
    const base = Object.getPrototypeOf(inst)._cmb;
    const c = { n: 0, w: 0 };
    inst._agg = new Proxy(inst._agg, { set(t, p, v) { c.w++; t[p] = v; return true; } });
    inst._cmb = function (x, y) { c.n++; return base.call(this, x, y); };
    return c;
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
            cnt.n = 0; cnt.w = 0;
            if (a === 'p') {
                const v = gen(r); wf.push(v); ref.push(v);
                if (cnt.n > out.push) out.push = cnt.n;
                assert.ok(cnt.n <= 2, Cls.name + '.' + op + ' W=' + W + ' push combines ' + cnt.n);
                assert.ok(cnt.w <= 1 && cnt.n === 1 + cnt.w, 'push: a flip step bypassed _cmb, steps ' + cnt.w);
            } else {
                wf.evict(); ref.shift();
                if (cnt.n > out.evict) out.evict = cnt.n;
                assert.ok(cnt.n <= 1, Cls.name + '.' + op + ' W=' + W + ' evict combines ' + cnt.n);
                assert.ok(cnt.w <= 1 && cnt.n === cnt.w, 'evict: a flip step bypassed _cmb, steps ' + cnt.w);
            }
            cnt.n = 0;
            const q = wf.query();
            if (cnt.n > out.query) out.query = cnt.n;
            if (isU32) assert.ok(cnt.n <= 2, 'U32 query combines ' + cnt.n);
            if (!sparse || out.ops % 13 === 0) {
                let want = IDENT[op]; for (const v of ref) want = OPS[op](want, v);
                assert.equal(q, want, Cls.name + '.' + op + ' W=' + W + ' seed=' + seed);
            }
            out.ops++;
        }
    }
    return out;
}

test('WindowFold SUM/MIN/MAX/PRODUCT: push <= 2, evict <= 1, query === naive; maxima EXACTLY 2 / 1', () => {
    const o = runClass(WindowFold, F64OPS, (r) => (r() % 2001) - 1000, false);
    assert.equal(o.push, 2, 'WindowFold max push combines');
    assert.equal(o.evict, 1, 'WindowFold max evict combines');
    assert.equal(o.query, 0, 'WindowFold query is inline: _cmb never called by query');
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
            for (let i = 0; i < W; i++) { c.n = 0; m.evict(); if (c.n > mx) mx = c.n; }
        }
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
