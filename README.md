# pi-session-kit

Local-first **session analytics and storage management** for Pi.

- **Visualise** sessions, prompts, tool calls, and token usage across all projects.
- **Archive** old sessions to save disk space, and restore them on demand.
- **Import** Claude Code and Codex sessions into Pi.

## Install

```bash
pi install npm:pi-session-kit
```

## Session analytics

Run `/session-stats` to explore your activity across all projects.

- **Heatmap** — GitHub-style activity calendar with streaks and peak days.
- **Timeline** — Interactive activity charts and usage breakdowns.

Explore sessions, prompts, tool calls, and token usage over 30 days, 90 days, or a year.

Includes active, archived, and imported sessions. No double-counting, database, daemon, or network requests.

<img width="1162" height="668" alt="heatmap" src="https://github.com/user-attachments/assets/ce98e1f6-9e11-423e-9fb1-c4b795f5598d" />

<img width="1162" height="668" alt="timeline" src="https://github.com/user-attachments/assets/c238426a-431f-4c0f-8eb0-eb072d33586a" />

## Session management

Run `/session-kit`:

```text
Session kit
├── Settings...
├── Session stats...
├── Import sessions...
├── Restore sessions (N)
└── Archive old sessions (N)
```

- Compress old sessions into `.jsonl.zip` archives.
- Restore sessions to Pi's native `/resume` picker.
- Optionally archive sessions automatically at startup, at most once per day.

Automatic archiving is disabled by default, with a configurable 7-day age threshold. Recent and active sessions are excluded. Originals are removed only after successful compression, and existing archives are never overwritten.

Pi's custom agent and session directories are respected.

## Supported sources

- **Pi:** `<agent dir>/sessions/**/*.jsonl`
- **Claude Code:** `~/.claude/projects/**/*.jsonl`
- **Codex:** `~/.codex/sessions/**/*.jsonl`

Imports preserve conversation text, timestamps, working directories, and supported token usage. Tool events and provider-specific metadata may be incomplete. Repeat imports are deduplicated.

## Requirements

- Pi with `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`.
- `zip` and `unzip` on `PATH`.

## Tests

```bash
npm test
npm run typecheck
```

Requires Node.js 26+. Typecheck requires dev dependencies (`npm install`). End-to-end tests require Pi on `PATH`.

## License

MIT
