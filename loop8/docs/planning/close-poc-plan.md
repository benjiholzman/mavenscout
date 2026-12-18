# Plan: close the proof of concept with the customer's document of 18 December

| | |
|---|---|
| Status | Plan approved by the project lead on 2026-12-18. Fit behind a switch is merged (issue 121, pull request 122). Everything else is planned |
| Phase | P2, P3 and P4 (close of the proof of concept) |
| Task | Build the changes the customer asked for in writing on 2026-12-18 on top of the seven items of the proposal of 2026-12-14, and replace the in memory search with OpenSearch Serverless, which the statement of work already names |
| Owner | Guillermo Sandoval |
| Date | 2026-12-18 |
| Sources | The customer's document of 2026-12-18 on Fit scoring and requests (held by the project lead, not in this repository), the ranking spec of 2026-12-10, `loop8/docs/sow/SOW-MavenScout-GenAI-POC.md`, `loop8/docs/client-proposal/fit-rubric.md`, `loop8/engine/README.md`, `loop8/docs/runbooks/poc-environment.md`, issue 121 and pull requests 117 and 122 |

Every cost, time and size figure here is an estimate unless it says measured, and says where it comes from. Nothing in this plan is built until its own issue is approved.

## 1. What this task is for

The customer replied to the proposal of 2026-12-14 with a document that approves the six Fit ranges with changes, and says that once the engine matches them the new scoring can be released to the test app. The document also asks for more than the proposal offered. The project lead agreed on 2026-12-18 to build all of it in this statement of work, and to start OpenSearch in parallel.

What the document asks for, against what the code does today (checked on 2026-12-18):

| Piece | What is asked | State of the code |
|---|---|---|
| Ranges | 90 to 100, 80 to 89, 65 to 79, 45 to 64, 15 to 44 and 0 to 14, with new texts. Work in the places the job description names strengthens a 90 to 100 match but is not required | `RUBRIC_BANDS` in `engine/src/stage2/fit.ts` still has 50 to 64, 25 to 49 and 0 to 24. A test requires the band texts word for word in `fit-rubric.md` |
| Two weights | Work history, portfolio, additional experience and certifications carry more. Tagline, bio, expertise tags, hard skills and education carry less, and on their own reach 45 to 64 at most | The model already sees the type of each fragment, so the rule can be written in the prompt |
| Recency | The closest matching work limits the highest range: ended within 8 years or ongoing gives 90 to 100, 8 to 15 years gives 80 to 89, more than 15 gives 65 to 79, no date gives 80 to 89. Dates in the text count | No fragment text carries a year. `index/fragments.ts` builds the text without dates and `index/source.ts` does not read them. The data has them, and the demo seed has years on every item |
| Ignored | Also degree level. The subject of study still counts. The number of portfolio items gives no advantage | The ignore list is in `fit.ts` and has no degree level |
| Request 1 | Suggest an employer only when the job description explicitly asks for experience at or with it | Extraction returns no employers and its prompt forbids guessing them |
| Item 9 | The AI also suggests Must haves, shown before the search runs | The extraction prompt says never to mark anything as a Must have, and the app prefills only locations and languages, at Nice to have |
| Item 11 | Credit rules for languages and availability, no partial credit for location, work arrangement as a display line | Languages give 0.5 one level below and availability gives 0.5 within one month. Location gives partial credit (parent area 0.5, same continent 0.2). Work arrangement is scored |
| Request 3 | Degree level (Bachelor's, Master's, PhD) as a filter and a priority, met when equal or higher, and suggested from the job description | No such concept. Education is free text in a JSON column |
| Request 4 | With a job description, expertise rows allow Must have only, with an inline notice when a description is added | The modal allows the three levels |
| Request 5 | Start and end years required on work history and portfolio items | Years are optional. A blank start is stored as 0 and new portfolio items start with no years |

The statement of work also names a vector database. Today the engine searches in memory over an index file in S3, which does not meet that, so OpenSearch is part of the closing work.

Traces to: SOW scope objectives 2 and 3, deliverables 3 and 4 (the score breakdown is replaced by one score, agreed with the customer), success criteria 1 to 3. Tracker IDs: not known yet.

## 2. What the design already decided

