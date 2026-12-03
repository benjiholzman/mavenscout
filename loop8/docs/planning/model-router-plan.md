# Plan: model router for Nova, Haiku and Sonnet

| | |
|---|---|
| Status | Built on 2026-12-02, merged as pull request 98 (`3ce50ce`) and applied on 2026-12-03 (section 8). The live check with the Anthropic API is pending |
| Phase | P3 (model roles and access) |
| Task | Let each model role of the engine use a Nova model or a Claude model by changing a setting, so the models can be swapped when the project lead asks, with no change to the calls that use them |
| Owner | Guillermo Sandoval |
| Date | 2026-12-02 |
| Sources | `loop8/engine/src/models/text-model.ts`, `loop8/engine/src/core/settings.ts`, `loop8/engine/src/stage2/retry.ts` and `run-stage2.ts`, `loop8/infra/variables.tf`, `loop8/docs/planning/PROJECT_PLAN.md` (model roles), `loop8/docs/planning/anthropic-secret-plan.md`, the model table and the Haiku 5.5 and Sonnet 5.5 notes of the Claude API skill, one smoke test of 2026-12-02 |

All cost figures in this document are estimates. None has been measured in this account.

## 1. What this task is for

The engine calls one family of models, Amazon Nova through Bedrock, and the model of each role is a setting. The models chosen for the POC, Claude Haiku 5.5 for Fit and Claude Sonnet 5.5 for the text roles, are not enabled in the customer's Bedrock account, but the customer's Anthropic API key is now stored in Secrets Manager (`anthropic-secret-plan.md`). What is missing is the code that can call the Anthropic API, and a way to choose between the two families per role that does not need a code change each time.

The project lead wants to keep Nova for now, and to be able to switch to Haiku and Sonnet, or back, when asked, with a small change.

## 2. What the design already decided

1. The model of each role is a setting, never hard coded: `FIT_MODEL`, `TEXT_MODEL` and `EXTRACT_MODEL`, given to the jobs by the api and to the extract Lambda by Terraform (`engine_fit_model`, `engine_text_model`, `extract_model`).
2. Every model call goes through one function type, `TextModel`, with the model id in the request. The Fit, components, summary and extraction calls do not know which model answers.
3. The retry and fail fast rules look at error names (`ThrottlingException`, `ServiceUnavailableException`, `AccessDeniedException`, `ValidationException` and the others of `retry.ts` and `run-stage2.ts`). Nothing logs a prompt, a reply or a key.
4. The key is read from Secrets Manager by the secret name in `ANTHROPIC_SECRET_ID` and never appears in Terraform, the repository, a log or an error.
5. The pairing of models by role, decided by the project lead on 2026-12-02. Each role has a Nova model and a Claude model that stand in for each other:

| Role | Calls | Nova model | Claude model |
|---|---|---|---|
| Fit | Fit and the components call, which uses the Fit model | Nova Lite, `us.amazon.nova-lite-v1:0` | Claude Haiku 5.5, `claude-haiku-5-5` |
| Text | Written summaries and the extraction of the job description | Nova Pro, `us.amazon.nova-pro-v1:0` (replaced by Amazon Ergo on 2026-12-03, see `ergo-model-plan.md`) | Claude Sonnet 5.5, `claude-sonnet-5-5` |

## 3. What will be built

1. `src/models/anthropic-model.ts`: a `TextModel` over the Anthropic Messages API with the official SDK. It sends the system text, one user message and the token limit. It sends no temperature, because Haiku 5.5 and Sonnet 5.5 reject any value but their default. It leaves reasoning off: `disabled` for Haiku and `between_tools` for Sonnet, which rejects `disabled`. A `claude-` id that is not in its small table fails at once.
2. In the same file, the error mapping: 429 and the server errors become the names the retry rules already retry, and 400, 401, 403 and 404 become the names that fail the job at once. The message of a mapped error is a code such as `anthropic_429`.
3. In the same file, the key loading: `ANTHROPIC_API_KEY` from the environment (a local run) or else the secret named by `ANTHROPIC_SECRET_ID`, read once and kept. A failed read is not kept.
4. `src/models/create-text-model.ts`: `createRoutedTextModel`, which sends a call to the Anthropic client when the model id starts with `claude-` and to the Bedrock client otherwise. Each client is built on its first use.
5. The five places that built the Bedrock client now build the router: the real dependencies of the worker, the extract handler, the local server, and the compare and extract compare scripts.
6. The dependency `@anthropic-ai/sdk` in the engine.
7. Tests for the request, the thinking values, the error mapping, the key loading and the routing.
8. Documents: the engine README, the runbook (the model sets and how to switch), this plan and its index row.

Not built here: the switch itself, a spending limit for the Anthropic calls, a fallback from Claude to Nova when a call fails, a runtime switch without a deployment, and any Terraform change.

## 4. Assumptions and decisions for the project lead

