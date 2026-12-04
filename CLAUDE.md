# Barebone

An Electron app (electron-vite, React, TypeScript). `README.md` → "How it works" says which file does what.

This repo uses npm (`package-lock.json`), not pnpm.

## Checks

```bash
npm run typecheck
npm run lint
npx prettier --check <the files you changed>
```

There are no tests. `npm run ship` releases the app: never run it unasked.

## Seeing a change work

The Barebone you are running in is the installed app, not this code: its `harness_browser`, `harness_chats` and `harness_devices` tools do not have your changes. It also holds the single-instance lock, so a second instance needs its own data folder:

```bash
npx electron-vite build
CLINE_MCP_SETTINGS_PATH=/tmp/bb-test/cline.json npx electron . --user-data-dir=/tmp/bb-test/data
```

- `CLINE_MCP_SETTINGS_PATH` keeps the test instance from writing its address into the user's Cline settings.
- For a chat to test with, write `/tmp/bb-test/data/data/state.json` before starting, with one project, one chat and `"speech": false` (no voice download), and the chat's messages in `data/chats/<chat id>.json` with at least one user message. Chats without messages are removed at launch.
- Stop the instance and delete `/tmp/bb-test` when done.

## Testing the browser tools

The test instance's MCP server is at `http://127.0.0.1:<port>/mcp`, with the port and token in `<data folder>/browser-mcp.json`. It is stateless, so one request calls a tool:

```bash
curl -s http://127.0.0.1:$PORT/mcp -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"navigate","arguments":{"url":"http://127.0.0.1:8791/","browser":"<first 8 characters of the chat id>"}}}'
```

Serve a small local page to act on (buttons that fetch, fail, log and navigate), rather than testing on real sites.

## The phone UI

The remote link serves the same renderer with `html.remote` on it (`src/renderer/src/remote/`, `src/main/remote/server.ts`), through a tunnel to the paired phone. It cannot be opened without the link on, so say when a change there was not tried on a phone.
