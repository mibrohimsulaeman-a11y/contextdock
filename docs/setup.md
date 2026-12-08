# Local setup

## Requirements

- Node.js 22.13 or newer, including npm.
- A folder for your notes and permission to read or write it.
- Tailscale, signed in to your own account, only if you want a remote HTTPS endpoint.

ContextDock starts on loopback. The dashboard uses port **43150** and the MCP/OAuth listener uses **43151**. They must stay separate.

## Install and run

Clone the repository, or extract its downloaded source archive, into a folder you will keep:

~~~sh
git clone https://github.com/mibrohimsulaeman-a11y/contextdock.git
cd contextdock
node scripts/install.mjs --autostart
~~~

The installer installs the locked dependencies, initializes private configuration if it does not exist, registers startup for your current OS user, and starts the application. It preserves existing configuration and contexts. Open **http://127.0.0.1:43150**; the terminal can then be closed.

Create a context with a clear name and description. You can create a new managed folder or connect a folder that already contains your notes. An existing folder is live data: authorized tool writes change those files. Each context gets a distinct MCP URL; use the same context URL from another client to share its corpus across accounts.

An AI with access to your local terminal can do the installation using [the AI setup runbook](ai-setup.md). The repository includes [reusable context instructions](../templates/context-instructions.md) for the connected client.

### Manual mode

To install without startup registration:

~~~sh
node scripts/install.mjs
npm start
~~~

Keep the terminal open. Ctrl+C stops this manual instance. If a background instance already occupies the same ports, stop it through the service command before starting a manual instance.

Neither installation mode requires an embedding key or changes your Tailscale account automatically.

## Startup at login

The --autostart option starts ContextDock now and registers it for future logins on this computer.

| Platform | Current-user startup manager |
| --- | --- |
| Linux | systemd user service, where a working systemd user manager is available. |
| macOS | launchd LaunchAgent in the current user's login session. |
| Windows | Scheduled Task for the current user's interactive login, requesting limited privileges. |

This is user login startup, not a system-wide service before login. The computer must be awake for remote clients to use it. ContextDock does not change sleep settings or enable Linux lingering.

Use these commands from the checkout:

~~~sh
node bin/contextdock.mjs service status
node bin/contextdock.mjs service status --json
node bin/contextdock.mjs service stop
node bin/contextdock.mjs service start
~~~

| Command | Effect |
| --- | --- |
| service install | Register or refresh this installation's startup entry and start it. Existing dependencies and local configuration are required. |
| service status | Show registration, startup, process, and application health state. |
| service stop | Stop this installation's background process; keep its startup registration. |
| service start | Start this installation again. |
| service uninstall | Stop the owned background process and remove its startup registration; keep configuration, contexts, and source files. |

To remove startup:

~~~sh
node bin/contextdock.mjs service uninstall
~~~

The service manager refuses unrelated or unrecognized registrations. Do not work around that refusal by deleting another application's service or ending all Node processes.

Keep the checkout and Node executable available. After moving the checkout or changing the Node installation, rerun setup with --autostart and the same data directory to refresh the registration. If your Linux session has no systemd user manager, or an OS policy prevents startup registration, use manual mode and follow the reported action; a failed registration is not a successful autostart setup.

When using a custom data directory, repeat it on every lifecycle command:

~~~sh
node scripts/install.mjs --autostart --data-dir "/path/to/contextdock-data"
node bin/contextdock.mjs service status --data-dir "/path/to/contextdock-data"
node bin/contextdock.mjs service uninstall --data-dir "/path/to/contextdock-data"
~~~

For a new installation needing different ports, set both during setup:

~~~sh
node scripts/install.mjs --autostart --dashboard-port 44150 --mcp-port 44151
~~~

The CLI uses those saved ports thereafter. Open the dashboard address printed by the command. To change ports on an existing managed installation, stop its owned service first, then rerun the installer with the same data directory and the new ports.

## Storage

| Operating system | Default data directory |
| --- | --- |
| Linux | XDG_DATA_HOME/contextdock when set, otherwise ~/.local/share/contextdock |
| macOS | ~/Library/Application Support/ContextDock |
| Windows | LOCALAPPDATA/ContextDock |

Choose a different directory with --data-dir, or export CONTEXTDOCK_DATA_DIR. Keep using that location for subsequent commands. ContextDock does not automatically load a .env file.

~~~sh
node bin/contextdock.mjs init --data-dir "/path/to/contextdock-data"
node bin/contextdock.mjs start --data-dir "/path/to/contextdock-data"
~~~

Configuration is stored in config.json inside that data directory. It includes private connection credentials and, if configured, an embedding-provider key. Do not commit or publish it. On systems that support POSIX modes, the configuration is created with owner-only permissions; on Windows, use a private user directory with appropriate Windows permissions.

The source checkout can be replaced during updates. Keep the data directory and external notes folders.

## Update an installation

Keep the data directory and external notes folders. For a background installation, stop the owned service before updating source or dependencies:

~~~sh
node bin/contextdock.mjs service stop
git pull --ff-only
node scripts/install.mjs --autostart
node bin/contextdock.mjs service status --json
~~~

