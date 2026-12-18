# Loop8 workspace: MavenScout ranking engine POC

| | |
|---|---|
| Status | Living index |
| Phase | P0 to P4 |
| Task | Everything Loop8 writes and builds for this POC |
| Owner | Guillermo Sandoval |
| Date | 2026-11-13 |
| Sources | `loop8/CLAUDE.md`, the documents listed below |

This folder holds everything Loop8 creates in this repository. `loop8-develop` is the source of truth for Loop8's work and `main` is never touched. The rules for working here are in [CLAUDE.md](CLAUDE.md), which the root `CLAUDE.md` loads. The customer's own documents stay in `docs/`.

## Documents

| Document | What it is |
|---|---|
| [CLAUDE.md](CLAUDE.md) | Engagement rules: branches, approvals, AWS rules, writing rules, how to work |
| [docs/sow/SOW-MavenScout-GenAI-POC.md](docs/sow/SOW-MavenScout-GenAI-POC.md) | Scope extract of the signed SOW |
| [docs/planning/PROJECT_PLAN.md](docs/planning/PROJECT_PLAN.md) | Delivery plan: phases, current state, engine direction, open questions |
| [docs/planning/poc-start-plan.md](docs/planning/poc-start-plan.md) | Plan for starting the engine build: decisions of 2026-11-17, Terraform and a simple GitHub Actions pipeline, spending limit, acceptance criteria and ordered steps |
| [docs/planning/test-cases-draft.md](docs/planning/test-cases-draft.md) | Draft of harder vocabulary mismatch test cases |
| [docs/planning/walking-skeleton-plan.md](docs/planning/walking-skeleton-plan.md) | Plan for the walking skeleton: the asynchronous job pipeline with a stub engine (blueprint step 7) |
| [docs/planning/engine-deploy-plan.md](docs/planning/engine-deploy-plan.md) | Plan to deploy the walking skeleton in the customer account with Terraform and the pipeline, replacing runbook Part D |
| [docs/planning/engine-secret-read-plan.md](docs/planning/engine-secret-read-plan.md) | Plan to let the engineers read the engine secrets through the role they already assume |
| [docs/planning/anthropic-secret-plan.md](docs/planning/anthropic-secret-plan.md) | Plan for the secret that holds the customer's Anthropic API key and the read access of the worker and the extract Lambda, with no key value in the repository, the plan or the state |
| [docs/planning/model-router-plan.md](docs/planning/model-router-plan.md) | Plan for the model router that sends each call to Bedrock or to the Anthropic API by model id, with the pairing of Nova and Claude models by role and the checklist to switch |
| [docs/planning/ergo-model-plan.md](docs/planning/ergo-model-plan.md) | Plan to let the engine call Amazon Ergo 1.0 through Bedrock and make it the text model of the Amazon set in place of Nova Pro (Nova Lite with Ergo, and Haiku with Sonnet), with the client rules it needs and the permissions of the worker and extract roles |
| [docs/planning/frontend-hosting-plan.md](docs/planning/frontend-hosting-plan.md) | Plan to host the app for testing on S3 and CloudFront with a Cognito login that the engine API requires, so only people with the test account can start model calls |
| [docs/planning/nova-temporary-models-plan.md](docs/planning/nova-temporary-models-plan.md) | Plan to use Amazon Nova Lite and Nova Pro temporarily while GPT-6 and Claude 5.5 models are blocked, and to let the engineers call them |
| [docs/planning/worker-engine-connect-plan.md](docs/planning/worker-engine-connect-plan.md) | Plan to connect the semantic engine to the worker in AWS: model access, the Supabase secret, the index artifact, settings and the 150% budget cut |
| [docs/planning/engine-hardening-plan.md](docs/planning/engine-hardening-plan.md) | Plan and build record for the model call limits of the semantic engine: request timeout, run deadline, longer retry and fewer parallel calls after a throttle |
| [docs/planning/summary-writing-plan.md](docs/planning/summary-writing-plan.md) | Plan and build record for the written summaries: the prompt, the checks, the retry, the live measurements and how it relates to pull request 78 |
| [docs/planning/extract-route-plan.md](docs/planning/extract-route-plan.md) | Plan for the `POST /extract` route and the `extract` Lambda that run the AI extraction of the job description: role, limits, daily cap, alarms, cost cut and the measurement |
| [docs/planning/extract-format-fix-plan.md](docs/planning/extract-format-fix-plan.md) | Plan to keep the model names that carry the hint of the list line, log what the model returned, and measure the extraction with each candidate model on the five sample ToRs |
| [docs/planning/components-regional-guard-plan.md](docs/planning/components-regional-guard-plan.md) | Plan for the guard that sets a regional experience score of 80 or more to 0 when the evidence does not contain the words the model relied on, with the check and the measurement |
| [docs/planning/close-poc-plan.md](docs/planning/close-poc-plan.md) | Plan to close the proof of concept: the changes the customer asked for in writing on 2026-12-18 on top of the seven items of the proposal, the new Fit ranges, the move of the vector search to OpenSearch Serverless, assumptions, impact and acceptance criteria |
| [docs/architecture/index.html](docs/architecture/index.html) | The engine blueprint, a bilingual web page (open it in a browser). Rules, math, architecture, request lifecycle, pipeline, technology choices, cost, risks, starting plan. Diagram sources are in `docs/architecture/diagrams/` |
| [docs/architecture/interactive-resources.md](docs/architecture/interactive-resources.md) | Catalog of the published web page for the engine blueprint: its link, versions, companion files and how to keep it in sync |
| [docs/client-proposal/MavenScout-AI-Ranking-Proposal.en.md](docs/client-proposal/MavenScout-AI-Ranking-Proposal.en.md) | The Flows and Costs document sent to the customer, with its [PDF](docs/client-proposal/Flows-and-Costs.pdf), flowchart and charts |
| [docs/client-proposal/fit-rubric.md](docs/client-proposal/fit-rubric.md) | The job description assessment (Fit) for the customer: what it reads and ignores, the six fixed score ranges, the spread measured on 2026-12-10, the checks, known limits and cost. Draft, pending approval of the ranges |
| [docs/reports/technical-assessment.md](docs/reports/technical-assessment.md) | Technical assessment (SOW deliverable 1): findings, inputs and outputs, cost, architecture, differences from the SOW diagram |
| [docs/reports/first-real-runs-report.md](docs/reports/first-real-runs-report.md) | Report of the first real runs of the semantic engine in the customer account: results, time, cost with its sources, findings and deviations from the blueprint |
| [evidences/README.md](evidences/README.md) | Redacted raw output of the live checks of the POC environment, one folder per environment and date, with the format and the rules. The first runs are in `poc/2026-11-21/` |
| [docs/runbooks/poc-environment.md](docs/runbooks/poc-environment.md) | AWS POC environment runbook: read-only checks and their findings, create steps, teardown, inventory |
| [docs/handoffs/phase0-repo-setup.md](docs/handoffs/phase0-repo-setup.md) | Handoff for P0 |
| [docs/handoffs/phase1-discovery-architecture.md](docs/handoffs/phase1-discovery-architecture.md) | Handoff for P1: discovery, technical assessment, architecture and cost per ranking |
| [docs/handoffs/phase2-parsing-matching.md](docs/handoffs/phase2-parsing-matching.md) | Handoff for P2: job description parsing and the matching engine |
| [infra/](infra/) | Terraform for the POC environment and the one bootstrap template (`infra/bootstrap/bootstrap.yaml`, draft, not deployed). Pre-commit checks are in `.pre-commit-config.yaml` |
| [docs/best-practices/documentation-generation.md](docs/best-practices/documentation-generation.md) | Rules for every document Loop8 writes: language, punctuation, plans, diagrams, web pages |
| [docs/best-practices/terraform-and-pipeline.md](docs/best-practices/terraform-and-pipeline.md) | Rules for the Terraform, the bootstrap template, the GitHub Actions pipeline and the pre-commit checks |

## Local only

`loop8/internal/` is gitignored and never committed. It holds work hours, project context and session notes. Each team member keeps their own copy. Three files outside it are also gitignored: `CLAUDE.local.md`, `.claudetask` and `.scratch/`.

## Checking documents

Markdown is checked with markdownlint using the configuration in this folder:

```bash
npx markdownlint-cli --config loop8/.markdownlint.json "loop8/docs/**/*.md" "loop8/*.md"
```
