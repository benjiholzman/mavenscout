# Plan: Amazon Ergo as the text model of the Amazon set, in place of Nova Pro

| | |
|---|---|
| Status | Built, merged as pull request 100 (`2fdec03`) and applied on 2026-12-03 (section 8). The check of Ergo in the app is pending |
| Phase | P3 (model roles and access) |
| Task | Let the engine call Amazon Ergo 1.0 through Bedrock and make it the model of the summaries and the extraction in place of Nova Pro, so the two sets of the experiment are Nova Lite with Ergo (active) and Claude Haiku 5.5 with Claude Sonnet 5.5 |
| Owner | Guillermo Sandoval |
| Date | 2026-12-03 |
| Sources | `loop8/engine/src/models/text-model.ts`, `loop8/infra/variables.tf`, `loop8/infra/modules/engine-api/main.tf`, `loop8/docs/planning/model-router-plan.md`, `loop8/docs/planning/extract-route-plan.md`, the Amazon Ergo product page, pricing page and Bedrock model card (read on 2026-12-03), and one probe of 2026-12-03 (four calls, one rejected) |

All cost figures in this document are estimates from the published prices, except the token counts of the probe, which were reported by the model. None has been measured on the real tasks of the engine.

## 1. What this task is for

Amazon announced Ergo 1.0 on 2026-12-01. It is an open weight model for agentic and software engineering work, available on Bedrock through inference profiles, so its calls stay in the customer's AWS account and are billed on the AWS invoice. On 2026-12-03 the project lead decided that the models of the experiment are two sets, each with a model for Fit and a model for the text roles (summaries and extraction): Nova Lite with Ergo, and Claude Haiku 5.5 with Claude Sonnet 5.5. Nova Pro leaves the picture, and the Amazon set is the active one. He wants to try it in the app and then decide which models the POC uses.

Two things stop Ergo from working today. The Bedrock client sends a temperature that Ergo rejects, and the roles of the worker and the extract Lambda are not allowed to call it. The router (`model-router-plan.md`) already sends any id that does not start with `claude-` to Bedrock.

## 2. What the design already decided

1. The model of each role is a setting (`FIT_MODEL`, `TEXT_MODEL`, `EXTRACT_MODEL`, set from `engine_fit_model`, `engine_text_model` and `extract_model`), and every call goes through the router, which sends non Claude ids to Bedrock.
2. Which roles may call which Bedrock models is a list in Terraform (`worker_profile_model_ids`, `extract_profile_model_ids`, and `invoke_profile_model_ids` for the engineers). The permission is by model and by role, with no wildcard resource, and the profile prefix is `us`.
3. The Claude set is switched in only when the project lead asks, with the three variables and no IAM change. The Amazon set, Nova Lite for Fit and Ergo for the text roles, is the active one from this task.

## 3. What will be built

1. In `src/models/text-model.ts`, a rule for the ids of Ergo (`amazon.ergo-1.0`, `us.amazon.ergo-1.0` and `global.amazon.ergo-1.0`). For these ids the Converse request sends no temperature, sends `reasoning_effort` as `low` in `additionalModelRequestFields`, and adds a fixed number of tokens to the limit of the caller, because the reasoning tokens count as output and come out of that limit. Every other id is sent exactly as before.
2. The Terraform defaults. `amazon.ergo-1.0` is added to `worker_profile_model_ids` and `invoke_profile_model_ids`, and replaces Nova Pro in `extract_profile_model_ids`. Nova Pro is removed from `invoke_profile_model_ids`. `engine_text_model` and `extract_model` become `us.amazon.ergo-1.0`, and `engine_fit_model` stays `us.amazon.nova-lite-v1:0`. The existing modules turn each id into the profile ARN of the account and the foundation model ARN in each region of `invoke_profile_regions`, which already includes us-east-2, the region the US profile of Ergo routes to from us-east-1.
3. Tests: the request of an Ergo id and of a Nova id, a reply with a reasoning block before the text, the router sending Ergo to Bedrock, and the Terraform policy test for the worker and the extract role.
4. Documents: the engine README, the runbook (B3c, B3d and the inventory), the project plan, a note in the router plan, this plan and its index row.

Not built here: the switch to the Claude set, a spending limit, a fallback from one model to another, any change to the prompts, and any change to the alarms. The token and throttle alarms of Nova Pro stay in place and have nothing to measure.

## 4. Assumptions and decisions for the project lead

