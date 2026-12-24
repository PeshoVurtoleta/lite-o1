/**
 * D8 seed choice (A4 task 6; RNG seeds: SPEC-sampler-1140 R-10). The d8
 * pointer-compression lane (test/d8/) is only meaningful if its seeds really land
 * outside / inside V8's pointer-compressed Smi band [-2^30, 2^30). This test checks
 * the CHOICE on Node, so CI catches a seed edit that silently turns the lane into a
 * no-op.
 *
 * Expected values come from the spec (SPEC-A4 A-3): PC seed 0x40000001 gives _seed
 * 1073741825 and _seed2 -1998157557; SMI seed 0 gives 0 and -881690865. The RNG
 * classes mix their seed, so the rule is on the STORED int32 words: RandomSet /
 * AliasTable _s, Reservoir _a AND _b, each outside [-2^30, 2^30). Private fields are
 * read on purpose: the band property is about the stored representation, not a
 * public getter.
 *
 * Every export of seeds.mjs that is not CUCKOO_* needs a row in the RNG table below.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as seeds from './d8/seeds.mjs';
import { CuckooMap, RandomSet, AliasTable, Reservoir } from '../O1.js';

const LO = -(2 ** 30);
const HI = 2 ** 30;
/** True iff v lies inside the pointer-compressed Smi band [-2^30, 2^30). */
const inBand = (v) => v >= LO && v < HI;
/** True iff v is an int32 outside [-2^30, 2^30): a stored RNG word out of the PC Smi band. */
const rngOk = (v) => typeof v === 'number' && (v | 0) === v && !inBand(v);

test('band predicate has teeth (must-fail control)', () => {
    assert.equal(inBand(0), true);
    assert.equal(inBand(-881690865), true);
    assert.equal(inBand(1073741825), false);
    assert.equal(inBand(-1998157557), false);
    // PC check is "NOT inBand": a known in-band value must be rejected by it.
    assert.equal(!inBand(0), false);
    // RNG predicate: both edges of the band, then the uint32 form of an out-of-band word (not int32).
    assert.equal(rngOk(0), false);
    assert.equal(rngOk(LO), false);
    assert.equal(rngOk(HI - 1), false);
    assert.equal(rngOk(LO - 1), true);
    assert.equal(rngOk(HI), true);
    assert.equal(rngOk(-1086223892 >>> 0), false);
});

test('CUCKOO_PC_SEED: stored _seed and _seed2 are outside the PC Smi band', () => {
    assert.equal(seeds.CUCKOO_PC_SEED, 0x40000001);
    const m = new CuckooMap(16, seeds.CUCKOO_PC_SEED);
    assert.equal(m._seed, 1073741825);
    assert.equal(m._seed2, -1998157557);
    assert.equal(inBand(m._seed), false);
    assert.equal(inBand(m._seed2), false);
});

test('CUCKOO_SMI_SEED: stored _seed and _seed2 are inside the PC Smi band', () => {
    assert.equal(seeds.CUCKOO_SMI_SEED, 0);
    const m = new CuckooMap(16, seeds.CUCKOO_SMI_SEED);
    assert.equal(m._seed, 0);
    assert.equal(m._seed2, -881690865);
    assert.equal(inBand(m._seed), true);
    assert.equal(inBand(m._seed2), true);
});

/** MurmurHash3 fmix32, int32 out: this file's own copy, never the one in O1.js. */
function fmix32(h) {
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
    return (h ^ (h >>> 16)) | 0;
}

/**
 * One row per RNG seed export: `want(seed)` = the stored word(s) by the replica, `stored(seed)` =
 * the same private word(s) of a real instance, `out(words)` = "every word is an int32 outside the PC Smi band".
 */
const oneWord = (w) => w.length === 1 && rngOk(w[0]);
const twoWords = (w) => w.length === 2 && w.every(rngOk);
const RNG = {
    RANDOMSET_SEED: {
        want: (q) => [fmix32((q ^ 0x52616e64) | 0)],
        stored: (q) => [new RandomSet(8, 8, q)._s],
        out: oneWord,
    },
    ALIAS_SEED: {
        want: (q) => [fmix32((q ^ 0x416c6961) | 0)],
        stored: (q) => [new AliasTable([1, 2, 3], q)._s],
        out: oneWord,
    },
    RESERVOIR_SEED: {
        want: (q) => [fmix32((q ^ 0x52657376) | 0), fmix32((q ^ 0x6a09e667) | 0)],
        stored: (q) => { const r = new Reservoir(4, q); return [r._a, r._b]; },
        out: twoWords,
    },
};

// The start-word lane of test/SamplerGates.test.js (R-4 / R-7) checks the mixing itself over many
// seeds for RandomSet and AliasTable; here only the lane's chosen seeds and their band are checked.
test('RNG seeds: the STORED mixed word(s) equal the fmix32 replica and are outside the PC Smi band', () => {
    // every non-CUCKOO export has a row (a new seed export without one fails here)
    assert.deepEqual(Object.keys(seeds).filter((k) => !k.startsWith('CUCKOO_')).sort(), Object.keys(RNG).sort());
    for (const [name, c] of Object.entries(RNG)) {
        const got = c.stored(seeds[name]);
        assert.deepEqual(got, c.want(seeds[name]), name + ' stored ' + got.join(' / '));
        assert.equal(c.out(got), true, name + ' stored ' + got.join(' / ') + ' is not outside the band');
    }
});

test('RNG seeds: each is the smallest seed >= 0x50000000 with its stored word(s) outside the band', () => {
    for (const [name, c] of Object.entries(RNG)) {
        let q = 0x50000000;
        while (!c.out(c.want(q))) q++;
        assert.equal(seeds[name], q, name);
    }
});

test('RNG seed predicates reject in-band stored words (must-fail control)', () => {
    // AliasTable at 0x50000000: the raw seed is out of the band, the STORED word is a Smi.
    const at = RNG.ALIAS_SEED.stored(0x50000000);
    assert.deepEqual(at, [0x332b558f]);
    assert.equal(rngOk(0x50000000), true);
    assert.equal(RNG.ALIAS_SEED.out(at), false);
    // Reservoir needs BOTH words out: one in-band word, on either side, is rejected.
    assert.equal(twoWords([-1134549585, 1701270190]), true);
    assert.equal(twoWords([-1134549585, 5]), false);
    assert.equal(twoWords([5, 1701270190]), false);
    assert.equal(twoWords([undefined, undefined]), false);
});
