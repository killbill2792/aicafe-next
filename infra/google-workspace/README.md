# Google Workspace native connector infrastructure

This is an explicitly scoped, standalone Terraform configuration for the four existing-project service enablements required by the approved PR #54 Gmail/Drive slice. It does not create a Cloud project, activate billing, provision another MCP host, change the deployed app, store account tokens or enable other Workspace products.

Official references:
- https://developers.google.com/workspace/guides/configure-mcp-servers
- https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/google_project_service
- https://github.com/openai/terraform-provider-openai
- https://developers.openai.com/api/docs/guides/agents-api/tools/vaults
- https://docs.composio.dev/docs/authentication
- https://developer.squareup.com/docs/mcp

Run formatting, initialization without backend, validation and mock-provider tests in this directory:

```sh
terraform fmt -check -recursive
terraform init -backend=false
terraform validate
terraform test
```

The mock tests plan with a synthetic project and never contact a Google account. No production Terraform apply is authorized by this PR.

Before any live plan or apply, establish the existing Google Cloud project ID, authorized infrastructure principal and approved secure Terraform state backend. Reconcile already enabled services with existing ownership/state; do not create competing resource management. Select only the approved existing project and inspect the plan before any mutation. Keep the generated provider lockfile under version control before live use. Do not enter OAuth secrets or tokens into Terraform variables/state. The explicit disable_on_destroy=false avoids disabling services shared by an existing project when relinquishing Terraform management.

## What Terraform cannot replace

Google Auth Platform's OAuth consent screen and AI-powered-agent web client setting must be configured through a supported Google flow. The IAM OAuth client resource is not verified to configure those Workspace client settings. The owner must grant only Gmail and Drive read-only permissions. OpenAI's native Vault stores the resulting grant and refreshes it; its official Terraform provider documents administration/webhook/workload-identity resources, not employee Vault OAuth consent. Use the existing runtime authorization/receipt binding rather than representing owner credentials in infrastructure state.

Composio's managed Meta connection must prove a read-only grant and allowed tools using an authorized test project, with proxy/workbench disabled. Square hosted MCP must prove its read-only OAuth boundary before enabling it. No verified Terraform resource completes these provider account consent flows. Do not add a REST wrapper, local token store, Terraform provisioner or speculative third-party provider to bypass those boundaries.

Live connection, access, denial, revocation and native tool execution are separate acceptance requirements and are NOT established by this infrastructure mock test.
