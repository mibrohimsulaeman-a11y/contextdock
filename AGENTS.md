# Working with ContextDock

These instructions apply to this repository. Respect the user's requested computer, destination folder, existing data, and authorized scope.

## If the user wants to install or configure the application

Read [docs/ai-setup.md](docs/ai-setup.md) and use its sequence. Do not edit application source to hardcode an installation's paths, accounts, credentials, or hostname.

- Verify that your terminal or computer connector reaches the user's intended computer. A hosted chat without local access can explain commands, but cannot claim it installed the application.
- Inspect existing installation and startup state before changing it. Reuse the intended data directory, configuration, contexts, and owned startup registration.
- Use `node scripts/install.mjs --autostart` for the requested background installation. Use the documented service lifecycle commands and inspect their actual results.
- Use the user's own Tailscale account for requested remote access. Keep the dashboard local and forward only the separate MCP/OAuth listener.
- Complete routine setup already authorized by the user. Request user participation for an actual account sign-in, operating-system approval, ambiguous destination, or a decision that changes data ownership or exposure.
- Use CLI output and the local API to verify the intended instance. Report failed or unperformed checks accurately; configuration text alone is not a working client connection.

## Context and credentials

Create a managed notes folder by default unless the user selected an existing folder. Do not scan or import unrelated files, browser data, other chat databases, or a whole home directory.

Never put provider keys, passwords, bearer tokens, private vaults, runtime databases, or installation-specific domains into tracked files or ordinary chat output. Use the local dashboard or a private destination configuration for credentials.

The runtime client instruction template is [templates/context-instructions.md](templates/context-instructions.md). It must be applied in the chosen client; this repository file is not an automatic instruction injection mechanism.

## If the user wants development changes

Read [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and the relevant setup/client documentation.

- Preserve unrelated working-tree changes. Keep implementation changes focused and use the lockfile.
- Keep user state outside the checkout. Do not introduce a remote dependency, telemetry, model download, or provider call silently.
- Use disposable contexts and project-local `.work` fixtures for tests. Do not test destructive actions on a real personal vault or fill RAM-backed temporary storage.
- Give each concurrent worker a distinct write scope. Serialize shared Git operations, runtime restarts, and changes to the same startup registration.
- Protect ownership and quoting in service operations. Do not kill unrelated processes, reset Tailscale routes, or replace an unrecognized OS service to make a test pass.
- Run checks relevant to the change. Include native OS lifecycle evidence when changing startup behavior, and rendered interaction checks when changing the dashboard.
- Report the exact source revision, test outcomes, and relevant limits. Do not describe fixture tests as a login to the user's AI account or as a physical reboot.

Do not publish source, change account permissions, or perform unrelated destructive operations unless that action is within the user's authorization.
