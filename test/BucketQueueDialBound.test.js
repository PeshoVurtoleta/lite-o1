/**
 * @zakkster/lite-o1 -- BucketQueue as a Dial priority queue (node:test).
 *
 * Contract (ADR 0013): with edge weights <= k, the monotone cursor of a BucketQueue
 * advances by at most k per extractMin, and an extractMin EXAMINES at most k + 1
 * buckets (the cursor jump plus the landing bucket), so Dial's algorithm is exact and
 * its scan is bounded.
 *
 *   1. Dial on BucketQueue === 0-1 BFS on RingDeque === naive Dijkstra, weights {0,1}.
 *   2. Dial === naive Dijkstra for weights in [0|1, k], k in {2, 7, 64, 1000}.
 *   3. Per extractMin: cursor jump <= k AND buckets examined <= k + 1. The jump alone
 *      is not enough (a build that rescans from bucket 0 leaves the same cursor), so
 *      the examined count is measured too.
 *   4. Path pin: on a path whose every weight is k, every extract after the first has
 *      jump === k and examined === k + 1.
 *   5. Must-fail controls: path weights 2k checked against k trip the check, and a Dial
 *      with decreaseKey dropped disagrees with naive Dijkstra.
 *
 * TEST-ONLY: buckets examined are counted by replacing the instance's private `_bHead`
 * with a Proxy over the typed array whose get trap counts numeric-index reads (the set
 * trap writes through). Seeded xorshift only; no Math.random, no clock.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { BucketQueue, RingDeque } from '../O1.js';

function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
const INF = Infinity;

function graph(V, E, wlo, whi, seed) {
    const r = rng(seed);
    const adj = Array.from({ length: V }, () => []);
    for (let i = 1; i < V; i++) { const p = r() % i; adj[p].push([i, wlo + (r() % (whi - wlo + 1))]); }
    for (let e = 0; e < E; e++) { const a = r() % V, b = r() % V; adj[a].push([b, wlo + (r() % (whi - wlo + 1))]); }
    return adj;
}
function naive(adj, src) {
    const V = adj.length, d = new Array(V).fill(INF), done = new Array(V).fill(false); d[src] = 0;
    for (let it = 0; it < V; it++) {
        let u = -1; for (let i = 0; i < V; i++) if (!done[i] && d[i] < INF && (u < 0 || d[i] < d[u])) u = i;
        if (u < 0) break; done[u] = true;
        for (const [v, w] of adj[u]) if (d[u] + w < d[v]) d[v] = d[u] + w;
    }
    return d;
}
// Dial; stats (optional) = mkStats(k); pin = also count extracts off jump === k / examined === k + 1
function dial(adj, src, k, stats, useDecrease = true, pin = false) {
    const V = adj.length, d = new Array(V).fill(INF), done = new Array(V).fill(false);
    const q = new BucketQueue(V, V * Math.max(k, 1), V);
    let reads = 0;
    q._bHead = new Proxy(q._bHead, {
        get(t, p) { if (typeof p === 'string' && p.charCodeAt(0) >= 48 && p.charCodeAt(0) <= 57) reads++; return t[p]; },
        set(t, p, v) { t[p] = v; return true; },
    });
    d[src] = 0; q.insert(src, 0);
    let first = true;
    while (q.size > 0) {
        const before = q.cursor;
        reads = 0;
        const u = q.extractMin();
        const jump = q.cursor - before, exam = reads;
        if (stats) {
            stats.extracts++;
            if (!(jump <= stats.k)) stats.over++;
            if (!(exam <= stats.k + 1)) stats.overExam++;
            if (jump > stats.maxJump) stats.maxJump = jump;
            if (exam > stats.maxExam) stats.maxExam = exam;
            if (pin && !first && (jump !== stats.k || exam !== stats.k + 1)) stats.pinBad++;
        }
        first = false;
        done[u] = true;
        for (const [v, w] of adj[u]) {
            if (done[v]) continue;
            const nd = d[u] + w;
            if (nd < d[v]) {
                if (q.has(v)) { if (useDecrease) { q.decreaseKey(v, nd); d[v] = nd; } }
                else { q.insert(v, nd); d[v] = nd; }
            }
        }
    }
    return d;
}
const mkStats = (k) => ({ k, over: 0, overExam: 0, maxJump: 0, maxExam: 0, extracts: 0, pinBad: 0 });
function bfs01(adj, src) {
    const V = adj.length, d = new Array(V).fill(INF);
    let E = 0; for (const l of adj) E += l.length;
    const dq = new RingDeque(E + 2);
    d[src] = 0; dq.pushBack(src);
    while (dq.size > 0) {
        const u = dq.popFront();
        for (const [v, w] of adj[u]) if (d[u] + w < d[v]) { d[v] = d[u] + w; if (w === 0) dq.pushFront(v); else dq.pushBack(v); }
    }
    return d;
}
const path = (V, w) => Array.from({ length: V }, (_, i) => (i + 1 < V ? [[i + 1, w]] : []));

test('weights {0,1}: Dial === 0-1 BFS === naive Dijkstra, jump <= 1 and examined <= 2', () => {
    let ext = 0;
    for (let seed = 1; seed <= 150; seed++) {
        const V = 2 + (seed * 37) % 300, E = V * (1 + seed % 4);
        const adj = graph(V, E, 0, 1, seed);
        const want = naive(adj, 0), s = mkStats(1);
        assert.deepEqual(dial(adj, 0, 1, s), want, 'Dial seed=' + seed);
        assert.deepEqual(bfs01(adj, 0), want, '0-1 BFS seed=' + seed);
        assert.equal(s.over, 0, 'jump > 1 seed=' + seed);
        assert.equal(s.overExam, 0, 'examined > 2 seed=' + seed);
        ext += s.extracts;
    }
    assert.ok(ext > 5000, 'coverage floor: extracts ' + ext);
});

test('weights [0|1, k], k in {2,7,64,1000}: Dial === naive; jump <= k, examined <= k + 1', () => {
    let ext = 0, maxJ = 0;
    for (const k of [2, 7, 64, 1000]) for (const lo of [0, 1]) for (let seed = 1; seed <= 20; seed++) {
        const V = 2 + (seed * 53) % 250, E = V * (1 + seed % 3);
        const adj = graph(V, E, lo, k, seed * 31 + k);
        const s = mkStats(k);
        assert.deepEqual(dial(adj, 0, k, s), naive(adj, 0), 'k=' + k + ' lo=' + lo + ' seed=' + seed);
        assert.equal(s.over, 0, 'jump > k: k=' + k + ' seed=' + seed);
        assert.equal(s.overExam, 0, 'examined > k+1: k=' + k + ' seed=' + seed);
        ext += s.extracts; if (s.maxJump > maxJ) maxJ = s.maxJump;
    }
    assert.ok(ext > 5000, 'coverage floor: extracts ' + ext);
    assert.ok(maxJ > 7, 'coverage floor: some jump exceeded 7 (large-k graphs exercised): ' + maxJ);
});

for (const k of [2, 7, 64, 1000]) {
    test('path pin k=' + k + ': every extract after the first has jump === k and examined === k + 1', () => {
        const s = mkStats(k);
        dial(path(50, k), 0, k, s, true, true);
        assert.equal(s.extracts, 50);
        assert.equal(s.pinBad, 0, 'extracts off the pin');
        assert.equal(s.maxJump, k);
        assert.equal(s.maxExam, k + 1);
        assert.equal(s.over + s.overExam, 0);
    });
}

test('must-fail control: path weights 2k checked against k trip both the jump and the examined check', () => {
    for (const k of [2, 7, 64]) {
        const t = mkStats(k);   // bound k, but the path weights are 2k
        dial(path(50, 2 * k), 0, 2 * k, t);
        assert.ok(t.over > 0, 'jump check did not trip, k=' + k);
        assert.ok(t.overExam > 0, 'examined check did not trip, k=' + k);
    }
});

test('must-fail control: Dial with decreaseKey dropped disagrees with naive on some graphs', () => {
    let miss = 0;
    for (let seed = 1; seed <= 60; seed++) {
        const V = 2 + (seed * 53) % 250, adj = graph(V, V * 2, 1, 9, seed * 977);
        const got = dial(adj, 0, 9, null, false), want = naive(adj, 0);
        if (got.some((x, i) => x !== want[i])) miss++;
    }
    assert.ok(miss > 0, 'control agreed everywhere');
});
