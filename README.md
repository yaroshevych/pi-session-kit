# pi-session-kit

Pi extension for managing session storage:

- Archive old Pi JSONL sessions as maximum-compression `.jsonl.zip` files.
- Restore archived sessions so they appear in `/resume`.
- Import Claude and Codex JSONL sessions into Pi format.

## Install

```bash
pi install npm:pi-session-kit
```

Open the session kit with:

```text
/session-kit
```

## Menu

```text
Session kit
├── Settings...
│   ├── Archive sessions automatically: OFF
│   └── Session age threshold: 7 days
├── Import sessions...
├── Restore sessions (N)
└── Archive old sessions (N)
```

Automatic archiving is disabled by default. When enabled, it runs in the background at session startup, at most once every 24 hours. The default threshold is 7 days and can be changed from Settings. Sessions newer than the threshold are never archived, including during manual archiving. The active session is always skipped.

Archives remain alongside their source session as `<session>.jsonl.zip`. The source JSONL is removed only after compression succeeds. Existing archives are never overwritten. Restoring sessions makes archives from the current project available to `/resume`. In the TUI, long archive and import operations show progress, and `Esc` cancels them between sessions.

The extension uses Pi's configured agent and session directories, including `--agent-dir`, `--session-dir`, `PI_CODING_AGENT_DIR`, and `PI_CODING_AGENT_SESSION_DIR`.

## Supported sources

- Claude: `~/.claude/projects/**/*.jsonl`
- Codex: `~/.codex/sessions/**/*.jsonl`
- Pi: `<agent dir>/sessions/**/*.jsonl`

Imports are best-effort and preserve user/assistant text, timestamps, working directory, and source modification time. Tool events and provider-specific metadata are not fully represented. When a source session has no working directory, the import uses the Claude project folder name or skips the file with a warning. Imported filenames include a short hash of the source path to avoid collisions. Importing the same source again keeps the existing imported session and refreshes its modification time from the source.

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
