# Playwright Documentation Recorder

A Node.js + TypeScript project that records browser interactions for documentation workflows.

## What it does

This project is built around four core actions:

1. **Inject JavaScript into the browser** to capture user actions.
2. **Send captured events to the Node backend** over a local HTTP endpoint.
3. **Capture screenshots with Playwright** for important actions.
4. **Store each recorded step** in a JSON session file.

## Project structure

- `src/client.js` — injected browser script that captures `click`, `input`, and manual `note` events.
- `src/recorder.ts` — Playwright recorder engine that launches the browser, injects the client script, captures screenshots, and writes output.
- `src/server.ts` — MCP server over `stdio` plus the local HTTP event ingestion endpoint.
- `src/types.ts` — shared TypeScript types for events, steps, screenshots, and session data.
- `IMPLEMENTED.md` — implementation summary and current behavior reference.

## How it works

```mermaid
flowchart LR
  A[Browser Page] --> B[Injected client.js]
  B --> C[POST /events]
  C --> D[Node backend in server.ts]
  D --> E[recorder.ts]
  E --> F[Playwright screenshot capture]
  E --> G[recording.json with steps]
```

## Output

Each recording session stores:

- `events` — raw captured browser actions
- `screenshots` — screenshot artifacts saved to disk
- `steps` — ordered documentation steps pairing an event with its related screenshot
- `instructions` — an LLM-ready markdown handoff package generated from the captured steps

Artifacts are written under:

- `artifacts/<session-id>/screenshots/`
- `artifacts/<session-id>/recording.json`
- `artifacts/<session-id>/instructions.md`

## Requirements

- Node.js
- `pnpm`
- Playwright browser dependencies

## Install

```bash
pnpm install
```

## Configure

Create a `.env` file in the project root. This project supports standalone startup from env values.

Required for auto-start:

- `AUTO_START=true`
- `RECORDING_URL=<target url>`

Optional:

- `RECORDING_HEADLESS=false`
- `RECORDING_VIEWPORT_WIDTH=1440`
- `RECORDING_VIEWPORT_HEIGHT=900`
- `PLAYWRIGHT_CHANNEL=msedge`
- `PLAYWRIGHT_USER_DATA_DIR=.playwright-msedge-profile`
- `INSTRUCTION_PROMPT=Convert captured UI steps into business-friendly instructions.`

## Validate

```bash
pnpm check
```

## Run in development

```bash
pnpm dev
```

`pnpm dev` starts the MCP server only.

## Start everything

```bash
pnpm start
```

When `.env` contains `AUTO_START=true` and `RECORDING_URL=...`, `pnpm start` will:

1. build the project
2. launch Playwright using the configured browser channel (default: `msedge`)
3. reuse the configured browser profile directory when `PLAYWRIGHT_USER_DATA_DIR` is set
4. open the configured URL
5. inject the browser script
6. start capturing events, screenshots, and steps automatically

## Handling SSO

If the browser feels like it is opening in a private or fresh session, use a persistent user data directory.

This project now supports that through:

- `PLAYWRIGHT_USER_DATA_DIR=.playwright-msedge-profile`

How it works:

1. On the first run, Edge opens with a dedicated automation profile.
2. Complete your SSO login normally.
3. Cookies and session data are saved in that profile directory.
4. On later runs, the recorder reuses that profile so you usually stay signed in.

This is the recommended approach for SSO-enabled sites.

## Available MCP tools

The MCP server exposes these tools:

- `start-recording`
- `stop-recording`
- `get-recording`
- `get-instructions`
- `capture-screenshot`
- `add-note`

## Recording flow

1. Start the MCP server with `pnpm dev`, or auto-start a session with `pnpm start`.
2. Open the target URL from MCP input or `.env`.
3. Interact with the browser.
4. The injected script sends `click`, `input`, and manual `note` events to the local backend.
5. Playwright captures screenshots for those actions.
6. Captured step JSON is packaged into an LLM-friendly markdown handoff with linked screenshots.
7. The session is persisted as ordered steps in `recording.json` plus the markdown handoff artifact.

During recording you can also press `Alt+Shift+N` in the browser to add a manual workflow note such as a verification comment or business explanation.

## LLM-ready markdown generation

After capture, the recorder packages the session `steps` JSON and applies this prompt by default:

`Convert captured UI steps into business-friendly instructions.`

The generated `instructions.md` includes:

- a workflow authoring template with `Workflow name` and per-step `Workflow narrative` placeholders
- the prompt to use with an LLM
- suggested starter instructions
- structured JSON for the captured steps
- markdown image links to the captured screenshots
- action summaries such as button clicks and row-selection context
- manual user notes captured during the walkthrough

You can paste that markdown into GitHub Copilot Chat or another LLM to generate the final business instructions yourself.

## Notes

- The package manager for this project is `pnpm`.
- Validation currently passes with `pnpm check`.
- `pnpm start` can auto-start a recording session from `.env`.
- Edge is supported by setting `PLAYWRIGHT_CHANNEL=msedge` in `.env`.
- SSO is best handled with `PLAYWRIGHT_USER_DATA_DIR` so Edge reuses a persistent profile.
- The recorder does not call an LLM directly; it creates an LLM-ready markdown package for manual use.
- This version captures `click`, `input`, and manual `note` events for documentation-oriented step recording.
- Click capture now tries to infer user-facing labels, nearby labels, button/link wording, and table/list row context.
