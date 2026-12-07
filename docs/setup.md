# Local setup

## Requirements

- Node.js 22.13 or newer, including npm.
- A folder for your notes and permission to read or write it.
- Tailscale, signed in to your own account, only if you want a remote HTTPS endpoint.

ContextDock starts on loopback. The dashboard uses port **43150** and the MCP/OAuth listener uses **43151**. They must stay separate.

## Install and run

From a downloaded or cloned checkout:

~~~sh
node scripts/install.mjs
npm start
~~~

The installer runs the lockfile-based dependency installation and creates local configuration. It does not require an embedding key, change your Tailscale account, or start a system service.

Visit http://127.0.0.1:43150. Create a context with a clear name and description. You can create a new managed folder or connect a folder that already contains your notes. An existing folder is live data: authorized tool writes change those files.

Each context gets a distinct MCP URL. Connect the desired context in your AI client. Use that same context from another client to share its corpus across accounts.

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

Press Ctrl+C in the terminal that runs ContextDock to stop it. Background auto-start services are not installed automatically. Platform support must be verified on the target platform; a cross-platform path implementation alone is not a Windows or macOS end-to-end test.
