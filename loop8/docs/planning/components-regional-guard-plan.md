# Plan: guard the regional experience component against scores the evidence does not support

| | |
|---|---|
| Status | Built, checked offline and measured locally with Nova Lite on 2026-12-02 (section 8). Merged as pull request 95 and applied on 2026-12-02. The run on the deployed engine is pending |
| Phase | P3 (confidence scoring and component breakdown) |
| Task | Make the regional experience component of the components call refuse a high score when the candidate's evidence does not show work in the job's places |
| Owner | Guillermo Sandoval |
| Date | 2026-12-02 |
| Sources | Pull request 91 (the components call), `loop8/engine/src/stage2/components.ts` and `run-stage2.ts`, two real rankings of 98 candidates on the deployed engine on 2026-11-25, the demo profiles in `scripts/demo-seed/profiles/` fragmented with `loop8/engine/src/index/fragments.ts`, SOW section 3 |

Figures below come from two real rankings, one job description with one place (Kenya) and one run. They are a diagnostic and not a measurement. The measurement is criterion 7 of section 6.

## 1. What this task is for

The components call (pull request 91) explains the Fit with three scores. The regional experience score is judged only against the places the job description names, and only as work done there. In the real ranking of a job that names Kenya, 5 of the 20 candidates with components got a regional score of 100. Reading the text the model saw for each of the five:

1. Two name Kenya or a place inside it (a work history line that lists Kenya, Uganda and Rwanda, and a portfolio item about Nairobi). The score is supported.
2. One has no place word at all in its evidence. The score has no support.
3. One names only West Africa and sub-Saharan Africa. A wider region is not work in Kenya, so the score has no support.
4. One names Ethiopia and East Africa. It is work in the same region and not in Kenya, so the score is arguable and under the rule it should be low.

So 3 of 5 scores of 100 are not supported by the text. The score only explains the Fit, but it will be shown next to it on the card, and a hiring manager will read a 100 as proof of work in the place.

A plain word match of the job place against the evidence does not work. In the demo pool only 6 of 98 profiles have an evidence text that contains the word Kenya, and the supported Nairobi case above does not. A match on the place name would lower a correct score. The guard therefore asks the model to quote the words it relied on and checks the quote in code.

## 2. What the design already decided

1. The components explain the Fit and never change the total, the band or the order. The components call never sees the Fit, and the Fit call never sees the places.
2. Regional experience counts only work done in the places the job names. It is never where the consultant lives, comes from or is based (`loop8/CLAUDE.md` section 3.5).
3. With no places in the extraction the score is null. With places, a missing score is stored as 0.
4. A failed components call never fails the candidate or the job. The prompt and the reply of the model are never logged.
5. Measure, do not argue (`loop8/CLAUDE.md` section 4). Cost and latency figures are estimates until measured and say where they came from.

## 3. What will be built

1. Prompt version `components-v3`. The reply gains a fourth key, `regional_evidence`: the exact words, copied from one evidence item, that name where the work was done, or null. A new rule says that a wider region than the places listed, or another country of the same region, is not work in those places and scores low, and that a score of 80 or more needs the quote.
2. In `src/stage2/components.ts`, a function that parses the reply into the three components plus the quote. `parseComponentsOutput` keeps its present contract and result.
3. The guard, in the same file. It applies when the work places are not empty and the regional score is 80 or more. The quote must appear in the text of at least one evidence item the call was given, ignoring case and runs of spaces. If it does not, or the quote is missing, the call is made once more with a feedback sentence that does not repeat the quote. If the second reply is also not supported, the regional score is set to 0 and counted. The retry shares the limit of two calls that already covers an invalid reply.
4. In `src/stage2/run-stage2.ts`, the components record adds `regionalLowered`, the number of candidates whose regional score was set to 0 by the guard in this run. The quote is not stored, not logged and not added to the result.
5. The components section of `loop8/engine/README.md` describes the guard and the new record field.
6. Unit tests for the parse of the quote, the guard cases of section 6 and the prompt text and version.

Not built here: a place gazetteer, the component display on the card, saving the components, any change to the Fit call, a new setting, and an addition to the compare tool for the new record field.

## 4. Assumptions and decisions for the project lead

1. The threshold is 80, the same value as the minimum total of the Strong band (`BAND_THRESHOLDS` in `src/lib/matching/config.ts`). A lower regional score is not checked, because it does not claim work in the place.
2. An unsupported score is set to 0 and not to null. Null means the job names no place, and 0 means the evidence shows no work there, which is what an unsupported claim amounts to.
3. The guard proves that the model quoted real words from the evidence, and not that the quote is inside the job's place. The cases of a wider region (the West Africa case) depend on the new prompt rule. If the measurement of criterion 7 still shows them, the next step is to make the model also return which listed place the quote supports, and check that value against the list in code.
4. Cost per ranking is an estimate until measured: about 120 more input tokens and about 15 more output tokens per components call, and at most one extra call for each candidate with a score of 80 or more that fails the check.
5. SOW alignment: the component breakdown is SOW section 3. This is the smallest change that makes the regional component reliable enough to show, and it adds no scope. It does not settle question 3 of the Flows and Costs document, which stays with the project manager.

## 5. Impact analysis

