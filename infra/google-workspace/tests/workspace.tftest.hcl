mock_provider "google" {}

run "only_gmail_and_drive_services" {
  command = plan

  variables {
    google_project_id = "aicafe-test-project"
  }

  assert {
    condition = toset(keys(google_project_service.workspace)) == toset([
      "gmail.googleapis.com",
      "gmailmcp.googleapis.com",
      "drive.googleapis.com",
      "drivemcp.googleapis.com",
    ])
    error_message = "Only the four approved Gmail and Drive product/MCP services may be enabled by this configuration."
  }

  assert {
    condition = alltrue([
      for service in google_project_service.workspace :
      service.project == var.google_project_id && !service.disable_on_destroy
    ])
    error_message = "Every service must use the selected existing project and must not be disabled on Terraform removal."
  }
}
