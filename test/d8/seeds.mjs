// test/d8/seeds.mjs -- the seed choice of the pointer-compressed d8 lane
// (SPEC-A4 S5 / A-3; RNG seeds: SPEC-sampler-1140 R-10). Exports only: o1-pc.mjs
// (CUCKOO_PC_SEED and the RNG seeds) and cuckoo-nat.mjs (both CuckooMap seeds, one per
// process) run on them in d8, and test/D8Seeds.test.js checks the choice on Node, so a
// seed edit that quietly turns the lane into a no-op fails CI.
//
// On a pointer-compressed V8 a Smi is 31 bits: a value outside [-2^30, 2^30) in
// a field is a Double field (per MAP, not per instance), and passing it to a
// call V8 does not inline allocates a 12 B HeapNumber.
//
// CuckooMap(cap, seed) stores _seed = seed | 0 and _seed2 = _cuFmix32(seed ^
// 0x85ebca6b).
//   CUCKOO_PC_SEED  0x40000001: _seed 1073741825, _seed2 -1998157557 -- both
//     OUTSIDE the band (the smallest uint32 >= 2^30 with both out).
//   CUCKOO_SMI_SEED 0: _seed 0, _seed2 -881690865 -- both INSIDE the band (the
//     smallest uint32 with both in).
// RandomSet, AliasTable and Reservoir MIX the seed in the constructor: the stored
// RNG word is fmix32(seed ^ <class constant>), kept as int32 in all three, so the raw
// seed says nothing about the band. Each export below is the smallest seed >= 0x50000000
// whose STORED int32 word(s) are outside [-2^30, 2^30), i.e. the RNG state starts as a
// non-Smi on d8:
//   RANDOMSET_SEED 0x50000000: _s 1927644350.
//   ALIAS_SEED     0x50000001: _s -1086223892 (0x50000000 gives 858477967, a Smi: the
//     must-fail case of D8Seeds.test.js).
//   RESERVOIR_SEED 0x50000000: _a -1134549585 and _b 1701270190, both out.
export const CUCKOO_PC_SEED = 0x40000001;
export const CUCKOO_SMI_SEED = 0;
export const RANDOMSET_SEED = 0x50000000;
export const ALIAS_SEED = 0x50000001;
export const RESERVOIR_SEED = 0x50000000;