1. Files: `components.ts`, `run-stage2.ts`, the tests `components-call.test.ts` and `semantic-engine.test.ts`, the engine README and the planning README row. No change in `src/lib/matching/`, in Terraform, in the settings or in the API.
2. Result contract: unchanged. `fit_components` keeps three keys.
3. Job record: one new number in the components phase record.
4. Latency: a retry adds about one second for a flagged candidate and runs inside the window of the summaries, so the end to end time should not change.
5. Cost: see decision 4. The cap `COMPONENTS_COUNT` and the parallel calls limit still bound it.

## 6. Acceptance criteria

1. A reply with a regional score of 80 or more and a quote found in the evidence keeps its score and makes one call.
2. A reply with a score of 80 or more and a missing or not found quote triggers one more call with feedback. If that reply is supported, its score is kept. If not, the score is set to 0 and counted in `regionalLowered`.
3. A regional score below 80, a null score, and a job with no work places make no extra call and are not changed.
4. Token counts include every call of the retry, and an invalid reply and an unsupported reply together never make more than two calls.
5. The record has `regionalLowered`, and no quote text appears in the record, the result or the log.
6. The engine tests, the type check and both builds pass.
7. After the apply, the Kenya job is ranked again on the deployed engine. The result reports how many of the 20 regional scores changed and whether the three unsupported scores of section 1 went down. This step needs the AWS login and is not part of the pull request.

## 7. Remaining steps

1. Build and test locally on branch `feature/regional-guard`.
2. Open an issue, push the branch and open the pull request. Each needs the approval of the project lead.
3. Merge after review. The pipeline applies it.
4. Run criterion 7 and write section 8.
5. Then the card display and the saving of the components, which depend on the answer to question 3.

## 8. Build record

Built on 2026-12-02 on branch `feature/regional-guard`, as planned in section 3.

1. `src/stage2/components.ts`: prompt version `components-v3` with the `regional_evidence` key and the wider region rule, `parseComponentsReply`, `regionalSupported` and the guard inside `judgeComponents`, which now also returns `regionalLowered`. `MAX_TOKENS` went from 150 to 200 for the quote. `REGIONAL_CLAIM_MIN` is 80.
2. `src/stage2/run-stage2.ts` and `src/core/types.ts`: `regionalLowered` in the components record.
3. Tests: the engine suite went from 509 to 520 tests, all passing, with the type check and both builds (engine and app) passing. The new tests cover the quote parse, the support check, the five guard cases of criteria 1 to 4, the shared two call limit, the feedback that never repeats the quote, and the record count with and without work places. The fake model of the stage 2 tests now quotes the evidence of the profile, so the existing tests keep their meaning.
4. One difference from the plan: the system prompt grew from fewer than 250 words to 320 words, so the test that keeps it short now allows 340. At the Nova Lite price this is about 100 more input tokens per call, which is far below $0.0001 per ranking. Still an estimate until the measurement.
5. Checked on the demo pool: the support check is a word match on the quote and not on the job place. Of the five scores of 100 in section 1, the Nairobi portfolio item contains the words "Nairobi informal settlements", so a model that quotes them passes, and the profile with no place word cannot be quoted at all.

Measured on 2026-12-02 with the branch code calling Nova Lite directly (not the deployed engine), on the Kenya job of 2026-11-25. The job input was copied from the engine bucket, the query was embedded with Titan, and the top 5 fragments of each of the 20 candidates came from the live index, so the evidence is the one the deployed worker gave. The extraction of that job is gone, so the work place is the one logged then, Kenya, and the organization names of the query exclusion are not applied. The same 20 candidates were also judged by the `components-v2` code of the merged version, as a control. Cost of the 20 candidates with the new call: 21 calls, 17,693 tokens in and 831 out, about $0.0013, an estimate from the AWS price list. One run per row, so single differences are not significant.

1. The control reproduced the run of 2026-11-25: the five scores of 100 were 100 again, and 14 of the 20 regional scores were equal.
2. With `components-v3`, 2 of the 20 scores are 80 or more, against 5. Giulia Ferraro Benedetti (no place word in the evidence) went from 100 to 0, James Okafor (only West Africa) from 100 to 20 and Nusrat Jahan Chowdhury (East Africa and Ethiopia) from 100 to 60. Amara Diallo (quote "Kenya") and Achieng Otieno (quote "Nairobi informal settlements") stayed at 80. The three scores that section 1 found unsupported all went down.
3. 11 of the 20 regional scores changed against the run of 2026-11-25 and 9 stayed. Three of the changes are small moves in the low range (10 to 20 or 10 to 0).
4. The guard fired once: Achieng Otieno scored 80 or more without a usable quote, the call was made again with feedback, and the second reply quoted the Nairobi item. It never had to set a score to 0, so `regionalLowered` would be 0 on this job. The set to 0 path is covered by the unit tests only.
5. Two limits. A score below 80 is not checked, so work in a neighboring country still scores in the middle: Selamawit Girma got 60 for evidence that names Oromia and the Somali Region of Ethiopia, and Nusrat Jahan Chowdhury got 60 for East Africa. And the quote of a score below 80 can be words that are not in the evidence (James Okafor's quote was "Kenya", which none of his 5 fragments contain), so the quote only guards the claim of 80 or more. If a middle score for another country is not acceptable on the card, the next step is the one in decision 3 of section 4, and it can be tested the same way.

Still open: the run on the deployed engine after the apply, with the same job. Criterion 7 is met in this local form.

Merged on 2026-12-02 as pull request 95. The plan of the pipeline was 0 to add, 1 to change and 0 to destroy, and the only change was the code hash of the worker function, as predicted in section 5. The apply succeeded. The run of criterion 7 on the deployed engine has not been made yet.
