variable "name_prefix" {
  description = "Prefix of the secret names. The apply role can only manage secrets named mavenscout/..., so it must be mavenscout"
  type        = string
}

variable "secret_names" {
  description = "Names of the secrets to create, without the prefix. Each is created empty, the value is added by hand"
  type        = set(string)
}

variable "reader_role_names" {
  description = "Names of the roles that may read the secrets. Each must be named mavenscout-engine-..., because the apply role can only attach policies to roles with that prefix. Empty means no read policy"
  type        = list(string)
  default     = []
}

variable "extra_read_secret_arns" {
  description = "ARNs of secrets created elsewhere that the reader roles may also read, for example the test user secret of the auth module. Exact ARNs only, no wildcard. Ignored when reader_role_names is empty"
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for a in var.extra_read_secret_arns : !strcontains(a, "*")])
    error_message = "Give exact secret ARNs, not wildcards."
  }
}
