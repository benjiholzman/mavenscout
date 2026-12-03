# auth

The login of the test environment: a Cognito user pool with one app client, which the HTTP API of the engine uses to accept only signed in calls. The sign in inside the app stays simulated.

## What it does

1. Creates the user pool `<name_prefix>-users`. Only an administrator creates users, there is no self sign up and no self service recovery, and the password policy needs 14 characters with upper and lower case, a number and a symbol. The pool can be destroyed, because the environment is temporary.
2. Creates the app client `<name_prefix>-app`, without a secret because a browser cannot keep one. It allows the authorization code flow only (with PKCE, which the app uses) and the scopes `openid` and `email`, and sends the browser back only to `callback_urls`. Tokens last 1 hour and the refresh token 7 days. When `enable_password_flow` is true it also allows the user and password flow, which only `scripts/get-engine-token.sh` uses so the baseline can call the API.
3. Creates the hosted login domain `<domain_prefix>.auth.<region>.amazoncognito.com`. The prefix must be unique in the region, and the apply fails if it is taken.
4. Outputs the user pool id, the client id, the issuer and the login host. None of them is a secret.

## The user

Terraform never creates the user, so no password is in the code or in the state. The project lead runs `loop8/infra/scripts/create-test-user.sh <email>`, which asks for the password with the typing hidden. See the runbook B5.

## Test

```bash
terraform -chdir=loop8/infra/modules/auth init -backend=false
terraform -chdir=loop8/infra/modules/auth test
```
