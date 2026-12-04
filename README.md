# Code Art

A lightweight, fast personal IDE for Mac, built around your conversations with [Claude Code](https://claude.com/claude-code).

![Code Art: a conversation with Claude next to the built-in browser, where Claude opens the dev server, clicks and takes a screenshot](docs/screenshots/browser.png)

> **Status: all 4 stages built.** The core (project windows, file tree, editor, previews, terminal and Claude conversations), the developer tools (search and replace, Git, GitHub, language servers), terminals, SSH, databases (PostgreSQL, MongoDB, Oracle) and the built-in browser all work. Oracle has not been tried against a real server yet.

## Why

If you develop with Claude Code every day inside a traditional editor, your conversations end up scattered among file tabs, all with titles that tell you nothing. Code Art flips the perspective:

- **One window per project**, and the window title is the project name, so Mission Control tells you at a glance which is which.
- **Conversations at the center**, in a dedicated column of readable cards instead of a row of tabs.
- **Living titles**: each conversation is named after its main topic and renames itself when the topic changes.
- **Status at a glance**: *working*, *waiting for you*, *idle*, with a notification and a Dock badge when Claude needs an answer.
- **Your existing Claude Code sessions** show up right away: the engine is the `claude` CLI you already have installed, with its plugins, skills, agents and MCP servers.
- **A built-in browser** for artifacts, design canvases, web pages and your dev servers, in a tab next to your files. Claude can use it too: it opens pages, reads them, clicks, types and takes screenshots to check its own work.

All of it in a dark "liquid glass" theme, with editor, file previews, terminal, file tree and command palette in the same window.

![Code Art: the conversation list with living titles and statuses, the editor and a terminal running the dev server](docs/screenshots/conversations.png)

<sub>The screenshots show a made-up demo project.</sub>

## Roadmap

| Stage | Scope | Status |
|---|---|---|
| 1. The core | Per-project windows, file tree, editor, terminal, Claude conversations with living titles and statuses, file previews, liquid glass theme | done |
| 2. Developer tools | Git and GitHub (commit, branch, merge, pull requests, repo creation), project-wide search and replace, language servers (completion, hover, definitions, diagnostics) | done |
| 3a. Terminals | Open a terminal in any folder or repository of the project (file tree, Git view, folder picker), tabs titled with folder and branch, rename and reorder | done |
| 3b. SSH | Servers from `~/.ssh/config` or saved (password in the macOS Keychain), host key confirmation, remote folders in the sidebar, remote files in the editor, drag and drop between Mac and server with progress, remote terminal — built on the system `ssh` | done |
| 4a. Databases | PostgreSQL and MongoDB (direct or through an SSH server, TLS, password in the Keychain): schema tree, query editor with history, paginated result grid with CSV/JSON export, grid edits previewed and applied in a transaction, MongoDB document editor | done |
| 4b. Oracle | Oracle via Instant Client (installation guided by the app): schema tree, paginated queries, export, grid edits in a transaction — TCP only (use an SSH tunnel for encryption) | built; not yet tried against a real server, see `docs/verifica-tappa-4b.md` |
| Built-in browser | WebKit tabs in the editor for artifacts, canvases, web pages and dev servers (sign in once, cookies are kept); Claude gets `browser_*` tools to open, read, click, type, scroll, take screenshots and read the console | done |

The full design is in [`docs/superpowers/specs`](docs/superpowers/specs/2026-11-11-code-art-ide-design.md) and the stage 1 plan in [`docs/superpowers/plans`](docs/superpowers/plans/2026-11-11-code-art-tappa-1-il-cuore.md) (both in Italian).

## Tech stack

- [Tauri 2](https://tauri.app): a native Rust shell using the system WebView, with no bundled Chromium
- [Svelte 5](https://svelte.dev) + TypeScript + Vite for the interface
- [Monaco](https://microsoft.github.io/monaco-editor/) for the editor, [xterm.js](https://xtermjs.org) for the terminal
- SQLite for app data; Claude Code's files in `~/.claude` are only read, except when you delete a conversation, which moves its session file to the macOS Trash

Security is a design goal: the interface is treated as untrusted, every command is scoped to its project window and folder, and Claude and the terminal only run in folders you have marked as trusted. Details in [`docs/sicurezza.md`](docs/sicurezza.md) (in Italian).

## Development

Requirements: macOS, [Rust](https://rustup.rs), Node 22+, [pnpm](https://pnpm.io), and the `claude` CLI installed and signed in.

```bash
git clone https://github.com/davideorsini94/code-art.git
cd code-art
pnpm install
pnpm tauri dev
```

To build the installable app and `.dmg` (unsigned, Apple Silicon):

```bash
pnpm tauri build
```

Tests and checks:

```bash
pnpm vitest run
pnpm typecheck
cargo test --manifest-path src-tauri/Cargo.toml
```

## Non-goals

VS Code extension compatibility, Windows and Linux, remote development with a server-side agent, a graphical debugger, a light theme.
