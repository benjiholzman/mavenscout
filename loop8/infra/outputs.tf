output "engine_api_url" {
  description = "URL of the engine API. Sensitive so it is not printed in the public pipeline log. Read it with aws apigatewayv2 get-apis"
  value       = module.engine_api.api_url
  sensitive   = true
}

output "frontend_url" {
  description = "Address of the hosted test app. Public by design, the site files are public and the engine needs the login"
  value       = "https://${module.frontend.domain_name}"
}

output "frontend_bucket" {
  description = "Bucket that the frontend workflow uploads the built app to"
  value       = module.frontend.bucket_name
}

output "frontend_distribution_id" {
  description = "Id of the CloudFront distribution, for the cache invalidation"
  value       = module.frontend.distribution_id
}

output "cognito_user_pool_id" {
  description = "Id of the Cognito user pool of the test users"
  value       = module.auth.user_pool_id
}

output "cognito_client_id" {
  description = "Id of the Cognito app client. Public, the browser sends it"
  value       = module.auth.client_id
}

output "cognito_login_domain" {
  description = "Host name of the hosted login, without the scheme"
  value       = module.auth.login_domain
}

output "test_user_secret_name" {
  description = "Name of the secret with the user name and the generated password of the test user. Read it with aws secretsmanager get-secret-value"
  value       = module.auth.test_user_secret_name
}
