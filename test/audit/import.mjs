// test/audit/import.mjs -- import side-effect audit of O1.js (`npm run audit:import`).
// Proves the package.json `"sideEffects": false` claim with @zakkster/lite-utils import-audit:
// importing O1.js must leave no global, prototype, env, listener, builtin-export, handle or V8
// protector record (the LANE), and the audit must be able to fail (must-fail CONTROLS C0..C3).
// DETERMINISTIC verdict; node majors 24 / 26 / 27 only (the tool refuses any other major, which
// ends this runner NO-VERDICT, exit 2); young GCs during import are REPORTED only, never gated.
// NOT part of `npm test` and NOT part of `npm run verify`: it is its own script.
//
//   node test/audit/import.mjs              lane + must-fail controls C0/C1/C2/C3
//   node test/audit/import.mjs --lane-only  lane only (iteration)
//   node test/audit/import.mjs --runs N     tool runs per audit, integer 2..20 (default 2)
//   node test/audit/import.mjs --out DIR    keep the tool's raw evidence in DIR/<label>
//
// Exit: 2 NO-VERDICT (a failed precondition, a bad argument, the lane or a C0/C1/C2 control without
// a verdict, O1.js changed during the audit), else 1 (the lane is DIRTY, or a control did not hold),
// else 0. The LAST stdout line is always `VERDICT <CLEAN|DIRTY|CONTROL-FAILED|NO-VERDICT>`.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TIMEOUT_MS = 180000;
const RUNS_DEFAULT = 2;
const KNOWN_ARGS = '--lane-only, --runs N, --out DIR';
const KNOWN_OPTS = ['o1Path', 'toolPath', 'pkgPath'];

export const CLEAN = 'CLEAN';
export const DIRTY = 'DIRTY';
export const NO_VERDICT = 'NO-VERDICT';
export const CONTROL_FAILED = 'CONTROL-FAILED';
export const HELD = 'held';
export const FAILED = 'failed';

// ---- classifier (pure): the exit code AND the last stdout VERDICT line must agree ------------
// CLEAN = exit 0 + `VERDICT CLEAN`; DIRTY = exit 1 + `VERDICT DIRTY`; everything else (exit 2, a
// null code, no VERDICT line, an exit / word disagreement, any other word) is NO-VERDICT.
export function classify(code, stdout) {
    if (typeof stdout !== 'string') return NO_VERDICT;
    let last = null;
    for (const l of stdout.split('\n')) if (l.startsWith('VERDICT ')) last = l;
    if (code === 0 && last === 'VERDICT CLEAN') return CLEAN;
    if (code === 1 && last === 'VERDICT DIRTY') return DIRTY;
    return NO_VERDICT;
}

// ---- runner verdict (pure): lane verdict + control states + sha check -> { code, verdict } ---
// controls: one of HELD / FAILED / NO_VERDICT per control that ran (empty when skipped).
export function runnerVerdict(lane, controls, shaOk) {
    if (lane !== CLEAN && lane !== DIRTY) return { code: 2, verdict: NO_VERDICT };
    if (shaOk !== true || !Array.isArray(controls)) return { code: 2, verdict: NO_VERDICT };
    for (const c of controls) if (c !== HELD && c !== FAILED) return { code: 2, verdict: NO_VERDICT };
    if (lane === DIRTY) return { code: 1, verdict: DIRTY };
    if (controls.includes(FAILED)) return { code: 1, verdict: CONTROL_FAILED };
    return { code: 0, verdict: CLEAN };
}

class AuditFatal extends Error {}
function fatal(msg) { throw new AuditFatal(msg); }

