# frontend

Hosting of the built app for the test environment: a private S3 bucket that only CloudFront can read, and a CloudFront distribution on its default address.

## What it does

1. Creates the bucket `<name_prefix>-frontend-<account id>` with public access blocked, encryption, a policy that denies plain HTTP and `force_destroy`, so the decommission does not stop on a full bucket. The name is inside the scope of the apply role.
2. Creates the distribution, with an origin access control that signs the reads, HTTP redirected to HTTPS, compression, the smallest price class, the default `cloudfront.net` certificate and a response headers policy (HSTS, no framing, no content type sniffing). A missing path (403 or 404) returns `/index.html` with 200, because the app uses a browser router.
3. Lets only this distribution read the bucket, through the bucket policy.

Terraform does not upload the files. The workflow `.github/workflows/frontend.yml` builds the app on every merge to `loop8-develop` that touches it, uploads it and invalidates the distribution. The site files are public. Who may start model calls is decided by the Cognito login on the API, see the module `auth`.

## Test

```bash
terraform -chdir=loop8/infra/modules/frontend init -backend=false
terraform -chdir=loop8/infra/modules/frontend test
```