1. Two stage engine, asynchronous, models as settings by role, Titan Text Embeddings V2 with 1024 dimensions, absolute similarity threshold and a cap of 200 shortlisted candidates (`loop8/docs/planning/PROJECT_PLAN.md`).
2. The additive score structure is kept: Total = (1 minus w) times the assessment plus 100 times w times earned over possible, with w the smaller of 2.5% per possible point and the cap (`src/lib/matching/total.ts`).
3. Ask first rules in `loop8/CLAUDE.md` section 3. Two of them change with this document, and the same pull request that builds the change updates the rule: extraction may now suggest Must haves and employers, as the customer asked in writing. Suggestions are always shown marked as coming from the job description, and the manager confirms them.
4. Fit is merged behind the setting `FIT_VERSION` (default v2). The prompt of the customer's ranges is a new one, `fit-v4`, because v3 was never switched on. `FIT_VERSION` then accepts v2 and v4.
5. The app is tested from the hosted frontend (S3, CloudFront and a Cognito login), and each change reaches it through the pipeline.
6. The OpenSearch collection type is the classic Serverless collection, decided by the project lead on 2026-12-11. It is deployed in the customer's account with Terraform and the pipeline, and the bootstrap parameter `AllowOpenSearch` has to be set first (`loop8/infra/README.md`).

## 3. What will be built

Each task gets its own issue, branch and pull request, and each pull request carries its documentation.

### Block F: the new Fit (engine)

| Task | What | What it touches |
|---|---|---|
| F1 | Years and hard skills in the fragments. The text of work history, additional experience and portfolio items carries its years. A new fragment type, `hard_skills`, is added to `EVIDENCE_ORDER`. The index is rebuilt once, after B1 | `index/source.ts`, `index/fragments.ts`, `index/types.ts`, `stage2/fit-evidence.ts` |
| F2 | Prompt `fit-v4` with the customer's band texts word for word, the two weights, the cap of 64 for the lower weight fields, the recency caps, the ignore list with degree level and the portfolio rule. `fit-rubric.md` is replaced by the approved text, and the test of the band texts follows it | `stage2/fit.ts`, `core/settings.ts`, `core/types.ts`, `docs/client-proposal/fit-rubric.md`, `infra` (`engine_fit_version`) |
| F3 | Remove the three part breakdown. The components call, `components.ts`, `fit_components` and their tests and compare phases are removed. Before that, check whether the app reads `fit_components` | `stage2/run-stage2.ts`, `stage2/components.ts`, `eval/compare.ts`, tests, `src/lib/matching/display.ts` and `narrative.ts` |
| F4 | Measure and switch on. Run the Fit probes live for P3 to P7 and P10, with new probes for recency, the cap of the lower weight fields and degree level. Run the baseline before and after. Set `engine_fit_version` to v4 in a pull request | `eval/fit-probes.ts`, `samples/fit-probes/`, `infra/variables.tf` |

F3 goes before F1, because both change `run-stage2.ts` and `fit-evidence.ts`.

### Block X: reading the job description (engine and app)

| Task | What | What it touches |
|---|---|---|
| X1 | The extraction returns places, languages, career level, availability, employer (only when the text explicitly asks for experience at or with it) and degree level, each as Nice to have, Important or Must have. It no longer returns expertise, and a thin job description gets a notice | `extract/prompt.ts`, `extract/parse.ts`, `extract/extract.ts`, `src/lib/matching/types.ts`, `docs/samples/expectations.json` |
| X2 | The app applies the suggestions: every kind and level, marked "from job description", with the live count of candidates meeting the Must haves before the search runs. The comment in `StrengthControl.tsx` that nothing defaults to Must have is updated | `src/lib/requirements/model.ts`, `src/components/ranking/PrioritiesModal.tsx`, `StrengthControl.tsx` |

### Block A: rules of the app

