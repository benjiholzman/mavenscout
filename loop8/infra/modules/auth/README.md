# auth

The login of the test environment: a Cognito user pool with one app client, which the HTTP API of the engine uses to accept only signed in calls. The sign in inside the app stays simulated.

## What it does

1. Creates the user pool `<name_prefix>-users`. Only an administrator creates users, there is no self sign up and no self service recovery, and the password policy needs 14 characters with upper and lower case, a number and a symbol. The pool can be destroyed, because the environment is temporary.
2. Creates the app client `<name_prefix>-app`, without a secret because a browser cannot keep one. It allows the authorization code flow only (with PKCE, which the app uses) and the scope `openid`, and sends the browser back only to `callback_urls`. Tokens last 1 hour and the refresh token 7 days. When `enable_password_flow` is true it also allows the user and password flow, which only `scripts/get-engine-token.sh` uses so the baseline can call the API.
3. Creates the hosted login domain `<domain_prefix>.auth.<region>.amazoncognito.com`. The prefix must be unique in the region, and the apply fails if it is taken.
4. Creates the shared test user (`loop8-test` by default, no email address) with a permanent password that Terraform generates, and the secret `mavenscout/test-user` that holds the user name and the password. The password is in the secret and in the Terraform state, so the roles that read the state can read it. No message is sent.

## The user

Read the user name and the password with `aws secretsmanager get-secret-value --secret-id mavenscout/test-user --query SecretString --output text`. To change the password, replace the generated value with `terraform taint random_password.test_user` in a pull request that applies it. See the runbook B5.

## Test

```bash
terraform -chdir=loop8/infra/modules/auth init -backend=false
terraform -chdir=loop8/infra/modules/auth test
```
