# pi-session-kit

Local-first **session analytics and storage management** for Pi.

Run `/session-stats` to see activity heatmap and timeline for **sessions, prompts, tool calls, and token usage** across all projects.

Storage managent: compress old sessions to save disk space. Import sessions from other agents, and make them available in Pi stats.

## Session Stats

Open the analytics screen with `/session-stats` or choose **Session stats...** from `/session-kit`. It always shows all projects.

- **Heatmap**: a 1 year activity grid by default, with 30 day, 90 day, and 1 year ranges and second-level metric tabs for tokens, sessions, prompts, and tool calls. Under the grid, three centered columns show sessions, folders, prompts, tools, tokens, input, output, cache, max streak, max session, peak day, and most in a day for the displayed range. Use `r` to change range, `m` to change metric, and `Tab` (or `1`/`2`) to switch tabs.
- **Timeline**: 30 day, 90 day, or 1 year activity bars with the same ranges and metric tabs as the heatmap, a centered date line, and a centered chart with the selected date inline on the bucket caret and three centered selected-bucket stat columns (including max streak, max session, peak day, and most in a day). Use `r` to change the shared range and `m` to change metric.

Keyboard shortcuts: `Tab` switches between heatmap and timeline, `1` and `2` jump to a tab, `m` changes the metric, `r` changes the range, and on the timeline `←→` inspects buckets. `Esc` closes. In fullscreen mode, click a main tab or metric tab to select it. The footer shows the package version as a link to the GitHub repository.

Analysis is local and read-only. It reads uncompressed and archived Pi session JSONL files, attributes events to their event dates, and avoids double-counting restored copies, duplicate imports, and copied fork history. Copied fork history is reported separately rather than mixed into recorded totals.

When a session is archived, compact versioned statistics are written next to the archive as `<session>.jsonl.zip.meta.json`. Older archives are analyzed lazily and get metadata on first scan. Uncompressed session statistics use a disposable cache in `<agent dir>/session-kit-stats-cache.json`, invalidated by file modification time and size. No database, daemon, network request, or LLM call is used.

## Install

```bash
pi install npm:pi-session-kit
```

Open the session kit menu with:

```text
/session-kit
```

## Session management

```text
Session kit
├── Settings...
│   ├── Archive sessions automatically: OFF
│   └── Session age threshold: 7 days
├── Session stats...
├── Import sessions...
├── Restore sessions (N)
└── Archive old sessions (N)
```

- Archive old Pi JSONL sessions as maximum-compression `.jsonl.zip` files.
- Restore archived sessions so they appear in `/resume`.
- Import Claude and Codex JSONL sessions into Pi format.

Automatic archiving is disabled by default. When enabled, it runs in the background at session startup, at most once every 24 hours. The default threshold is 7 days and can be changed from Settings. Sessions newer than the threshold are never archived, including during manual archiving. The active session is always skipped.

Archives remain alongside their source session as `<session>.jsonl.zip`. The source JSONL is removed only after compression succeeds. Existing archives are never overwritten. Restoring sessions makes archives from the current project available to `/resume`. In the TUI, long archive and import operations show progress, and `Esc` cancels them between sessions.

The extension uses Pi's configured agent and session directories, including `--agent-dir`, `--session-dir`, `PI_CODING_AGENT_DIR`, and `PI_CODING_AGENT_SESSION_DIR`.

## Supported sources

- Claude: `~/.claude/projects/**/*.jsonl`
- Codex: `~/.codex/sessions/**/*.jsonl`
- Pi: `<agent dir>/sessions/**/*.jsonl`

Imports are best-effort and preserve user/assistant text, timestamps, working directory, and source modification time. Codex token counts are preserved as imported assistant usage without double-counting cached input tokens. Tool events and provider-specific metadata are not fully represented. When a source session has no working directory, the import uses the Claude project folder name or skips the file with a warning. Imported filenames include a short hash of the source path to avoid collisions. Importing the same source again refreshes its modification time, and legacy imports are upgraded with preserved token usage when the source has it.

## Requirements

- Pi with `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`.
- The `zip` and `unzip` command-line tools available on `PATH`.

## Test

```bash
npm test
```

The tests need Node.js 26 or later for native TypeScript execution. End-to-end tests start a real `pi --mode rpc` process in a temporary home, agent directory, and session directory. They skip when `pi` is not on `PATH`. Tests need the `zip` and `unzip` commands.

## License

MIT
