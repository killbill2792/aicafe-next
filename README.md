# AI Cafe

Greenfield autonomous business management. Product architecture: [ARCHITECTURE.md](ARCHITECTURE.md).

## Development

[Mandatory development architecture](DEVELOPMENT.md). Initialize the kit before implementation.

```sh
node dev/verification/kit.cjs start
node dev/verification/kit.cjs check
node dev/verification/kit.cjs context
```

See [Development Kit](dev/verification/README.md) and the [repository coding skill](.agents/skills/aicafe-development/SKILL.md). No global plugin configuration or production dependencies.

The same repository commands and portable skills work with ChatGPT, Codex, Claude Code, Cursor and human developers. Optional Codex environment and trusted hooks are adapters only. Connector-only agents use GitHub Actions evidence for the exact head. See [host workflows](dev/verification/HOSTS.md). Full bootstrap installs pinned local development tools; no production dependencies.
