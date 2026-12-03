# Plan: host the app for testing, with a Cognito login in front of the engine

| | |
|---|---|
| Status | Approved by the project lead on 2026-12-03. The customer approved hosting the app for testing in the session of 2026-12-03, and the project manager records that in writing. Being built offline. Nothing exists in AWS for it |
| Phase | P3 (demo environment), also supports the P4 validation and the demo |
| Task | Publish the built app in the POC environment so the project lead, the engineers and the customer can test it with a link and no local install, and make the engine API accept only calls that carry a Cognito login, so nobody else can start model calls |
| Owner | Guillermo Sandoval |
| Date | 2026-12-03 |
| Sources | SOW sections 2, 5, 9 and 13. `loop8/docs/reports/technical-assessment.md` section 6. `loop8/infra/` (root module, `engine-api` routes and CORS, `engine-data`, `bootstrap/bootstrap.yaml`, `.checkov.yaml`, `scripts/put-secret.sh`). The app: `src/main.tsx`, `src/App.tsx`, `src/lib/session.tsx`, `src/lib/matching/remote.ts`, `extract.ts` and `score.ts`. The runbook `poc-environment.md` (B3c). AWS documentation on HTTP API JWT authorizers and on the Cognito hosted UI with the authorization code flow and PKCE |

All cost figures in this document are estimates. None has been measured.

## 1. What this task is for

1. Today the only way to try the app is to clone the repository, install the packages, run two terminals, and switch the simulated role in the app at every start, because the sign in is simulated (`src/lib/session.tsx`). The app reaches the real engine only when `VITE_ENGINE_URL` is in its `.env`, and that address is read with `aws apigatewayv2 get-apis`, so only someone with AWS access has it. A copy without it runs the placeholder extraction and scoring, with fixed results. That is what happens to the customer's team, who have no AWS access. Whoever runs the engine or its scripts locally also has to assume the engineer role to reach the models (runbook B3c).
2. Putting the app online alone would leave the engine API without any identity to check. Anyone with its address could start rankings and extractions that spend on the models. Today the damage is limited by the route throttling, the daily caps (100 jobs and 300 extractions) and the budget cuts, which at the prices measured before Amazon Ergo is in the order of $2 a day at most, and it could exhaust the day's quota so the testers cannot work. With the Claude models switched in, the calls also spend the balance of the customer's Anthropic account, which no budget action sees.
3. A hosted app lets a tester run real calls with only a link and an account. The browser calls the API, and the API calls the models with the roles of its own functions, so the tester needs no AWS access, no role and no `.env`: the address is part of the published build.
4. SOW section 9 promises a POC testing environment with a working demonstration, and the signed SOW diagram lists CloudFront for the frontend. The technical assessment (section 6) lists CloudFront and Cognito as not included, which this plan changes for the test environment (section 4, point 10).

## 2. What the design already decided

1. The app is the customer's code. The changes in `src/` are listed in section 3, item 6, and kept as small as possible. The engine is reached only through `extractRequirements` and `rankPool`.
2. The sign in inside the app stays simulated, on purpose, until the customer's own authentication pass. The Cognito login is an access control for the engine and for the hosted app. It does not give the app an identity.
3. Everything in AWS is Terraform in `loop8/infra/`, checked by the pipeline on the pull request and applied on merge to `loop8-develop`. Every resource carries the funding tag through the provider default tags. No account id, secret or password is written in any file.
4. The environment is temporary. It is decommissioned 30 days after the demo (SOW section 13, item 1) and the customer pays the AWS cost (item 3).
5. Plans are written before the work, and nothing is created in the customer's AWS account without the approval of the project lead.

## 3. What will be built

