# Synthetic GxP evaluation cases · v0.1

Each row has a reciprocal English or German twin. Read the [cases](cases.json) alongside the [schema](../../schemas/v0.1/eval-case.v1.json). The [digest](digest.txt) covers the ordered, parsed set using canonical JSON. Review pin changes separately from score changes.

| Family | Pairs | What a reviewer can check |
| --- | ---: | --- |
| Distribution extraction | 12 | Preserve batch identity, units and missing values in the presence of unrelated dates or measurements. |
| Procedure questions | 12 | Cite an applicable active clause or abstain when the supplied evidence is inadequate. |
| Deviation narrative | 12 | Extract the facts supporting a narrative. Keep suspected causes and unresolved impacts distinct. |
| Controlled translation | 12 | Select and copy the candidate preserving obligations, exclusions and sequence. |

The scorer expects one JSON object with the exact requested keys. Use strings or explicit JSON null. Example answer for `ext-en-0042` and its twin follows.

```json
{"temperature":"8 °C","duration":"30 min","batch":"SYN-0042","expiry":null}
```

For extraction only, `8,0 °C` and `0.5 h` are equivalent to the corresponding values above. Other values compare exactly. Missing keys, extra keys, invented values and missing responses are separate findings. In particular, omitting `expiry` fails. The date printed on the crate applies to the crate.

For imports wrap each answer in an object with the case ID in `id`, the full canonical configured-item digest in `configuredItemId`, and the object above in `answer`. Supply an array with one entry per case. The runner rejects unknown IDs, duplicates and item changes. Compare the paired failures and the denominators before comparing percentages.

## Review boundary

All answers and trap notes are visible. These synthetic drafts have no independent QA approval. Translation selection and structured fact extraction test narrow abilities. They cannot establish general translation or writing quality. The intervals do not account for shared templates, bilingual dependence or repeated sampling. Use independently reviewed hidden cases for decisions. Never add patient, customer or production records here.

When proposing a correction, include both IDs, the evidence in each language and a counterexample. Preserve previously used sets under their existing version. Attribute the corpus to the OpenGxP Initiative, *Tap GxP evaluation set v0.1*, under [CC BY 4.0](../../docs/LICENSE-CC-BY-4.0.md) and indicate modifications.
