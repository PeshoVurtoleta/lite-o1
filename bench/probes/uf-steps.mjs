// A1 evidence probe: deterministic parent-pointer step counts for lite-o1's own UnionFind.
// UNTIMED (counts only, no clock, no quiet lock). Usage: node bench/probes/uf-steps.mjs [maxLog2]
//
// METHOD
// - "step" = one iteration of find()'s path-halving loop (one parent-pointer hop + one write).
//   union(a, b) runs two finds, so its steps are counted too. steps/op = total steps / public ops.
// - Counter A (the real code): O1.js UnionFind, its _parent swapped for a Proxy that counts WRITES.
//   find writes once per step; a successful union writes once (parent[rb] = ra). So
//   stepsA = writes - successful unions. O1.js is not modified.
// - Counter B (independent oracle): a plain re-implementation of the same algorithm (union by size +
//   path halving) with an explicit counter. A and B must agree EXACTLY, and B's final parent array
//   must equal a third run of the real UnionFind (no proxy) byte for byte, else the run is VOID.
// WORKLOADS (seeded xorshift32, seed 0x9e3779b1)
// - random: n ops alternating union(rand, rand) / find(rand), then n more of the same (2n ops).
// - deep-*: binomial build: for k = 0.., union(i, i + 2^k) for every i that is a multiple of 2^(k+1)
//           (both arguments are roots -> 0 steps, tree height reaches log2 n, the maximum union by size
//           allows), then n finds: deep-random = random nodes; deep-deepest-first = every node once,
//           in descending binomial depth popcount(i). n - 1 + n ops.
import { UnionFind } from '../../O1.js';

const maxLog2 = Number(process.argv[2] ?? 24);
const SIZES = [10, 16, 20, 24].filter((e) => e <= maxLog2);

function rng(seed) {
  let s = seed >>> 0;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
function logStar(n) { let k = 0; let x = n; while (x > 1) { x = Math.log2(x); k++; } return k; }

class RefUF {
  constructor(n) { this.p = new Uint32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; this.s = new Uint32Array(n).fill(1); this.steps = 0; this.maxFind = 0; }
  find(x) { const p = this.p; let k = 0; while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; k++; } this.steps += k; if (k > this.maxFind) this.maxFind = k; return x; }
  union(a, b) { let ra = this.find(a); let rb = this.find(b); if (ra === rb) return false; if (this.s[ra] < this.s[rb]) { const t = ra; ra = rb; rb = t; } this.p[rb] = ra; this.s[ra] += this.s[rb]; return true; }
}

function makeOps(kind, n) {
  // op stream as Uint32Array triples [code, a, b]; code 0 = union, 1 = find
  const r = rng(0x9e3779b1);
  const out = new Uint32Array(6 * n); let w = 0;
  const push = (c, a, b) => { out[w++] = c; out[w++] = a; out[w++] = b; };
  if (kind === 'random') {
    for (let i = 0; i < 2 * n; i++) {
      if ((i & 1) === 0) push(0, r() % n, r() % n); else push(1, r() % n, 0);
    }
  } else {
    for (let step = 1; step < n; step <<= 1) for (let i = 0; i + step < n; i += step << 1) push(0, i, i + step);
    if (kind === "deep-random") { for (let i = 0; i < n; i++) push(1, r() % n, 0); }
    else {
      // deep-deepest-first: node i sits at depth popcount(i) in the binomial tree; query every node
      // once, deepest first (ties: higher index first), so each find meets the tallest remaining path
      const pc = (x) => { let c = 0; while (x) { x &= x - 1; c++; } return c; };
      // counting sort by depth, descending; within a depth, descending index
      const cnt = new Uint32Array(34); for (let i = 0; i < n; i++) cnt[pc(i)]++;
      const start = new Uint32Array(34); for (let d = 32, acc = 0; d >= 0; d--) { start[d] = acc; acc += cnt[d]; }
      const idx = new Uint32Array(n); for (let i = n - 1; i >= 0; i--) idx[start[pc(i)]++] = i;
      for (let j = 0; j < n; j++) push(1, idx[j], 0);
    }
  }
  return out.subarray(0, w);
}

function runReal(n, ops, counted) {
  const uf = new UnionFind(n);
  let writes = 0;
  if (counted) {
    const raw = uf._parent;
    uf._parent = new Proxy(raw, { set(t, k, v) { writes++; t[k] = v; return true; } });
    uf._raw = raw;
  }
  let merges = 0;
  for (let i = 0; i < ops.length; i += 3) {
    if (ops[i] === 0) { if (uf.union(ops[i + 1], ops[i + 2])) merges++; } else uf.find(ops[i + 1]);
  }
  return { uf, steps: writes - merges, merges, parent: counted ? uf._raw : uf._parent };
}

const rows = [];
let ok = true;
for (const e of SIZES) {
  const n = 2 ** e;
  for (const kind of ['random', 'deep-random', 'deep-deepest-first']) {
    const ops = makeOps(kind, n);
    const nOps = ops.length / 3;
    const A = runReal(n, ops, true);
    const B = new RefUF(n);
    let mB = 0;
    for (let i = 0; i < ops.length; i += 3) { if (ops[i] === 0) { if (B.union(ops[i + 1], ops[i + 2])) mB++; } else B.find(ops[i + 1]); }
    const C = runReal(n, ops, false);
    const parityBC = Buffer.compare(Buffer.from(B.p.buffer), Buffer.from(C.parent.buffer)) === 0;
    const parityAC = Buffer.compare(Buffer.from(A.parent.buffer), Buffer.from(C.parent.buffer)) === 0;
    const agree = A.steps === B.steps && A.merges === mB;
    if (!(parityBC && parityAC && agree)) ok = false;
    rows.push({ n: `2^${e}`, log2n: e, logStar: logStar(n), kind, ops: nOps, steps: A.steps,
      stepsPerOp: (A.steps / nOps).toFixed(3), maxFind: B.maxFind, merges: A.merges, agree, parityBC, parityAC });
  }
}
// must-fail control: a counter that forgets union's own write must NOT agree with B (proves the check bites)
{
  const n = 2 ** 10; const ops = makeOps('random', n);
  const A = runReal(n, ops, true);
  const B = new RefUF(n); for (let i = 0; i < ops.length; i += 3) { if (ops[i] === 0) B.union(ops[i + 1], ops[i + 2]); else B.find(ops[i + 1]); }
  const broken = A.steps + A.merges; // the raw write count, not corrected for union's write
  const bites = broken !== B.steps;
  console.log(`control (raw writes must differ from oracle): ${bites ? 'REJECTED as expected' : 'NOT REJECTED -> VOID'}`);
  if (!bites) ok = false;
}
console.log(`node ${process.version}; seed 0x9e3779b1; ${new Date().toISOString()}`);
console.log('| n | log2 n | log* n | workload | ops | steps | steps/op | max steps in one find | A==B | parity |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.n} | ${r.log2n} | ${r.logStar} | ${r.kind} | ${r.ops} | ${r.steps} | ${r.stepsPerOp} | ${r.maxFind} | ${r.agree} | ${r.parityBC && r.parityAC} |`);
console.log(ok ? 'RESULT: VALID (counters agree, parity holds, control rejected)' : 'RESULT: VOID');
process.exitCode = ok ? 0 : 1;