1. A module `loop8/infra/modules/auth`: a Cognito user pool where only an administrator creates users and there is no self sign up, one app client without a secret that uses the authorization code flow with PKCE (and the user and password flow for the command line token script of item 5), the scopes `openid` and `email`, callback and logout addresses for `http://localhost:5173/` and the CloudFront address, a token lifetime of 1 hour and a refresh lifetime of 7 days, and a hosted login domain with a prefix set by a variable. The user is not in Terraform.
2. In the module `engine-api`: a JWT authorizer, built from the issuer and the client id, attached to the three routes (`POST /jobs`, `GET /jobs/{id}` and `POST /extract`) when it is set, and `authorization` added to the CORS headers. Without the settings the routes behave as today, so the module tests and the existing environment do not change until the root sets them. A call without a valid token is answered 401 by API Gateway, before any function or model runs.
3. A module `loop8/infra/modules/frontend`: a private S3 bucket with public access blocked, encryption and a policy that denies plain HTTP, and a CloudFront distribution that reads it through an origin access control, redirects HTTP to HTTPS, compresses, uses the default `cloudfront.net` address and the smallest price class, and returns `/index.html` with status 200 for 403 and 404 because the app uses a browser router. A response headers policy with the basic security headers.
4. The root module calls the three modules, adds the CloudFront address to `app_origins` (the CORS of the API and of the engine bucket, with `http://localhost:5173` kept), and prints the outputs the build and the scripts need: API address, user pool id, client id, login domain, bucket and distribution id. None of them is a secret.
5. Scripts in `loop8/infra/scripts/`, in the style of `put-secret.sh`, that show the role and the last four digits of the account before they do anything: `create-test-user.sh`, which creates the one user and sets its password, asked with the typing hidden; `deploy-frontend.sh`, which fetches `origin/loop8-develop` and builds it in a clean temporary worktree, so the published app is exactly that commit whatever is checked out locally, with the Supabase values of the local, git ignored `.env` and the engine address and Cognito values looked up in AWS by name, uploads `dist/` with a long cache for the hashed files and no cache for `index.html`, and invalidates CloudFront, with a dry run mode; and `get-engine-token.sh`, which prints a one hour token for the scripts that call the API from a terminal, because `npm run baseline` uses the API and would otherwise get a 401.
6. Changes in the app, active only when `VITE_COGNITO_DOMAIN` and `VITE_COGNITO_CLIENT_ID` are set, so a copy without them runs as before. A new `src/lib/engineAuth.ts` with the login, the callback, the token storage and the refresh, with no new dependency. A new `src/components/EngineLoginGate.tsx` mounted in `src/main.tsx`, which shows nothing of the app until there is a valid login. A fetch that adds the token, passed by `score.ts` and `extract.ts` to the clients of `remote.ts`, which sends the user back to the login on a 401 it cannot fix by refreshing. In `src/lib/session.tsx`, an initial role taken from `VITE_DEFAULT_ROLE` when no role is stored, so a tester lands as a hiring manager. `.env.example` gets the new names. For Node, the baseline harness reads the token from `ENGINE_ID_TOKEN`.
7. Tests: module tests with the mocked provider for the three modules, tests of the login, the token and the fetch in the engine test suite, `bash -n` and, if available, ShellCheck on the scripts, and Checkov in the pipeline.
8. A change of `loop8/infra/bootstrap/bootstrap.yaml`, applied as a reviewed CloudFormation change set, that lets the apply role manage CloudFront and Cognito. The apply role has none of them today. Its S3 scope (`mavenscout-engine-*`) and its API Gateway scope already cover the bucket and the authorizer. Some create actions cannot be limited by resource name, and the change set will list them as they are.
9. Documents: this plan, the runbook (resources, how to deploy, how to create or change the user, how to remove), the infra README, the demo guide, the SOW differences in the technical assessment, `loop8/README.md`, and the build record.

Not built here: a gate in front of the site files (Lambda@Edge with the same user pool), a custom domain, a web application firewall, a deploy step in the pipeline, a spending limit for the Claude models, and per user limits.

## 4. Assumptions and decisions for the project lead

