# Privacy and storage

## What stays on your computer

ContextDock stores notes as ordinary files. Configuration, derived indexes, memory metadata, and connection records are stored in your chosen local data directory. External folders remain at the location you selected.

There is no shared hosted ContextDock database. Separate installations generate separate connection credentials. Do not copy a private configuration or database into a public repository.

## What can leave your computer

- An AI client receives outputs of tools it calls. A requested note, excerpt, attachment, or context packet may therefore be processed by that provider.
- An external embedding provider receives indexed text and search queries from contexts using that provider. Metadata-only entries can include file names and formats.
- Tailscale provides the network route. With Funnel, the endpoint is public HTTPS; ContextDock authenticates access to private data.

Local storage does not mean a cloud AI provider never sees a requested tool result. Choose what a context contains and which clients may access it.

## Context boundaries

Use separate contexts for unrelated projects or audiences. Each context has a separate MCP URL and data/index boundary. OAuth grants are bound to the selected resource.

An installation's bearer token is a powerful credential; treat it as owner access. Keep it in private client configuration. OAuth permissions and the pairing password should also stay private. Never place a token in a URL.

## Backups and updates

Back up both the local data directory and external notes folders. Stop the application before taking a simple filesystem copy of the SQLite database and its related files, or use a database-consistent backup method. Updating the source checkout should not remove your data directory.

Derived indexes can be rebuilt from source notes, but memory history, settings, connection records, and revisions may contain additional state. Do not assume every database file is disposable.

## Logging and support

When reporting a problem, include a redacted error and the ContextDock version. Do not post configuration files, provider keys, bearer tokens, authorization codes, private notes, or personal database snapshots.