1. Pairing. The Amazon set is Nova Lite for Fit and the components call, and Ergo for the summaries and the extraction. The Claude set is Haiku 5.5 and Sonnet 5.5 in the same roles. The roles of the worker run Fit, the components call and the summaries with the same role, so the permission cannot separate them: once Ergo is allowed, any of the three settings can be set to it. The recommendation is to keep Ergo for the text roles. Fit makes one call per candidate and Ergo costs about 15 times what Nova Lite costs per token ($1.10 input and $3.30 output per million tokens in the US profile, against about $0.06 and $0.24), before counting its reasoning tokens.
2. Only the US profile is meant to be used. The IAM resources are built with the prefix `us`, so a call to `global.amazon.ergo-1.0` would be denied even though the client rule accepts that id. The AWS page says the US profile keeps the data in the United States and the global one may process it anywhere. For the US profile the call goes from us-east-1 to us-east-2.
3. The parameters come from the probe of 2026-12-03 and the Bedrock model card. Ergo rejects `temperature` with a 400 (measured). It takes `reasoning_effort` in `additionalModelRequestFields`, and the output tokens rose with the value, 109 for `low`, 135 by default and 167 for `max`, on a toy prompt with an answer of about 28 tokens. Reasoning cannot be turned off: the card says `none` returns a 400. The reasoning arrives as a block with only `redactedContent`, before the text block, and the Bedrock client already keeps only text blocks.
4. The headroom is a guess. Reasoning tokens come out of the limit of the caller (summaries 300, Fit 400, components 200, extraction 1024), and the probe used 80 to 140 of them on a trivial prompt. The headroom is set to 2048 tokens, with margin for real prompts, and is not measured. It also bounds the extra spending: at most 2048 output tokens per call, about $0.007 at the published price. If the app test shows replies cut at the limit, the number is changed.
5. Fit is not pinned. Without a temperature the answers of Ergo are not made deterministic, as with the Claude models, so the Fit noise has to be measured again before Ergo is used in Fit, with `npm run baseline`.
6. Cost. Ergo is cheaper than Sonnet 5.5 per token ($1.10 and $3.30 against $2 and $10 per million), but its reasoning tokens are billed as output. On the toy prompt the cost was about the same as Sonnet at `low`, and higher at the default and at `max`. Whether it is cheaper on real extractions and summaries is not known until it is measured with the token counts of the app runs.
7. Spending and quotas. Ergo is billed by AWS, so the AWS budget and its actions see it, unlike the Anthropic calls, and the deny policy that the 100% and 150% actions attach names every model, so it covers Ergo. No token alarm and no throttle alarm is created for Ergo, because those are separate lists (`bedrock_alarm_models` and `bedrock_throttle_alarm_models`) and are not part of this task. The quotas are not stated in the documentation and have to be read in Service Quotas. A throttled call is retried by the existing rule.
8. Nova Pro leaves the roles. The extract role loses its permission to call it and `extract_model` moves to Ergo in the same apply, so the extraction runs on a model that has not been measured on the five sample job descriptions. If the extraction fails, the route returns the keyword result with `degraded` true, as built in `extract-route-plan.md`, so the app keeps working. The summaries move from Nova Lite to Ergo. Going back to Nova Pro is an IAM change: its id has to be added again to `extract_profile_model_ids` and `invoke_profile_model_ids`. The Claude ids need no IAM change.
9. SOW alignment. This task adds a model for the existing roles in the same service, Bedrock, in the customer's account, and moves the summaries and the extraction from one Bedrock model to another. No data leaves AWS, and the AWS page states zero data retention and zero operator access. It adds no scope. The AWS page says the model is aimed at software engineering and agentic work, and the benchmarks Amazon publishes are of that kind, so how good it is on ranking and extraction is not known and is what the app test is for.

## 5. Impact analysis

1. Files: `text-model.ts` and its test, one case in the router test, the defaults in `loop8/infra/variables.tf`, the module test, the engine README, the runbook, the project plan, the router plan, this plan and the index. No change in `src/lib/matching/` or in the app.
2. Behavior: Fit and the components call stay on Nova Lite. The summaries move from Nova Lite to Ergo and the extraction from Nova Pro to Ergo. The Nova and Claude ids are sent as before.
3. Applying: merging runs the pipeline. The plan is expected to show 0 to add, 6 to change in place and 0 to destroy: the inline policy of the worker role, the inline policy of the extract role, the managed policy of the engineers' role, the setting `TEXT_MODEL` of the api Lambda, the code of the worker Lambda, and the code and the setting `EXTRACT_MODEL` of the extract Lambda. This is expected from the build and has not been seen in a plan.
4. Security: the permission is for one more model on the US profile, with no wildcard, and Nova Pro is no longer allowed to the extract role and the engineers. No key is involved.

## 6. Acceptance criteria

1. A request for each of the three Ergo ids carries no temperature, carries `reasoning_effort` `low`, and carries the limit of the caller plus the headroom. A request for any other id carries what it carries today.
2. A reply with a reasoning block before the text block gives the text only, and the token counts are the ones the model reports.
3. In the router an Ergo id goes to Bedrock.
4. The Terraform tests pass: the worker role and the extract role can invoke Ergo through the US profile with no wildcard resource and no global profile. `terraform fmt -check` and `validate` pass, and Checkov passes in the pipeline.
5. The engine tests, the type check and the builds pass, and the Nova and Claude ids are sent as before.
6. After the apply, a read only policy simulation shows the worker role and the extract role may invoke the Ergo profile and the extract role may not invoke Nova Pro, and the Lambda settings show Nova Lite for Fit and Ergo for the summaries and the extraction.

