/**
 * @zakkster/lite-o1 -- wheel drainDue throw contract (B8) (node:test).
 *
 * TimerWheel / HierarchicalTimerWheel / CoarseTimerWheel share one contract when a drainDue
 * callback throws: the error propagates by identity, the throwing timer counts as fired, the
 * un-fired remainder is re-linked at the FRONT of its due list (ahead of any delay-0 schedule
 * made during the failed drain), advance() refuses until a re-drain, and a drainDue from
 * inside a callback (nested) is refused with a [lite-o1] RangeError while the outer drain
 * still has un-fired timers. Expected values come from the B8 SPEC / ASSERTIONS and the
 * r2-oracle option-A1 rows, never from the build under test (the golden was measured on the frozen 7141bfb build).
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TimerWheel, HierarchicalTimerWheel, CoarseTimerWheel } from '../O1.js';

const litO1 = (e) => e instanceof Error && /^\[lite-o1]/.test(e.message);

const WHEELS = [
    ['TimerWheel', () => new TimerWheel(16, 8)],
    ['HierarchicalTimerWheel', () => new HierarchicalTimerWheel(16)],
    ['CoarseTimerWheel', () => new CoarseTimerWheel(16)],
];

const hasv = (w, ids) => ids.map((i) => (w.has(i) ? 1 : 0)).join('');

// Three timers (1,2,3) due at tick 1, wheel advanced to tick 1.
function setup(mk) {
    const w = mk();
    w.schedule(1, 1).schedule(2, 1).schedule(3, 1);
    w.advance(1);
    return w;
}

// Drain firing into `fired`; throws `thrown` when the fired id equals `bad`.
function drain(w, fired, bad, thrown) {
    w.drainDue((id) => { fired.push(id); if (id === bad) throw thrown; });
}

// ---- fuzz (the r2-oracle fuzz, seeded 32-bit xorshift) ---------------------------------------
function xs(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; }; }
function fuzz(mk, seed, withThrows) {
    const rnd = xs(seed * 2654435761);
    const w = mk();
    const due = new Map();
    const trace = [];
    let wrong = 0;
    let thrown = 0, rem = 0;
    for (let step = 0; step < 300; step++) {
        const op = rnd() % 10;
        if (op < 4) {
            const id = rnd() % 16, d = rnd() % 6;
            if (!w.has(id)) { w.schedule(id, d); due.set(id, w.fireTimeOf ? w.fireTimeOf(id) : w.now + d); }
        } else if (op < 5) {
            const id = rnd() % 16; if (w.cancel(id)) due.delete(id);
        } else {
            const throwP = withThrows && rnd() % 8 === 0;
            const coin = rnd();
            let threw = false;
            try {
                w.drainDue((id) => {
                    trace.push(w.now * 16 + id);
                    if (due.get(id) !== w.now) wrong++;
                    due.delete(id);
                    if (throwP && (coin & 1)) { thrown++; threw = true; throw new Error('x'); }
                });
            } catch (e) { /* swallowed */ }
            // count drains whose throw left an un-fired remainder due at now
            if (threw) for (const [id, t] of due) if (t === w.now && w.has(id)) { rem++; break; }
            try { w.advance(1); } catch (e) { if (rnd() % 4 === 0) { w.clear(); due.clear(); } }
        }
    }
    let zombies = 0;
    for (const [id, t] of due) if (w.has(id) && t < w.now) zombies++;
    return { wrong, zombies, trace, thrown, rem };
}

// FNV-1a-32 over: per seed each trace value as decimal ASCII + ',', then ';' after each seed.
// `drop` = the global fire index to skip (-1 = none).
function digest(mk, drop) {
    let h = 0x811c9dc5, fires = 0, g = 0;
    const byte = (b) => { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; };
    for (let seed = 1; seed <= 200; seed++) {
        const t = fuzz(mk, seed, false).trace;
        for (let i = 0; i < t.length; i++) {
            if (g++ === drop) continue;
            fires++;
            const s = String(t[i]);
            for (let c = 0; c < s.length; c++) byte(s.charCodeAt(c));
            byte(0x2C);
        }
        byte(0x3B);
    }
    return { fires, hex: h.toString(16).padStart(8, '0') };
}
// Golden from the T0 run on the frozen 7141bfb build (identical on all three wheels).
const GOLD_FIRES = 19327;
const GOLD_HEX = 'd092f803';

