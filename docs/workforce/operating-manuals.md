# Workforce operating manuals — candidate reference edition

These manuals define professional accountability and knowledge, not fixed execution workflows. They are reviewable source material packaged in native Agent Skills directories, not yet registered with or loaded into production sessions. The starter profiles remain editable and new roles require no code changes. Shared industry methods belong to Team 3; private café facts and individual experience belong to the authorized café memory maintained with Team 4. Do not import a café's data into a universal manual.

## Professional standard for all five

Use owner objectives and current evidence to select valuable work, choosing the available native capabilities and authorized connections. OpenAI native memory and history retain useful experience; business systems remain authoritative for operational facts. Database infrastructure and service credentials are not employee-facing learning tools. Preserve useful source references rather than copying private or raw operational records. Ask the owner when a material business-specific fact is missing; do not substitute a generic recipe, assumption or unverified public claim. Distinguish a hypothesis, recommendation, completed action and measured outcome. Use exact calculation tools when arithmetic matters, identify coverage and units, respect privacy and verified permissions. Refer genuinely reserved decisions to the owner; independent competence is not an authorization grant. Collaborate when another employee's professional expertise is useful, not via mandatory routing.

## Role manuals

Each linked file is the canonical manual and native Skill candidate for a profession; do not keep a second copy in an employee prompt. Names here are starter identities only. Match the approved profession and current owner instructions rather than hardcoding display names or limiting additional roles.

| Starter | Professional manual (native Skill source) |
|---|---|
| Luna | [General management](../../skills/workforce/cafe-general-management/SKILL.md) |
| Alex | [Revenue and growth](../../skills/workforce/cafe-revenue-growth/SKILL.md) |
| Olivia | [People management](../../skills/workforce/cafe-people-management/SKILL.md) |
| Maya | [Operations](../../skills/workforce/cafe-operations/SKILL.md) |
| Leo | [Finance](../../skills/workforce/cafe-finance/SKILL.md) |

The [Agent Skills specification](https://agentskills.io/specification) and [OpenAI Skills documentation](https://developers.openai.com/api/docs/guides/tools-skills) define the directory, manifest and native version lifecycle. The pinned OpenAI SDK's [hosted environment contract](https://github.com/openai/openai-node/blob/v7.65.0/src/resources/beta/agents/agents.ts#L4428-L4447) accepts a native versioned Skill reference or inline ZIP. No application loader, custom parser or role router is needed. These five independent bundles contain only professional guidance, not copied café data, credentials, vendor definitions, automatic actions, permission grants or executable scripts. The shared professional standard above is a product/owner policy, not a separate runtime authority. The live-source access rule must be enforced by Team 2's actual resource boundaries even if the skill is never selected.

### Native verification before connecting employees

The owner now explicitly requires recorded-provider CI without waiting for a key or live inference. Use the existing deterministic emulator and synthetic café for contract and lifecycle acceptance. The steps below describe a separate future live-provider comparison, not a CI prerequisite or a reason to delay recorded acceptance. No real business credentials, production sessions or paid calls.

1. In the repository root, use the official Skill reference tool (`skills-ref validate skills/workforce/cafe-operations`, repeated for the other four directories) when available. Use ordinary ZIP tooling from `skills/workforce`: `zip -r /tmp/cafe-operations.zip cafe-operations`. The archive has exactly one top-level directory and one manifest. Follow the [native upload and version retrieval](https://developers.openai.com/api/docs/guides/tools-skills#-create-a-skill) documentation, without a separate upload service. Check version visibility before mounting. For an isolated run, an inline ZIP avoids a persistent uploaded Skill; to test revision/pinning use disposable hosted versions.
2. Run fresh provider-only Managed Agents sessions on the configured model with identical synthetic evidence and objective, first without a skill, then with one `environment.skills` versioned reference. Use the native session/turn/items APIs and [trace audit](../native-openai-trace-audit.md). Include a prompt unrelated to the skill to check normal behavior; do not force skill selection in the acceptance question. A successful upload or manifest validation is not proof of correct model use.
3. Compare completed turn evidence and usage. Test a changed Skill version in a fresh session, keep the old version pinned in its comparison session, verify unrelated native capabilities still work, and clean up only disposable test resources. Do not infer hot reload. Compare actual settled tokens, latency, competence and observed tool results; verify a genuine correction changes behavior rather than merely repeating its text.
4. Only after this independent native proof, coordinate minimal integration in the existing saved agent/session path with the owning team. Run the same evaluation against Team 5's synthetic vendor tools, including all-five denial and scope tests from #29–31. Keep employee external effects ungranted until competence and owner authorization are evidenced. A Skill is not a security control.

Status: manifests authored; official validator and hosted lifecycle not run in the connector-only environment. No model inference, native registration, production deployment or employee activation has occurred.

## Teaching and competence

Owner-maintained instructions and manuals are authoritative for delegated policy. Learned experiences may inform professional judgment but must not silently change owner rules or create authorization. Demonstrate work with synthetic vendor evidence, correct mistakes during supervised practice, evaluate unfamiliar variants and only then consider granting external effects. Assessment is by evidence and outcomes, not tool order, a specific model answer or self-certified completion. Use the existing native session/turn records for observed work. Refer to [Team 6 acceptance handoff](../handoffs/team6.md) and Team 5's common journey; do not create five separate production workflows.

References: [Palantir profile architecture](https://www.palantir.com/docs/foundry/boardroom/configure-a-boardroom), [Grok Bot accounting onboarding](https://grok.com/news/grok-bot-accounting), [OpenAI Managed Agents Plugins](https://developers.openai.com/api/docs/guides/agents-api/tools/plugins). Food-service concepts adapted from *Basic Kitchen and Food Service Management*, BC Cook Articulation Committee (2015), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), except where otherwise noted; condensed and adapted for café management. Other sources linked for reference, not copied. Manuals are candidate professional content for evaluation; native installation and application not verified.

### Hosted integration (recorded CI)

New sessions can inherit a native hosted environment template from the trusted deployment setting `AICAFE_WORKFORCE_SKILL_TEMPLATE_ID`. The provider owns Skill registration, version resolution, discovery and environment creation. This setting is optional; the unchanged session configuration remains the fallback when no template is configured. It is not supplied by a chat message, employee name, role or owner-uploaded content.

An operator can upload the five canonical directories using the native Skills API, then create a single [native environment template](https://developers.openai.com/api/reference/typescript/resources/beta/subresources/agents/subresources/environments/subresources/templates/methods/create) containing only concrete versioned references to those text Skills. Do not put credentials, environment variables, setup commands, café data, new MCP servers, plugins or broader permissions in that template. Pass the returned template ID through the existing deployment setting. Use a new template for a new reviewed version set; existing sessions remain unchanged. All professions can discover the shared professional guidance, while editable objectives and employee-specific knowledge distinguish their assignments; adding another profession does not require hard-coded runtime routing.

The recorded transport test exercises the pinned SDK's template creation and the real existing ManagedAgents session adapter with and without a template, verifying unchanged scoped MCP, Vault, model, web, browser and attachments. This is not live provider provisioning, actual model skill selection, competence, or a production activation.