1. The router decides by the id: `claude-` goes to the Anthropic API. Bedrock ids of Claude models start with `anthropic.` or `us.anthropic.`, so they still go to Bedrock.
2. Only Haiku 5.5 and Sonnet 5.5 are accepted. Another Claude model needs one line in the table of `anthropic-model.ts`, after its parameters are checked.
3. The Anthropic calls are not pinned to temperature 0, because these models reject it. The Fit score noise measured on Nova may differ and has to be measured again at the switch with `npm run baseline`.
4. A reply that stops because of a refusal, or is cut off, comes back as an unusable reply. The callers already handle that as an invalid reply: one more try, then the candidate keeps its estimate or the summary uses the template. The server side fallback of the API is not used.
5. Today the summaries run on Nova Lite (`engine_text_model`) and the extraction on Nova Pro (`extract_model`). In the pairing above the Nova side of the text role is Nova Pro. Moving the summaries to Nova Pro needs the worker role to be allowed Nova Pro (`worker_profile_model_ids` lists only Nova Lite), so it is a Terraform change and it is not part of this task. It stays a decision for the project lead.
6. The router adds no spending limit and no fallback to Nova. The AWS budget actions do not see Anthropic spending, and the balance of the customer's Anthropic account is the only limit. These two have to be decided before the switch, and the checklist in section 7 names them.
7. Cost of a ranking, estimates from the published prices and not measured: Nova Lite about $0.0085 as measured in earlier runs, Haiku for Fit and components about $0.015, and about $0.035 with the summaries on Sonnet. A smoke test of one short call each on 2026-12-02 cost about $0.00008 in total.
8. SOW alignment. The SOW and the blueprint describe an engine that runs on AWS, and calls to the Anthropic API send job description text and profile fragments outside AWS (`anthropic-secret-plan.md`, decision 6). This task adds no scope and changes no behavior: with the present settings every call still goes to Bedrock, and no data leaves AWS until the project lead asks for the switch. It is the smallest change that makes the models chosen for the POC callable.

## 5. Impact analysis

1. Files: the two new files in `loop8/engine/src/models/`, five call sites, `package.json` and `package-lock.json`, two new test files, the engine README, the runbook, the planning index and this plan. No change in Terraform, in `src/lib/matching/` or in the app.
2. Behavior with the present settings: none. Nova ids go to Bedrock with the same client and the same limits. The Bedrock client is built on the first call and not when the function starts.
3. Size: the zip of the worker and of the extract Lambda grow by about 250 KB each, measured, because the SDK is bundled. The zip of the api does not change, because it has no model code.
4. Applying: merging runs the pipeline, which updates the code of the worker and the extract Lambda. No resource is created or changed.
5. Security: the key is read only when a Claude id is used. The roles that read it were set up in `anthropic-secret-plan.md`. Mapped errors carry a code and never the request, the reply or the key.

## 6. Acceptance criteria

1. In one router, a Nova id goes to Bedrock and a `claude-` id goes to the Anthropic API, call by call.
2. A Haiku request and a Sonnet request carry no temperature, and carry `disabled` and `between_tools` respectively.
3. 429, 5xx, 408 and 409 are retried, and 400, 401, 403 and 404 fail the job at once, with the same rules as Bedrock. No error carries the request, the reply or the key.
4. The key is read once, from the environment or from the secret, and a deployment that uses only Nova needs no key.
5. With the present settings nothing changes: the engine tests, the type check and the builds pass.
6. Live check, with the approval of the project lead: one extraction with Haiku and one with Sonnet through the router and the extract compare script, with the token counts and the cost reported.

## 7. Remaining steps

1. Open the issue, push the branch and open the pull request. Each needs the approval of the project lead.
2. Merge after review. The pipeline updates the worker and extract code.
3. Run the live check of criterion 6 and write it in section 8.
4. When the project lead asks for the switch, one small pull request with this checklist:
   1. Change the defaults of `engine_fit_model`, `engine_text_model` and `extract_model` in `loop8/infra/variables.tf` to the Claude ids of the pairing in section 2. No IAM change is needed for the Claude ids.
   2. Lower the daily job limits in `loop8/engine/src/shared/limits.ts` and decide whether a call that fails on Anthropic falls back to Nova, because the balance of the Anthropic account is the only spending limit.
   3. Run `npm run baseline` before and after, with approval for each live run, and record the result.
   4. Update the runbook rows the same day.
5. To go back to Nova, the same three variables with the Nova ids.

## 8. Build record

Built on 2026-12-02 on branch `feature/model-router`, as planned in section 3.

1. `src/models/anthropic-model.ts` and `src/models/create-text-model.ts` as described. The Anthropic client and the key loading can be replaced in tests (`client`, `createClient`, `readSecret`, `env`), so no test sends a request.
2. The five call sites use `createRoutedTextModel`. The Bedrock client is still exported and its tests are unchanged.
3. Tests: the engine suite went from 520 to 543, all passing, with the type check and the build. The new tests cover the routing, the request shape, the absence of sampling parameters, the thinking values, an unlisted Claude model, text and usage mapping, the error mapping with the retry and fail fast rules, the absence of request, reply and key in errors, the request timeout, and the key loading from the environment and from the secret.
4. Zip sizes, measured: api 324,060 bytes before and after, extract from 496,336 to 753,567 and worker from 541,931 to 788,507.
5. Smoke test of 2026-12-02, outside the repository: one call of 18 input tokens and 4 output tokens to each of `claude-haiku-5-5` with `thinking: disabled` and `claude-sonnet-5-5` with `thinking: between_tools`, both answered with the stored key, in 0.7 and 1.0 seconds. This shows the key and the two thinking values work. It did not go through the router.
6. Merged on 2026-12-03 as pull request 98 (merge commit `3ce50ce`). The plan showed 0 to add, 2 to change and 0 to destroy, the code of the worker and of the extract Lambda, and the apply finished with the same counts. Read only checks: both functions Active and updated, the api function unchanged, the model settings on Nova, and `ANTHROPIC_SECRET_ID` on the worker and the extract function.

Still open: the live check through the router with the Claude models (criterion 6) and the decision of section 4.6, the spending limit and the fallback, which has to be taken before the switch to the Claude set. The decision of section 4.5 was overtaken on 2026-12-03: Amazon Ergo replaced Nova Pro (`ergo-model-plan.md`).
