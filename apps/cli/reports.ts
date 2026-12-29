import { accessSync, constants, linkSync, lstatSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EvaluationMismatch, markdown, type Report } from '@opengxp/tap-eval';

export function prepareFile(path: string) {
  accessSync(dirname(path), constants.W_OK);
  if (lstatSync(path, { throwIfNoEntry: false })) throw new EvaluationMismatch('Output exists. Choose a new path.');
  return (bytes: string | Uint8Array) => {
    const stage = mkdtempSync(join(dirname(path), '.tap-report-'));
    const file = join(stage, 'record');
    try {
      writeFileSync(file, bytes, { mode: 0o600, flag: 'wx', flush: true });
      linkSync(file, path);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  };
}

export function prepareReport(json: string) {
  const summary = json.slice(0, -5) + '.md';
  accessSync(dirname(json), constants.W_OK);
  for (const path of [json, summary]) {
    if (lstatSync(path, { throwIfNoEntry: false })) throw new EvaluationMismatch('Output exists. Choose a new path.');
  }

  return (report: Report) => {
    const stage = mkdtempSync(join(dirname(json), '.tap-report-'));
    const data = join(stage, 'report.json');
    const view = join(stage, 'report.md');
    const options = { mode: 0o600, flag: 'wx', flush: true };
    try {
      writeFileSync(data, JSON.stringify(report, null, 2) + '\n', options);
      writeFileSync(view, markdown(report), options);

      // Link complete files without overwriting a competing run. Publish the replayable record first.
      linkSync(data, json);
      try {
        linkSync(view, summary);
      } catch (error) {
        const created = lstatSync(data, { bigint: true });
        const current = lstatSync(json, { bigint: true, throwIfNoEntry: false });
        if (current?.dev === created.dev && current.ino === created.ino) unlinkSync(json);
        throw error;
      }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  };
}
