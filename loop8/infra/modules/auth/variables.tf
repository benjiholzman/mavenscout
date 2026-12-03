variable "name_prefix" {
  description = "Prefix of every resource name, mavenscout-engine"
  type        = string
}

variable "domain_prefix" {
  description = "Prefix of the hosted login address, <prefix>.auth.<region>.amazoncognito.com. It must be unique in the region. If it is taken the apply fails and this value is changed"
  type        = string
}

variable "callback_urls" {
  description = "Addresses the hosted login may send the browser back to after a sign in. HTTPS, except http://localhost"
  type        = list(string)
}

variable "logout_urls" {
  description = "Addresses the hosted login may send the browser to after a sign out"
  type        = list(string)
}

variable "enable_password_flow" {
  description = "Allow the user and password flow on the app client. It is used only by the script that prints a token for the command line, so the baseline can call the API. The browser uses the hosted login"
  type        = bool
  default     = true
}

variable "token_minutes" {
  description = "Minutes an ID token and an access token last"
  type        = number
  default     = 60
}

variable "refresh_days" {
  description = "Days a refresh token lasts"
  type        = number
  default     = 7
}
