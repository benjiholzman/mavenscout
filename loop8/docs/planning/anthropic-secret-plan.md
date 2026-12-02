# Plan: Secrets Manager secret for the Anthropic API key

| | |
|---|---|
| Status | Applied on 2026-12-02 (pull request 96) and the key uploaded. Checked read only (section 8) |
| Phase | P3 (model access, a prerequisite to measure other models) |
| Task | Create the secret that will hold the customer's Anthropic API key, and let the worker and the extract Lambda read it, without the key ever passing through the repository, the pipeline, the Terraform state or a chat |
| Owner | Guillermo Sandoval |
| Date | 2026-12-02 |
| Sources | `loop8/infra/modules/engine-secrets`, `loop8/infra/modules/engine-api`, `loop8/infra/scripts/put-secret.sh`, `loop8/docs/runbooks/poc-environment.md` (A6, A9, A10, B2), `loop8/docs/planning/PROJECT_PLAN.md` (model roles), `loop8/docs/planning/engine-secret-read-plan.md` |

All cost figures in this document are estimates. None has been measured in this account.

## 1. What this task is for

The engine calls only Amazon Nova models, as a temporary measure. The models chosen for the POC, Claude Haiku 5.5, Claude Sonnet 5.5 and the GPT-6 models, are not available through Bedrock in the customer's account: the Claude quotas are 0 and the GPT-6 models are rejected (runbook A6, A9 and A10). The customer has an Anthropic API key, and Claude Haiku 5.5 and Sonnet 5.5 can be called directly with it.

Using the key needs two steps. This plan is the first: a place to keep the key that the two Lambdas that call models can read. The second step, a separate plan and pull request, adds the Anthropic provider to the engine, a spending guard, a fallback to Nova and the measurement against the baseline. This plan sends no data to Anthropic and changes no model call.

## 2. What the design already decided

1. A secret is created empty by Terraform and filled by hand with `loop8/infra/scripts/put-secret.sh`, which asks for the value without showing it. No secret value is in the repository, the plan or the state. The `supabase` secret was made this way (runbook B2).
2. The apply role can only manage secrets named `mavenscout/...` and policies and roles named `mavenscout-engine-...`.
3. A role gets the least access it needs: one action on named resources, no wildcard. The worker role reads the secrets it names, and the extract role has no access beyond logs, its model and one counter key (pull request 87).
4. The engineers read the module secrets through the role they assume, `mavenscout-engine-titan-invoke`, because `Loop8-ReadOnly` cannot be changed (runbook B2).
5. Settings of the functions hold names and never values. The Lambdas read the secret at run time.

## 3. What will be built

1. In `loop8/infra/main.tf`, the `engine_secrets` module creates a second secret, `mavenscout/anthropic`, next to `supabase`.
2. In the `engine-api` module, a new variable `anthropic_secret_id` that sets `ANTHROPIC_SECRET_ID` on the worker and on the extract Lambda when it is not empty, and a new variable `extract_secret_arns` that adds one statement, `ReadAnthropicKey`, to the extract role when the list is not empty. The worker already takes a list of secret ARNs (`secret_arns`), so the Anthropic ARN is added there.
3. In the root, the wiring of the two new values from the outputs of `engine_secrets`.
4. Offline tests for the module of the secrets (two secrets, one policy resource each) and for `engine-api` (the worker reads exactly the named ARNs, the extract role reads only the Anthropic one and nothing without it, the setting reaches both functions only when set).
5. Documents: the runbook (inventory rows, written the day the resources are created, and the upload step), the READMEs of the two modules, the infra README and the index row in `loop8/README.md`.

Not built here: any engine code, a model change, a spending limit, the fallback to Nova, and any change to the existing Bedrock permissions.

## 4. Assumptions and decisions for the project lead

1. The secret holds one JSON object with one key, `ANTHROPIC_API_KEY`, uploaded with `put-secret.sh mavenscout/anthropic ANTHROPIC_API_KEY`, run in a normal terminal so the hidden prompt works.
2. The role the engineers assume can also read the key, because the existing module policy covers every secret of the module. This lets the measurement runs of the second pull request fetch the key from Secrets Manager and not from a file or a shell variable. If it is not wanted, the key can go in its own module call, with no reader role.
3. The extract role gets one secret read. Until now it had none, and the checks written after pull request 87 expect three statements in its policy. After this change it has four, and the runbook is updated to say so.
4. The Lambdas are not in a VPC (no `vpc_config` in `loop8/infra/modules/engine-api/main.tf`), so they already have internet access and no network change is needed to reach the Anthropic API later.
5. The AWS budget actions only watch AWS spending. They do not see spending on the Anthropic account. The only limit there is the prepaid balance of the customer's account, and the second pull request adds a limit of our own and a fallback. Until then no code uses the key.
6. SOW alignment. The SOW and the blueprint describe an engine that runs on AWS. Calling the Anthropic API sends the text of the job description and fragments of the candidate profiles (today the demo profiles) outside AWS. This is a deviation from the AWS only design, it is the customer's choice of key, and the project manager handles the written confirmation with the customer. This pull request adds no scope and sends no data. It is the smallest step that lets the key be stored safely. The recommendation for the decommissioning is to revoke the key in the Anthropic console with the rest of the POC resources.
7. Cost. A secret has a small fixed monthly charge and a charge per read. The amount is not checked here and counts as an estimate until the bill shows it. The worker reads the secret once per job and the extract Lambda once per cold start, which are low numbers.

