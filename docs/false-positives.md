# False positives

Findings reviews raised here that were judged wrong. Each entry is one narrow pattern, why it's fine, and where it came
up. The gate shows this file to its reviewers. Never add a whole class of bug.

- **The accomplishment payload changed under `schemaVersion` 1.** `use`, the four parts and the new result shapes are
  required, with no reading of the old shape. This change was made before the first deployment, so no stored revision has
  the old shape and there is nothing to convert. It covers this one change only: after the first deployment, a change of
  a payload must handle the revisions that are already stored. Raised by the gate on `packages/shared/src/facts.ts` for
  "feat: store accomplishments as parts", and waived.
