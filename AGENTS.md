# Engineering authority

Read ARCHITECTURE.md. It is the sole current architectural authority. Historical research and previous implementation requirements are not binding.

Enable intelligence rather than engineering it again. Give employees business objectives, authorized data and native capabilities. Do not prescribe reasoning, analytical workflows, tool choice or answer formats. Preserve genuine security, tenant isolation, privacy, integrity, resource and effect safety.

Implement the five modular blocks with clear documented connection points. Prefer official SDKs, protocols and maintained components. Keep provider-specific details within their block and minimal connection adapters; do not invent a general-purpose framework. Workers may inspect aicafe to reuse independently useful business functionality, but must not import its AI runtime or restrictions.

Use OpenAI managed Agents API as the sole target execution infrastructure and Assistant UI as the presentation foundation. Verify upstream capabilities and account access. Do not recreate managed execution, persistence or scheduling. Report gaps explicitly. JSON Render and previous custom execution decisions are superseded.

Own implementation and verification through working vertical slices. Document boundary contracts and test business outcomes, not obsolete implementation behavior. Use existing Supabase and Vercel infrastructure. Never commit secrets, activate duplicate jobs, deploy to production or perform destructive migrations without owner approval. Distinguish simulated from confirmed outcomes.

## Permanent native-first rule
Before adding infrastructure, check selected platforms and maintained upstream integrations for the same capability. Demonstrate a real gap before writing custom code. One capability, one authority. Remote MCP is the agent-facing connection standard: official provider MCP first, maintained open-source MCP second, thin official-SDK MCP over existing services last. No mandatory Composio or per-call connector intermediary. Reuse existing Toast synchronization and business data; MCP does not replace historical storage. Keep provider-specific code behind its connection boundary and verify replaceability with boundary tests. Keep Supabase business infrastructure independent from OpenAI agent state. Investigate storage allocation before changes; preserve original evidence and authorized native SQL. Do not inherit obsolete research decisions or legacy implementation tests. Follow ARCHITECTURE.md for full requirements.
