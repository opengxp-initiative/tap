# Check a local AI installation

Tap checks a specific configuration and records observations. An operator supplies the engine, isolation, trust roots and evidence. Keep the node offline, restrict access to the gateway and mount the reviewed files read-only. Work from the repository root with Node.js 24 and the dependencies in the [quick start](../README.md#try-it).

Use `apps/cli/gxp-tap.mjs` as shown below or substitute `npm run --silent tap --`. Choose a new output name on each run. Keep the working directory private and separate from the model store. For clarity these examples use relative filenames. Provide private Ed25519 keys in protected PKCS#8 PEM files on the appropriate signing machines. Verify public keys through an independent channel. Never transfer signing keys to the inference node.

## Rehearse locally

```sh
mkdir -p var
apps/cli/gxp-tap.mjs rehearse --out var/example
```

The command creates a new private directory. It signs an inventory and an approval with separate temporary keys, starts a loopback fixture, collects IQ and OQ, then records an example gateway rule change and a synthetic Lane B certificate. It changes each file in a temporary copy and confirms startup refuses it. A restored copy must start and match the original identity and two replies. The command writes four Ink archives with their readable JSON documents, transfer and approval inputs and only public keys.

Expect **3** with eleven synthetic checks passed. OQ 10, 11, 12, 14 and 15 remain unavailable. Inspect `var/example/oq.json` for the specific limits. The R1 example records a declared change without claiming the rule was deployed. The two lanes have different configured-item IDs. No model loads. The example uses no timestamp service.

To recheck the transfer and, with the offline verifier available, the synthetic certificate, run the following commands. Expect exit **0** for the recheck and **3** for claimed time. Never use these locally generated public keys as operational trust roots.

```sh
apps/cli/gxp-tap.mjs intake check --dir fixtures/synthetic-node --publisher 'Synthetic publisher' \
  --licence MIT --transfer var/example/transfer.json --publisher-root var/example/publisher.pem \
  --out var/example/rechecked.json
apps/cli/gxp-tap.mjs cert verify var/example/certificate.ink --trust-root var/example/issuer.pem \
  --dir fixtures/synthetic-node --publisher 'Synthetic publisher' --licence MIT \
  --transfer var/example/task-transfer.json --publisher-root var/example/publisher.pem \
  --evidence var/example/measurements.txt
```

## 1. Check a transfer

The publisher starts from a [manifest input](../schemas/v0.1/manifest-input.v1.json). Resolve `baseDir` from the process working directory. File paths in the manifest are relative to that directory. Supply the actual runtime binary digest, driver, hardware, quantisation, template and decoding settings. A declared digest for a runtime or library does not establish that it is installed.

```sh
apps/cli/gxp-tap.mjs manifest build --config config.json --out manifest.json
apps/cli/gxp-tap.mjs intake sign --dir store --publisher 'Example publisher' --licence MIT \
  --manifest manifest.json --key publisher.key --out transfer.json
```

The receiver checks the signed inventory, publisher and expected licence against the quarantined bytes. Supply the trusted public key separately. Only the artifacts named by the manifest belong inside `store`.

```sh
apps/cli/gxp-tap.mjs intake check --dir store --publisher 'Example publisher' --licence MIT \
  --transfer transfer.json --publisher-root publisher.pem --out bom.json
```

The [model inventory](../schemas/v0.1/model-bom.v1.json) records the manifest, publisher key ID, licence, file sizes and digests. The configured-item ID is the digest of the canonical manifest. Compare it to the independently retained review record. The digest printed for `bom.json` covers the entire inventory and differs from the item ID.

* The intake gate accepts MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC and 0BSD. Independently review licensing and provenance.
* Weights must use the [supported Safetensors types](../packages/intake/src/tensors.ts). Tap checks the header, shapes, offsets and file extent. The header limit is 16 MiB. GGUF and ONNX can appear in older manifests. Quarantine refuses them until they have independent structural checks.
* Tokenizer and decoding files must be UTF-8 JSON objects. External templates must be UTF-8 `.txt` or `.jinja`. Sidecars are limited to 32 MiB each. Review template behavior and engine-specific settings separately. Disable remote code and custom loaders in the engine.
* Tap refuses archives, executable loaders, symlinks, hard links and extra files. Keep the directory immutable during inspection and use. The checks cannot prevent replacement after inspection.

## 2. Authorize a purpose

QA reviews the [approved models list](../schemas/v0.1/approved-models.json) and signs with a key distinct from the publisher. Use the reviewed ID for both `configuredItemId` and `manifestSha256`. Set `approvedByKeyId` to the key ID below. Record the reviewer, UTC approval and review dates and exact use cases. Keep only one entry per item.

```sh
apps/cli/gxp-tap.mjs key id --trust-root qa.pem
apps/cli/gxp-tap.mjs approval sign --input reviewed.json --key qa.key --out approved.json
```

Distribute the signed approval and trusted public keys separately. Replace the approval and restart the supervisor after a change or withdrawal. The supervisor checks the review deadline when calling the engine. Supply the latest list at startup and enforce revocation through the gateway as well.

## 3. Supervise a Lane A engine

Start the chosen engine separately in an isolated environment. Restrict its loopback port to the supervisor. Enforce the approved context limit without truncation. Disable prompt caches on disk, content logging, dumps, telemetry and automatic downloads. The operator must confirm which binary, weights, tokenizer, template and driver were actually loaded.

Set `TAP_ADMISSION` via a secret manager to a random gateway-only bearer value of 32–256 non-whitespace characters. Configure a separate `TAP_ENGINE_KEY` if the engine accepts a bearer key. Use a dedicated route for each approved purpose. The upstream gateway consumes individual admission tickets. Tap authenticates that gateway using the dedicated credential. Anyone holding it can submit prompts directly to this listener.

```sh
apps/cli/gxp-tap.mjs serve --dir store --publisher 'Example publisher' --licence MIT \
  --transfer transfer.json --publisher-root publisher.pem --manifest manifest.json \
  --approved approved.json --trust-root qa.pem --purpose extraction --runtime /opt/engine/server \
  --engine http://127.0.0.1:8090 --port 8080
```

Tap verifies the transfer, approval, use case, dates, installed files and local runtime binary before listening on `127.0.0.1`. The engine must expose `GET /v1/models` with exactly one entry in `data` whose `id` equals the configured-item ID. Its synchronous `POST /v1/chat/completions` must accept the manifest settings and return the same model ID, a single complete assistant answer with `finish_reason: "stop"` and consistent prompt, completion and total token counts. Engine errors and partial replies produce a generic failure. Test the specific engine and settings before use.

The supervisor provides two routes. All application responses carry `X-Tap-Configured-Item-Id`.

* `GET /v1/tap/identity` exposes the configured-item ID and engine mode. The service rechecks the engine's model listing. This is a local service claim.
* `POST /v1/chat/completions` expects the gateway bearer, JSON, `model` set to the configured-item ID, `stream` set to a boolean, and 1–64 text messages ending in a user message. The accepted roles are system, user and assistant. Optional `max_tokens` must equal the reviewed value. Tools, attachments and decoding overrides are refused. Requests are limited to 32 KiB. Tap conservatively counts UTF-8 content bytes against the context limit, reserving room for the maximum output. Template overhead and tokenization still require engine enforcement.

With `stream: true`, Tap buffers the full engine answer for validation. It then sends one assistant delta, an optional usage event for `stream_options: {"include_usage":true}` and `data: [DONE]`.

The node reports `synthetic: true` and `modelLoaded: false` for the bundled fixture, including when a mock engine serves its weights. Tap recognizes the fixture weight digest, synthetic quantization, the reserved runtime names and the `no-model` build marker. IQ and OQ reject contradictory identity claims. Either synthetic item marks an entire regression as synthetic. Certificates for these items must label their measurements synthetic. An unmarked configuration still requires independent confirmation of the engine, weights and execution.

For Pin, configure a text-only route without tools. Set the route's model ID to the exact `sha256:` configured-item ID from the trusted manifest and its output token limit to `decoding.maxTokens` (256 for the fixture). Pin's loop provider sends string content. Its Pi provider can send one text part such as `[{"type":"text","text":"Synthetic question"}]`. Tap normalizes that single part before counting UTF-8 bytes and forwarding. Multiple parts, mixed media and extra fields are refused. The bundled fixture accepts both forms.

## 4. Collect installation and operational evidence

Run installation qualification (IQ) on the installation with the same trusted inputs. Use only a trusted loopback service. The identity header cannot authenticate the service.

```sh
apps/cli/gxp-tap.mjs iq --dir store --publisher 'Example publisher' --licence MIT \
  --transfer transfer.json --publisher-root publisher.pem --manifest manifest.json \
  --approved approved.json --trust-root qa.pem --purpose extraction --runtime /opt/engine/server \
  --node http://127.0.0.1:8080 --out iq.json
```

IQ covers the signed inventory, approval and purpose, stored artifacts, binary digest and running service identity. A failed check stops collection. Retain the refusal code. Independently inspect hardware, drivers, the live process, ownership, read-only storage and network policy.

For operational qualification (OQ), set the authorized gateway credential and prepare `references.json` as a JSON array of 1–8 synthetic prompts of at most 4,096 characters each. Use an isolated test installation. The command sends valid requests, malformed options, missing and invalid credentials and a context overflow probe. Repeatability checks make two serial and four concurrent requests per prompt.

```sh
apps/cli/gxp-tap.mjs oq --manifest manifest.json --refset references.json \
  --node http://127.0.0.1:8080 --out oq.json
```

The 16 rows distinguish pass, fail, unavailable and not-run. OQ 3–8 and 13 cover identity, repeated text digests, context refusal and recovery, option refusals, response headers and bearer refusals. Add `--load-seconds 10` to opt into OQ 9 for 1–60 seconds at up to one batch of four requests per second. This uses the first reference after successful concurrency checks.

Gateway observations leave gaps. Test startup mutations on an isolated copy. Inspect resource exhaustion and recovery, privileges, isolation, gateway ticket expiration and logging, content retention, telemetry and restoration independently. A large context probe can exceed the HTTP body limit and stay unavailable. Identical replies establish text equality only. The report retains hashes instead of prompts and answers. Treat even hashes as private.

## 5. Assess a change

```sh
apps/cli/gxp-tap.mjs regress --prev before.json --next after.json --out change.json
```

For changes outside the manifest include `--change patch`, `replacement`, `gateway` or `concurrency` to select targeted R1 tests. Runtime, driver and firmware changes require at least R2 and full OQ. A different processor, accelerator configuration, model, template, tokenizer or decoding configuration requires R3 and renewed performance qualification for affected uses. A declaration cannot reduce the level required by a manifest difference.

To compare observations add all four arguments below using [saved reports](../README.md#replay-a-saved-report) and independently retained digests. Use `--set DIR` if they used a different frozen evaluation set.

```sh
apps/cli/gxp-tap.mjs regress --prev before.json --next after.json --out comparison.json \
  --baseline previous-run.json --expect-baseline "$PREVIOUS_DIGEST" \
  --candidate new-run.json --expect-candidate "$NEW_DIGEST"
```

Tap replays both reports and requires the same case set and corresponding item IDs. A changed or missing answer escalates to R3 even if the score stayed constant. A classification without observations records `not-run`. Identical answers can still be wrong.

## 6. Issue a Lane B task model certificate

Prepare a Lane B transfer and reviewed inventory using step 1. Use the [seven-section certificate schema](../schemas/v0.1/certificate-of-analysis.v1.json) and [synthetic example](../apps/cli/synthetic-certificate.ts). Include the inventory, origin, training data and licences, intended use and limits, overall and subgroup measurements, threshold policy and issuer. Use the exact responsibility notice from the schema. Identify synthetic results explicitly and describe any synthetic training data generation.

```sh
apps/cli/gxp-tap.mjs cert sign --dir store --publisher 'Example publisher' --licence MIT \
  --transfer transfer.json --publisher-root publisher.pem --input certificate.json \
  --evidence measurements.json --key issuer.key --out certificate.ink
apps/cli/gxp-tap.mjs cert verify certificate.ink --trust-root issuer.pem --expect-item "$REVIEWED_ID"
```

Signing rechecks the transfer and matches `tests.evidenceDigest` to the SHA-256 digest of the nonempty measurement file. Retain the file separately. The certificate embeds its digest only. Verification calls the offline Ink verifier on a private snapshot, checks the certificate profile, canonical document, signed subject, issuer and review dates, then compares the optional independently expected ID. This basic invocation reports `receiverComparison: "not-run"`.

### Compare an independently held transfer and measurement file

On the receiving machine supply the publisher-signed inventory, trusted publisher key, exact expected publisher and licence, local model directory and separately retained measurement file.

```sh
apps/cli/gxp-tap.mjs cert verify certificate.ink --trust-root issuer.pem --expect-item "$REVIEWED_ID" \
  --dir store --publisher 'Example publisher' --licence MIT \
  --transfer transfer.json --publisher-root publisher.pem --evidence measurements.json
```

Any one of these six comparison options requires all six. Tap verifies the publisher signature and rebuilds the inventory from the local files. It compares every inventory field to the certificate and checks the exact measurement file bytes, including whitespace. A mismatch or missing input stops verification. A match reports `receiverComparison: "matched"` and preserves any indeterminate Ink status. This checks possession of matching records. Independently assess the measurements, their provenance and any revocation before use.

## Evidence and exit codes

Use `--out record.json` for unsigned IQ, OQ and regression reports. To produce signed Ink records use `--key issuer.key --out record.ink`. IQ and OQ use Ink's `factory-qualification` record. Regression and the certificate use `configuration-baseline`. The signer authorizes the evidence policy, record and anchor. The profile provides no independent QA release signature or source-control change history. A valid signature can cover failed checks.

Without an independent timestamp, signing works offline and Ink verification reports indeterminate time (`TM-CLAIMED`). To timestamp when signing, add `--tsa tsa.json` only from an authorized signing environment. This explicitly sends a timestamp request over HTTPS containing the anchor signature digest and a nonce. The JSON must specify `endpoint`, `rootPem` and `expectedRoot` (the `sha256:` digest of the pinned self-signed CA in DER). The adapter needs OpenSSL with RFC 3161 support. Keep the inference node offline.

For verification set `GXP_INK_BIN` to a trusted absolute executable path or provide `gxp-ink` on `PATH`. Verify general records with `gxp-ink verify record.ink --trust-root issuer.pem --json`. Use the certificate command for the additional Tap checks. Obtain the expected public key independently of the archive.

| Exit | Meaning |
| --- | --- |
| 0 | Requested operation completed. Review the scope and recorded observations. |
| 1 | Refused input, failed probe or divergent answers. |
| 2 | Usage, configuration, file, schema or verifier error. |
| 3 | Indeterminate result, incomplete OQ coverage or unreachable service. |

Organisations retain responsibility for intended use, acceptance criteria, performance qualification and release.
