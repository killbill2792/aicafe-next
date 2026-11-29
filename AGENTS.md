# Engineering instructions

Read ARCHITECTURE.md as the sole architectural specification. docs/approved-research.md contains only current upstream references. Do not consult historical architecture or legacy AI implementation as a blueprint.

Build the product using native maintained capabilities first. One capability, one authoritative implementation. Demonstrate a concrete gap before introducing custom infrastructure. Keep each block independent, with small documented connection interfaces and boundary tests.

The north star is to replace the owner's day-to-day operational management. Every AI employee is proactive, not merely reactive. Trust Luna's intelligence: provide objectives, authorized information and discoverable native capabilities. Do not hardcode task categories, reasoning, tool selection, investigation workflows, analytical grammar or answer formats. Do not reject or hide valid authorized model output because a renderer cannot handle it; adapt presentation and preserve readable content. Enforce genuine tenant isolation, privacy, resource protection, business correctness and authorized effects at execution boundaries, not through arbitrary reasoning restrictions.

Before implementing a feature, identify its owning block and existing product surface. Extend the appropriate capability and user journey rather than adding an unrelated page, dashboard card, service or dependency. Follow the product and UX framework in ARCHITECTURE.md. Reviewers must verify correct placement, reuse, independent boundaries and generalization to unfamiliar objectives.

Inspect the existing aicafe repository only for independently reusable business services, data, authentication and assets. Verify actual upstream access and functionality. Report gaps rather than inventing replacement infrastructure.

Deliver working vertical slices and test business outcomes. Never commit secrets, activate duplicate jobs, deploy to production, incur new paid infrastructure or perform destructive migrations without owner approval. Distinguish verified results from assumptions.

## Required engineering skills and regression review
For UI work, load the maintained UI/UX Pro Max skill (https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) and apply Apple Human Interface Guidelines (https://developer.apple.com/design/human-interface-guidelines/). Use reviewed pinned skills in the coding environment, not production runtime dependencies. If unavailable, obtain and review the upstream skill before UI implementation. Follow the shared minimal design system and verify actual rendered screens. For all changes, enforce the architectural regression acceptance rules in ARCHITECTURE.md; passing legacy tests is not evidence of compliance.

## Chat-only product authority
Do not inherit legacy UI/UX, screens, dashboards, navigation, business pages or viewmodels. The product is a chat interface with independent employee conversations, proactive messages and adaptive inline artifacts, images, charts, forms and actions. Essential sign-in, account recovery, connection authorization and account settings may use minimal supporting surfaces; they are not business dashboards. Reuse independently useful visual assets only after review. No permanent business screen or navigation category for a capability merely because it existed previously. Use maintained design skills for the new chat experience, not legacy design as authority.
