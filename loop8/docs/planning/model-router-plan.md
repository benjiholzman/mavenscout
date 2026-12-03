# Plan: model router for Nova, Haiku and Sonnet

| | |
|---|---|
| Status | Built on 2026-12-02, merged as pull request 98 (`3ce50ce`) and applied on 2026-12-03 (section 8). The Claude set was switched in on 2026-12-03 (section 9) |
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

## 9. Switch to the Claude set (2026-12-03)

The project lead decided on 2026-12-03 to switch to the Claude set, after Amazon Ergo did not give usable output on the real prompts (`ergo-model-plan.md`, section 8, items 7 to 10). Issue 112.

What changes: the defaults of `engine_fit_model`, `engine_text_model` and `extract_model` in `loop8/infra/variables.tf` become `claude-haiku-5-5`, `claude-sonnet-5-5` and `claude-sonnet-5-5`. No IAM change is needed, the worker and the extract Lambda already read the key and have `ANTHROPIC_SECRET_ID` (pull requests 96 and 98). The Amazon permissions stay, so going back is the same three variables with the Amazon ids.

How the checklist of section 7 was resolved:

1. The daily limits of `limits.ts` stay at 100 jobs and 300 extractions, as the project lead asked before. With the Claude set the balance of the customer's Anthropic account is the only spending limit. At the published prices, an estimate, a ranking with its extraction costs about $0.04, and the caps could in theory spend more than the balance in one day. Only people with the test login can start a job.
2. No fallback from Claude to Nova is built. A failed summary falls back to the template, a failed extraction to the keyword result, and a job whose every Fit call fails stops with an error.
3. The baseline is replaced by a live comparison. The same 29 candidates were ranked twice on Nova Lite on 2026-12-03, and the same ranking is run on Haiku, to compare the Fit scores and the order.
4. The runbook rows are updated the same day.

SOW alignment: the calls send the text of job descriptions and fragments of profiles outside AWS, which departs from the AWS only design. It was recorded when the key was stored (`anthropic-secret-plan.md`), it comes from the customer's own key, and the written confirmation is handled by the project manager.

Acceptance criteria: the Lambda settings show the three Claude ids. A new ranking has Fit, components and summary calls with tokens and no fallbacks, and finishes as DONE. An extraction is not `degraded`, has tokens and answers inside the 10 seconds the app waits. The Fit scores are compared with the Nova Lite ranking and the cost is written here, marked as an estimate. The result is written in the build record below after the apply.

Build record of section 9. Merged on 2026-12-03 as pull request 113 (merge commit `c31c01c`). The plan of the pipeline showed 0 to add, 2 to change and 0 to destroy, the settings `FIT_MODEL` and `TEXT_MODEL` of the api Lambda and `EXTRACT_MODEL` of the extract Lambda, and the apply finished with the same counts. A read of the Lambdas after the apply showed `claude-haiku-5-5`, `claude-sonnet-5-5` and `claude-sonnet-5-5`, and the extract Lambda has `ANTHROPIC_SECRET_ID`. Before the merge a smoke test of one short call to each model with the stored key answered, for about $0.0001.

Live check, through the API with the test user, on 2026-12-03. Two rankings of the same 29 candidates and the same requirements that had been ranked twice on Nova Lite, and two extractions of sample job description 01. Costs are estimates at the published prices (Haiku $0.10 and $0.50, Sonnet $2 and $10 per million tokens).

1. Ranking, first run. DONE, 9.3 seconds of run. Fit: 29 calls, 0 fallbacks, 45,958 tokens in and 2,694 out, about $0.0059. Components: 20 calls, 0 fallbacks, 39,235 in and 1,133 out, about $0.0045. Summaries: 5 calls, 0 fallbacks, 8,396 in and 527 out, about $0.0221. About $0.0325 in all. The second run had no fallback in any phase either. No retry and no throttle happened.
2. Extraction, two calls. 2.9 and 3.9 seconds, not `degraded`, 10 expertise suggestions each, 6,598 tokens in and about 235 out, about $0.0156 each. It is inside the 10 seconds that the app waits. Ergo took 9.6 seconds and returned nothing.
3. A ranking with its extraction costs about $0.048, higher than the $0.04 estimated in the decision. The summaries are the largest part, because the summary prompt carries about 1,700 tokens. A balance of $5 covers about 100 of them. The checks of this day used about $0.10.
4. Fit scores. On Nova Lite, which ran at temperature 0, two runs on the same input gave identical scores. Haiku takes no temperature, and two runs on the same input differed by 1.6 points on average, with a Spearman correlation of 0.938, a largest difference of 16 points for one candidate, and the same 5 and 10 first candidates. Against Nova Lite, Haiku gave a mean difference of 15.3 and 14.5 points in the two runs, a Spearman correlation of 0.827 and 0.718, 4 of the 5 first and 9 of the 10 first in common. Haiku is stricter: its mean Fit was 22.8 against 37.2 on Nova Lite, and its spread 28.8 against 35.7. The order agrees mostly at the top and the scale differs, so the band of a candidate can change. The values of `src/lib/matching/config.ts` that depend on the scale need the customer's sign off.
5. The logs of the worker and the extract Lambda held no failure event for the two rankings and the two extractions.

Not measured: the quality of the Fit scores against expected results, which is what `npm run compare` with the hard cases is for, and the quality of the extraction on the five sample job descriptions. Both need approval for the calls and cost cents. The comparison above only shows how Haiku differs from Nova Lite, not which is closer to the truth.
