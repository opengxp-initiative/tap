import type { Signer } from '@opengxp/ink-format';
import { digestOf } from '@opengxp/kit';
import { syntheticProfile } from '../node-proxy/profile.ts';
import { signTransfer, checkTransfer } from '../../packages/intake/src/index.ts';
import { notice } from '../../packages/certificate/src/schema.ts';

export async function syntheticCertificate(issuer: Signer, publisher: Signer) {
  const { manifest } = await syntheticProfile();
  manifest.lane = 'B';
  const options = { dir: 'fixtures/synthetic-node', publisher: 'Synthetic publisher', licence: 'MIT' };
  const transfer = await signTransfer(options, manifest, publisher);
  const inventory = await checkTransfer(options, transfer, publisher.publicKey);
  const metrics = [{ name: 'Fixture match', value: 1, unit: 'cases', sampleSize: 1 }];
  const evidence = 'Example only';
  const input = {
    identity: { model: 'Fixture', version: '1', inventory },
    origin: { baseModel: 'Synthetic', publisher: options.publisher, licence: options.licence },
    trainingData: {
      sources: [{ source: 'Test generator', licence: 'MIT' }],
      syntheticDataUsed: true,
      method: 'Handwritten test',
    },
    intendedUse: {
      task: 'Exercise signing',
      inputSampleSpace: 'One example',
      limits: 'No inference',
      knownWeakSubgroups: [],
    },
    tests: {
      synthetic: true,
      metrics,
      testDataDescription: 'Fixture only',
      testDataDigest: digestOf('case'),
      resultsPerSubgroup: [{ subgroup: 'synthetic', metrics }],
      testedConfiguredItemId: inventory.configuredItemId,
      testHardwareAndSoftware: 'Synthetic node',
      evidenceDigest: digestOf(evidence),
    },
    threshold: { recommendedConfidenceThreshold: 0.75, belowThresholdBehavior: 'Manual review' },
    issue: {
      issuer: 'Synthetic QA',
      issuerKeyId: issuer.keyId,
      issuedAt: new Date().toISOString(),
      reviewDate: '2100-01-01T00:00:00Z',
      notice,
    },
  };
  return { input, transfer, options, evidence };
}