function parseArgs(argv) {
    if (!Array.isArray(argv)) fatal('argv must be an array');
    let laneOnly = false, runs = null, out = null;
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--lane-only') {
            if (laneOnly) fatal('duplicate --lane-only');
            laneOnly = true;
        } else if (a === '--runs' || a === '--out') {
            const v = argv[++i];
            if (typeof v !== 'string' || v === '' || v.startsWith('-')) fatal(a + ' needs a value');
            if (a === '--runs') {
                if (runs !== null) fatal('duplicate --runs');
                if (!/^(?:[2-9]|1[0-9]|20)$/.test(v)) fatal('--runs must be an integer 2..20, got ' + JSON.stringify(v));
                runs = Number(v);
            } else {
                if (out !== null) fatal('duplicate --out');
                out = resolve(v);
            }
        } else {
            fatal('unknown argument ' + JSON.stringify(a) + ' (known: ' + KNOWN_ARGS + ')');
        }
    }
    return { laneOnly, runs: runs === null ? RUNS_DEFAULT : runs, out };
}

// ---- spawn one tool run (never throws; a spawn failure or a timeout is code null) ------------
function runTool(tool, args, cwd) {
    return new Promise((done) => {
        let out = '', err = '', over = false;
        const finish = (code) => { if (!over) { over = true; clearTimeout(timer); done({ code, out, err }); } };
        let child;
        try {
            child = spawn(tool, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        } catch (e) { done({ code: null, out: '', err: String(e) }); return; }
        const timer = setTimeout(() => {
            err += '\n[audit:import] timeout after ' + (TIMEOUT_MS / 1000) + 's';
            try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
            child.stdout.destroy(); child.stderr.destroy(); child.unref();
            finish(null);
        }, TIMEOUT_MS);
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('error', (e) => { err += '\n' + String(e); finish(null); });
        child.on('close', (code) => finish(typeof code === 'number' ? code : null));
    });
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const findingLines = (out) => out.split('\n').filter((l) => /^ {2}[GHELMP] \S/.test(l));
const reportedLines = (out) => out.split('\n').filter((l) => /^ {2}(baseline snapshot|young GCs)/.test(l));
// Why a run has no verdict: the tool's own `  NO-VERDICT -- <why>` stdout line(s) (a run that started)
// and the last 3 stderr lines (a refusal, a spawn failure, the outer timeout).
const whyNoVerdict = (r) => {
    const why = r.out.split('\n').filter((l) => /^ {2}NO-VERDICT -- /.test(l)).map((l) => l.trim());
    const e = r.err.trim();
    if (e !== '') why.push('stderr: ' + e.split('\n').slice(-3).join(' | '));
    return why.length === 0 ? ['no reason on stdout or stderr'] : why;
};
const namesId = (line, id) => line.split(/[^\w$]+/).includes(id);
const toolArgs = (runs, out, label, mod) => {
    const a = ['--node', process.execPath, '--runs', String(runs)];
    if (out !== null) a.push('--out', join(out, label));
    a.push(mod);
    return a;
};

// C0 has no appended line; C1 / C2 append ONE statement to a copy and need a G finding naming `id`.
const MUTANTS = [
    { tag: 'C0 COPY', dir: 'copy', label: 'c0-copy', line: null, want: CLEAN, id: null },
    { tag: 'C1 GLOBAL', dir: 'global', label: 'c1-global', line: 'globalThis.__liteO1 = 1;', want: DIRTY, id: '__liteO1' },
    { tag: 'C2 PROTO', dir: 'proto', label: 'c2-proto', line: 'Array.prototype.__x = 1;', want: DIRTY, id: '__x' },
];

// Pinned rows of the two pure functions: [exit code, stdout, classified] and [lane, controls, shaOk, exit, verdict].
const SELF_CLASSIFY = [
    [0, 'VERDICT CLEAN\n', CLEAN], [1, 'VERDICT DIRTY\n', DIRTY], [2, 'VERDICT NO-VERDICT\n', NO_VERDICT],
    [0, '', NO_VERDICT], [0, 'VERDICT DIRTY\n', NO_VERDICT], [1, 'VERDICT CLEAN\n', NO_VERDICT],
    [2, 'VERDICT CLEAN\n', NO_VERDICT], [null, 'VERDICT CLEAN\n', NO_VERDICT],
];
const SELF_VERDICT = [
    [CLEAN, [], true, 0, CLEAN], [CLEAN, [HELD, HELD, HELD, HELD], true, 0, CLEAN], [DIRTY, [], true, 1, DIRTY],
    [NO_VERDICT, [], true, 2, NO_VERDICT], [CLEAN, [HELD, FAILED], true, 1, CONTROL_FAILED],
    [CLEAN, [HELD, NO_VERDICT], true, 2, NO_VERDICT], [CLEAN, [FAILED, NO_VERDICT], true, 2, NO_VERDICT],
    [CLEAN, [HELD], false, 2, NO_VERDICT],
];

async function audit(argv, opts, st) {
    // ---- options of main() (only a scratch revert check passes any) + CLI ---------------------
    if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) fatal('main options must be a plain object');
    for (const k of Object.keys(opts)) {
        if (!KNOWN_OPTS.includes(k)) fatal('unknown main option ' + k + ' (known: ' + KNOWN_OPTS.join(', ') + ')');
        if (typeof opts[k] !== 'string' || opts[k] === '') fatal('main option ' + k + ' must be a non-empty string');
    }
    const o1Path = opts.o1Path === undefined ? join(ROOT, 'O1.js') : resolve(opts.o1Path);
    const toolPath = opts.toolPath === undefined ? join(ROOT, 'node_modules', '.bin', 'import-audit') : resolve(opts.toolPath);
    const pkgPath = opts.pkgPath === undefined ? join(ROOT, 'package.json') : resolve(opts.pkgPath);
    const { laneOnly, runs, out } = parseArgs(argv);
    st.runs = runs;

    // ---- self-check (fail closed): the two pure mappings are pinned before any tool runs ------
    for (const [code, text, want] of SELF_CLASSIFY) {
        if (classify(code, text) !== want) fatal('self-check: classify(' + code + ', ' + JSON.stringify(text) + ') is not ' + want);
    }
    for (const [lane, ctl, sha, code, verdict] of SELF_VERDICT) {
        const r = runnerVerdict(lane, ctl, sha);
        if (r.code !== code || r.verdict !== verdict) fatal('self-check: runnerVerdict(' + lane + ', [' + ctl.join(', ') + '], ' + sha + ') is not ' + code + ' ' + verdict);
    }

    // ---- preconditions (fail closed) ----------------------------------------------------------
    let pkg;
    try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); } catch (e) { fatal('package.json unreadable: ' + e.message); }
    if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg)) fatal('package.json is not an object');
    if (pkg.sideEffects !== false) fatal('package.json "sideEffects" is not false: the claim is not made, nothing to prove');
    if (!existsSync(toolPath)) fatal('missing ' + toolPath + ' (npm i -D @zakkster/lite-utils)');
    let src;
    try { src = readFileSync(o1Path); } catch (e) { fatal('O1.js unreadable: ' + e.message); }
    const shaBefore = sha256(src);
    const name = basename(o1Path);

    // ---- lane ---------------------------------------------------------------------------------
    const lr = await runTool(toolPath, toolArgs(runs, out, 'lane', o1Path), ROOT);
    const lane = classify(lr.code, lr.out);
    console.log('LANE ' + name + ' ' + lane + ' exit=' + lr.code);
    for (const l of reportedLines(lr.out)) console.log('    ' + l.trim());
    for (const l of findingLines(lr.out)) console.log('    ' + l.trim());
    if (lane === NO_VERDICT) for (const l of whyNoVerdict(lr)) console.log('    ' + l);

    // ---- controls (only after a CLEAN lane) ---------------------------------------------------
    const states = [];
    if (laneOnly) {
        console.log('CONTROLS skipped (--lane-only)');
    } else if (lane !== CLEAN) {
        console.log('CONTROLS skipped (lane not CLEAN)');
    } else {
        let dir = null;
        try {
            dir = mkdtempSync(join(tmpdir(), 'lite-o1-audit-'));
            writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
            const nl = src.length > 0 && src[src.length - 1] === 10 ? '' : '\n';
            for (const m of MUTANTS) {
                mkdirSync(join(dir, m.dir));
                writeFileSync(join(dir, m.dir, name), m.line === null ? src : Buffer.concat([src, Buffer.from(nl + m.line + '\n')]));
            }
            for (const m of MUTANTS) {
                const r = await runTool(toolPath, toolArgs(runs, out, m.label, join(dir, m.dir, name)), ROOT);
                const v = classify(r.code, r.out);
                const hit = m.id === null ? undefined : findingLines(r.out).find((l) => l.startsWith('  G ') && namesId(l, m.id));
                if (v === NO_VERDICT) {
                    states.push(NO_VERDICT);
                    console.log(m.tag + ' NO-VERDICT exit=' + r.code + ' ' + whyNoVerdict(r).join(' | '));
                } else if (v === m.want && (m.id === null || hit !== undefined)) {
                    states.push(HELD);
                    console.log(m.tag + ' held (' + v + ') exit=' + r.code + (hit === undefined ? '' : ' ' + hit.trim()));
                } else {
                    states.push(FAILED);
                    console.log(m.tag + ' FAILED classified=' + v + ' want=' + m.want + ' exit=' + r.code +
                        (v === m.want ? ' no G finding names ' + m.id : ''));
                    for (const l of findingLines(r.out)) console.log('    ' + l.trim());
                }
            }
        } finally {
            if (dir !== null) rmSync(dir, { recursive: true, force: true });
        }
        // C3 REFUSAL: `--runs 1` is refused by the tool -> exit 2, classified NO-VERDICT (never a pass).
        const r3 = await runTool(toolPath, ['--node', process.execPath, '--runs', '1', o1Path], ROOT);
        const v3 = classify(r3.code, r3.out);
        const ok3 = r3.code === 2 && v3 === NO_VERDICT;
        states.push(ok3 ? HELD : FAILED);
        console.log('C3 REFUSAL ' + (ok3 ? 'held (NO-VERDICT) exit=2 ' + r3.err.trim().split('\n')[0] :
            'FAILED classified=' + v3 + ' want=' + NO_VERDICT + ' exit=' + r3.code));
        console.log('CONTROLS SUMMARY runs=' + states.length + ' held=' + states.filter((s) => s === HELD).length +
            ' failed=' + states.filter((s) => s === FAILED).length + ' no-verdict=' + states.filter((s) => s === NO_VERDICT).length);
    }

    // ---- the audited file must be the file that was hashed before the lane --------------------
    let shaAfter = null;
    try { shaAfter = sha256(readFileSync(o1Path)); } catch (e) { fatal('O1.js unreadable after the audit: ' + e.message); }
    if (shaAfter !== shaBefore) fatal(name + ' changed during the audit (sha256 ' + shaBefore.slice(0, 8) + ' -> ' + shaAfter.slice(0, 8) + ')');
    return runnerVerdict(lane, states, true);
}

// main(argv, opts) -> exit code (never throws, never calls process.exit). The CLI passes no opts;
// o1Path / toolPath / pkgPath exist so a scratch revert check can point the runner at a mutant.
export async function main(argv = [], opts = {}) {
    const t0 = Date.now();
    const st = { runs: '?' };
    let res;
    try {
        res = await audit(argv, opts, st);
    } catch (e) {
        console.error('[audit:import] ' + (e instanceof AuditFatal ? e.message : 'unexpected: ' + (e && e.stack ? e.stack : String(e))));
        res = { code: 2, verdict: NO_VERDICT };
    }
    console.log('AUDIT ' + (res.code === 0 ? 'ok' : res.code === 1 ? 'FAIL' : 'NO-VERDICT') + ' exit=' + res.code +
        ' node=' + process.version + ' runs=' + st.runs + ' wall=' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
    console.log('VERDICT ' + res.verdict);
    return res.code;
}

// Run only as the entry script; a plain import (a reviewer calling classify) starts nothing.
function isEntry() {
    if (typeof process.argv[1] !== 'string') return false;
    try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}
if (isEntry()) process.exitCode = await main(process.argv.slice(2));