| Task | What | What it touches |
|---|---|---|
| A1 | Item 11. Location has no partial credit and matches at the level the manager chooses. Work arrangement leaves filters and priorities and is shown as an "Open to" line on the profile. Languages and availability keep their credits, which already follow the rule (see assumption on the language scale) | `src/lib/matching/config.ts`, `adjustments.ts`, profile page |
| A2 | Request 3, degree level. A `degree_level` key (bachelor, master, phd or other) on each education entry (JSON column, so no migration), a selector in the education editor, a new priority kind `degree`, met when equal or higher, a browse filter and a Must have filter. The demo seed gets the level from its degree text, checked by hand | `src/types/db.ts`, `HistoryEditors.tsx`, `types.ts`, `adjustments.ts`, `mustHaves.ts`, `scripts/demo-seed/profiles/*.mjs` |
| A3 | Request 4. With a job description, expertise rows allow Must have only, with the hint and the inline notice of the document, and add no points | `PriorityTabs.tsx`, `StrengthControl.tsx`, `adjustments.ts` |
| A4 | Request 5. Start and end years required on work history and portfolio items, with "Present", and an end year never earlier than the start. Items without years stay visible and the profile is flagged for update | `HistoryEditors.tsx`, `PortfolioEditor.tsx`, `lib/completeness.ts` |
| A5 | Item 4. Tie order: total, assessment, soonest availability, most recent availability update, then a random order fixed per search (seeded with the job id). The baseline is run with the cap at 20 and at 25 | `src/lib/matching/score.ts`, `preferences.ts`, the engine ordering |
| A6 | Item 5. Wording and labels of the result card and "About this result", with the new "How scoring works" text | `RankHeader.tsx`, `AboutResultModal.tsx`, `config.ts` |
| A7 | Item 3. Summaries on demand: `SUMMARY_COUNT` to 0, a route `POST /jobs/{id}/summaries`, a limit of 15 per search with a message when reached, a button on each card. The summary stays at 40 to 60 words | `stage2/summary.ts`, `engine-api` module, the app |

### Block B: data in the customer's Supabase project

| Task | What |
|---|---|
| B1 | A migration for the hard skills column: a list of up to 12 entries of up to 30 characters. The customer sees the scripts before they run |
| B2 | Sample hard skills text for the 98 demo profiles and the degree level, built with `npm run demo:build`, then the data is reloaded |

The field has no screen in this statement of work. The editor belongs to the next one, so only the database and the engine change.

### Block D: OpenSearch (built in parallel, deployed after the cost is agreed)

1. D1, a written design, cost and teardown plan as its own document in this folder.
2. D2, the bootstrap change set with `AllowOpenSearch` set to true, reviewed before it is applied.
3. D3, a Terraform module `opensearch` with the encryption, network and data access policies, a vector search collection, the tag of `loop8/CLAUDE.md` section 9, and the existing `enable_opensearch` variable made real. The way to declare the collection type is checked with read only AWS commands before the module is written.
4. D4, a vector index with 1024 dimensions and cosine similarity.
5. D5, a search interface in the engine with two implementations, the current in memory one and OpenSearch, chosen by `SEARCH_BACKEND`. Built and tested offline first.
6. D6, a second query by profile id. A nearest neighbour search returns only the best fragments, but Fit reads the whole profile, so for each shortlisted candidate (up to 200) all fragments are fetched with a filter on the profile id.
7. D7, a manual workflow that loads the index once, after F1, so it is loaded only once.
8. D8, verification: the same top 5 and top 10 as the in memory search on the five sample job descriptions, latency, the real cost after 24 hours, the least permissions for the worker role, and the teardown in the runbook.

### Block E: close

1. Measure cost and time again with the new Fit and with OpenSearch. The figures given to the customer so far (about 0.03 dollars and 9 seconds for 29 candidates) were measured with the earlier Fit and the cost was computed from published prices.
2. Run the checks of the customer document and write the test report.
3. Update the architecture page, the technical assessment, `PROJECT_PLAN.md`, the runbook and `loop8/README.md`. Several still say Bedrock for the Claude models and do not mention CloudFront or Cognito.
4. Handoffs for P3 and P4, the demo, and the decommission date of the POC environment.

## 4. Assumptions

| Assumption | Status |
|---|---|
| The customer's document of 2026-12-18 is the approval of the six ranges, with its changes | Approved |
| Where the call and the document differ on the weight of hard skills, the document wins, because it is written and later | Approved |
| The customer reads and approves the final text of `fit-rubric.md` after F2 | To confirm |
| Reading and writing the customer's Supabase project needs more than its URL and public key: a project invitation, or the customer runs the scripts we send | To confirm |
| The customer agrees to the monthly cost of OpenSearch before it is deployed. The AWS cost of the POC is the customer's | To confirm |
| The classic collection costs about 175 dollars a month with 1 OCU and about 350 with 2. These are estimates from the start plan, not measured | Estimate |
| The credit rules for languages follow the two levels the data has (Working and Fluent). The ranking spec of 2026-12-10 describes four levels, and moving to four changes profile data | To confirm |
| The summary length stays at 40 to 60 words. The customer said on the call that this can be revisited | To confirm |
| The extra scope (item 11 and the new requests) and the use of other funds for the summary of the whole search are settled by the project manager with the customer | To confirm |
| Items 8, 10, 12, 13 and 14 of the proposal are not built here | Approved |
| The Anthropic balance of the customer's key covers the measurement runs (a few dollars, from an earlier estimate) | To confirm |
| The classic collection type can be declared in Terraform with the provider version of the project | Not known yet |
| The kickoff date of the statement of work, which sets the end of its 30 day term | Not known yet |

