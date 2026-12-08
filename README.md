# ContextDock

**Your context. Your computer. The AI client you choose.**

ContextDock is a self-hosted context and memory hub with an Obsidian-compatible notes folder, a local dashboard, and an MCP endpoint. Create separate contexts for work, research, personal notes, or any other project, then connect a supported AI client to the context you choose.

The same local corpus can be used from different AI accounts and clients. ContextDock does not automatically read unrelated chat histories or migrate account memory. A client must call its tools to read or save context.

## Install with your AI

Give an AI that has terminal access to **your computer** this prompt:

> Install ContextDock from https://github.com/mibrohimsulaeman-a11y/contextdock on this computer. Read AGENTS.md and docs/ai-setup.md, enable startup at login, create or reuse my context, and verify the running application. Use my own Tailscale account for remote access. Preserve existing data and services. Help me connect my AI client, and tell me which account sign-in steps still need me.

A web chat needs an authorized local computer connection to perform these steps. The repository also includes an [Indonesian copy-and-paste prompt and full AI setup guide](docs/ai-setup.md).

## Start locally

Install **Node.js 22.13 or newer** and clone or download this repository. In its directory, run:

~~~sh
node scripts/install.mjs --autostart
~~~

This installs dependencies, creates local configuration if needed, registers startup for your current OS user, and starts ContextDock in the background. Open **http://127.0.0.1:43150**. You can close the installation terminal.

Startup means **when you sign in to this computer**. Keep the checkout and Node installation in a stable location. See [supported startup managers, status, and removal](docs/setup.md#startup-at-login).

The dashboard guides you through creating a context or selecting your own notes folder, choosing search settings, and connecting an AI client. No account, database service, or embedding API key is required for local keyword search.

For a manual installation without startup registration:

~~~sh
node scripts/install.mjs
npm start
~~~

Keep that terminal open while using the manual instance. For a separate data location, use the same --data-dir on installation and later service commands:

~~~sh
node scripts/install.mjs --autostart --data-dir "/path/to/contextdock-data"
node bin/contextdock.mjs service status --data-dir "/path/to/contextdock-data"
~~~

[Full setup guide](docs/setup.md) · [Reusable instructions for your AI client](templates/context-instructions.md)

## What it does

- **Separate contexts:** each context has its own notes, index, and MCP URL. Choose the context before connecting an AI client.
- **Vault tools:** list, search, read, create, update, upload, rename, and soft-delete notes or documents. Version checks protect against accidental concurrent overwrites.
- **Memory continuity:** explicit preferences, decisions, evidence, checkpoints, and bounded context packets.
- **Knowledge tools:** search indexed sources and inspect explicit links, with source references.
- **Optional semantic search:** configure Ollama, OpenAI, or NVIDIA embeddings. Keyword search stays available without a provider.
- **Local dashboard:** manage contexts and connections, inspect notes and index state, and adjust settings.
- **Your Tailscale:** use your own Tailscale account to connect remote MCP clients.

The vault and memory engine is adapted from KnowledgeHub. ContextDock uses a separate repository and fresh per-install state; a user's private vault, database, credentials, and old deployment history are not part of the distribution.

## Connect an AI client

Local clients can reach the MCP listener at 127.0.0.1:43151. Cloud clients need a reachable HTTPS endpoint. The dashboard's **Connections** page provides the exact URL for a selected context.

To prepare a Tailscale Funnel using your own logged-in Tailscale installation:

~~~sh
node bin/contextdock.mjs tailscale
node bin/contextdock.mjs tailscale --apply
~~~

The first command previews the route. The second enables it after checking for conflicting routes. The helper forwards only the MCP/OAuth listener, keeps the dashboard local, and never resets your other Tailscale routes. The default Funnel HTTPS port is 8443; use --https-port 443 or --https-port 10000 when appropriate.

| Client | Connection |
| --- | --- |
| ChatGPT | Add a custom MCP server as a plugin using its HTTPS URL and OAuth, subject to your account/workspace settings. |
| Gemini CLI | Add an HTTP MCP server and authenticate with OAuth. |
| Gemini Apps | Custom MCP apps exist, but eligibility is limited by Google. Check the current account/region requirements. |
| Other MCP clients | Use a supported HTTP transport and OAuth or a bearer token if the client supports it. |

See [client instructions and current limitations](docs/clients.md). A product's support for MCP is independent of ContextDock; installing this project cannot enable unavailable features in that product. There is no claim that Notion itself is a native MCP client.

## Data ownership

Your notes remain ordinary files on your computer. ContextDock stores configuration, derived indexes, and managed contexts in its data directory, separate from source code. Each installation generates its own secrets.

Remote AI clients receive the tool results they request. An external embedding provider receives text submitted for embedding. Choose disabled or local embedding when you want to avoid that provider traffic. [Privacy and storage](docs/privacy.md).

## Development

~~~sh
npm ci
npm test
~~~

Use disposable contexts when testing writes. Do not point automated tests at a real personal vault. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE). This project is independent of Obsidian, Tailscale, OpenAI, Google, and other client providers.
