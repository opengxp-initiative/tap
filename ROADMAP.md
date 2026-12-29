# Tap release criteria

The [evaluation set](evals/v0.1) has 48 English and German pairs. Calibration checks the scorer. Model quality requires actual observations for an identified runtime and a defined task.

The [synthetic reference node](deploy/README.md) exercises startup, identity and HTTP refusal paths with fixed replies. The [operator commands](docs/controls.md) check signed transfers, supervise a loopback engine and produce Ink evidence. The following milestones still require real hardware and independent review.

1. **Reference inference node.** Benchmark candidate runtimes with verified weights. Confirm the engine loads exactly the reviewed settings, accounts for template tokens and refuses truncation. Demonstrate that input and output content stays out of logs, traces and diagnostics.
2. **Intake and installation.** Extend structural validation beyond the supported Safetensors subset. Rebuild on a clean machine. Independently test network isolation, resource exhaustion, telemetry, backup restoration and failure recovery on the target installation.
3. **Regression testing.** Have two reviewers adjudicate ambiguous pairs. Freeze the evaluation version and task criteria before running. Report language-specific failures, paired disagreements and missing observations. Re-run after a configured item changes.
4. **Task certificate.** Bind the reviewed results, accepted limitations and expiry to the configured item. Exercise revocation and independent verification before accepting a signed certificate. The operating organisation owns the intended use and release decision.
