# Contributing

Repository-specific AI instructions are in [AGENTS.md](AGENTS.md). For installation rather than development, follow [the AI setup guide](docs/ai-setup.md).

Use Node.js 22.13 or newer and install from the lockfile:

~~~sh
npm ci
npm test
~~~

Keep changes focused and add regression tests for meaningful behavior changes. Use a fresh data directory and disposable contexts for integration tests. Never run a destructive test against a real personal vault.

## Project boundaries

- src/: server, configuration, MCP, vault, memory, and search.
- web/: local dashboard.
- scripts/ and bin/: installation and command-line setup.
- tests/: unit and integration fixtures.
- docs/: setup and client guidance.

Source files should not contain personal usernames, private domains, local vault snapshots, provider keys, or production defaults. Configuration and state belong outside the checkout.

Do not add remote telemetry or new provider calls implicitly. Document any data sent to an external service.

Before proposing a release, verify a clean install, context isolation, note version conflicts, authenticated MCP access, public/dashboard separation, and visible dashboard flows. List external client checks separately from local tests.

Use a project-local .work directory for disposable test state and clean it after use. Do not put large fixtures in a RAM-backed /tmp. Relay authoring packets and private deployment evidence are not release files.
