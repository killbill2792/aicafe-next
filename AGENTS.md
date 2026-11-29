# Engineering instructions

Read ARCHITECTURE.md as the sole architectural specification. docs/approved-research.md contains only current upstream references. Do not consult historical architecture or legacy AI implementation as a blueprint.

Build the product using native maintained capabilities first. One capability, one authoritative implementation. Demonstrate a concrete gap before introducing custom infrastructure. Keep each block independent, with small documented connection interfaces and boundary tests.

Give AI employees business objectives, authorized data and tools, not prescribed reasoning or fixed analytical workflows. Preserve tenant isolation, privacy, resource protection, business correctness and authorized effects.

Inspect the existing aicafe repository only for independently reusable business services, data, authentication and assets. Verify actual upstream access and functionality. Report gaps rather than inventing replacement infrastructure.

Deliver working vertical slices and test business outcomes. Never commit secrets, activate duplicate jobs, deploy to production, incur new paid infrastructure or perform destructive migrations without owner approval. Distinguish verified results from assumptions.
