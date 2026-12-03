#!/usr/bin/env bash
# Build the app from origin/loop8-develop and publish it to the test environment.
#
# Usage: loop8/infra/scripts/deploy-frontend.sh [--dry-run]
#
# The app that is published is exactly what is in origin/loop8-develop. The script fetches it and builds
# it in a clean temporary worktree, so the branch you have checked out, your local loop8-develop (which
# may be behind) and any uncommitted change play no part. It prints the commit it built.
#
# The build needs the Supabase address and public key. They are read from the git ignored .env of the
# repository you run this from and are never printed. The engine address, the Cognito login values and the
# bucket and distribution are looked up in AWS by name, with the role you are using. VITE_DEFAULT_ROLE is set
# to hiring_manager, so a tester lands as a hiring manager.
#
# Files under assets/ have hashed names and are uploaded with a one year cache. index.html and the other
# files in the root are uploaded with no cache, and CloudFront is invalidated at the end.
#
# --dry-run builds the app and prints what would be uploaded. It writes nothing to AWS.
set -euo pipefail

dry_run=0
case "${1:-}" in
  "") ;;
  --dry-run) dry_run=1 ;;
  *) echo "Usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

region="${AWS_REGION:-us-east-1}"
repo=$(git rev-parse --show-toplevel)
[ -f "${repo}/.env" ] || { echo "No .env in ${repo}. It must hold VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY." >&2; exit 1; }

env_value() { # the value of a name in the .env, without printing it
  grep -E "^$1=" "${repo}/.env" | head -n 1 | cut -d= -f2- | sed -e "s/^['\"]//" -e "s/['\"]$//"
}
supabase_url=$(env_value VITE_SUPABASE_URL || true)
supabase_key=$(env_value VITE_SUPABASE_ANON_KEY || true)
brandfetch=$(env_value VITE_BRANDFETCH_CLIENT_ID || true)
[ -n "$supabase_url" ] && [ -n "$supabase_key" ] || { echo "The .env lacks VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY." >&2; exit 1; }

# Show where this will run before anything is looked up or written.
arn=$(aws sts get-caller-identity --query Arn --output text)
account=$(aws sts get-caller-identity --query Account --output text)
echo "Role:    ${arn##*:}"
echo "Account: ending in ${account: -4}"
echo "Region:  ${region}"
[ "$dry_run" -eq 1 ] && echo "Mode:    dry run, nothing is written to AWS"
read -r -p "Is this the MavenScout account? Type yes to continue: " answer
[ "$answer" = "yes" ] || { echo "Cancelled." >&2; exit 1; }

# Names are fixed by the Terraform in loop8/infra.
api=$(aws apigatewayv2 get-apis --region "$region" --query "Items[?Name=='mavenscout-engine-api'].ApiEndpoint | [0]" --output text)
pool_id=$(aws cognito-idp list-user-pools --region "$region" --max-results 60 --query "UserPools[?Name=='mavenscout-engine-users'].Id | [0]" --output text)
[ "$api" != "None" ] && [ "$pool_id" != "None" ] || { echo "The engine API or the user pool does not exist. Apply the Terraform first." >&2; exit 1; }
client_id=$(aws cognito-idp list-user-pool-clients --region "$region" --user-pool-id "$pool_id" --query "UserPoolClients[?ClientName=='mavenscout-engine-app'].ClientId | [0]" --output text)
domain_prefix=$(aws cognito-idp describe-user-pool --region "$region" --user-pool-id "$pool_id" --query "UserPool.Domain" --output text)
login_domain="${domain_prefix}.auth.${region}.amazoncognito.com"
bucket="mavenscout-engine-frontend-${account}"
read -r distribution domain < <(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='mavenscout-engine test app'].[Id,DomainName] | [0]" --output text)
[ -n "${distribution:-}" ] && [ "$distribution" != "None" ] && [ "$client_id" != "None" ] || { echo "The distribution or the app client does not exist. Apply the Terraform first." >&2; exit 1; }
aws s3api head-bucket --bucket "$bucket" >/dev/null

# A clean copy of origin/loop8-develop, whatever is checked out here.
git -C "$repo" fetch origin loop8-develop --quiet
work=$(mktemp -d)
trap 'git -C "$repo" worktree remove --force "${work}/src" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
git -C "$repo" worktree add --detach --quiet "${work}/src" origin/loop8-develop
echo "Building: $(git -C "${work}/src" log -1 --format='%h %s')"

(
  cd "${work}/src"
  npm ci --silent --no-audit --no-fund
  VITE_SUPABASE_URL="$supabase_url" VITE_SUPABASE_ANON_KEY="$supabase_key" VITE_BRANDFETCH_CLIENT_ID="$brandfetch" \
  VITE_ENGINE_URL="$api" VITE_COGNITO_DOMAIN="$login_domain" VITE_COGNITO_CLIENT_ID="$client_id" \
  VITE_DEFAULT_ROLE="hiring_manager" npm run build --silent
)
dist="${work}/src/dist"
[ -f "${dist}/index.html" ] || { echo "The build produced no index.html." >&2; exit 1; }

flags=()
[ "$dry_run" -eq 1 ] && flags+=(--dryrun)

aws s3 sync "${dist}/assets" "s3://${bucket}/assets" --delete --region "$region" \
  --cache-control "public,max-age=31536000,immutable" ${flags[@]+"${flags[@]}"}
aws s3 sync "$dist" "s3://${bucket}" --delete --region "$region" --exclude "assets/*" \
  --cache-control "no-cache" ${flags[@]+"${flags[@]}"}

if [ "$dry_run" -eq 1 ]; then
  echo "Dry run finished. Nothing was written to AWS."
  exit 0
fi

aws cloudfront create-invalidation --distribution-id "$distribution" --paths "/*" --query "Invalidation.Status" --output text
echo "Published. The app is at https://${domain}"
