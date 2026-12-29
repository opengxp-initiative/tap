import { z } from 'zod';

export const SPEC_VERSION = 'v0.1';
export const NAMESPACE = 'https://opengxp.net/schemas/tap';
export const schemaId = (name: string) => `${NAMESPACE}/${SPEC_VERSION}/${name}.json`;

export const nonEmpty = z.string().min(1);
export const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'must be sha256:<64 lowercase hex>');
/** Ink spec §9.1 key identifier format. */
export const keyId = z.string().regex(/^ed25519:[0-9a-f]{16}$/, 'must be ed25519:<16 lowercase hex>');
export const isoDateTime = z.string().datetime({ offset: true });

/** Safe relative path inside the model store: no leading slash, no `..`, no backslashes. */
export const storeRelPath = z
  .string()
  .min(1)
  .refine(p => !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..'), {
    message: 'must be a safe relative path within the model store',
  });

export const allowedWeightFormat = z.enum(['safetensors', 'gguf', 'onnx']);

/** Forbidden pickle / arbitrary-code extensions (TAP-INV-08). */
export const FORBIDDEN_WEIGHT_EXTENSIONS = ['.pkl', '.pickle', '.pt', '.pth', '.ckpt', '.joblib', '.bin'] as const;

/**
 * Eight-part Configured-Item Manifest (Whitepaper 4 §3, Plan §4.3, TAP-INV-07).
 * Changing any field in any of the eight parts changes the canonical SHA-256 configured-item identifier.
 */
export const configuredItemManifestSchema = z
  .strictObject({
    schemaVersion: z.literal('tap.configured-item/v1'),
    lane: z.enum(['A', 'B']),
    // Part 1: Weights
    weights: z
      .array(
        z.strictObject({
          path: storeRelPath,
          sha256: digest,
          bytes: z.number().int().nonnegative(),
          format: allowedWeightFormat,
        }),
      )
      .min(1),
    // Part 2: Quantisation
    quantization: z.strictObject({
      scheme: nonEmpty,
      tool: nonEmpty.optional(),
      toolVersion: nonEmpty.optional(),
      artifactSha256: digest.optional(),
    }),
    // Part 3: Tokenizer
    tokenizer: z
      .array(
        z.strictObject({
          path: storeRelPath,
          sha256: digest,
        }),
      )
      .min(1),
    // Part 4: Chat template (null permitted only in Lane B small static models)
    chatTemplate: z
      .strictObject({
        path: storeRelPath.optional(),
        sha256: digest,
      })
      .nullable(),
    // Part 5: Decoding parameters
    decoding: z.strictObject({
      temperature: z.number().min(0),
      topP: z.number().min(0).max(1).optional(),
      topK: z.number().int().min(0).optional(),
      seed: z.number().int().optional(),
      maxTokens: z.number().int().positive(),
      contextWindowTokens: z.number().int().positive(),
      stop: z.array(z.string()).optional(),
      configPath: storeRelPath.optional(),
      configSha256: digest,
    }),
    // Part 6: Runtime
    runtime: z.strictObject({
      name: nonEmpty,
      version: nonEmpty,
      buildId: nonEmpty,
      imageOrBinarySha256: digest,
    }),
    // Part 7: Driver and compute libraries
    driver: z.strictObject({
      name: nonEmpty,
      version: nonEmpty,
      libraries: z.array(
        z.strictObject({
          name: nonEmpty,
          version: nonEmpty,
          sha256: digest.optional(),
        }),
      ),
    }),
    // Part 8: Hardware
    hardware: z.strictObject({
      acceleratorModel: nonEmpty,
      acceleratorCount: z.number().int().nonnegative(),
      firmwareVersion: nonEmpty,
      cpuModel: nonEmpty,
    }),
  })
  .refine(m => m.lane === 'B' || m.chatTemplate !== null, {
    message: 'Lane A generative models must specify a chatTemplate digest',
    path: ['chatTemplate'],
  });

/** QA-signed approved models list (plan §4.3, TAP-INV-02). */
export const approvedModelsSchema = z.strictObject({
  schemaVersion: z.literal('tap.approved-models/v1'),
  approvedByKeyId: keyId,
  issuedAt: isoDateTime,
  items: z.array(
    z.strictObject({
      configuredItemId: digest,
      approvedAt: isoDateTime,
      approvedBy: nonEmpty,
      reviewDueAt: isoDateTime,
      useCases: z.array(nonEmpty).min(1),
      manifestSha256: digest,
    }),
  ),
});

export const tapManifestSchemas = {
  'configured-item-manifest': configuredItemManifestSchema,
  'approved-models': approvedModelsSchema,
} as const;

const parts = configuredItemManifestSchema.shape;
export const manifestInputSchema = z.strictObject({
  baseDir: nonEmpty,
  lane: parts.lane,
  weightFiles: z.array(z.strictObject({ path: storeRelPath, format: allowedWeightFormat })).min(1),
  quantization: parts.quantization,
  tokenizerFiles: z.array(storeRelPath).min(1),
  chatTemplatePath: storeRelPath.nullable(),
  decoding: parts.decoding.omit({ configSha256: true }).extend({ configPath: storeRelPath }),
  runtime: parts.runtime,
  driver: parts.driver,
  hardware: parts.hardware,
});

export type ConfiguredItemManifest = z.infer<typeof configuredItemManifestSchema>;
export type ApprovedModelsList = z.infer<typeof approvedModelsSchema>;
