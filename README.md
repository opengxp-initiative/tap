<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/tap-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="brand/tap-logo-light.svg">
    <img src="brand/tap-logo-light.svg" alt="Tap" width="214">
  </picture>

  <h1>Test a local AI configuration on GxP tasks</h1>
  <p>96 synthetic cases in English and German. One digest for the configuration under test.</p>
  <p><strong>Developer preview · Evaluation set v0.1 · Whitepaper v0.3 · Apache-2.0</strong></p>
  <p><a href="#try-it">Try it</a> · <a href="evals/v0.1">Evaluation set</a> · <a href="https://www.opengxp.net/whitepapers/running-and-qualifying-ai-models/">Whitepaper</a> · <a href="ROADMAP.md">Roadmap</a></p>
</div>

---

**Tap** helps a quality team answer two questions. Which model configuration produced these answers? Which errors would a headline score hide? Run the reference answers, inject one wrong expiry date and inspect exactly which task, language and field changed.

[![Catch an invented expiry date in Tap. Open the video player.](docs/demo/preview.gif)](https://www.opengxp.net/tap/#demo)

**[Watch the Tap demo](https://www.opengxp.net/tap/#demo)** · [Transcript](docs/demo/README.md#transcript) · [Run it locally](docs/demo/README.md#reproduce-the-run) · [Developer preview](https://www.opengxp.net/developers/#tap)

## Try it

Use Node.js 24.22.1 and npm. If you already have a checkout, start at `npm ci` in the repository root. This checkout includes the synthetic data, tiny fixture files and pinned Ink kit. The controls below need no sibling repository, model or credentials.

```sh
git clone https://github.com/opengxp-initiative/tap.git
cd tap
npm ci --include=optional --ignore-scripts
npm run ink:check
npm run tap -- eval check
npm run tap -- eval demo --out calibration.json
npm run tap -- eval demo --trap --out trap.json
```

The first control passes all 48 English–German pairs. The last command deliberately exits **1**. One answer invents a product expiry from a crate label. Search for `ext-en-0042` and `INVENTED:expiry` in `trap.md`. These are **scorer checks**. They measure no model.

## Rehearse node startup

```sh
npm run qualify
```

Tap starts a temporary loopback server and compares the fixture files against known digests. It exercises missing access, configuration changes, malformed requests, overflow and recovery. The result includes the configured-item ID and the number of serial and concurrent probes. Expect `synthetic: true`, `modelLoaded: false` and `containerChecks: "not-run"` in the local result.

The [private container rehearsal](deploy/README.md) runs the same probes against a persistent fixture and inspects its mounts, privileges and network interfaces. Both profiles return a fixed synthetic reply. They establish no inference performance, operating qualification or release decision.

## Check an installation and issue evidence

The [operator guide](docs/controls.md) covers publisher-signed Safetensors intake, a separate QA approval, serving an existing local engine, installation and operational probes, change classification and signed task model certificates. Use `npm run tap -- --help` for the exact arguments.

Try the entire evidence workflow with disposable test keys in a new directory.

```sh
mkdir -p var
npm run --silent tap -- rehearse --out var/first-run
```

Expect exit **3**. The rehearsal records 11 synthetic passes and five missing host checks. Inspect `var/first-run/oq.json` and `var/first-run/certificate.json` alongside the four signed `.ink` files. The generated public keys and example measurements are for testing only. An intact Ink signature binds a record to a key. Review the issuer, observations and limitations separately.

## Score your own observations

Supply a [configured-item manifest](schemas/v0.1/configured-item-manifest.json) and a JSON array of objects with `id`, `configuredItemId` and `answer`. The ID must match the canonical digest of that manifest for every case. See the [case guide](evals/v0.1) for the answer format.

```sh
npm run tap -- eval run --manifest manifest.json --responses responses.json --out results.json
```

For a local gateway replace `--responses responses.json` with `--node http://127.0.0.1:8080`. The adapter posts the prompt to `/v1/chat/completions`, refuses redirects and checks `X-Tap-Configured-Item-Id` on each response. Supply the optional `TAP_ADMISSION` bearer credential through your secret manager. Use only a trusted gateway. A matching header alone cannot authenticate the service.

The synchronous gateway must return HTTP 200 for every prompt. Other statuses, including partial responses, stop the run. A malformed completion, error, refusal, tool request or unfinished answer inside a matching HTTP 200 response counts as a failed case.

Use new filenames for each run. Keep reports private. JSON retains answers, the manifest, case and report digests, hardware, and per-case findings. Markdown shows the paired results and Wilson intervals by task and language. Exit **0** means all cases passed, **1** means at least one failed, and **2** means the run could not complete. A missing observation counts as a failure.

Choose a private output directory on a filesystem that supports hard links. Tap writes and flushes both files in a private staging directory, then publishes each complete file without replacing existing reports. An interruption between the two links can leave JSON alone. Preserve that record and use new names for a retry. Remove leftover `.tap-report-*` directories only after checking no writer is active.

## Replay a saved report

Keep the printed report digest in an independent review record. On another machine with the same case set, set `EXPECTED_REPORT` to that retained `sha256:…` value and run the following command.

Supply each path, gateway or digest option once with a nonempty value. Tap stops if a later option could override the reviewer's choice.

```sh
npm run tap -- eval verify --report results.json --expect-report "$EXPECTED_REPORT"
```

Tap reconstructs the scores, paired findings, missing observations and intervals from the JSON answers. It compares every field and the independent digest. An intact report with failed cases still exits **1**. A mismatch stops the replay with **2**. The Markdown is a convenience view outside this check.

Add `--json` to an evaluation command for a machine-readable summary. Use `npm run --silent tap --` to suppress the npm preamble. The summary leaves the answers in the private report.

Tap refuses the reserved calibration runtime in observation mode. Anyone with the answer key could still copy it into a new submission. Replay establishes consistency with a retained report. Establish provenance separately with access controls and an independently witnessed run.

An imported or loopback observation against a synthetic configuration now includes `synthetic: true` in the hashed report. Earlier mock reports that lack this field fail replay. Preserve those reports and repeat the synthetic run under new filenames. The calibration and ordinary model report formats are unchanged.

## Scope and next steps

The [manifest library](packages/manifest) identifies weights, quantisation, tokenizer, chat template, decoding, runtime, driver libraries and hardware. Its startup check rehashes store artifacts and checks approval dates and identity. Give each template and decoding config a store path. A digest without a path must match an artifact rehashed during the same startup check, as with a template embedded in a model file. This checks the file bytes. Confirm separately which settings the runtime loads. The caller must supply an authenticated approval list and an immutable store. The runner scores declared observations and does not attest to the machine that produced them.

Manifest creation and startup compare file identity, size and timestamps across the scan. These checks detect ordinary changes during hashing. Keep the store read-only through model loading and operation because the scan cannot prevent a later replacement.

The [roadmap](ROADMAP.md) covers the remaining hardware, independent review and release work. Use the evaluation set as a starting point for local review. The regulated organisation owns intended use, acceptance criteria, performance qualification and release.

## Read and comment

Read *Running and Qualifying Models on Your Own Hardware*, [v0.3 technical review draft](https://www.opengxp.net/whitepapers/running-and-qualifying-ai-models/). Section 12 explains how to interpret paired failures and the limits of small samples. The regulatory discussion retains its dated review boundary. Please report ambiguous examples with both case IDs and a synthetic correction.

See [Contributing](CONTRIBUTING.md) for development checks and the optional independent verifier test. The workspace includes pinned copies of Ink’s shared kit and format writer for standalone builds.

## Part of OpenGxP

Pin governs AI use. Jig checks changes to software and exports Ink evidence. Tap evaluates local AI configurations.

| Project | What it is | Stage | Whitepaper |
| --- | --- | --- | --- |
| [Pin](https://github.com/opengxp-initiative/pin) | Governed AI workspace with policy, approvals, a hash-chained audit Trail and an egress gateway | Developer preview with synthetic data | [Governing AI use in a GxP quality system](https://www.opengxp.net/whitepapers/governing-ai-use-in-gxp/), v0.8 |
| [Jig](https://github.com/opengxp-initiative/jig) | Validating software factory for developing GxP software with coding agents | Local factory rehearsal and signed registry | [Developing GxP software with built-in validation](https://www.opengxp.net/whitepapers/developing-gxp-software-with-built-in-validation/), v0.6 |
| [Ink](https://github.com/opengxp-initiative/ink) | Open evidence record format, offline verifier and electronic signature service | Offline verifier, viewer and PostgreSQL signing API | [Signing and verifying GxP evidence](https://www.opengxp.net/whitepapers/signing-and-verifying-gxp-evidence/), v0.3 |
| **Tap** (this repository) | Configured-item identity and bilingual evaluation of local AI | 96 synthetic EN/DE cases, local runner and synthetic node | [Running and qualifying AI models on your own hardware](https://www.opengxp.net/whitepapers/running-and-qualifying-ai-models/), v0.3 |

The whitepaper summaries are on [opengxp.net](https://www.opengxp.net/whitepapers/), where the full drafts can be requested.

## Security and contact

See [Contributing](CONTRIBUTING.md) for local checks and how to propose a change.

Report suspected vulnerabilities or architecture bypasses privately, as described in [SECURITY.md](SECURITY.md). For everything else, write to hello@opengxp.net.

## Licence and sponsors

Code in this repository is licensed under [Apache-2.0](LICENSE). Documents under `docs/` and brand assets under `brand/` are licensed under [CC BY 4.0](docs/LICENSE-CC-BY-4.0.md). Shipped code depends only on permissively licensed components.

The OpenGxP Initiative is a project of Normivo GmbH, sponsored by [Normivo](https://www.normivo.com) and [how.fm](https://how.fm).
