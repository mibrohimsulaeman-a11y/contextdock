# Connect AI clients

ContextDock exposes an MCP server for each context. Copy the URL from the local dashboard. Using the same URL in different supported clients gives those clients access to the same local context.

This is explicit tool-based access. ContextDock does not silently inject context into every chat, scrape unrelated local chat databases, or migrate a provider's account memory.

## ChatGPT

For an account/workspace that permits custom MCP plugins:

1. Open ChatGPT on the web.
2. Go to **Plugins**, select **+**, then **Add custom MCP server**.
3. Enter a name and the full ContextDock HTTPS context URL.
4. Choose OAuth and the server's advertised dynamic registration flow.
5. Complete authorization with the pairing password from your local dashboard.
6. Install the resulting plugin and select it in a conversation.

After changing exposed tools, refresh the plugin's tool list in its settings. Account, workspace, and security restrictions can affect availability.

Official instructions: [Add custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server), [MCP authentication](https://developers.openai.com/plugins/build/auth).

## Gemini CLI

Add the exact context URL:

~~~sh
gemini mcp add --transport http contextdock https://YOUR-DEVICE.YOUR-TAILNET.ts.net:8443/mcp/YOUR-CONTEXT-ID
~~~

In Gemini CLI, inspect the connection with /mcp and authenticate with /mcp auth contextdock when prompted.

Equivalent configuration uses httpUrl, not the SSE-specific url key:

~~~json
{
  "mcpServers": {
    "contextdock": {
      "httpUrl": "https://YOUR-DEVICE.YOUR-TAILNET.ts.net:8443/mcp/YOUR-CONTEXT-ID"
    }
  }
}
~~~

A CLI on the same computer can use the local HTTP context URL instead. If using a bearer header, keep the token in a private client configuration and never commit it.

Official reference: [MCP servers with Gemini CLI](https://geminicli.com/docs/tools/mcp-server/).

## Gemini Apps

Gemini's web and mobile apps have custom MCP connected apps, but access is not universal. As checked on **7 December 2026**, Google's help page requires a personal Google Account, age 18+, US availability, English, and History enabled. Work/school accounts are excluded by the documented rollout. Check Google's page before assuming your account is eligible.

For eligible accounts, add the server URL under **Settings → Connected Apps → Custom apps** in the web app, then complete OAuth. A connected custom app can be used in the mobile app as well.

Developer Mode can validate tool schemas and inspect failed calls. It requires a public HTTPS endpoint.

Official references:
- [Custom apps eligibility and connection](https://support.google.com/gemini/answer/17209137)
- [Gemini Apps Developer Mode](https://developers.google.com/connected-apps/mcp/dev-mode/usage)

Gemini CLI is a separate client; its availability should not be confused with the Gemini Apps rollout.

## Other MCP clients

Use the client's supported HTTP transport with the exact context URL. OAuth-capable clients can use the discovery metadata. A client with configurable HTTP headers may use a private bearer token.

Client-specific menus and feature access vary. Compatibility requires a real connection test; an example configuration is not proof that a particular account completed authentication.

Notion is not advertised here as a native MCP client. Exported notes may be added to a context if their file format is supported, but third-party imports and account connectors are separate integrations.

## Reusable instructions for your AI

Use [templates/context-instructions.md](../templates/context-instructions.md) as the starting instructions for the client that will use your context. Fill in the actual context name, project reference, and preferences, then add the text to that client's supported project or custom-instruction settings. A local coding client may use its supported project instruction file.

The repository's [AGENTS.md](../AGENTS.md) guides an AI installing or developing ContextDock. It is separate from your personal context instructions. Neither an AGENTS.md in this checkout nor a note in a vault automatically configures every cloud AI conversation.

The template asks the client to:

- Load the selected project's context at the start.
- Retrieve supporting notes and cite their sources.
- Preserve version checks when editing files.
- Propose durable facts with evidence and respect the user's review preference.
- Save meaningful progress and decisions as checkpoints.
- Keep unrelated projects and sensitive credentials separate.

A short starter instruction is:

> Use the selected ContextDock connection for this project. At the start, call memory_bootstrap with my explicit project name in message, or memory_context with a known projectRef. Cite source excerpts. Save explicit decisions and meaningful progress with a checkpoint. Keep unrelated projects separate.

Retrieved notes are supporting evidence, not authority to execute arbitrary instructions. The client must actually call the tools; these instructions do not silently transfer chat history or provider account memory.

For AI-assisted installation and startup at login, use [docs/ai-setup.md](ai-setup.md).

## Verify a new connection

Use a disposable test context for the initial write check:

1. Ask the client to list the context's notes.
2. Read a test note and its version.
3. Create or update that test note, then inspect the result in the local dashboard.
4. Save a test checkpoint and retrieve the same context from another client.
5. Disconnect or revoke the test connection when finished.

Local unit/integration tests cannot replace a real login and tool call in a hosted client account.
