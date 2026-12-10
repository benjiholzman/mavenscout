output "user_pool_id" {
  description = "Id of the user pool"
  value       = aws_cognito_user_pool.this.id
}

output "client_id" {
  description = "Id of the app client. It is public, the browser sends it"
  value       = aws_cognito_user_pool_client.app.id
}

output "issuer" {
  description = "Issuer of the ID tokens, which the HTTP API checks"
  value       = "https://cognito-idp.${data.aws_region.current.region}.amazonaws.com/${aws_cognito_user_pool.this.id}"
}

output "test_user_secret_name" {
  description = "Name of the secret that holds the user name and the password of the test user"
  value       = aws_secretsmanager_secret.test_user.name
}

output "test_user_secret_arn" {
  description = "ARN of the secret that holds the user name and the password of the test user, for the roles that may read it"
  value       = aws_secretsmanager_secret.test_user.arn
}

output "login_domain" {
  description = "Host name of the hosted login, without the scheme"
  value       = "${aws_cognito_user_pool_domain.this.domain}.auth.${data.aws_region.current.region}.amazoncognito.com"
}
