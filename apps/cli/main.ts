import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve, join } from 'node:path';
import { configuredItemIdOf, configuredItemManifestSchema, isSyntheticItem } from '@opengxp/tap-manifest';
import { EvaluationMismatch, parseSet, evaluate, verifyReport, assertSource, type Report } from '@opengxp/tap-eval';
import { calibration, syntheticItem, runNode } from '../../packages/eval-runner/src/adapter.ts';
import { prepareReport } from './reports.ts';
import { runOperation, operations } from './operations.ts';
import { Refused } from '../../packages/intake/src/signatures.ts';
import { Unreachable } from '../../packages/qualify/src/gateway.ts';

const usage = `gxp-tap eval check
gxp-tap eval demo [--trap] --out FILE.json
gxp-tap eval run --manifest FILE (--responses FILE | --node http://127.0.0.1:PORT) --out FILE.json
gxp-tap eval verify --report FILE.json --expect-report sha256:HEX
Evaluation uses evals/v0.1 by default. Override with --set DIR containing cases.json and digest.txt.
Add --json for machine-readable evaluation summaries. Other commands already print JSON.
${operations}`;
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

function summary(report: Report) {
  const { source, setDigest, configuredItemId, reportDigest, n, passed, bothPass, groups } = report;
  console.log(
    JSON.stringify({
      source,
      synthetic: isSyntheticItem(report.manifest),
      setDigest,
      configuredItemId,
      reportDigest,
      n,
      passed,
      bothPass,
      groups,
    }),
  );
}
async function main() {
  if (process.argv[2] && process.argv[2] !== 'eval' && !process.argv.includes('--help'))
    return runOperation(process.argv.slice(2));
  const str = { type: 'string' } as const,
    bool = { type: 'boolean' } as const;
  const {
    values: v,
    positionals: a,
    tokens,
  } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      help: bool,
      json: bool,
      report: str,
      'expect-report': str,
      set: str,
      out: str,
      trap: bool,
      manifest: str,
      responses: str,
      node: str,
    },
  });
  if (v.help) {
    console.log(usage);
    return;
  }
  // parseArgs otherwise silently replaces a caller's pin or path with the last occurrence.
  const supplied = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.value === '' || supplied.has(token.name))
      throw new EvaluationMismatch('Supply one nonempty value for --' + token.name);
    supplied.add(token.name);
  }
  if (a.length !== 2 || a[0] !== 'eval' || !['demo', 'check', 'run', 'verify'].includes(a[1])) throw Error(usage);
  const folder = resolve(v.set ?? 'evals/v0.1');
  const set = parseSet(read(join(folder, 'cases.json')), readFileSync(join(folder, 'digest.txt'), 'utf8').trim());
  if (!v.json) {
    console.log('Set v0.1 · ' + set.cases.length + ' cases · ' + set.cases.length / 2 + ' EN/DE pairs');
    console.log('Set digest  ' + set.digest);
  }
  if (a[1] === 'verify') {
    if (!v.report || !v['expect-report'] || v.out || v.trap || v.node || v.responses || v.manifest) throw Error(usage);
    const replay = verifyReport(set, read(v.report), v['expect-report']);
    if (replay.passed < replay.n) process.exitCode = 1;
    if (v.json) return summary(replay);
    console.log('Report reproduced · ' + replay.source + ' · ' + replay.passed + '/' + replay.n + ' passed');
    if (replay.synthetic) console.log('Synthetic configuration · no model performance established');
    console.log('Recomputed from saved answers. Origin and model execution are not authenticated.');
    return;
  }
  if (v.report !== undefined || v['expect-report'] !== undefined) throw Error(usage);
  if (a[1] === 'check') {
    if (Object.keys(v).some(k => k !== 'set' && k !== 'json')) throw Error(usage);
    if (v.json)
      console.log(JSON.stringify({ setDigest: set.digest, n: set.cases.length, pairs: set.cases.length / 2 }));
    return;
  }
  const demo = a[1] === 'demo';
  if (
    !v.out?.endsWith('.json') ||
    (demo ? v.manifest || v.responses || v.node : !v.manifest || !!v.node === !!v.responses || v.trap)
  )
    throw Error(usage);
  const save = prepareReport(v.out);
  const manifest = demo ? (await syntheticItem()).manifest : configuredItemManifestSchema.parse(read(v.manifest!));
  const source = demo ? 'calibration' : v.node ? 'loopback' : 'import';
  assertSource(manifest, source);
  const id = configuredItemIdOf(manifest);
  if (!v.json) {
    console.log('Item        ' + id);
    console.log(
      demo
        ? 'Scorer calibration · synthetic answers · no model run'
        : isSyntheticItem(manifest)
          ? 'Synthetic configuration · no model performance established'
          : 'Scoring observations against the configured item',
    );
  }
  const answers = demo
    ? calibration(set.cases, id, !!v.trap)
    : v.node
      ? await runNode(v.node, set.cases, id)
      : read(v.responses!);
  const report = evaluate(set, manifest, answers, source);
  save(report);
  if (report.passed < report.n) process.exitCode = 1;
  if (v.json) return summary(report);
  for (const g of report.groups)
    console.log(
      g.family.padEnd(25) +
        g.language +
        '  ' +
        g.passed +
        '/' +
        g.n +
        '   Wilson 95%  ' +
        g.interval95.map(x => (100 * x).toFixed(1) + '%').join(' – '),
    );
  console.log(
    report.bothPass +
      '/' +
      report.n / 2 +
      ' pairs passed in both languages · ' +
      report.discordant.length +
      (report.discordant.length === 1 ? ' disagreement' : ' disagreements'),
  );
  for (const row of report.rows.filter(r => !r.passed).slice(0, 12))
    console.log(row.id + '   ' + row.problems.join(', '));
  console.log('Report      ' + report.reportDigest);
}
main().catch(e => {
  if (e instanceof Refused || e instanceof Unreachable) {
    console.error(e instanceof Refused ? e.message : 'TAP_E_GATEWAY_UNAVAILABLE');
    process.exitCode = e instanceof Refused ? 1 : 3;
    return;
  }
  if (e instanceof EvaluationMismatch || e.message === usage) console.error(e.message);
  else if (e.code === 'EEXIST') console.error('Output exists. Choose a new path.');
  else if (process.argv[2] === 'eval')
    console.error('Evaluation stopped. Check input files, set pin, configuration, gateway and response identity.');
  else console.error('Tap stopped. Check the command, schemas, keys, local files and verifier. See --help.');
  process.exitCode = 2;
});