## 5. Impact analysis

1. **What else it touches.** The engine, the app in `src/` (outside `loop8/`, so each issue that touches it gives its reason), Terraform in `loop8/infra`, the bootstrap template, the Supabase data and the demo seed.
2. **Rules of the project that change.** Section 3 of `loop8/CLAUDE.md` is updated in the pull request that builds X1 and X2.
3. **File conflicts.** F1 and F3 change the same engine files, so they are done in series. X2, A2 and A3 change the priorities modal, so they are also done in series.
4. **What could go wrong.** The ranges are read differently by the model than intended, which the live probes in F4 measure before v4 is switched on. A migration changes the customer's data, so it needs the project lead's approval. OpenSearch could cost more than estimated, and the AWS budget stops at 350 dollars a month, so the plan starts with 1 OCU and reads the real cost after 24 hours. A nearest neighbour search without the second query would give Fit less evidence than today. The week of work is tight for this scope, so what the customer sees (blocks F, X and A) goes first and OpenSearch can land after.
5. **Idle and running cost.** OpenSearch is the only new cost and it runs all the time while it exists. The removal of the components call saves one model call per candidate, which is measured in F4.
6. **New dependencies.** None planned. The OpenSearch client is a possible exception and gets named, with its reason, in the OpenSearch design before it is added.
7. **Customer facing effects.** After blocks X and A the hosted app shows the new suggestions, labels, rules and the summary button. After F4 it shows one score against the new ranges. After D8 the results are the same on OpenSearch.

## 6. Acceptance criteria

* [ ] A hiring manager can paste a job description and get a ranked list with one score on each card, in the hosted app
* [ ] The three part breakdown is gone from the engine response, the card and the panel
* [ ] The band texts in the prompt equal the approved `fit-rubric.md`, and a test checks it
* [ ] A profile with only tagline, bio, tags and hard skills scores at most 64 in the live probe, and the same work ended 3 years ago and 18 years ago scores in the expected ranges
* [ ] The same profile with a Bachelor's and with a Master's gets the same assessment
* [ ] The extraction returns no expertise, suggests Must haves and employers only as the document says, and a thin job description gets the notice
* [ ] Degree level works as a browse filter, a Must have and a priority, met when equal or higher
* [ ] With a job description, expertise rows allow Must have only and add no points, and the inline notice shows when a description is added
* [ ] Start and end years are required in the profile forms, and every demo item has years
* [ ] Location gives no partial credit, and work arrangement is a display line
* [ ] A summary is written only when requested, at most 15 per search, and the 16th request returns the limit message
* [ ] Ties are ordered as listed in A5, and the same search shows the same order on reload
* [ ] The baseline report shows the cap at 20% and at 25%
* [ ] The hard skills field exists in the database and has sample text on the 98 demo profiles
* [ ] The embeddings are stored in an OpenSearch collection, and the top 5 and top 10 of the five sample job descriptions equal those of the in memory search
* [ ] The OpenSearch cost after 24 hours is recorded as measured, with its source
* [ ] `npm test` and `npm run typecheck` in `loop8/engine` pass, `npm run build` passes, and every Terraform module test passes
* [ ] The architecture page, the runbook and the technical assessment describe what runs

## 7. Steps

* [x] Plan reviewed and approved by the project lead (2026-12-18)
* [x] Pull request 117 reviewed against the customer document
* [x] The Fit of fixed ranges merged behind `FIT_VERSION` (issue 121, pull request 122), applied with success
* [ ] This plan committed through its own issue and pull request (needs approval)
* [ ] F2, F3, X1, X2, A1, A3, A4, A5, A6, A7, D1 and D5, each with its own issue (needs approval)
* [ ] Access to write to the Supabase project agreed, then B1 and B2 (the migration needs approval)
* [ ] F1 and the one index rebuild, then F4 with the live probes (needs approval for the spend) and the switch to v4
* [ ] A2, after B2 has the degree level in the seed
* [ ] The monthly cost agreed, the bootstrap change applied, then D3 applied, D7 and D8 (each needs approval)
* [ ] Block E, handoffs and demo