## 7. Remaining steps

1. Open the issue, push the branch and open the pull request. Each needs the approval of the project lead.
2. Merge after review. The pipeline updates the three policies, the settings and the code of the Lambdas.
3. Verify read only and record the apply in the runbook the same day.
4. Use the app to judge the summaries and the extraction on Ergo. The models of the POC are decided after that.
5. When the project lead asks for the Claude set, one small pull request sets the three variables to `claude-haiku-5-5`, `claude-sonnet-5-5` and `claude-sonnet-5-5`. To come back to the Amazon set, the same variables with the Nova Lite and Ergo ids.

## 8. Build record

Built on 2026-12-03 on branch `feature/ergo-model`, as planned in section 3.

1. `src/models/text-model.ts` has `isReasoningModelId`, `REASONING_HEADROOM_TOKENS` (2048) and `converseParams`, which the Converse request now uses. For the three Ergo ids it sends no temperature, `reasoning_effort` `low` and the limit of the caller plus the headroom. Every other id gets `temperature` 0 and the limit of the caller, as before.
2. The Terraform defaults are as described in section 3, item 2. The test `worker_and_extract_may_call_ergo_through_the_us_profile_only` checks the resources of the worker and extract statements, with Ergo as the only extract model, no wildcard and no global profile.
3. Tests: the engine suite went from 543 to 549, all passing, with the type check and both builds. The new tests cover the ids, the request of an Ergo id and of a Nova id, a reply with a reasoning block before the text, a reply made only of reasoning, and the router sending an Ergo id to Bedrock. `terraform fmt -check` and `validate` pass, `engine-api` passes 22 of 22 and `bedrock-invoke` 5 of 5 offline. Checkov runs only in the pipeline and was not run here.
4. Probe of 2026-12-03, outside the repository, on a toy prompt of about 96 input tokens and an answer of about 28 tokens, through Converse with the US profile of the account. With `temperature` 0 the call was rejected with a 400 ("This model doesn't support the temperature field"). Without it, the output tokens were 109 for `reasoning_effort` `low`, 135 by default and 167 for `max`, all with the same correct JSON, and the estimated cost of the three calls together was about $0.0017 at the published price. The reply had a block with only `redactedContent` before the text block.
5. After the first build the project lead asked to remove Nova Pro and to leave Nova Lite and Ergo as the active models. The settings and the lists of section 3, item 2 were changed for that, and the module test was changed to match.
6. Merged on 2026-12-03 as pull request 100 (merge commit `2fdec03`). The plan of the pipeline showed 0 to add, 6 to change and 0 to destroy, the six resources of section 5, and the apply finished with the same counts. Read only checks after the apply: the api Lambda has `FIT_MODEL` on Nova Lite and `TEXT_MODEL` on Ergo, the extract Lambda has `EXTRACT_MODEL` on Ergo, and a policy simulation, one resource at a time because the simulator gives one aggregated result when several resources are passed, allowed the Ergo US profile and the model in us-east-1 and us-east-2 for the worker, the extract role and the engineers' role, denied the global profile of Ergo and Nova Pro for all three, and denied Nova Lite to the extract role.

7. Found on 2026-12-03, when the first ranking was checked in AWS after the apply. The job finished as DONE, but the extraction answered `degraded` with no tokens and every summary was a fallback with no tokens, so Ergo had not been called. The log of the extract Lambda held the error: the role was not authorized to perform `bedrock:InvokeModel` on the model in us-west-1. The US profile of Ergo has four regions, us-east-1, us-east-2, us-west-1 and us-west-2, and the account lists only three (`invoke_profile_regions`), because the check of the permissions after the apply simulated only the regions that were assumed and did not read the regions of the profile. The model is refused in the missing region before the call is counted, so the Bedrock metrics showed no invocation either, and the failure was silent because a failed summary or extraction falls back by design.
8. The fix, in pull request 110: `us-west-1` is added to `invoke_profile_regions`, which updates the policies of the worker, of the extract role and of the engineers in place. The worker now logs `summary_call_failed` and `components_call_failed` with the error name and the job id, as it did for Fit, because the summary and components failures were not logged at all. A step of the Terraform workflow compares `invoke_profile_regions` with the regions of the real profiles of the models of the two Lambdas, and a missing region stops the pull request. The policy test uses the four regions and fails with three.

Still open: the check of Ergo in the app on the summaries and the extraction (section 7, step 4), now that the permission is fixed, the size of the token headroom, and the Fit noise if Ergo is ever used in Fit.