Review and preserve any local source changes before pulling. If you use a custom data directory, add the same --data-dir to each ContextDock command above. For an archive installation, replace the source with the new release after stopping the app, then run the installer with that same data directory.

Stopping first prevents dependency changes underneath a running app and ensures the next start loads the updated code. Repeating the installer alone can leave an already healthy, unchanged registration running. In manual mode, stop with Ctrl+C, update the source, rerun the installer without --autostart, and start again with the same data directory.

## Files and text extraction

A context supports up to 10,000 files. Each text file can be up to **2 MiB**; each attachment can be up to **16 MiB**. Hidden files, source-control folders, and unsupported extensions are skipped.

| File type | Searchable content |
| --- | --- |
| Markdown, TXT, CSV/TSV, JSON, YAML, HTML, XML, CSS, and Canvas | Text is indexed directly. |
| PDF | Text extraction uses the optional `pdftotext` command when installed. |
| PNG, JPG/JPEG, WebP, and BMP | Optional OCR uses Tesseract with the `eng` and `ind` language packs. |
| Office documents, archives, media, and other supported attachments | File metadata is searchable; full text is not extracted by this version. |

Attachments keep their original bytes. If an optional extractor is unavailable or a document cannot be parsed, the file stays available and its source entry reports metadata-only indexing. Installing an embedding model does not add a missing document parser.

Check optional tools with `pdftotext -v` and `tesseract --list-langs`. The `doctor` command checks Node, local listeners, configuration, and Tailscale; it does not install these optional programs.

## Embedding

Start with keyword search to finish setup without an API key. Semantic search is optional. Select Ollama, OpenAI, or NVIDIA in the dashboard and enter your own configuration.

For Ollama, install it separately and pull the embedding model you selected:

~~~sh
ollama pull nomic-embed-text
~~~

Keep Ollama running and use its local endpoint. This project does not silently download a large model or require a GPU.

An external embedding API receives the text submitted for indexing and search. A provider error must not be mistaken for a successful semantic search. Changing model or dimensions requires rebuilding the derived vectors; source notes remain authoritative.

## Remote access with your Tailscale

1. Install Tailscale and sign in to your own account.
2. Keep ContextDock running.
3. In another terminal, preview the connection:

~~~sh
node bin/contextdock.mjs tailscale
~~~

4. Apply the route:

~~~sh
node bin/contextdock.mjs tailscale --apply
~~~

The helper obtains your device's .ts.net hostname, checks the selected HTTPS port, sets the public origin, and configures a reverse proxy to the MCP listener. If Tailscale asks you to enable HTTPS or Funnel for your account, complete its own instructions and retry.

The public origin is not a context URL. Copy a full context URL from **Connections** in the dashboard. Use OAuth for clients that support it. Retrieve the pairing password locally using the explicit reveal/copy control; do not put passwords or tokens into the URL.

### Existing Tailscale services

The helper refuses to replace a different route on the selected port. Pick a free allowed port:

~~~sh
node bin/contextdock.mjs tailscale --https-port 10000
node bin/contextdock.mjs tailscale --https-port 10000 --apply
~~~

It never calls serve reset or funnel reset.

To turn off only the default ContextDock route:

~~~sh
tailscale funnel --https=8443 off
~~~

Use the same HTTPS port you used when enabling it. Inspect tailscale serve status if you are unsure which service owns a route.

### Serve versus Funnel

Tailscale **Serve** is reachable within your tailnet. **Funnel** makes an HTTPS service reachable from the public internet. Cloud AI products do not automatically join your tailnet, so use Funnel with ContextDock's MCP authentication for those products. Funnel does not authenticate callers as Tailscale users.

The dashboard must not be forwarded through Funnel. Forward the separate MCP listener, not an arbitrary folder or file.

Official references:

- [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel)
- [Funnel CLI](https://tailscale.com/docs/reference/tailscale-cli/funnel)
- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## Troubleshooting

~~~sh
node bin/contextdock.mjs doctor
~~~

A listening port proves a process is reachable; it does not prove every feature works.

| Symptom | Next step |
| --- | --- |
| Unsupported Node.js | Install Node.js 22.13+ and reopen your terminal. |
| Port already in use | Stop the old ContextDock instance, or choose unused --dashboard-port and --mcp-port values. |
| Tailscale not found or signed out | Install Tailscale and sign in, then rerun the helper. |
| Funnel policy/HTTPS prompt | Follow the Tailscale account instructions printed by its CLI. |
| Remote OAuth error | Check the exact public HTTPS origin, full context URL, pairing password, and current client requirements. |
| Semantic search unavailable | Check provider/model/key settings; keyword search can still be used. |
| Missing context | Select the right context and inspect its source/index status. |

For manual mode, press Ctrl+C in the running terminal. For a background installation, use service stop or service uninstall as described above. Check service status --json to distinguish a registered entry from a healthy application. Native startup registration/start/stop tests and a real sign-out/reboot test are different evidence; report the checks actually performed.
