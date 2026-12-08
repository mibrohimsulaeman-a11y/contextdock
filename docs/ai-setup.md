# Ask your AI to set up ContextDock

An AI that can run a terminal on your computer can install ContextDock, enable startup at login, and prepare your context and client connection. Use a local coding assistant or an authorized computer connector. A regular web chat without that access can guide you through the commands, but cannot run them on your computer.

Each person installs their own copy, keeps their own notes and configuration, and uses their own Tailscale account. The default local setup needs no embedding API key.

## Copy this prompt

### Bahasa Indonesia

> Pasang ContextDock dari https://github.com/mibrohimsulaeman-a11y/contextdock di komputer ini. Baca AGENTS.md dan docs/ai-setup.md, lalu kerjakan sampai aplikasi berjalan dan otomatis menyala saat saya login ke komputer. Gunakan konteks serta akun Tailscale milik saya sendiri. Pakai kembali instalasi atau konteks saya yang sudah ada; jika belum ada, buat konteks baru di folder yang dikelola aplikasi. Jangan menimpa data atau layanan lain. Bantu sambungkan AI yang saya pilih dan pasang aturan dari templates/context-instructions.md di tempat instruksi yang didukung AI tersebut. Periksa aplikasi, status autostart, dan koneksi yang benar-benar bisa diuji. Minta saya terlibat hanya jika perlu login akun, persetujuan OS, atau pilihan yang memang belum jelas. Laporkan alamat dashboard, nama konteks, cara menghentikan aplikasi, dan langkah yang masih membutuhkan saya. Jangan tampilkan token atau password di chat.

### English

> Install ContextDock from https://github.com/mibrohimsulaeman-a11y/contextdock on this computer. Read AGENTS.md and docs/ai-setup.md, then finish the setup so the app runs now and starts automatically when I sign in. Use my own context and Tailscale account. Reuse my existing installation or context; otherwise create a new app-managed context. Preserve existing data and unrelated services. Help connect my chosen AI client and apply templates/context-instructions.md in that client's supported instruction settings. Check the app, startup registration, and any client connections you can actually test. Involve me only for an account sign-in, OS approval, or a genuinely unresolved choice. Report the dashboard URL, context name, stop command, and any step that still needs me. Do not print tokens or passwords in chat.

Add a preferred context name or an existing notes folder to the prompt if you have one. You do not need to understand the service manager or edit source code.

## Runbook for the installing AI

Follow this sequence within the user's authorization. Inspect the current state before choosing commands. Do not treat example paths or placeholders as the user's real configuration.

### 1. Confirm the computer and prerequisites

- Verify that your terminal or computer connector reaches the computer the user requested. Record its OS and the intended checkout and data locations privately; do not commit installation-specific information.
- Inspect an existing ContextDock checkout and its configuration if present. Preserve unrelated local changes. Do not clone a second copy over an existing folder or replace an unknown startup service.
- Check `node --version` and `npm --version`. ContextDock requires Node.js **22.13 or newer**, including npm. Install a suitable version through the user's normal OS/package workflow if that is available and authorized. Otherwise state the specific missing prerequisite.
- Use a stable checkout location. A background registration needs the checkout and Node executable to remain available after the terminal closes.
- Git is convenient for cloning and updates. A downloaded source archive also works.

A local terminal does not automatically provide browser or AI-account access. Use only capabilities actually available in the session.

### 2. Install and enable startup

For a new checkout:

~~~sh
git clone https://github.com/mibrohimsulaeman-a11y/contextdock.git
cd contextdock
node scripts/install.mjs --autostart
~~~

For an existing checkout, run the installer there after reading its instructions. The installer uses the lockfile, preserves existing configuration and contexts, registers the current user's startup entry, and starts the application.

If the installation already uses a custom data directory, supply that same directory:

~~~sh
node scripts/install.mjs --autostart --data-dir "/path/to/contextdock-data"
~~~

Do not choose a new data directory merely because existing contexts are not immediately visible. Inspect the saved configuration and startup state first.

For a new installation whose default ports are occupied, select two unused ports and pass both:

~~~sh
node scripts/install.mjs --autostart --dashboard-port 44150 --mcp-port 44151
~~~

The dashboard and MCP listener must stay separate. Do not stop an unrelated process to free a default port.

