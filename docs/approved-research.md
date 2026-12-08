# Current upstream references

This is a reference index, not an additional implementation specification. ARCHITECTURE.md governs product architecture; DEVELOPMENT.md governs development.

- OpenAI managed Agents API: https://developers.openai.com/api/docs/guides/agents-api/overview
- OpenAI native memory and history: https://developers.openai.com/api/docs/guides/agents-api/sessions/memory-and-history
- OpenAI native session configuration: https://developers.openai.com/api/docs/guides/agents-api/sessions
- Assistant UI: https://www.assistant-ui.com/docs/tools/generative-ui
- Model Context Protocol: https://modelcontextprotocol.io/
- Supabase: https://supabase.com/docs
- Next.js: https://nextjs.org/docs
- Vercel: https://vercel.com/docs

Verify current official documentation, actual account access, integration compatibility, commercial permissions and costs before implementation. Native capability gaps must be reported explicitly. Verify capabilities incrementally; missing future functionality is an implementation task.

Coding design references (development only):
- UI/UX Pro Max: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
- Apple Human Interface Guidelines: https://developer.apple.com/design/human-interface-guidelines/

- Microsoft Playwright: https://playwright.dev/docs/intro
- Lauren Tan: https://shared.btbytes.com/2026/all-code-is-slop-except-mine.html


For memory/history decisions, verify the current official session guide before implementation. One native memory tool and one native history tool may be independently scoped; custom memory instructions replace provider defaults. Shared conversation history is not a substitute for business-owned facts or an editable note store.
