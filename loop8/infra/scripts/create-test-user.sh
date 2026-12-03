#!/usr/bin/env bash
# Create, or reset the password of, the test user of the hosted app, without showing the password.
#
# Usage: loop8/infra/scripts/create-test-user.sh <user name>
# Example: loop8/infra/scripts/create-test-user.sh loop8-test
#
# The user name is any name of 3 to 64 letters, digits and the characters . _ + - . The user has no email address.
#
# The user pool only lets an administrator create users. The password is asked for with the typing
# hidden and is sent to Cognito from a temporary file readable only by you, so it is never in the
# command line, the shell history or the Terraform state. The file is deleted on exit. Nothing but
# the role, the last four digits of the account and the user name is printed. The password is
# permanent, so the user is not asked to change it at the first login.
set -euo pipefail

if [ "$#" -ne 1 ] || ! [[ "$1" =~ ^[A-Za-z0-9._+-]{3,64}$ ]]; then
  echo "Usage: $0 <user name>   (3 to 64 letters, digits and . _ + - )" >&2
  exit 2
fi

username="$1"
region="${AWS_REGION:-us-east-1}"

# Show where this will run before anything is written.
arn=$(aws sts get-caller-identity --query Arn --output text)
account=$(aws sts get-caller-identity --query Account --output text)
echo "Role:    ${arn##*:}"
echo "Account: ending in ${account: -4}"
echo "User:    ${username} (${region})"
read -r -p "Is this the MavenScout account? Type yes to continue: " answer
[ "$answer" = "yes" ] || { echo "Cancelled." >&2; exit 1; }

pool_id=$(aws cognito-idp list-user-pools --region "$region" --max-results 60 \
  --query "UserPools[?Name=='mavenscout-engine-users'].Id | [0]" --output text)
if [ -z "$pool_id" ] || [ "$pool_id" = "None" ]; then
  echo "The user pool mavenscout-engine-users does not exist. Apply the Terraform first." >&2
  exit 1
fi

read -r -s -p "Password (hidden, at least 14 characters with upper and lower case, a number and a symbol): " password
echo
read -r -s -p "Repeat the password: " again
echo
[ "$password" = "$again" ] || { echo "The two passwords differ. Nothing was changed." >&2; exit 1; }
[ -n "$password" ] || { echo "Empty password. Nothing was changed." >&2; exit 1; }

tmp=$(mktemp)
chmod 600 "$tmp"
trap 'rm -f "$tmp"' EXIT

if aws cognito-idp admin-get-user --region "$region" --user-pool-id "$pool_id" --username "$username" >/dev/null 2>&1; then
  echo "The user exists. Its password will be reset."
else
  # SUPPRESS: nothing is sent, the project manager hands over the link and the password.
  aws cognito-idp admin-create-user --region "$region" --user-pool-id "$pool_id" --username "$username" \
    --message-action SUPPRESS >/dev/null
  echo "User created."
fi

export POOL_ID="$pool_id" USER_NAME="$username" NEW_PASSWORD="$password"
python3 - "$tmp" <<'PY'
import json, os, sys
with open(sys.argv[1], "w") as f:
    json.dump({"UserPoolId": os.environ["POOL_ID"], "Username": os.environ["USER_NAME"],
               "Password": os.environ["NEW_PASSWORD"], "Permanent": True}, f)
PY
unset NEW_PASSWORD password again

aws cognito-idp admin-set-user-password --region "$region" --cli-input-json "file://${tmp}" >/dev/null
echo "Password set for ${username}. The temporary file was deleted."