for (const [name, mk] of WHEELS) {
    describe(name + ' drainDue throw contract', () => {
        test('T1 throw on the first of three: identity, remainder kept, re-drain fires it', () => {
            const boom = new Error('boom');
            const w = setup(mk);
            const fired = [];
            let caught;
            try { drain(w, fired, 1, boom); } catch (e) { caught = e; }
            assert.strictEqual(caught, boom);
            assert.deepEqual(fired, [1]);
            assert.equal(hasv(w, [2, 3]), '11');
            assert.equal(w.has(1), false);
            assert.equal(w.size, 2);
            assert.throws(() => w.advance(1), litO1);
            const f2 = [];
            drain(w, f2, -1);
            assert.deepEqual(f2, [2, 3]);
            assert.equal(w.size, 0);
            w.advance(1);
            // non-Error thrown values propagate by identity too
            for (const thrown of [Object.freeze({ k: 1 }), 42]) {
                const w2 = setup(mk);
                let c2, got = false;
                try { drain(w2, [], 1, thrown); } catch (e) { c2 = e; got = true; }
                assert.equal(got, true);
                assert.strictEqual(c2, thrown);
                assert.equal(w2.size, 2);
            }
        });

        test('T2 throw on the last of three: nothing to restore', () => {
            const boom = new Error('boom');
            const w = setup(mk);
            const fired = [];
            assert.throws(() => drain(w, fired, 3, boom), (e) => e === boom);
            assert.deepEqual(fired, [1, 2, 3]);
            assert.equal(w.size, 0);
            w.advance(1);
        });

        test('T3 delay-0 reschedule inside the throwing callback: remainder restored in FRONT', () => {
            const boom = new Error('boom');
            const w = setup(mk);
            const fired = [];
            assert.throws(() => w.drainDue((id, ww) => {
                fired.push(id);
                if (id === 1) { ww.schedule(9, 0); throw boom; }
            }), (e) => e === boom);
            assert.deepEqual(fired, [1]);
            const f2 = [];
            drain(w, f2, -1);
            assert.deepEqual(f2, [2, 3, 9]);
            assert.equal(w.size, 0);
        });

        test('T4 clear + repopulate inside a throwing callback', () => {
            const boom = new Error('boom');
            const w = setup(mk);
            assert.throws(() => w.drainDue((id, ww) => {
                ww.clear(); ww.schedule(4, 1); throw boom;
            }), (e) => e === boom);
            w.advance(1);
            const f = [];
            drain(w, f, -1);
            assert.deepEqual(f, [4]);
            assert.equal(w.size, 0);
        });

        test('T5 nested drainDue after schedule(5, 0): RangeError, outer remainder restored', () => {
            const w = setup(mk);
            const fired = [];
            let caught;
            try {
                w.drainDue((id, ww) => {
                    fired.push(id);
                    if (id === 1) { ww.schedule(5, 0); ww.drainDue((j) => fired.push('in' + j)); }
                });
            } catch (e) { caught = e; }
            assert.ok(caught instanceof RangeError);
            assert.ok(caught.message.startsWith('[lite-o1] ' + name + ' drainDue() while an earlier drain is unfinished'));
            assert.deepEqual(fired, [1]);
            const f2 = [];
            drain(w, f2, -1);
            assert.deepEqual(f2, [2, 3, 5]);
            assert.equal(hasv(w, [2, 3, 5]), '000');
            assert.equal(w.size, 0);
        });

        test('T6 nested no-op drain stays harmless', () => {
            const w = setup(mk);
            const fired = [];
            w.drainDue((id, ww) => { fired.push(id); if (id === 1) ww.drainDue((j) => fired.push('in' + j)); });
            assert.deepEqual(fired, [1, 2, 3]);
            assert.equal(w.size, 0);
        });

        test('T8 retention: 1000 throw / recover cycles leave nothing behind', () => {
            const w = mk();
            const boom = new Error('boom');
            for (let c = 0; c < 1000; c++) {
                w.schedule(1, 0).schedule(2, 0).schedule(3, 0);
                assert.throws(() => drain(w, [], 1, boom), (e) => e === boom);
                drain(w, [], -1);
                assert.equal(w.size, 0, 'size after cycle ' + c);
                assert.equal(hasv(w, [1, 2, 3]), '000', 'has after cycle ' + c);
                w.advance(1); // never throws
            }
        });

        test('T9 cancel / clear after a throw', () => {
            const boom = new Error('boom');
            const w = setup(mk);
            assert.throws(() => drain(w, [], 1, boom), (e) => e === boom);
            assert.equal(w.cancel(2), true);
            const f = [];
            drain(w, f, -1);
            assert.deepEqual(f, [3]);
            w.advance(1);
            const w2 = setup(mk);
            assert.throws(() => drain(w2, [], 1, boom), (e) => e === boom);
            w2.clear();
            assert.equal(w2.size, 0);
            w2.advance(1);
        });

        test('FUZZ with throws: wrong-tick 0, zombies 0 (200 seeds x 300 ops)', () => {
            let wrong = 0, zombies = 0, thrown = 0, rem = 0;
            for (let seed = 1; seed <= 200; seed++) {
                const f = fuzz(mk, seed, true);
                wrong += f.wrong; zombies += f.zombies; thrown += f.thrown; rem += f.rem;
            }
            assert.equal(wrong, 0);
            assert.equal(zombies, 0);
            assert.ok(thrown >= 800, 'throws reached: ' + thrown);
            assert.ok(rem >= 200, 'un-fired remainders at restore: ' + rem);
        });

        test('PARITY no-throw digest equals the golden; a dropped fire does not', () => {
            const d = digest(mk, -1);
            assert.equal(d.fires, GOLD_FIRES);
            assert.equal(d.hex, GOLD_HEX);
            // control: the same trace with one fire dropped must NOT match
            const c = digest(mk, 0);
            assert.equal(c.fires, GOLD_FIRES - 1);
            assert.notEqual(c.hex, GOLD_HEX);
        });
    });
}

