terraform {
  required_version = ">= 1.7, < 2.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "8.8.1"
    }
  }
}

variable "google_project_id" {
  description = "Existing authorized Google Cloud project that owns the Workspace OAuth client."
  type        = string
  nullable    = false
}

provider "google" {
  project = var.google_project_id
}

resource "google_project_service" "workspace" {
  for_each = toset([
    "gmail.googleapis.com",
    "gmailmcp.googleapis.com",
    "drive.googleapis.com",
    "drivemcp.googleapis.com",
  ])

  project            = var.google_project_id
  service            = each.value
  disable_on_destroy = false
}