## 5. Impact analysis

1. Files: `loop8/infra/main.tf`, `loop8/infra/modules/engine-api/main.tf` and `variables.tf`, the two test files, the runbook, the module and infra READMEs and the planning index. No change in the engine code, in `src/lib/matching/` or in the app.
2. Expected plan of the pipeline: 1 to add (the secret) and 5 to change in place (the module read policy that gains the new ARN, the inline policies of the worker and of the extract role, and the settings of the two functions), 0 to destroy. The source code hash of the functions does not change. The plan is read in the pull request before the merge.
3. Running behavior: none. No code reads the new setting yet, and the new permissions are not used until the second pull request.
4. Security: the key does not exist in AWS until the project lead uploads it. Once uploaded it can be read by the worker role, the extract role and the engineers' role, each by name and nothing else.
5. Checkov: the new secret goes through the existing `for_each` resource, so the two skips already written for it (default AWS key, no rotation) apply, with the same reasons.

## 6. Acceptance criteria

1. Terraform creates the container with no secret version, and no value appears in the plan, the state or the repository.
2. The worker role can read the Supabase and Anthropic secrets and no other. The extract role can read the Anthropic secret and no other. No policy statement uses a wildcard resource.
3. Both functions receive `ANTHROPIC_SECRET_ID` with the secret name, and only when it is set.
4. `terraform fmt -check`, `terraform validate` and the offline `terraform test` of the `engine-secrets` and `engine-api` modules pass, and the Checkov check of the pipeline passes.
5. After the apply, read only checks show that the secret exists with no value, and a policy simulation shows that the worker role and the extract role can read it and cannot read another secret. The runbook records the new resources the same day.
6. The project lead uploads the key with `put-secret.sh`, and a check shows the key name and not its value.

## 7. Remaining steps

1. Build and test locally on branch `feature/94-anthropic-secret`.
2. Push the branch and open the pull request against `loop8-develop`. Each needs the approval of the project lead.
3. Read the Terraform plan in the pull request and compare it with section 5.
4. Merge after review. The pipeline applies it.
5. Run the read only checks of criterion 5 with the AWS login, update the runbook and write section 8.
6. The project lead uploads the key and the check of criterion 6 is run.
7. Then the plan of the second pull request, the Anthropic provider of the engine.

## 8. Build record

Built on 2026-12-02 on branch `feature/94-anthropic-secret`, as planned in section 3, and merged as pull request 96. The pull request of the regional guard (95) was merged first, and its apply did not touch this change.

1. Terraform: the secret `mavenscout/anthropic`, the new read statement of the extract role, the secret in the worker statement, `ANTHROPIC_SECRET_ID` on the worker and the extract function, and the module policy of the engineers with both secrets. Tests: `engine-secrets` 6 of 6 and `engine-api` 21 of 21, `terraform fmt -check` and `terraform validate`. The Checkov check of the pipeline passed.
2. The plan of the pipeline was 1 to add, 5 to change in place and 0 to destroy, as expected, with no secret version in it. The apply finished with `Apply complete! Resources: 1 added, 5 changed, 0 destroyed.`
3. Read only checks after the apply, with the session of the MavenScout account:
   1. The secret existed with no version and carried the funding tag.
   2. A policy simulation of `secretsmanager:GetSecretValue` gave: worker role, allowed on the Anthropic secret and on the Supabase secret. Extract role, allowed on the Anthropic secret and `implicitDeny` on the Supabase secret.
   3. The names of the environment variables: `ANTHROPIC_SECRET_ID` is on the worker and on the extract function and not on the api. No value was read.
4. The project lead uploaded the key with `loop8/infra/scripts/put-secret.sh mavenscout/anthropic ANTHROPIC_API_KEY`. The check without showing the value: one version with the stage `AWSCURRENT`, one key called `ANTHROPIC_API_KEY`, not empty, with the prefix of an Anthropic key and with no spaces or line breaks.
5. Smoke test, outside the repository: one call of 18 input tokens and 4 output tokens to `claude-haiku-5-5` and to `claude-sonnet-5-5`, both answered, for about $0.00008 in total (an estimate from the published prices). Nothing in the engine reads the key yet. `model-router-plan.md` adds the code that does.
