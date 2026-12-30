# Contributing to Tap

For suspected vulnerabilities use [private reporting](SECURITY.md). For an ordinary bug include the revision, operating system, exact command, expected result and observed result. Reproduce with invented data and remove secrets, personal details and private paths from logs.

## What to test

For an evaluation change include the English and German case IDs, the intended decision, a plausible incorrect answer and why it must fail. Review each pair for equal meaning. Keep previous evaluation versions reproducible. Explain changes to denominators or thresholds and separate scorer self-tests from model performance.

Use tiny synthetic fixtures. Do not attach real prompts, outputs, patient records or model weights. A change to a configured item should include a startup test with a single modified file. Tag tests with the matching requirement.

## Local checks

GitHub Actions is disabled for this preview. Maintainers run reviewed revisions on private CI. Include your local test results with your pull request.

Use Node.js 24.22.1 and the committed lockfile. Run from the repository root.

For the independent Ink integration test, export `GXP_INK_BIN` with the absolute path to the trusted `gxp-ink` executable and put OpenSSL 3 on `PATH`. Without that variable the test is skipped. It uses a temporary test CA and timestamp authority on disk. Local HTTP tests bind only to a temporary loopback port.

```sh
set -e
npm ci --ignore-scripts
npm run typecheck && npm run format:check && npm run schemas:check
npm run ink:check
npm run licences && npm run traceability:check && npm test
npm run qualify
```

Open a focused pull request with the reason for the change, how to reproduce it and which checks passed, failed or were skipped. Include any new dependency and its licence. A passing example alone does not establish suitability for a regulated workflow.
