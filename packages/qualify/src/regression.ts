import { canonicalDigest } from '@opengxp/kit';
import { configuredItemIdOf, isSyntheticItem, type ConfiguredItemManifest } from '@opengxp/tap-manifest';
import type { Report } from '@opengxp/tap-eval';
import { Refused } from '../../intake/src/signatures.ts';

const targeted = { patch: [3, 4, 12], replacement: [3, 4], gateway: [12, 13], concurrency: [5, 9, 10] };
export function regress(
  prev: ConfiguredItemManifest,
  next: ConfiguredItemManifest,
  change?: string,
  reports?: [Report, Report],
) {
  const before = configuredItemIdOf(prev),
    after = configuredItemIdOf(next);
  const changed = (Object.keys(prev) as (keyof ConfiguredItemManifest)[]).filter(
    key => canonicalDigest(prev[key]) !== canonicalDigest(next[key]),
  );
  if (change !== undefined && !Object.hasOwn(targeted, change)) throw new Refused('TAP_E_CHANGE');
  if (!changed.length && !change) throw new Refused('TAP_E_NO_CHANGE');
  const differentHardware =
    changed.includes('hardware') &&
    ['acceleratorModel', 'acceleratorCount', 'cpuModel'].some(
      k => prev.hardware[k as keyof typeof prev.hardware] !== next.hardware[k as keyof typeof next.hardware],
    );
  let level = changed.length ? 'R2' : 'R1';
  if (differentHardware || changed.some(k => !['runtime', 'driver', 'hardware'].includes(k))) level = 'R3';
  const minimum = level;
  const differences: string[] = [];
  if (reports) {
    const [a, b] = reports;
    if (
      a.source === 'calibration' ||
      b.source === 'calibration' ||
      a.setDigest !== b.setDigest ||
      a.configuredItemId !== before ||
      b.configuredItemId !== after ||
      !a.n ||
      a.n !== b.n
    )
      throw new Refused('TAP_E_REFERENCE_IDENTITY');
    for (const [i, row] of a.rows.entries()) {
      const other = b.rows[i];
      if (
        row.id !== other.id ||
        row.answer == null ||
        other.answer == null ||
        canonicalDigest(row.answer) !== canonicalDigest(other.answer)
      )
        differences.push(row.id);
    }
    if (differences.length) level = 'R3';
  }
  return {
    schemaVersion: 'tap.regression/v1',
    synthetic: isSyntheticItem(prev) || isSyntheticItem(next),
    previousConfiguredItemId: before,
    configuredItemId: after,
    prev,
    next,
    declaredChange: change ?? null,
    changed,
    minimum,
    level,
    operationalTests:
      level === 'R1' ? targeted[change as keyof typeof targeted] : Array.from({ length: 16 }, (_, i) => i + 1),
    comparison: !reports ? 'not-run' : differences.length ? 'diverged' : 'identical',
    reportDigests: reports?.map(r => r.reportDigest) ?? [],
    setDigest: reports?.[0].setDigest ?? null,
    differences,
    limitation:
      'Minimum change response only. R3 requires renewed PQ for affected uses. Rebuild indexes after embedding model changes.',
  };
}
