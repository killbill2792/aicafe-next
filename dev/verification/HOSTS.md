# One repository, multiple development hosts

The authoritative contract is AGENTS.md + DEVELOPMENT.md. The canonical Agent Skills live in .agents/skills; CLAUDE.md and .claude/skills thin discovery files, .cursor/rules, and .codex configuration are optional discovery adapters, never distinct copies of policy. No agent runtime, API key, paid service, custom orchestration, agent delegation or automatic merge is installed.

| Host | Entry and verification |
| --- | --- |
| Human / terminal-enabled ChatGPT | From checkout root: `node dev/verification/kit.cjs start`, task-specific commands, `node dev/verification/kit.cjs finish` |
| Codex | Same commands; optional trusted local environment and lifecycle adapter. No requirement to configure a Codex cloud environment. |
| Claude Code | CLAUDE.md and valid project skill adapters, same commands; no Claude-specific hook required |
| Cursor | AGENTS.md and .agents/skills, optional project rule pointer; same commands |
| Regular ChatGPT with GitHub connector only | Read AGENTS.md, DEVELOPMENT.md, relevant SKILL.md and feature-map.json at target revision. Use connector Git file/branch/commit/PR actions. CI executes repo scripts; inspect workflow runs and job logs for exact PR head and correct failures. Request independent review for substantive or uncertain changes under AGENTS.md and read findings. Do not claim an interactive terminal, native skill activation, or browser in chat. |

Full toolchain prerequisites are Linux x64 or Apple Silicon macOS, Node 22+, Python 3, Git, Bash, tar with zstd extraction (Python handles ZIP), Java 11+ and browser system libraries. Windows uses WSL2 for full upstream binaries; native Windows supports the portable subset. CI uses its existing hosted runners; no new infrastructure. For connector-only work, normal PR CI is the terminal execution lane; use workflow dispatch for reruns if available and permitted. A failed or unavailable relevant check remains a delivery gap. Actual host UI discovery or lifecycle activation is not claimed from a configuration-file test.

## Evidence

A terminal-enabled run records actual command/exit and artifacts. A connector-only run records repository, exact head SHA, run/job IDs, actual conclusions and pertinent log lines; do not use a previous green run for a new head. Git is shared authoritative knowledge; GBrain is a local derived cache, not a cross-host database. An agent without shell accesses the same source documents directly. Store verified shared decisions and feature evidence in Git, never transcript or customer data. No dependency on proprietary hooks or agents for deterministic verification.

Warm initialization verifies required cached artifacts and actual browser startup before reuse; if an artifact is missing or invalid, bootstrap repairs the kit-owned cache. CI deliberately removes the cached TLC jar and exercises repair before running formal checks.

The common `start` command automatically uses the native Windows portable subset; on Linux/macOS `start --portable` explicitly requests that subset. The CI matrix tests these exact entrypoints. For full tools on Windows use WSL2. Feature PRs can declare the native `verify:local` script for real local acceptance; the same raw check runs it in the connector-only CI path. Sanitized toolkit fixture screenshots, traces and formal output are retained as Actions artifacts for three days.

Windows Codex optional hook commands use the documented commandWindows property with PowerShell; CI executes both configured commands from a nested directory. Claude Code adapters have actual YAML frontmatter and a canonical skill pointer, not symlinks, so native Windows checkout does not change discovery.
