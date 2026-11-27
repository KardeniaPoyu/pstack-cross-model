---
extends: shipping
when: Use when shipping a change with an independent verifier from another model family or when several PRs must pass one user journey together.
---

# Cross-model shipping

- **In** "One verifier per PR" assign the PR to a reviewer from a different family than every implementer of that change. Give the reviewer the intended behavior, target base and head, and test environment. Keep the coordinator’s conclusions and host check output out of the reviewer brief. Compare both sources of evidence after the independent run. The reviewer starts in a clean checkout, drives the real entry point and chooses independent boundary cases. Run the installed `pstack-verify` command from the target repository. Use its `pr` scope and keep the JSON receipt with the PR.
- **Before** "Land only the contiguous verified run rooted at the bottom" check for a user journey spanning PRs. When one exists, prepare the exact integration commit and assign a fresh reviewer, preferably a third family, to exercise that journey using the `integration` scope. Record the constituent PRs in the task. Keep the single-PR receipts as well.
- **In** "Re-check that the verdicts still describe the code" compare the receipt's base, head and tree with the version being shipped. Rerun affected checks after a behavior or dependency change. A missing provider, failed command, incomplete receipt or changed checkout leaves verification pending. A reproduced behavior mismatch returns the task to the implementer. Keep local verification, repository CI and environment acceptance as distinct results.
