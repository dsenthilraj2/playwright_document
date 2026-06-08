# Implemented Reference

This file is the quick implementation snapshot for the project so future work can read this first instead of re-scanning the codebase.

## Current implementation status

The project is implemented and builds successfully with:

```bash
pnpm check
```

It also supports standalone startup from `.env` via:

```bash
pnpm start
```

## Implemented behavior

### 1. Browser script injection

Implemented in `src/recorder.ts` and `src/client.js`.

- `recorder.ts` loads the browser-side script from `src/client.js`
- It injects the script into every new document using Playwright init script support
- Injection configuration is passed through `window.__DOC_RECORDER_CONFIG`

### 2. Action capture in the page

Implemented in `src/client.js`.

Captured events:

- `click`
- `input`
- `note`

Behavior:

- listeners are attached in capture phase
- selectors prefer stable attributes such as `data-testid`, `id`, `name`, `aria-label`, `placeholder`, and `title`
- payload includes timestamp, selector, page URL, coordinates, text, input value when available, plus richer semantic fields such as `label`, `nearbyLabel`, `rowContext`, `actionSummary`, and `noteText`
- click capture tries to infer user-facing button or link labels and nearby context
- row selections can include table/list context so later markdown can describe which row was selected
- manual notes can be added from the browser with `Alt+Shift+N`
- duplicate rapid events are suppressed using a short dedupe window

### 3. Event transfer to backend

Implemented in `src/client.js` and `src/server.ts`.

- the browser script sends JSON payloads to `POST /events`
- `server.ts` hosts a local HTTP ingestion server on `127.0.0.1`
- incoming payloads are validated with `zod`
- accepted events are forwarded to `PlaywrightRecorder.recordEvent(...)`

### 4. Screenshot capture

Implemented in `src/recorder.ts`.

- Playwright launches Chromium
- Playwright can launch a configured channel such as `msedge`
- Playwright can also use a persistent user data directory for non-private SSO-friendly sessions
- screenshots are captured for `click`, `input`, and `note` events
- screenshots are stored on disk under the session artifact directory
- each screenshot is linked back to the event through `screenshotId`

### 5. Step storage

Implemented in `src/types.ts` and `src/recorder.ts`.

The session persists three collections:

- `events`
- `screenshots`
- `steps`

A `step` is the documentation-friendly record and contains:

- ordered index
- timestamp
- event payload
- optional screenshot reference

### 6. LLM-ready markdown generation

Implemented in `src/instructions.ts` and wired from `src/recorder.ts`.

- on `stopRecording()`, captured step JSON is transformed into an LLM-ready markdown handoff package
- the default prompt is `Convert captured UI steps into business-friendly instructions.`
- the generated markdown includes a workflow authoring template with a workflow-name placeholder, per-step narrative placeholders, the prompt, starter instructions, structured JSON, screenshot links, action summaries, row context, and manual notes
- the artifact is meant to be pasted into GitHub Copilot Chat or another LLM manually

### 7. MCP server surface

Implemented in `src/server.ts`.

Transport:

- MCP over `stdio`

Available tools:

- `start-recording`
- `stop-recording`
- `get-recording`
- `get-instructions`
- `capture-screenshot`
- `add-note`

### 8. Standalone auto-start

Implemented in `src/server.ts`.

- `.env` is loaded automatically
- if `AUTO_START=true` and `RECORDING_URL` is set, `pnpm start` starts the recording without waiting for an MCP client
- standalone startup can target Edge through `PLAYWRIGHT_CHANNEL=msedge`
- standalone startup can reuse a persistent Edge profile through `PLAYWRIGHT_USER_DATA_DIR`
- the browser opens the configured URL immediately
- shutdown persists the current recording instead of dropping the session

## Files and responsibilities

- `src/client.js`
  - capture DOM events
  - build selectors
  - infer user-facing labels and row context
  - capture manual notes from a keyboard shortcut
  - dedupe events
  - send events to backend

- `src/recorder.ts`
  - launch browser
  - optionally launch a persistent browser profile for SSO reuse
  - inject client script
  - manage session lifecycle
  - capture screenshots
  - generate LLM-ready markdown artifacts on stop
  - persist `recording.json`

- `src/instructions.ts`
  - package captured step JSON for manual LLM use
  - create markdown with prompt text, structured steps, action summaries, notes, and screenshot links
  - write `instructions.md`

- `src/server.ts`
  - host local event endpoint
  - validate event payloads
  - expose MCP tools
  - bridge MCP requests into recorder actions
  - optionally auto-start a session from `.env`

- `src/types.ts`
  - shared event, screenshot, step, and session contracts

## Output format

Output is written under:

- `artifacts/<session-id>/screenshots/*.png`
- `artifacts/<session-id>/recording.json`

`recording.json` contains:

- session metadata
- ordered `steps`
- raw `events`
- `screenshots`
- generated `instructions`
- output path metadata

## Not implemented in this version

These are intentionally not covered yet:

- scroll recording
- navigation recording
- HTML export
- cross-origin iframe instrumentation
- advanced shadow DOM traversal
- replay engine

## Safe assumptions for future work

- `pnpm` is the expected package manager
- `pnpm check` should be used before and after changes
- `IMPLEMENTED.md` can be updated as the first stop for implementation notes
- The instruction artifact is intended for manual use with GitHub Copilot Chat or another LLM