Startup is **at user login**. It does not keep a sleeping or powered-off computer reachable, and does not mean the application runs before login. Native managers and manual fallback are described in [Local setup](setup.md#startup-at-login).

If startup registration fails, explain the actual error and use the documented manual mode when appropriate. Do not report the startup step as complete because dependencies installed successfully.

### 3. Verify the intended local instance

Run the following from the checkout, adding the same `--data-dir` when applicable:

~~~sh
node bin/contextdock.mjs service status --json
node bin/contextdock.mjs doctor
~~~

Service status reports `configured`, `installed`, `enabled`, `running`, `healthy`, `manager`, `serviceId`, `dataDir`, `dashboardUrl`, `mcpUrl`, and `pid`. Use the returned addresses rather than assuming default ports. `healthy` requires the managed process to be running and both listeners to identify the same ContextDock instance.

Check both listeners' `/health` responses. A valid pair identifies `app: "contextdock"`, the respective `dashboard` and `mcp` roles, and the same `instanceId`. A random process accepting connections is not sufficient evidence.

For a fresh, dedicated installation, verify a controlled `service stop` and `service start` cycle before handing it over. Do not interrupt a pre-existing instance currently serving the user's work solely to repeat this check. A stop/start cycle, an enabled login entry, and a real logout/reboot are different evidence. State which checks actually ran; do not reboot or sign the user out just to claim a stronger test.

### 4. Create or reuse the user's context

Open the returned local dashboard URL, or use its existing loopback API if browser access is unavailable. Inspect existing contexts first. Reuse the context the user selected; if there are several plausible choices, ask for that one choice instead of merging their contents.

If no context exists and no folder was specified, create a managed context named **My context** or the user's preferred name. A managed context keeps its notes under this installation's data directory. Connect an existing notes folder only when the user selected it. Do not scan a home directory, import another person's notes, or scrape browser/chat databases.

The dashboard API accepts requests only through the local dashboard listener:

| Request | Purpose |
| --- | --- |
| `GET /api/status` | Inspect setup state, context summaries, and saved ports. |
| `GET /api/contexts` | List contexts before creating one. |
| `POST /api/contexts` | Create a managed context or attach an explicitly selected folder. |
| `GET /api/contexts/:id/status` | Inspect the chosen context's source/index state. |
| `GET /api/connections?contextId=:id` | Read the chosen context's generated connection URLs and client settings. |

Use a JSON serializer and `Content-Type: application/json` for a mutation. For example, a new managed context uses:

~~~json
{
  "name": "My context",
  "description": "Notes and project memory shared with my AI clients."
}
~~~

Omitting `path` creates a managed folder. Set `path` only to the actual folder the user authorized. Use the returned context ID in later requests.

Keep local calls on the returned loopback dashboard address. Do not add proxy headers or a foreign Origin header. Do not expose this administrative API remotely or edit the runtime SQLite database to bypass it.

Start with keyword search. Optional embeddings can be configured later through the dashboard, using the user's own provider or local model. Do not create paid credentials, download models, or select a remote embedding provider just to finish basic setup.

### 5. Apply reusable context instructions

Read [templates/context-instructions.md](../templates/context-instructions.md). Replace its placeholders with the chosen context, actual project reference when known, and the user's preferences. Put the resulting instructions in the location supported by the chosen AI client, or provide the completed text for the user to paste if that setting cannot be edited through the available tools.

The repository's `AGENTS.md` governs installation and development in this checkout. The context template governs later use of the memory tools. Neither file automatically becomes a system prompt in every connected AI product.

Do not invent a project reference when an empty context has no project yet. Start with the user's real task or project name and let the memory tools resolve it; handle an ambiguous or missing match explicitly.

### 6. Set up the user's Tailscale access

A client running on the same computer can use the generated local MCP URL. Set up remote access when requested:

1. Check whether Tailscale is installed and signed in. Use the user's own account and device. Complete available local setup; ask the user to handle an actual sign-in or account-policy prompt when needed.
2. Run `node bin/contextdock.mjs tailscale` to preview the route. Include the same `--data-dir` if the installation uses one.
3. Apply with `node bin/contextdock.mjs tailscale --apply`. If the selected HTTPS port belongs to another route, choose a free supported port with `--https-port` and preview again.
4. Check the resulting Tailscale route and read the context's full HTTPS MCP URL from Connections. The public origin alone is not the context URL.

Do not reset all Tailscale routes, sign out another account, or forward the dashboard port. Forward only ContextDock's MCP/OAuth listener.

Tailscale Serve is private to the tailnet. Hosted cloud clients generally need the public HTTPS endpoint supplied by Funnel, protected by ContextDock's MCP authentication. Funnel does not put the cloud provider into the user's tailnet or authenticate callers as Tailscale users. See [Tailscale setup and route removal](setup.md#remote-access-with-your-tailscale).

### 7. Connect the selected AI client and hand over

Use [Connect AI clients](clients.md) and the generated settings for the selected context. Check that the specific product and account support custom MCP connections. Do not assume every ChatGPT or Gemini account has that capability, or substitute a different product while claiming the requested connection succeeded.

Prefer OAuth where the client supports it. Keep pairing passwords and bearer tokens in the local dashboard or private client configuration; never put them in a URL, tracked source, screenshot, or ordinary chat output. Do not call a secret-reveal endpoint merely to print its response.

Account sign-in and authorization may require the user even after local setup is complete. Prepare the exact connection URL and instructions first, then identify that remaining step clearly.

Once authenticated, test an actual read-only tool call through the client against the selected context. A tool catalog or a saved configuration alone is not enough. If testing writes, use a disposable test note/context and verify the result in the dashboard. Do not change the user's real notes just to test a connection.

Report:

- The local dashboard URL, chosen context name, and data location.
- Whether startup is registered, enabled, running, and healthy.
- Which local and remote checks actually passed, and which account action remains.
- The `service stop`, `service start`, and `service uninstall` commands, with the correct data directory if needed.
- Where the completed context instructions were applied, or the text still needing to be pasted.

Do not include credentials in this handoff. A finished local installation with an outstanding provider login is a partial client connection, not a fully verified end-to-end connection.

## Stop or remove startup

~~~sh
node bin/contextdock.mjs service stop
node bin/contextdock.mjs service start
node bin/contextdock.mjs service uninstall
~~~

`stop` keeps the login startup entry. `uninstall` stops the owned instance and removes its startup registration while preserving contexts, configuration, and source files. Repeat the same `--data-dir` for a custom location. See [Local setup](setup.md) for manual mode and troubleshooting.
