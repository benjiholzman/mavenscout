output "bucket_name" {
  description = "Bucket the deploy script uploads the built app to"
  value       = aws_s3_bucket.site.bucket
}

output "distribution_id" {
  description = "Id of the distribution, for the cache invalidation of the deploy script"
  value       = aws_cloudfront_distribution.site.id
}

output "domain_name" {
  description = "Default CloudFront host name of the app, without the scheme"
  value       = aws_cloudfront_distribution.site.domain_name
}
