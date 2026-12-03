#!/usr/bin/env bash
# Print a one hour ID token for the engine API, for scripts that call it from a terminal, such as
# `npm run baseline`. The API answers 401 to a call without one.
#
# Usage: export ENGINE_ID_TOKEN=$(loop8/infra/scripts/get-engine-token.sh <user name>)
#
# The user name and the password are in the secret mavenscout/test-user. The password is asked for with the typing hidden and is sent to Cognito from a temporary file
# readable only by you, never in the command line. Only the token goes to the standard output, all
# messages go to the standard error. The call to Cognito is public and needs no AWS credentials when
# COGNITO_CLIENT_ID is set (the id of the app client, which is not a secret). Without it the id is
# looked up with your AWS role.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "Usage: export ENGINE_ID_TOKEN=\$($0 <user name>)" >&2
  exit 2
fi

username="$1"
region="${AWS_REGION:-us-east-1}"
client_id="${COGNITO_CLIENT_ID:-}"

if [ -z "$client_id" ]; then
  pool_id=$(aws cognito-idp list-user-pools --region "$region" --max-results 60 \
    --query "UserPools[?Name=='mavenscout-engine-users'].Id | [0]" --output text)
  [ -n "$pool_id" ] && [ "$pool_id" != "None" ] || { echo "User pool not found." >&2; exit 1; }
  client_id=$(aws cognito-idp list-user-pool-clients --region "$region" --user-pool-id "$pool_id" \
    --query "UserPoolClients[?ClientName=='mavenscout-engine-app'].ClientId | [0]" --output text)
  [ -n "$client_id" ] && [ "$client_id" != "None" ] || { echo "App client not found." >&2; exit 1; }
fi

read -r -s -p "Password for ${username} (hidden): " password >&2
echo >&2
[ -n "$password" ] || { echo "Empty password." >&2; exit 1; }

tmp=$(mktemp)
chmod 600 "$tmp"
trap 'rm -f "$tmp"' EXIT

export CLIENT_ID="$client_id" USER_NAME="$username" USER_PASSWORD="$password"
python3 - "$tmp" <<'PY'
import json, os, sys
with open(sys.argv[1], "w") as f:
    json.dump({"AuthFlow": "USER_PASSWORD_AUTH", "ClientId": os.environ["CLIENT_ID"],
               "AuthParameters": {"USERNAME": os.environ["USER_NAME"], "PASSWORD": os.environ["USER_PASSWORD"]}}, f)
PY
unset USER_PASSWORD password

aws cognito-idp initiate-auth --region "$region" --no-sign-request --cli-input-json "file://${tmp}" \
  --query "AuthenticationResult.IdToken" --output text
