import type { KeyObject } from 'node:crypto';
import { canonicalJson } from '@opengxp/kit';
import { keyIdOf, payloadOf, signEnvelope, verifyEnvelope, type Signer } from '@opengxp/ink-format';
import { approvedModelsSchema, keyId } from '@opengxp/tap-manifest';
import { z } from 'zod';

export class Refused extends Error {}

const envelope = z.strictObject({
  payload: z.base64(),
  payloadType: z.string(),
  signatures: z.array(z.strictObject({ keyid: keyId, sig: z.base64() })).length(1),
});
const approvalType = 'application/vnd.opengxp.tap.approved-models.v1+json';
export const transferType = 'application/vnd.opengxp.tap.model-bom.v1+json';

export function signDocument(document: unknown, type: string, signer: Signer) {
  return signEnvelope(Buffer.from(canonicalJson(document)), [signer], type);
}

export function authenticate(input: unknown, type: string, trusted: KeyObject) {
  const parsed = envelope.safeParse(input);
  if (
    !parsed.success ||
    parsed.data.payloadType !== type ||
    !verifyEnvelope(parsed.data, new Map([[keyIdOf(trusted), trusted]]))
  )
    throw new Refused('TAP_E_SIGNATURE');
  const bytes = payloadOf(parsed.data);
  const document: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!Buffer.from(canonicalJson(document)).equals(bytes)) throw new Refused('TAP_E_NONCANONICAL');
  return document;
}

export function signApproval(document: unknown, signer: Signer) {
  const list = approvedModelsSchema.parse(document);
  if (list.approvedByKeyId !== signer.keyId) throw new Refused('TAP_E_QA_KEY');
  return signDocument(list, approvalType, signer);
}

export function readApproval(input: unknown, trusted: KeyObject) {
  const list = approvedModelsSchema.parse(authenticate(input, approvalType, trusted));
  if (list.approvedByKeyId !== keyIdOf(trusted)) throw new Refused('TAP_E_QA_KEY');
  return list;
}
