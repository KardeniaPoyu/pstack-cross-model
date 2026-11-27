---
extends: [multi-phase-plan, feature]
when: Apply to consequential architecture choices, features with a separable implementation, or interface changes that would benefit from independent advice.
---

# Independent planning and scoped implementation

- **Before** "Settle open questions by prototype before you write." For a consequential choice, first record the coordinator's proposed approach. Give the available adviser the user's original request, necessary facts and success criteria in a separate brief. Keep the first draft and preferred answer out of that brief. Run `pstack-advise plan gemini default BRIEF_FILE` from the installed tools. Compare the two proposals. For each decision-changing disagreement, record the source, experiment or user preference that resolves it. If the adviser is unavailable, identify the single-model decision and carry the open question forward.
- **In** "Delegate code-writing to a subagent" give one implementer a module with an agreed interface, the files it owns, inputs and outputs, and a behavioral acceptance example. Keep tightly coupled UI and API decisions with the coordinator until the interface is settled. The coordinator can handle a small local change directly. On return, inspect the diff and reproduce the behavior. Record every implementing family for the shipping verifier.
- **Before** "Verify on the matching surface." For a significant interface change, give the UX adviser the audience, intended action, current copy and available interactions. Run `pstack-advise ux gemini default BRIEF_FILE` when that advice would affect a decision. Check any proposed wording against what the interface actually does.

Adapted from [数字生命卡兹克的多模型协作实践](https://x.com/Khazix0918/status/2124680457623425334). The active pstack coordinator owns the decision; the operator can select either supported adviser on the command line.