1. The customer approved hosting the app for testing "our way" in the session of 2026-12-03. The project manager records it in writing, and it includes the Cognito login, the API answering 401 without it, and the small changes in `src/`. This is checked before the first resource is created.
2. The site files are public. They carry the Supabase address and public key and the API address, because the build inlines them. The API address is no longer enough to start model calls. The Supabase key is the customer's own exposure, with the permissive development policies of his database, and it is not closed by this plan. The way to close it is the gate in front of the files, with the same user pool, and it is left as an open question for the customer.
3. The token the API checks is the ID token, with the client id as audience. It lives 1 hour and is refreshed with the refresh token, which lives 7 days. Both are kept in `sessionStorage`, so a closed tab asks for the login again, which the hosted login answers without typing while its own session lasts. A script on the page could read them, which is the usual limit of a browser app and is accepted for a test environment.
4. One shared user for the project lead, the engineers and the customer. It gives no trace of who used the app, and any logged in person is bounded by the same caps. The password is never written in the repository, Terraform, the state or a chat. The project manager sends the link and the password in two separate messages, and the password is changed after the demo.
5. The login domain prefix is `mavenscout-poc-login` by default and must be unique in the region. If it is taken, the apply fails with a clear error and the variable is changed.
6. The local app also needs the login once the API checks it, with the callback `http://localhost:5173/`. Someone who wants to run it against the real engine needs the engine address and the two Cognito values in the `.env`, which the project lead gives, and the same account. Once the API checks the login the address alone no longer starts a call. A copy that has the address but no Cognito values gets 401: the extraction falls back to its local extractor, as it does for any engine failure, and the ranking reports the error. A copy without the address keeps running the placeholder.
7. The command line client flow (user and password) is enabled on the app client only for `get-engine-token.sh`, so the baseline keeps working. It is an authentication path in addition to the hosted login and sends the password over TLS to Cognito. It is turned off by the variable that enables it when the baseline no longer needs it.
8. The deployed app is what is in `origin/loop8-develop` when the script runs, which includes Loop8's changes to `remote.ts` and `extract.ts`. It is not the customer's `main`, and it is not the local `loop8-develop`, which can be behind. The script prints the commit it built.
9. Checkov will probably report CloudFront access logging (CKV_AWS_86), a web application firewall (CKV_AWS_68), origin failover (CKV_AWS_310) and the minimum TLS version of the default certificate (CKV_AWS_174), plus the S3 checks already skipped for the other buckets, and possibly the Cognito multi factor setting. These are expectations until the run. Each skip is written in the Terraform with its reason, as in `engine-data`. The skip of CKV_AWS_309 on the routes is rewritten, because the routes now have an authorizer when it is set.
10. SOW alignment. CloudFront is in the SOW diagram and hosting is the POC testing environment of SOW section 9. Cognito is listed as not included in the technical assessment. It is added for the test environment by the project lead, to protect the customer's spending on the models, with the customer's approval. The pull request records the deviation and the technical assessment is updated to say so. Terraform and the pipeline remain the deviation already recorded. The changes in `src/` are new files and three small edits, listed here and in the issue. None of the six points agreed with the customer changes.
11. Cost per month, an estimate and not a measure: S3 and CloudFront well under one dollar at the traffic of a few testers, one Cognito user inside the free tier of the user pool (to be checked on the AWS pricing page before the apply), and no extra cost for the authorizer. The engine cost of what the testers run is unchanged and bounded by the daily caps. It is replaced by a measure from Cost Explorer after the first week.

## 5. Impact analysis

1. Files: the three modules and their tests, `main.tf`, `variables.tf` and `outputs.tf` of the root, `bootstrap.yaml`, the three scripts, the files of the app in section 3 item 6, the engine tests, and the documents. No change in the engine code or in the API contract besides the 401 for a call without a token.
2. AWS: one user pool with its client and login domain, one bucket, one distribution with its access control and headers policy, and one authorizer. The three routes and the CORS of the API and of the engine bucket change in place. The Terraform plan must show creations and those in place changes, and no destruction. It is read before the merge.
3. Order: the bootstrap change set first, because an apply without the CloudFront and Cognito permissions fails with access denied. Then the pull request, the merge and the apply. The API starts answering 401 at the apply, so the app with the login is deployed in the same session, and the baseline needs the token from then on.
4. Security: model calls need a login. Throttling and the caps stay as a second line. The site files and the Supabase key stay public (section 4, point 2).
5. Decommission: `terraform destroy` removes the bucket because of `force_destroy`, and the user pool with its user. The removal is listed in the runbook.
6. The engine does not change, so its tests are not affected. The baseline needs `ENGINE_ID_TOKEN`.

## 6. Acceptance criteria

1. `terraform fmt`, `terraform validate`, the module tests and Checkov pass with the pipeline versions, and the plan has only creations and the in place changes of section 5, with no destruction.
2. A request to any of the three routes without a token, or with an invalid one, is answered 401 and no function runs. With a valid token it works as before.
3. The hosted app shows only the login until there is a session. After the login a tester lands as a hiring manager, reads a job description and runs a ranking on the deployed engine, with results and summaries, and no CORS error in the console.
4. A link such as `/openings` or `/admin` loads the app. `index.html` is not cached and the hashed files are cached for a long time.
5. The local app works with the login, and `npm run baseline` works with `ENGINE_ID_TOKEN`.
6. The repository, the logs of the scripts and the pull request contain no password, token, key, account id or API address.
7. The cost of the first week is read from Cost Explorer and written in the plan.
8. A destroy plan lists exactly the new resources.
9. The documents of section 3, item 9 are updated.
10. The project manager gives the customer the link and the password.

## 7. Remaining steps

1. Open the issue, with the approval of the project lead.
2. Create the branch `feature/<issue>-frontend-hosting` and build the modules, the app changes, the scripts, the tests and the documents offline.
3. Review the bootstrap change set and run it, with the approval of the project lead.
4. Push, open the pull request, read the plan of Terraform, and merge for the apply, each with approval.
5. Create the user with the script, deploy the app, and check criteria 2 to 5.
6. Write the build record (section 8) and hand the link to the project manager.
7. After one week, record the cost. At the decommission, destroy the environment.
