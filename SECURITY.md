# Security policy

Report suspected security vulnerabilities privately rather than opening a public issue.

## How to report

[Report a vulnerability privately on GitHub](https://github.com/opengxp-initiative/tap/security/advisories/new). You can also email **security@opengxp.net** with the subject `Security: OpenGxP Tap`. Keep sensitive details out of the first email.

Use synthetic examples and include the following details.

- A description of the issue and the affected component, script, configuration, or specification section.
- Steps to reproduce or a minimal proof of concept.
- Your assessment of the impact.

We aim to acknowledge reports within five business days and coordinate a fix before public disclosure.

## What counts as a security report

In addition to code or container vulnerabilities, design weaknesses in the reference node, intake pipeline, or qualification suite count as security reports, including:

- Any path by which a node starts on unapproved or modified model weights, tokenizer, chat template, or decoding configuration.
- Any outbound network escape, telemetry leak, or direct access bypassing the admission gateway.
- Any leakage of prompt or response content into node logs, metrics, temporary files, or crash dumps.
- Any intake bypass that admits pickle or arbitrary-code-execution model formats.
- Any forged or tampered configured-item identifier or certificate of analysis accepted as valid.

For security issues affecting other OpenGxP projects, see the security policies in [Pin](https://github.com/opengxp-initiative/pin), [Jig](https://github.com/opengxp-initiative/jig), and [Ink](https://github.com/opengxp-initiative/ink).
