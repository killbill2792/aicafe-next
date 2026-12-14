# Workforce context and cost

## What happens when a person is needed

If Olivia has already recorded yesterday’s closed sales, Luna can use the dated fact. An employee who needs a current shelf count can use a trusted live record or ask an authorized person. Searching public sources cannot establish how many cartons are on this café’s shelf.

New sessions receive the same scoped snapshot through the workforce. Open questions, notes and shared evidence compete within 12,000 characters, including the omission notice. A current decision can still be missing when a record exceeds the available space or falls outside the retrieval scope. An existing session can request a fresh snapshot through employee_profile. It does not receive a paid synthetic message to refresh it. A model can still make an unnecessary inquiry.

An in-app answer resumes work. An explicitly declared reply check creates no wake. Creating that request still used an employee turn. A genuine deadline, an authorized recurring job, a previously created timer and a legacy request without a purpose can still run. See [waiting semantics](owner-requests.md#waiting-for-replies-and-time-sensitive-work). A blocked reply does not cancel unrelated work.

## Reproducible input comparison

On 2026-12-14 the common professional guidance measured 14,736 characters and 2,798 estimated tokens at 093af1a. The revised guidance measures 11,111 characters and 2,031 estimated tokens. This removes 767 estimated tokens (27.4%) from this component. A meeting that opens five new employee sessions would include 3,835 fewer estimated tokens in their combined initial guidance. Reusing a thread is not another session opening.

To reproduce, evaluate professionalGuidance() at each revision and measure its string length and the length of encode(text, [], []) using the verification kit’s js-tiktoken 1.0.21 o200k_base encoder. Run the native-skills test to verify every included body and the exact referenced files. The estimate excludes tool definitions, working context, hosted computer observations, repeated model calls, caching and provider accounting. Fetching a detailed method adds input on the turn that needs it.

## Team meeting compatibility

At meeting draft 000d507, the floor choice receives the current segment, previous speaker and team choices. Pauses can cause partially repeated floor inputs. Quiet segments still incur routing. The selected employee uses an ordinary conversation. Further questions reuse that employee’s thread. An explicit quote can add another answer. Native colleague delivery can involve more employees. The UI reading history for reconnect does not itself send that history as new employee input. Transcription, speaking preparation and voice delivery are separate from employee reasoning. Elapsed meeting time alone cannot establish token usage.

For a rollout compare matched business days with the same employees, owner activity and scheduled responsibilities. Separate background, conversation, floor selection and audio usage where the provider exposes them. Compare fresh and cached input, output, turns per completed task, repeated requests, actual deliveries, overdue work and missed replies. Check costs using provider billing. Do not infer savings from raw input totals or infer a model decision from a transport test.

## Native choices checked on 2026-12-14

- [Anthropic on context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) describes just-in-time retrieval and durable notes. Safety boundaries and program commitments stay in every session. Detailed methods and their attribution remain in the existing versioned reference search.
- [OpenAI sessions](https://developers.openai.com/api/docs/guides/agents-api/sessions) and [automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations) own execution and scheduling. In OpenAI Node 7.71.0 hosted Skills require a hosted environment. Ordinary chats need access too. Session updates cannot replace the initial instructions. [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) benefits from stable prefixes. Cache reuse does not eliminate the wake.
- [Grok Bot initiative](https://docs.grok.com/grok-bot/initiative.md) describes moving suitable checks to events. [How Grok Bot works](https://docs.grok.com/grok-bot/how-grok-bot-works.md) distinguishes per-bot memory from current evidence. [Grok multi-agent research](https://docs.grok.com/developers/model-capabilities/text/multi-agent.md) describes the extra token cost of parallel research. These are design references. AI Cafe continues using one native OpenAI workforce.
