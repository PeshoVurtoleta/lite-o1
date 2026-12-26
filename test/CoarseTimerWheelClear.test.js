/**
 * @zakkster/lite-o1 -- CoarseTimerWheel clear() inside a drain callback (node:test).
 *
 * drainDue read the tick once and walked the levels with it. When a callback called clear()
 * (now becomes 0) and then scheduled, the walk went on with the OLD tick, and a NEW timer whose
 * bucket matched that tick at a coarser level fired in the same drain, early. The walk now
 * stops as soon as the tick has changed.
 *
 * The contract held here: a timer fires exactly once, at the tick fireTimeOf(id) reports right
 * after schedule(); that tick is >= now + delay and late by less than 8/62 of the delay; clear()
 * removes every timer and sets now to 0; a timer scheduled inside a callback, delay 0 included,
 * waits for a later drainDue. The must-fail controls run on a mutant made from the live O1.js
 * by removing the one statement of the fix. The pinned clear count of the randomized case was
 * read from one run of the fixed build; the grid count 1402 is the old-order count.
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CoarseTimerWheel } from '../O1.js';

const LIVE = fileURLToPath(new URL('../O1.js', import.meta.url));

// ---- the must-fail mutant ---------------------------------------------------------------------

let tmp = null;
let mutant = null;

async function loadMutant() {
    const src = readFileSync(LIVE, 'utf8');
    const cls = src.indexOf('export class CoarseTimerWheel {');
    assert.ok(cls >= 0, 'CoarseTimerWheel not found in ' + LIVE);
    const from = src.indexOf('\n    drainDue(fn) {\n', cls);
    assert.ok(from >= 0, 'CoarseTimerWheel.drainDue not found');
    const to = src.indexOf('\n    }\n', from);
    const body = src.slice(from, to);
    const stmt = /^([ \t]*)if \(this\._now !== now\) break;/gm;
    assert.equal((body.match(stmt) || []).length, 1,
        'the fix `if (this._now !== now) break;` is not (exactly once) in the LIVE drainDue: ' +
        'it is missing, so no control mutant can be made');
    tmp = mkdtempSync(join(tmpdir(), 'lite-o1-ctw-clear-'));
    const path = join(tmp, 'O1.mjs');
    writeFileSync(path, src.slice(0, from) + body.replace(stmt, '$1') + src.slice(to));
    return (await import(pathToFileURL(path).href)).CoarseTimerWheel;
}

const old = () => (mutant ??= loadMutant());

// ---- directed ---------------------------------------------------------------------------------

// Bring an empty wheel to tick `from`, file trigger id 1 there, and advance to tick `at`.
function reach(W, from, at) {
    const w = new W(8);
    w.advance(from);
    w.schedule(1, at - from);
    assert.equal(w.fireTimeOf(1), at, 'setup: the trigger is exact');
    w.advance(at - from);
    return w;
}

// Drain once; the trigger's callback does clear() and then `then(w)`. Returns what fired.
function drainAndClear(w, then) {
    const fired = [];
    w.drainDue((id) => {
        fired.push(id + '@' + w.now);
        if (id === 1) { w.clear(); then(w); }
    });
    return fired;
}

// Id 2 is the only timer left, at tick `delay`: it fires there, exactly once.
function firesOnceAt(w, delay) {
    const later = [];
    const f = (id) => { later.push(id + '@' + w.now); };
    assert.equal(w.size, 1);
    assert.equal(w.now, 0);
    assert.equal(w.fireTimeOf(2), delay);
    assert.equal(w.peekNext(), delay);
    w.drainDue(f);
    w.advance(delay);
    w.drainDue(f);
    w.drainDue(f);
    assert.deepEqual(later, ['2@' + delay]);
    assert.equal(w.size, 0);
}

// Nothing may fire early after the trigger's clear() + schedule.
function checkWaits(W, from, at, delay) {
    const w = reach(W, from, at);
    const fired = drainAndClear(w, () => w.schedule(2, delay));
    assert.deepEqual(fired, ['1@' + at], 'only the trigger fires');
    firesOnceAt(w, delay);
}

const EARLY = [
    ['tick 64, trigger in L0, new timer in L1', 1, 64, 64],
    ['tick 512 (four levels due), trigger in L0, new timer in L2', 449, 512, 512],
    ['tick 4096 (five levels due), trigger in L0, new timer in L3', 4033, 4096, 4096],
    ['tick 512, trigger in a coarser (L1) bucket, new timer in L2', 8, 512, 512],
    ['tick 4096, trigger in a coarser (L2) bucket, new timer in L3', 64, 4096, 4096],
];

// Ids 1, 3, 4 share the L0 bucket due at tick 64; id 1 fires first.
function sharedBucket(W) {
    const w = new W(8);
    w.advance(1);
    w.schedule(1, 63).schedule(3, 63).schedule(4, 63);
    w.advance(63);
    return w;
}

// clear(), schedule, then a nested drainDue, all inside the callback of id 1. With `zero`, id 3 is
// also re-scheduled with delay 0 after the clear.
function nested(W, zero) {
    const w = sharedBucket(W);
    const outer = [];
    const inner = [];
    const f = (id) => { inner.push(id + '@' + w.now); };
    w.drainDue((id) => {
        outer.push(id + '@' + w.now);
        if (id !== 1) return;
        w.clear();
        w.drainDue(f);                  // empty due buckets: a no-op
        assert.deepEqual(inner, []);
        if (zero) w.schedule(3, 0);
        w.schedule(2, 64);
        w.drainDue(f);                  // a later drainDue: the delay-0 timer may fire in it
    });
    return { w, outer, inner };
}

// Old tick 0: a delay-0 timer's callback clears and schedules every delay 1..1100. Returns the
// number of those that fired in the same drain, after running all of them out on their ticks.
function fromTickZero(W) {
    const w = new W(1101);
    let early = 0;
    w.schedule(0, 0);
    w.drainDue((id) => {
        if (id !== 0) { early++; return; }
        w.clear();
        for (let d = 1; d <= 1100; d++) w.schedule(d, d);
    });
    const at = new Map();
    for (let d = 1; d <= 1100; d++) if (w.has(d)) at.set(d, w.fireTimeOf(d));
    assert.equal(at.size + early, 1100);
    for (let g = 0; w.size > 0; g++) {
        assert.ok(g < 1100, 'a due timer never fires, size ' + w.size);
        w.advance(w.peekNext() - w.now);
        w.drainDue((id) => {
            assert.equal(at.get(id), w.now, 'id ' + id);
            at.delete(id);
        });
    }
    assert.equal(at.size, 0);
    return early;
}

// ---- grid -------------------------------------------------------------------------------------

// Old tick 1..1024 x new delay 1..1100: the number of pairs where the new timer fired in the
// same drain. One wheel, reset by clear().
function grid(W) {
    const w = new W(4);
    let delay = 0;
    let early = 0;
    const f = (id) => {
        if (id === 0) { w.clear(); w.schedule(1, delay); } else early++;
    };
    let bad = 0;
    for (let at = 1; at <= 1024; at++) {
        for (delay = 1; delay <= 1100; delay++) {
            w.clear();
            const left = at > 63 ? 63 : at;
            w.advance(at - left);
            w.schedule(0, left);
            w.advance(left);
            early = 0;
            w.drainDue(f);
            if (early !== 0) bad++;
        }
    }
    return bad;
}

// ---- randomized differential ------------------------------------------------------------------

// int32 xorshift32.
function rng(seed) {
    let s = seed | 0;
    return (n) => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return (s >>> 0) % n;
    };
}

// Against a Map of id -> fire tick. `coarseClears` counts the clear() calls made inside a callback
// at a tick where more than one level was due; `log` is every fire as id@tick.
function fuzz(W, clearInCallback) {
    const U = 16;
    const OPS = 30000;
    const op = rng(0x1B873593);
    const arg = rng(0x2545F491);
    const w = new W(U);
    const model = new Map();
    const log = [];
    let now = 0;
    let due = new Set();    // ids the current drain still owes
    let coarseClears = 0;

    const fail = (msg) => { throw new Error(msg + ' (now ' + now + ')'); };
    const span = [64, 512, 4096, 32768];
    const delay = () => arg(span[arg(span.length)]);
    const schedule = (id, d) => {
        const known = model.has(id);
        w.schedule(id, d);
        if (known) return;
        const at = w.fireTimeOf(id);
        const late = at - (now + d);
        if (late < 0 || (d === 0 ? late !== 0 : late * 62 >= 8 * d)) fail('fire tick ' + at + ' for delay ' + d);
        model.set(id, at);
    };
    const cancel = (id) => {
        if (w.cancel(id) !== model.delete(id)) fail('cancel(' + id + ') result differs');
        due.delete(id);
    };
    const clear = () => {
        w.clear();
        model.clear();
        due.clear();
        now = 0;
    };
    const check = () => {
        if (w.now !== now) fail('now ' + w.now);
        if (w.size !== model.size) fail('size ' + w.size + ' model ' + model.size);
        let next = -1;
        for (const at of model.values()) if (next === -1 || at < next) next = at;
        if (w.peekNext() !== next) fail('peekNext ' + w.peekNext() + ' model ' + next);
        for (let id = 0; id < U; id++) {
            const at = model.has(id) ? model.get(id) : -1;
            if (w.has(id) !== model.has(id) || w.fireTimeOf(id) !== at) fail('has / fireTimeOf(' + id + ')');
        }
    };
    const onFire = (id) => {
        if (!due.delete(id) || model.get(id) !== now) fail('unexpected fire of ' + id);
        model.delete(id);
        log.push(id + '@' + now);
        const r = op(100);
        if (r < 15 && clearInCallback) {
            const was = now;
            if (was > 0 && was % 8 === 0) coarseClears++;
            clear();
            // the old tick as a delay is what files a timer into a bucket the old walk visits.
            for (let k = 1 + arg(3); k > 0; k--) schedule(arg(U), arg(2) === 0 ? was : delay());
        } else if (r < 25) {
            cancel(arg(U));
        } else if (r < 50) {
            schedule(arg(U), delay());
        }
    };
    // Drain until nothing is due now (a callback may add a delay-0 timer: it waits one drain).
    const drain = () => {
        for (let round = 0; ; round++) {
            due = new Set();
            for (const [id, at] of model) if (at === now) due.add(id);
            const owed = due.size;
            const before = log.length;
            w.drainDue((id) => {
                if (log.length - before >= U) fail('more than ' + U + ' fires in one drain');
                onFire(id);
            });
            if (due.size !== 0) fail('not fired: ' + [...due].join(','));
            check();
            if (owed === 0) return;
            if (round >= 50) fail('due bucket never empties');
        }
    };
    // Jump at most `step` ticks, never past the next fire tick, and drain on arrival.
    const run = (step) => {
        drain();
        let k = step;
        for (const at of model.values()) if (at - now < k) k = at - now;
        w.advance(k);
        now += k;
        drain();
    };

    for (let n = 0; n < OPS; n++) {
        const r = op(100);
        if (r < 45) schedule(arg(U), delay());
        else if (r < 52) cancel(arg(U));
        else if (r < 54) clear();
        else run(1 + delay());
        check();
    }
    return { coarseClears, log };
}

const PINNED_COARSE_CLEARS = 719;

describe('CoarseTimerWheel clear() inside a drain callback', () => {
    after(() => { if (tmp !== null) rmSync(tmp, { recursive: true, force: true }); });

    for (const [name, from, at, delay] of EARLY) {
        test('nothing fires early: ' + name, () => checkWaits(CoarseTimerWheel, from, at, delay));
    }

    // regression pin: already held before the fix.
    test('clear() + schedule(id, 0) waits for the next drain', () => {
        const w = reach(CoarseTimerWheel, 1, 64);
        assert.deepEqual(drainAndClear(w, () => w.schedule(2, 0)), ['1@64']);
        assert.equal(w.size, 1);
        assert.equal(w.peekNext(), 0);
        const later = [];
        w.drainDue((id) => { later.push(id + '@' + w.now); });
        assert.deepEqual(later, ['2@0']);
        assert.equal(w.size, 0);
    });

    // regression pin: already held before the fix.
    test('clear() drops the timers pending in the coarser due buckets', () => {
        const w = new CoarseTimerWheel(8);
        w.schedule(2, 512).schedule(3, 512);        // L2 bucket due at 512
        w.advance(8);
        w.schedule(4, 504);                         // L1 bucket due at 512
        w.advance(441);
        w.schedule(1, 63);                          // L0 trigger
        w.advance(63);
        assert.deepEqual([2, 3, 4].map((id) => w.fireTimeOf(id)), [512, 512, 512]);
        assert.deepEqual(drainAndClear(w, () => {}), ['1@512']);
        assert.equal(w.size, 0);
        assert.equal(w.peekNext(), -1);
        assert.deepEqual([2, 3, 4].map((id) => w.has(id)), [false, false, false]);
    });

    // regression pin: a throw already ended the level walk.
    test('clear() + schedule + throw in one callback', () => {
        const w = sharedBucket(CoarseTimerWheel);
        const boom = new Error('boom');
        const fired = [];
        assert.throws(() => w.drainDue((id) => {
            fired.push(id + '@' + w.now);
            w.clear();
            w.schedule(2, 64);
            throw boom;
        }), (e) => e === boom);
        assert.deepEqual(fired, ['1@64']);
        assert.deepEqual([1, 3, 4].map((id) => w.has(id)), [false, false, false]);
        firesOnceAt(w, 64);
    });

    test('nested drainDue after clear(): empty due slots are a no-op', () => {
        const { w, outer, inner } = nested(CoarseTimerWheel, false);
        assert.deepEqual([outer, inner], [['1@64'], []]);
        firesOnceAt(w, 64);
    });

    // The delay-0 timer fires in the nested call (it is a later drainDue); delay 64 does not.
    test('nested drainDue after clear() fires only the delay-0 timer', () => {
        const { w, outer, inner } = nested(CoarseTimerWheel, true);
        assert.deepEqual([outer, inner], [['1@64'], ['3@0']]);
        firesOnceAt(w, 64);
    });

    // regression pin: old tick 0 needs no guard (no delay >= 1 is filed in a bucket 0).
    test('clear() at old tick 0, every delay 1..1100: nothing early', () => {
        assert.equal(fromTickZero(CoarseTimerWheel), 0);
    });

    test('grid: no new timer fires in the draining call', () => {
        assert.equal(grid(CoarseTimerWheel), 0);
    });

    test('randomized differential against a Map model (fixed seed)', () => {
        const { coarseClears } = fuzz(CoarseTimerWheel, true);
        assert.ok(coarseClears >= 100, 'coverage floor, got ' + coarseClears);
        assert.equal(coarseClears, PINNED_COARSE_CLEARS);
    });

    test('control: without the fix the tick-64 timer fires early', async () => {
        const W = await old();
        const w = reach(W, 1, 64);
        assert.deepEqual(drainAndClear(w, () => w.schedule(2, 64)), ['1@64', '2@0']);
        assert.equal(w.size, 0);
    });
    test('control: without the fix every directed early case fails', async () => {
        const W = await old();
        for (const [name, from, at, delay] of EARLY) {
            assert.throws(() => checkWaits(W, from, at, delay), /only the trigger fires/, name);
        }
    });
    test('control: without the fix the nested-drain cases fire early', async () => {
        const W = await old();
        assert.deepEqual(nested(W, false).outer, ['1@64', '2@0']);
        assert.deepEqual(nested(W, true).outer, ['1@64', '2@0']);
    });
    test('control: without the fix the grid counts exactly 1402', async () => {
        assert.equal(grid(await old()), 1402);
    });
    test('control: without the fix the randomized run diverges', async () => {
        const W = await old();
        assert.throws(() => fuzz(W, true), /^Error: unexpected fire of /);
    });

    test('old tick 0 is safe without the fix too', async () => {
        assert.equal(fromTickZero(await old()), 0);
    });
    test('with no clear() in a callback both builds give the same fire log', async () => {
        const a = fuzz(CoarseTimerWheel, false).log;
        const b = fuzz(await old(), false).log;
        assert.ok(a.length >= 1000, 'coverage floor, got ' + a.length);
        assert.deepEqual(a, b);
    });
});
