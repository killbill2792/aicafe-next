# AI Cafe coding context

Follow [AGENTS.md](AGENTS.md) and [DEVELOPMENT.md](DEVELOPMENT.md). Use repository-local skills via .claude/skills (thin valid discovery files pointing to canonical .agents/skills) and the same start/finish commands as every other host. This file provides the upstream GStack health detector with the same canonical checks, not another architecture.

<!-- gstack:verify: node dev/verification/kit.cjs check -->

## Health Stack
- test: node dev/verification/kit.cjs check
- gbrain: node dev/verification/kit.cjs brain-search "native capability preservation"
