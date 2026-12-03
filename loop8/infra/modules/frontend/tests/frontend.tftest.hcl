mock_provider "aws" {
  override_during = plan

  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }

  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "000000000000"
    }
  }

  mock_data "aws_cloudfront_cache_policy" {
    defaults = {
      id = "mock-cache-policy"
    }
  }

  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::mavenscout-engine-frontend-000000000000"
      bucket_regional_domain_name = "mavenscout-engine-frontend-000000000000.s3.us-east-1.amazonaws.com"
    }
  }

  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      id          = "EMOCK"
      arn         = "arn:aws:cloudfront::000000000000:distribution/EMOCK"
      domain_name = "dmock.cloudfront.net"
    }
  }
}

variables {
  name_prefix = "mavenscout-engine"
}

run "bucket_is_private_encrypted_and_inside_the_apply_scope" {
  command = plan

  assert {
    condition     = aws_s3_bucket.site.bucket == "mavenscout-engine-frontend-000000000000"
    error_message = "The name must start with mavenscout-engine-, the scope of the apply role"
  }

  assert {
    condition     = aws_s3_bucket.site.force_destroy == true
    error_message = "The decommission must not stop on a full bucket"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.site.block_public_acls && aws_s3_bucket_public_access_block.site.block_public_policy && aws_s3_bucket_public_access_block.site.ignore_public_acls && aws_s3_bucket_public_access_block.site.restrict_public_buckets
    error_message = "Public access must be fully blocked"
  }

  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.site.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "The bucket must be encrypted"
  }
}

run "bucket_policy_denies_plain_http_and_lets_only_the_distribution_read" {
  command = plan

  assert {
    condition     = length([for s in data.aws_iam_policy_document.site.statement : s if s.sid == "DenyInsecureTransport" && s.effect == "Deny"]) == 1
    error_message = "Plain HTTP must be denied"
  }

  assert {
    condition     = [for s in data.aws_iam_policy_document.site.statement : s.actions if s.sid == "AllowCloudFrontRead"][0] == toset(["s3:GetObject"])
    error_message = "CloudFront may only read objects"
  }

  assert {
    condition     = [for s in data.aws_iam_policy_document.site.statement : [for p in s.principals : p.identifiers if p.type == "Service"][0] if s.sid == "AllowCloudFrontRead"][0] == toset(["cloudfront.amazonaws.com"])
    error_message = "Only the CloudFront service may read"
  }

  assert {
    condition     = toset([for s in data.aws_iam_policy_document.site.statement : [for c in s.condition : c.values if c.variable == "AWS:SourceArn"][0] if s.sid == "AllowCloudFrontRead"][0]) == toset(["arn:aws:cloudfront::000000000000:distribution/EMOCK"])
    error_message = "The read is limited to this distribution"
  }
}

run "distribution_is_https_only_and_returns_the_app_for_missing_paths" {
  command = plan

  assert {
    condition     = aws_cloudfront_distribution.site.default_root_object == "index.html" && aws_cloudfront_distribution.site.price_class == "PriceClass_100"
    error_message = "The root object is index.html and the price class is the smallest"
  }

  assert {
    condition     = aws_cloudfront_distribution.site.default_cache_behavior[0].viewer_protocol_policy == "redirect-to-https" && aws_cloudfront_distribution.site.default_cache_behavior[0].compress == true
    error_message = "HTTP must redirect to HTTPS and responses must be compressed"
  }

  assert {
    condition     = toset(aws_cloudfront_distribution.site.default_cache_behavior[0].allowed_methods) == toset(["GET", "HEAD", "OPTIONS"])
    error_message = "The site is read only"
  }

  assert {
    condition     = toset([for e in aws_cloudfront_distribution.site.custom_error_response : e.error_code]) == toset([403, 404]) && alltrue([for e in aws_cloudfront_distribution.site.custom_error_response : e.response_code == 200 && e.response_page_path == "/index.html"])
    error_message = "A missing path must return index.html with 200 because the app uses a browser router"
  }

  assert {
    condition     = aws_cloudfront_distribution.site.viewer_certificate[0].cloudfront_default_certificate == true
    error_message = "The default cloudfront.net certificate is used"
  }

  assert {
    condition     = aws_cloudfront_origin_access_control.site.origin_access_control_origin_type == "s3" && aws_cloudfront_origin_access_control.site.signing_behavior == "always" && aws_cloudfront_origin_access_control.site.signing_protocol == "sigv4"
    error_message = "The bucket is read through an origin access control that always signs"
  }
}

run "security_headers_are_set" {
  command = plan

  assert {
    condition     = aws_cloudfront_response_headers_policy.site.security_headers_config[0].strict_transport_security[0].access_control_max_age_sec >= 31536000 && aws_cloudfront_response_headers_policy.site.security_headers_config[0].frame_options[0].frame_option == "DENY" && aws_cloudfront_response_headers_policy.site.security_headers_config[0].content_type_options[0].override == true
    error_message = "HSTS, no framing and no content type sniffing"
  }
}

run "outputs_expose_the_names_the_scripts_need" {
  command = plan

  assert {
    condition     = output.bucket_name == "mavenscout-engine-frontend-000000000000" && output.distribution_id == "EMOCK" && output.domain_name == "dmock.cloudfront.net"
    error_message = "The deploy script reads these"
  }
}
