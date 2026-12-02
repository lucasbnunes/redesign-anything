# Redesign Anything

Redesign Anything is a Chrome Manifest V3 extension with a companion Model Context Protocol (MCP) server. An MCP-capable agent can create and update CSS rules for web pages. The extension applies the matching rules to those pages.

This repository is an npm workspace monorepo. Run all commands from the repository root unless a section shows a package-specific command.

## Features

- Chrome Manifest V3 extension built with React, TypeScript, Vite, and CRXJS
- Shared, framework-independent rule schemas, URL matching, and cascade ordering
- Toolbar Popup for connection status, manual reconnection, per-origin pause, matching-rule switches, and Side Panel access
- MCP server package scaffold for later runtime work
- One root command set for build, checks, type checking, and tests

## Toolbar Popup

The toolbar Popup controls the last-focused browser tab without an MCP agent:

- **Connection status** shows `Connected` while the extension holds an open leader WebSocket and `Offline — Local Mode` otherwise. The status refreshes while the Popup stays open.
- **Reconnect** asks the background synchronization controller to retry immediately. An existing connection stays authoritative, so no second socket opens.
- **Pause redesign on this site** adds or removes only the active tab's exact HTTP(S) origin in `pausedOrigins`. Every rule keeps its enabled value, and the change works offline.
- **Matching rules** lists every non-deleted rule that matches the active tab, including disabled rules and rules on a paused origin. Each switch updates only that rule's `enabled` value and synchronization metadata, so open pages update immediately and a later leader receives the change without a new CSS revision.
- **Open in Side Panel** opens the extension Side Panel for the same active tab.

A restricted page such as `chrome://settings` and a page with no matching rule each have an explicit state. Controls that cannot act on the page are disabled, while connection status and Reconnect stay available.

## Requirements

- Node.js 20.19 or later
- npm 10 or later (npm workspaces are required)

## Packages

The repository has three packages:

- `packages/shared` (`@redesign-anything/shared`) — shared rule contracts and logic. It contains the Zod `StyleRule` and `RuleRevision` schemas, URL matching for every supported pattern type, active-rule filtering, and the deterministic cascade comparator. This package has no browser or React dependency.
- `packages/mcp-server` (`@redesign-anything/mcp-server`) — the MCP server package. It currently contains only the manifest and TypeScript scaffold, with no runtime behavior.
- `packages/extension` (`@redesign-anything/extension`) — the Chrome MV3 extension. It owns the CRXJS manifest (`manifest.config.ts`), the Vite configuration, the extension source, the build output in `packages/extension/dist`, and the packaged ZIP in `packages/extension/release`.

The root package owns the workspace scripts and the common tooling: `tsconfig.base.json`, the root `tsconfig.json` project references, `vitest.config.ts`, and `biome.json`. Extension source code and build output belong in `packages/extension`, not the repository root.

## Setup

Install all workspace dependencies from the repository root:

```bash
npm install
```

## Workspace Commands

| Command             | Action                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `npm install`       | Install dependencies for all workspaces.                                                            |
| `npm run dev`       | Start the extension development server with CRXJS and Vite.                                         |
| `npm run build`     | Type-check and build every workspace. The extension output is written to `packages/extension/dist`. |
| `npm run check`     | Run Biome format, lint, and import organization for every workspace and apply safe fixes.           |
| `npm run typecheck` | Run `tsc -b` for every workspace through the root project references.                               |
| `npm test`          | Run every workspace test suite with the root Vitest projects.                                       |

To run a script for one package, use the workspace flag. For example:

```bash
npm run build --workspace @redesign-anything/extension
npm run typecheck --workspace @redesign-anything/shared
```

## Tests

The root `vitest.config.ts` defines two Vitest projects: `shared` and `extension`.

Run both suites from the repository root:

```bash
npm test
```

Run only the shared package suite (Node environment):

```bash
npm test --workspace @redesign-anything/shared
```

Run only the extension package suite (`happy-dom` environment):

```bash
npm test --workspace @redesign-anything/extension
```

The shared suite covers the schema, matcher, and cascade tests in `packages/shared/src` and `packages/shared/test`. The extension suite covers tests in `packages/extension/src` and `packages/extension/test`. The extension package currently has no test files, so its test command passes with no tests until the injection tests are added. Use `npm run typecheck` to verify the TypeScript projects without running tests.

## Loading the Extension in Chrome

1. Build the extension from the repository root:

   ```bash
   npm run build
   ```

2. Open `chrome://extensions/` in Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose `packages/extension/dist`.

Always load the unpacked extension from `packages/extension/dist`. That directory is the only extension build output.

For live development, run `npm run dev` from the repository root. The development server writes the extension build to `packages/extension/dist`; keep the unpacked extension loaded from that directory.

### Content-script development

The extension has two content-script entries with different development behavior:

- `src/content/main.iife.ts` is the standalone injector entry. CRXJS builds it as one IIFE file and the manifest references that file directly, so no asynchronous loader delays it at `document_start`. This entry has no in-place Vite HMR. After you change it, the server rebuilds the file, and you must reload the page to run the new injector.
- `src/content/ui.ts` is the floating-control entry. It uses the CRXJS loader, so it keeps Vite HMR during development. A change to the control UI appears without a page reload.

## Project Structure

```text
.
├── packages/
│   ├── extension/
│   │   ├── manifest.config.ts   # Chrome extension manifest configuration
│   │   ├── public/              # Extension static assets
│   │   ├── src/
│   │   │   ├── content/         # Content scripts
│   │   │   ├── popup/           # Extension popup UI
│   │   │   └── sidepanel/       # Extension side panel UI
│   │   ├── vite.config.ts
│   │   ├── dist/                # Build output (load this directory in Chrome)
│   │   └── release/             # Packaged extension ZIP
│   ├── mcp-server/
│   │   └── src/                 # MCP server scaffold (no runtime yet)
│   └── shared/
│       ├── src/                 # Schemas, matching, and cascade ordering
│       └── test/                # Shared unit tests
├── tsconfig.base.json           # Shared TypeScript settings
├── tsconfig.json                # Root project references
├── vitest.config.ts             # Root Vitest projects
├── biome.json                   # Formatter and linter settings
└── package.json                 # Workspace scripts and shared dependencies
```

Extension-specific files stay in `packages/extension`. Put content scripts in `packages/extension/src/content/`, popup UI in `packages/extension/src/popup/`, and side panel UI in `packages/extension/src/sidepanel/`. Change the extension manifest in `packages/extension/manifest.config.ts`; the CRXJS plugin generates the final `manifest.json` during the build.

## Documentation

- [React Documentation](https://reactjs.org/)
- [Vite Documentation](https://vitejs.dev/)
- [CRXJS Documentation](https://crxjs.dev/vite-plugin)
