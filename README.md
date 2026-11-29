# AI Cafe

Greenfield autonomous business management. Product architecture: [ARCHITECTURE.md](ARCHITECTURE.md).

## Development

[Mandatory development architecture](DEVELOPMENT.md). Initialize the kit before implementation.

```sh
node dev/verification/kit.cjs bootstrap
node dev/verification/kit.cjs check
node dev/verification/kit.cjs context
```

See [Development Kit](dev/verification/README.md) and the [repository coding skill](.agents/skills/aicafe-development/SKILL.md). No global plugin configuration or production dependencies.

Codex desktop worktrees use the checked-in native `.codex/environments/environment.toml` and trusted project lifecycle hooks. Full bootstrap installs pinned local development tools; no production dependencies.