describe('CoarseTimerWheel cross-level re-drain (finest-first, ADDENDUM A1)', () => {
    test('T7 cross-level: restored coarse remainder fires after a new level-0 timer; unreached bucket stays due', () => {
        const boom = new Error('boom');
        // Case 1: level-1 bucket throws, a level-0 delay-0 timer is scheduled during the failed drain.
        {
            const w = new CoarseTimerWheel(16);
            w.schedule(1, 100).schedule(2, 100).schedule(3, 100); // delay >= 64 -> level 1
            const F = w.fireTimeOf(1);
            assert.ok(F >= 100 && F % 8 === 0, 'F is a level-1 tick');
            assert.equal(w.fireTimeOf(3), F);
            w.advance(F - 5);
            w.schedule(4, 5); // level 0, also due at F
            assert.equal(w.fireTimeOf(4), F);
            w.advance(5);
            const fired = [];
            assert.throws(() => w.drainDue((id, ww) => {
                fired.push(id);
                if (id === 1) { ww.schedule(9, 0); throw boom; }
            }), (e) => e === boom);
            assert.deepEqual(fired, [4, 1]); // finest-first: level 0 then level 1
            assert.throws(() => w.advance(1), litO1);
            assert.equal(w.fireTimeOf(2), F);
            const f2 = [];
            drain(w, f2, -1);
            assert.deepEqual(f2, [9, 2, 3]); // new level-0 timer, then the restored level-1 remainder
            assert.equal(w.size, 0);
            w.advance(1);
        }
        // Case 2: level-0 throw, the level-1 bucket was never reached and stays due in place.
        {
            const w = new CoarseTimerWheel(16);
            w.schedule(1, 100).schedule(2, 100);
            const F = w.fireTimeOf(1);
            assert.equal(F % 8, 0);
            w.advance(F - 5);
            w.schedule(4, 5).schedule(5, 5).schedule(6, 5);
            w.advance(5);
            const fired = [];
            assert.throws(() => drain(w, fired, 4, boom), (e) => e === boom);
            assert.deepEqual(fired, [4]);
            assert.equal(w.fireTimeOf(1), F);
            assert.throws(() => w.advance(1), litO1);
            const f2 = [];
            drain(w, f2, -1);
            assert.deepEqual(f2, [5, 6, 1, 2]); // level-0 remainder, then the level-1 bucket
            assert.equal(w.size, 0);
        }
    });
});
