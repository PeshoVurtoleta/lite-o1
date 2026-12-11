/**
 * @zakkster/lite-o1 -- B8 qa: nested drainDue cases no other test pins (node:test); Q6 is a
 * non-nested level-1 throw companion of WheelDrainThrow T7 at the F = 72 setup.
 *
 * SPEC-B8 ADDENDUM A3 nested-guard contract: a nested drainDue throws a [lite-o1] RangeError
 * when it finds a timer due while the list / bucket being fired still has un-fired timers
 * (CoarseTimerWheel: including a coarser bucket due at the same tick); from that list's last
 * callback it drains normally; with nothing due it is a no-op; the outer remainder is restored
 * only when the RangeError leaves the callback.
 *
 * Shapes are copied from .handoff/plan/B8/b5r3-probe.mjs (sha256/8 fa5908f7); every fired list,
 * error identity and size was read from (or counted off the fired lists of) that probe run on O1.js 69c53ea5 (log
 * .handoff/evidence/B8/qa/probe-69c53ea5.log); Q4's advance() refusal and the
 * fireTimeOf(11) === F pins (Q4, Q6) restate the drain-before-advance contract (as
 * WheelDrainThrow T7 does). Nothing is derived from the build under test. The probe is not
 * imported.
 *
 * Teeth (B8 qa revert check, .handoff/evidence/B8/qa/mutants-r2.log): every test but Q1b TimerWheel fails on
 * at least one mutant of 69c53ea5 -- nested guard removed (per wheel), CoarseTimerWheel catch
 * without _restoreDrain, a CoarseTimerWheel guard that refuses every nested drainDue, and a
 * TimerWheel / HierarchicalTimerWheel guard that restores the outer remainder before throwing.
 * Q1b HierarchicalTimerWheel fails on an HTW guard that refuses every nested drainDue finding a
 * timer due; its TimerWheel twin is mutant-checked: mutant M16 (a two-edit TimerWheel depth
 * counter that refuses every nested drainDue) fails Q1b TimerWheel (8/9 pass; WheelDrainThrow 31/31
 * survives), evidence .handoff/archive/1.13.3/evidence/B8/qa/mutant-m16.log.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TimerWheel, HierarchicalTimerWheel, CoarseTimerWheel } from '../O1.js';

const litO1 = (e) => e instanceof Error && /^\[lite-o1]/.test(e.message);
const busy = (name) => (e) => e instanceof RangeError &&
    e.message.startsWith('[lite-o1] ' + name + ' drainDue() while an earlier drain is unfinished');

// Plain drain: every fired id, in order.
function drainAll(w) {
    const f = [];
    w.drainDue((id) => f.push(id));
    return f;
}

// ---- TimerWheel / HierarchicalTimerWheel: a CAUGHT nested RangeError leaves the outer drain going --

for (const [name, mk] of [
    ['TimerWheel', () => new TimerWheel(64, 16)],
    ['HierarchicalTimerWheel', () => new HierarchicalTimerWheel(64)],
]) {
    describe(name + ' nested drainDue, qa', () => {
        test('Q1 ' + name + ': a caught nested RangeError lets the outer drain go on, the new timer waits', () => {
            const w = mk();
            w.schedule(1, 0).schedule(2, 0).schedule(3, 0);
            const fired = [];
            let inner;
            w.drainDue((id) => {
                fired.push(id);
                if (id === 1) {
                    w.schedule(5, 0);
                    try { w.drainDue(() => fired.push('n')); } catch (e) { inner = e; fired.push('caught'); }
                }
            });
            assert.ok(busy(name)(inner), 'the nested call threw the [lite-o1] RangeError');
            assert.deepEqual(fired, [1, 'caught', 2, 3]);
            assert.equal(w.size, 1);
            assert.equal(w.has(5), true);
            assert.deepEqual(drainAll(w), [5]);
            assert.equal(w.size, 0);
            w.advance(1);
        });

        test('Q1b ' + name + ': a nested drainDue from the LAST callback drains normally', () => {
            const w = mk();
            w.schedule(1, 0).schedule(2, 0).schedule(3, 0);
            const fired = [];
            w.drainDue((id) => {
                fired.push(id);
                if (id === 3) { w.schedule(5, 0); w.drainDue((x) => fired.push('n' + x)); }
            });
            assert.deepEqual(fired, [1, 2, 3, 'n5']);
            assert.equal(w.size, 0);
            w.advance(1);
        });
    });
}

// ---- CoarseTimerWheel: a multi-level tick (level 0 and level 1 both due at F = 72) --------------

// Level-1 bucket {10, 11} and level-0 list {1, 2, 3}, all due at F = 72; wheel advanced to F.
const F = 72;
function ctwSetup() {
    const w = new CoarseTimerWheel(64);
    w.schedule(10, F).schedule(11, F);
    w.advance(20);
    w.schedule(1, F - 20).schedule(2, F - 20).schedule(3, F - 20);
    w.advance(F - 20);
    // Both levels due at F (F % 8 === 0 -> level 1 is due too); else every case below is single-level.
    assert.equal(w.now, F);
    assert.deepEqual([1, 2, 3, 10, 11].map((id) => w.fireTimeOf(id)), [F, F, F, F, F]);
    assert.equal(w.size, 5);
    return w;
}

describe('CoarseTimerWheel nested drainDue at a multi-level tick, qa', () => {
    test('Q2 (P1b) non-last level-0 callback, nothing scheduled: RangeError; next drain [2,3,10,11]', () => {
        const w = ctwSetup();
        const fired = [];
        assert.throws(() => w.drainDue((id) => {
            fired.push(id);
            if (id === 1) w.drainDue((x) => fired.push('n' + x));
        }), busy('CoarseTimerWheel'));
        assert.deepEqual(fired, [1]);
        assert.equal(w.size, 4);
        assert.throws(() => w.advance(1), litO1);
        assert.deepEqual(drainAll(w), [2, 3, 10, 11]);
        assert.equal(w.size, 0);
        w.advance(1);
    });

    test('Q3 (P6) last level-0 callback: the coarser bucket drains inside the nested call', () => {
        const w = ctwSetup();
        const fired = [];
        w.drainDue((id) => {
            fired.push(id);
            if (id === 3) w.drainDue((x) => fired.push('n' + x));
        });
        assert.deepEqual(fired, [1, 2, 3, 'n10', 'n11']);
        assert.deepEqual(drainAll(w), []);
        assert.equal(w.size, 0);
        w.advance(1);
    });

    test('Q4 non-last level-1 callback + schedule(5, 0): RangeError; next drain [5,11]', () => {
        const w = ctwSetup();
        const fired = [];
        assert.throws(() => w.drainDue((id) => {
            fired.push(id);
            if (id === 10) { w.schedule(5, 0); w.drainDue((x) => fired.push('n' + x)); }
        }), busy('CoarseTimerWheel'));
        assert.deepEqual(fired, [1, 2, 3, 10]);
        assert.equal(w.size, 2);
        assert.equal(w.fireTimeOf(11), F);
        assert.throws(() => w.advance(1), litO1);
        assert.deepEqual(drainAll(w), [5, 11]);
        assert.equal(w.size, 0);
        w.advance(1);
    });

    test('Q5 non-last level-1 callback, nothing scheduled: a no-op, the outer drain finishes', () => {
        const w = ctwSetup();
        const fired = [];
        w.drainDue((id) => {
            fired.push(id);
            if (id === 10) w.drainDue((x) => fired.push('n' + x));
        });
        assert.deepEqual(fired, [1, 2, 3, 10, 11]);
        assert.equal(w.size, 0);
        w.advance(1);
    });

    test('Q6 throw in level 1 with schedule(9, 0): new level-0 timer first, then the restored 11', () => {
        const w = ctwSetup();
        const boom = new Error('boom');
        const fired = [];
        let got;
        try {
            w.drainDue((id) => {
                fired.push(id);
                if (id === 10) { w.schedule(9, 0); throw boom; }
            });
        } catch (e) { got = e; }
        assert.equal(got, boom);
        assert.deepEqual(fired, [1, 2, 3, 10]);
        assert.equal(w.size, 2);
        assert.equal(w.fireTimeOf(11), F);
        assert.throws(() => w.advance(1), litO1);
        assert.deepEqual(drainAll(w), [9, 11]);
        assert.equal(w.size, 0);
        w.advance(1);
    });
});
