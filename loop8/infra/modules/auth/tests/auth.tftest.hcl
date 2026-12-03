mock_provider "random" {}

mock_provider "aws" {
  override_during = plan

  mock_data "aws_region" {
    defaults = {
      region = "us-east-1"
    }
  }

  mock_resource "aws_cognito_user_pool" {
    defaults = {
      id = "us-east-1_mock"
    }
  }

  mock_resource "aws_secretsmanager_secret" {
    defaults = {
      id = "mavenscout/test-user"
    }
  }

  mock_resource "aws_cognito_user_pool_client" {
    defaults = {
      id = "mockclientid"
    }
  }
}

variables {
  name_prefix   = "mavenscout-engine"
  domain_prefix = "mavenscout-poc-login"
  callback_urls = ["http://localhost:5173/", "https://dmock.cloudfront.net/"]
  logout_urls   = ["http://localhost:5173/", "https://dmock.cloudfront.net/"]
}

run "pool_is_closed_to_self_sign_up_and_recovery" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool.this.name == "mavenscout-engine-users"
    error_message = "The pool name must start with the prefix"
  }

  assert {
    condition     = aws_cognito_user_pool.this.admin_create_user_config[0].allow_admin_create_user_only == true
    error_message = "Only an administrator may create users"
  }

  assert {
    condition     = one(aws_cognito_user_pool.this.account_recovery_setting[0].recovery_mechanism).name == "admin_only"
    error_message = "A user may not recover the password alone, the project lead resets it"
  }

  assert {
    condition     = aws_cognito_user_pool.this.password_policy[0].minimum_length >= 14 && aws_cognito_user_pool.this.password_policy[0].require_symbols == true && aws_cognito_user_pool.this.password_policy[0].require_numbers == true && aws_cognito_user_pool.this.password_policy[0].require_uppercase == true && aws_cognito_user_pool.this.password_policy[0].require_lowercase == true
    error_message = "The password policy must be strong"
  }

  assert {
    condition     = aws_cognito_user_pool.this.username_attributes == null || length(aws_cognito_user_pool.this.username_attributes) == 0
    error_message = "Users sign in with a plain user name, not with an email address"
  }

  assert {
    condition     = aws_cognito_user_pool.this.deletion_protection == "INACTIVE"
    error_message = "The pool must be destroyable at the decommission"
  }
}

run "client_is_public_and_uses_the_code_flow" {
  command = plan

  assert {
    condition     = aws_cognito_user_pool_client.app.generate_secret == false
    error_message = "A browser cannot keep a client secret"
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.app.allowed_oauth_flows) == toset(["code"]) && aws_cognito_user_pool_client.app.allowed_oauth_flows_user_pool_client == true
    error_message = "Only the authorization code flow is allowed, never implicit"
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.app.allowed_oauth_scopes) == toset(["openid"])
    error_message = "Only the openid scope, the users have no email address"
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.app.callback_urls) == toset(var.callback_urls) && toset(aws_cognito_user_pool_client.app.logout_urls) == toset(var.logout_urls)
    error_message = "The callback and logout addresses are exactly the ones given"
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.app.explicit_auth_flows) == toset(["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH"])
    error_message = "By default the refresh flow and the command line password flow are allowed"
  }

  assert {
    condition     = aws_cognito_user_pool_client.app.id_token_validity == 60 && aws_cognito_user_pool_client.app.access_token_validity == 60 && aws_cognito_user_pool_client.app.refresh_token_validity == 7 && aws_cognito_user_pool_client.app.token_validity_units[0].id_token == "minutes" && aws_cognito_user_pool_client.app.token_validity_units[0].refresh_token == "days"
    error_message = "Tokens last 1 hour and the refresh token 7 days"
  }

  assert {
    condition     = aws_cognito_user_pool_client.app.prevent_user_existence_errors == "ENABLED" && aws_cognito_user_pool_client.app.enable_token_revocation == true
    error_message = "The client must not reveal which users exist and must allow revoking tokens"
  }
}

run "password_flow_can_be_turned_off" {
  command = plan

  variables {
    enable_password_flow = false
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.app.explicit_auth_flows) == toset(["ALLOW_REFRESH_TOKEN_AUTH"])
    error_message = "Without the password flow only the refresh flow remains"
  }
}

run "outputs_give_the_issuer_and_the_login_host" {
  command = plan

  assert {
    condition     = output.issuer == "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_mock"
    error_message = "The issuer is the regional Cognito address of the pool"
  }

  assert {
    condition     = output.login_domain == "mavenscout-poc-login.auth.us-east-1.amazoncognito.com"
    error_message = "The login host is the prefix on the Cognito domain, without a scheme"
  }

  assert {
    condition     = output.client_id == "mockclientid" && output.user_pool_id == "us-east-1_mock"
    error_message = "The ids are passed through"
  }
}

run "test_user_has_a_plain_name_and_a_generated_password_kept_in_a_secret" {
  command = plan

  assert {
    condition     = aws_cognito_user.test.username == "loop8-test" && aws_cognito_user.test.message_action == "SUPPRESS"
    error_message = "The test user has a plain name and no message is sent"
  }

  assert {
    condition     = aws_cognito_user.test.temporary_password == null
    error_message = "The password must be permanent, so the tester is not asked to change it"
  }

  assert {
    condition     = random_password.test_user.length >= 20 && random_password.test_user.min_lower >= 1 && random_password.test_user.min_upper >= 1 && random_password.test_user.min_numeric >= 1 && random_password.test_user.min_special >= 1
    error_message = "The generated password must be long and meet the password policy of the pool"
  }

  assert {
    condition     = aws_secretsmanager_secret.test_user.name == "mavenscout/test-user" && startswith(aws_secretsmanager_secret.test_user.name, "mavenscout/") && aws_secretsmanager_secret.test_user.recovery_window_in_days == 7
    error_message = "The secret is inside the scope of the apply role and is freed quickly at the decommission"
  }

  assert {
    condition     = output.test_user_secret_name == "mavenscout/test-user"
    error_message = "The output gives the name of the secret, never its value"
  }
}

run "the_user_name_and_the_secret_name_can_be_changed" {
  command = plan

  variables {
    test_username         = "tester-2"
    test_user_secret_name = "mavenscout/test-user-2"
  }

  assert {
    condition     = aws_cognito_user.test.username == "tester-2" && aws_secretsmanager_secret.test_user.name == "mavenscout/test-user-2"
    error_message = "Both names come from the variables"
  }
}
