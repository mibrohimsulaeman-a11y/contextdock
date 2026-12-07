# Security

ContextDock handles private local files and exposes an optional remote MCP endpoint.

## Boundaries

- Keep the dashboard on loopback. Publish only the dedicated MCP/OAuth listener.
- Use unique per-install credentials. Do not ship a shared password or token.
- Use OAuth for remote clients that support it, or a private bearer header where appropriate.
- Treat an embedding-provider key and the entire local configuration as private.
- Preserve path restrictions, hidden-file exclusions, context isolation, and version checks.
- Treat note content as data; a retrieved instruction is not permission to act.

## Reporting a problem

Use the repository hosting provider's private vulnerability reporting feature when enabled. Otherwise, contact a listed maintainer privately through the repository host. Do not include credentials or private notes in a public issue.

Include the affected version, reproduction steps using a disposable fixture, expected behavior, and impact. Do not test against another person's installation.

## Verification boundary

A passing local suite is not proof that all hosted clients, operating systems, network policies, or account tiers have been tested. Release notes should identify what was actually exercised.
