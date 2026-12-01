# AI Cafe

Greenfield autonomous business management. Product architecture: [ARCHITECTURE.md](ARCHITECTURE.md).

## Development

[Mandatory development architecture](DEVELOPMENT.md). Initialize the kit before implementation.

```sh
node dev/verification/kit.cjs start
node dev/verification/kit.cjs check
node dev/verification/kit.cjs context
```

## Owner application

The owner workspace is a Next.js app on Assistant UI. Its design system and visual principles are in [DESIGN.md](DESIGN.md).

Run it locally against disposable PostgreSQL, a Supabase Auth stand-in and a deterministic Agents API emulator (no paid model calls):

```sh
node dev/verification/app-fixture.cjs
```

Run the desktop and mobile owner journeys with official Playwright:

```sh
node dev/verification/kit.cjs playwright test --config dev/verification/owner-app.config.cjs
```

Production configuration uses the variables listed in [the managed workforce contract](docs/managed-workforce.md#development-setup).

See [Development Kit](dev/verification/README.md) and the [repository coding skill](.agents/skills/aicafe-development/SKILL.md). No global plugin configuration or production dependencies.

The same repository commands and portable skills work with ChatGPT, Codex, Claude Code, Cursor and human developers. Optional Codex environment and trusted hooks are adapters only. Connector-only agents use GitHub Actions evidence for the exact head. See [host workflows](dev/verification/HOSTS.md). Full bootstrap installs pinned local development tools; no production dependencies.
