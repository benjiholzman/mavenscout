# Login for the test environment. One user pool where only an administrator creates users (the one
# shared test user is created by loop8/infra/scripts/create-test-user.sh, never by Terraform, so no
# password is in the code or in the state), and one app client for the browser. The HTTP API of the
# engine checks the ID tokens of this pool. The sign in inside the app stays simulated.

data "aws_region" "current" {}

resource "aws_cognito_user_pool" "this" {
  name                = "${var.name_prefix}-users"
  username_attributes = ["email"]
  mfa_configuration   = "OFF"

  # Closed pool: no sign up page, no self service recovery. The project lead creates and resets users.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }

  password_policy {
    minimum_length                   = 14
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 1
  }

  # The environment is temporary and is destroyed after the demo.
  deletion_protection = "INACTIVE"
}

# Public client without a secret (a browser cannot keep one): the authorization code flow with PKCE
# through the hosted login. The user and password flow is for the command line token script only.
resource "aws_cognito_user_pool_client" "app" {
  name         = "${var.name_prefix}-app"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret = false

  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = var.callback_urls
  logout_urls                          = var.logout_urls

  explicit_auth_flows = concat(
    ["ALLOW_REFRESH_TOKEN_AUTH"],
    var.enable_password_flow ? ["ALLOW_USER_PASSWORD_AUTH"] : [],
  )

  id_token_validity      = var.token_minutes
  access_token_validity  = var.token_minutes
  refresh_token_validity = var.refresh_days

  token_validity_units {
    id_token      = "minutes"
    access_token  = "minutes"
    refresh_token = "days"
  }

  enable_token_revocation       = true
  prevent_user_existence_errors = "ENABLED"
}

resource "aws_cognito_user_pool_domain" "this" {
  domain       = var.domain_prefix
  user_pool_id = aws_cognito_user_pool.this.id
}
