import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  DEFAULT_ARCHIVE_AGE_DAYS,
  archiveOldSessions,
  convertExternalSession,
  countOldSessions,
  findSessionFiles,
  importExternalSessions,
  piSessionJsonl,
  readConfig,
  sessionDirectoryForCwd,
  textFromContent,
  unpackSessions,
  updateConfig,
  writeConfig,
} from "../session-core.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS);

describe("session-core with a synthetic home", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await createSandbox();
  });

  afterEach(async () => {
    await sandbox.cleanup();
  });

  it("reads defaults when no config file exists", async () => {
    const config = await readConfig(sandbox.paths);
    assert.deepEqual(config, { autoArchive: false, archiveAgeDays: DEFAULT_ARCHIVE_AGE_DAYS });
  });

  it("reads a valid config file", async () => {
    await writeFile(sandbox.paths.configFile, JSON.stringify({ autoArchive: true, archiveAgeDays: 14, lastArchiveAt: 123 }));
    const config = await readConfig(sandbox.paths);
    assert.deepEqual(config, { autoArchive: true, archiveAgeDays: 14, lastArchiveAt: 123 });
  });

  it("clamps invalid config values", async () => {
    await writeFile(sandbox.paths.configFile, JSON.stringify({ autoArchive: "yes", archiveAgeDays: 0 }));
    assert.deepEqual(await readConfig(sandbox.paths), { autoArchive: false, archiveAgeDays: 1, lastArchiveAt: undefined });

    await writeFile(sandbox.paths.configFile, JSON.stringify({ archiveAgeDays: 99999 }));
    assert.equal((await readConfig(sandbox.paths)).archiveAgeDays, 3650);

    await writeFile(sandbox.paths.configFile, JSON.stringify({ archiveAgeDays: 3.9 }));
    assert.equal((await readConfig(sandbox.paths)).archiveAgeDays, 3);

    await writeFile(sandbox.paths.configFile, "{not json");
    assert.deepEqual(await readConfig(sandbox.paths), { autoArchive: false, archiveAgeDays: DEFAULT_ARCHIVE_AGE_DAYS });
  });

  it("writes config atomically with mode 0600", async () => {
    await writeConfig({ autoArchive: true, archiveAgeDays: 9, lastArchiveAt: 456 }, sandbox.paths);
    assert.deepEqual(await readConfig(sandbox.paths), { autoArchive: true, archiveAgeDays: 9, lastArchiveAt: 456 });
    const info = await stat(sandbox.paths.configFile);
    assert.equal(info.mode & 0o777, 0o600);
    const entries = await sandbox.list(join(sandbox.home, ".pi", "agent"));
    assert.equal(entries.filter((name) => name.endsWith(".tmp")).length, 0);
  });

  it("finds nested jsonl files only", async () => {
    const a = await sandbox.writePiSession({ cwd: "/work/a", name: "a.jsonl" });
    const b = await sandbox.writePiSession({ cwd: "/work/b", name: "b.jsonl" });
    await writeFile(`${a}.zip`, "not a session");
    await writeFile(join(sandbox.paths.sessionDir, "notes.txt"), "ignore me");
    const files = await findSessionFiles(sandbox.paths.sessionDir);
    assert.deepEqual(files.sort(), [a, b].sort());
    assert.deepEqual(await findSessionFiles(join(sandbox.root, "missing")), []);
  });

  it("maps a cwd to a project session directory", () => {
    assert.equal(
      sessionDirectoryForCwd("/work/demo", sandbox.paths),
      join(sandbox.paths.sessionDir, "--work-demo--"),
    );
  });

  it("extracts text from message content shapes", () => {
    assert.equal(textFromContent("plain"), "plain");
    assert.equal(textFromContent([
      { type: "text", text: "one" },
      { type: "image", data: "ignored" },
      { type: "input_text", text: "two" },
      { type: "output_text", text: "three" },
    ]), "one\ntwo\nthree");
    assert.equal(textFromContent({ type: "text", text: "nope" }), "");
    assert.equal(textFromContent(null), "");
  });

  it("builds a chained Pi session JSONL", () => {
    const body = piSessionJsonl("/source/file.jsonl", "/work/demo", "2026-01-01T00:00:00.000Z", [
      { role: "user", text: "hello", timestamp: "2026-01-01T00:00:00.000Z" },
      { role: "assistant", text: "hi", timestamp: "2026-01-01T00:00:01.000Z" },
    ]);
    assert.ok(body.endsWith("\n"));
    const entries = body.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries.length, 3);
    assert.equal(entries[0].type, "session");
    assert.equal(entries[0].cwd, "/work/demo");
    assert.equal(entries[1].type, "message");
    assert.equal(entries[1].parentId, null);
    assert.equal(entries[1].message.role, "user");
    assert.equal(entries[1].message.content, "hello");
    assert.equal(entries[2].parentId, entries[1].id);
    assert.equal(entries[2].message.role, "assistant");
    assert.equal(entries[2].message.content[0].text, "hi");
  });

  it("converts a Claude session and preserves its mtime", async () => {
    const source = await sandbox.writeClaudeSession({
      cwd: "/work/demo",
      name: "claude-session.jsonl",
      mtime: daysAgo(5),
      lines: [
        { type: "user", cwd: "/work/demo", timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "hello" } },
        { type: "assistant", cwd: "/work/demo", isSidechain: true, message: { role: "assistant", content: "skip me" } },
        { type: "assistant", cwd: "/work/demo", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
        "{broken",
      ],
    });

    const destination = await convertExternalSession(source, "claude", sandbox.paths);
    assert.ok(destination);
    assert.equal(dirname(destination), sandbox.sessionDirFor("/work/demo"));
    assert.match(destination, /claude-claude-session-[0-9a-f]{8}\.jsonl$/);

    const entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries[0].cwd, "/work/demo");
    assert.equal(entries[1].message.content, "hello");
    assert.equal(entries[2].message.content[0].text, "hi");
    assert.equal(entries.length, 3);

    const importedStat = await stat(destination);
    assert.ok(Math.abs(importedStat.mtimeMs - daysAgo(5).getTime()) < 1000);

    assert.equal(await convertExternalSession(source, "claude", sandbox.paths), undefined);
  });

  it("converts a Codex session", async () => {
    const source = await sandbox.writeCodexSession({ cwd: "/work/codex", name: "rollout.jsonl", mtime: daysAgo(3) });
    const destination = await convertExternalSession(source, "codex", sandbox.paths);
    assert.ok(destination);
    assert.equal(dirname(destination), sandbox.sessionDirFor("/work/codex"));
    assert.match(destination, /codex-rollout-[0-9a-f]{8}\.jsonl$/);
    const entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries[0].cwd, "/work/codex");
    assert.deepEqual(entries.slice(1).map((entry) => entry.message.content), [
      "hello",
      [{ type: "text", text: "hi" }],
    ]);
  });

  it("imports Codex token usage and refreshes existing legacy imports", async () => {
    const cwd = "/work/codex-usage";
    const mtime = daysAgo(2);
    const started = "2026-01-01T00:00:00.000Z";
    const replied = "2026-01-01T00:00:10.000Z";
    const baseLines = [
      { type: "session_meta", payload: { cwd } },
      { type: "response_item", timestamp: started, payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] } },
      { type: "response_item", timestamp: replied, payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] } },
    ];
    const source = await sandbox.writeCodexSession({ cwd, name: "usage.jsonl", mtime, lines: baseLines });
    const destination = await convertExternalSession(source, "codex", sandbox.paths);
    assert.ok(destination);
    let entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries[2].message.usage.totalTokens, 0);

    const tokenLines = [
      { type: "event_msg", timestamp: "2026-01-01T00:00:09.000Z", payload: { type: "token_count", info: null } },
      {
        type: "event_msg",
        timestamp: "2026-01-01T00:00:09.500Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10, total_tokens: 110 },
            last_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10, total_tokens: 110 },
          },
        },
      },
      {
        type: "event_msg",
        timestamp: "2026-01-01T00:00:09.600Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10, total_tokens: 110 },
            last_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10, total_tokens: 110 },
          },
        },
      },
      {
        type: "event_msg",
        timestamp: "2026-01-01T00:00:09.800Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 150, cached_input_tokens: 30, output_tokens: 15, total_tokens: 165 },
            last_token_usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 5, total_tokens: 55 },
          },
        },
      },
    ];
    await sandbox.writeCodexSession({
      cwd,
      name: "usage.jsonl",
      mtime,
      lines: [
        baseLines[0],
        baseLines[1],
        ...tokenLines,
        baseLines[2],
      ],
    });
    assert.equal(await convertExternalSession(source, "codex", sandbox.paths), undefined);
    entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    const usage = entries[2].message.usage;
    assert.equal(usage.input, 120);
    assert.equal(usage.output, 15);
    assert.equal(usage.cacheRead, 30);
    assert.equal(usage.cacheWrite, 0);
    assert.equal(usage.totalTokens, 165);
  });

  it("flushes trailing Codex token usage to the last assistant message", async () => {
    const cwd = "/work/codex-trailing";
    const source = await sandbox.writeCodexSession({
      cwd,
      name: "trailing.jsonl",
      mtime: daysAgo(1),
      lines: [
        { type: "session_meta", payload: { cwd } },
        { type: "response_item", timestamp: "2026-01-01T00:00:00.000Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] } },
        { type: "response_item", timestamp: "2026-01-01T00:00:05.000Z", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] } },
        {
          type: "event_msg",
          timestamp: "2026-01-01T00:00:06.000Z",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 5, total_tokens: 55 },
              last_token_usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 5, total_tokens: 55 },
            },
          },
        },
      ],
    });
    const destination = await convertExternalSession(source, "codex", sandbox.paths);
    assert.ok(destination);
    const entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries[2].message.usage.input, 40);
    assert.equal(entries[2].message.usage.output, 5);
    assert.equal(entries[2].message.usage.cacheRead, 10);
    assert.equal(entries[2].message.usage.totalTokens, 55);
  });

  it("skips external sessions with no messages", async () => {
    const source = await sandbox.writeClaudeSession({ cwd: "/work/empty", name: "empty.jsonl", lines: [] });
    assert.equal(await convertExternalSession(source, "claude", sandbox.paths), undefined);
    assert.equal(await sandbox.exists(sandbox.sessionDirFor("/work/empty")), false);
  });

  it("imports external sessions with progress", async () => {
    await sandbox.writeClaudeSession({ cwd: "/work/a", name: "a.jsonl" });
    await sandbox.writeClaudeSession({ cwd: "/work/b", name: "b.jsonl" });
    const updates: Array<[number, number]> = [];
    const result = await importExternalSessions("claude", (done, total) => updates.push([done, total]), sandbox.paths);
    assert.equal(result.imported, 2);
    assert.equal(result.cancelled, false);
    assert.deepEqual(updates, [[0, 2], [1, 2], [2, 2]]);
    const second = await importExternalSessions("claude", undefined, sandbox.paths);
    assert.equal(second.imported, 0);
    assert.equal(second.cancelled, false);
  });

  it("counts old sessions and skips current, recent, and archived ones", async () => {
    await sandbox.writePiSession({ cwd: "/work/demo", name: "old.jsonl", mtime: daysAgo(10) });
    await sandbox.writePiSession({ cwd: "/work/demo", name: "recent.jsonl", mtime: daysAgo(1) });
    const current = await sandbox.writePiSession({ cwd: "/work/demo", name: "current.jsonl", mtime: daysAgo(10) });
    const archived = await sandbox.writePiSession({ cwd: "/work/demo", name: "archived.jsonl", mtime: daysAgo(10) });
    await writeFile(`${archived}.zip`, "existing");

    assert.equal(await countOldSessions(current, 7, sandbox.paths, NOW), 1);
  });

  it("archives old sessions only and keeps existing archives", async () => {
    const old = await sandbox.writePiSession({ cwd: "/work/demo", name: "old.jsonl", mtime: daysAgo(10) });
    const recent = await sandbox.writePiSession({ cwd: "/work/demo", name: "recent.jsonl", mtime: daysAgo(1) });
    const current = await sandbox.writePiSession({ cwd: "/work/demo", name: "current.jsonl", mtime: daysAgo(10) });
    const existing = await sandbox.writePiSession({ cwd: "/work/demo", name: "existing.jsonl", mtime: daysAgo(10) });
    await writeFile(`${existing}.zip`, "keep me");

    const result = await archiveOldSessions(current, 7, undefined, undefined, sandbox.paths, NOW);
    assert.deepEqual(result, { archived: 1, cancelled: false });
    assert.equal(await sandbox.exists(old), false);
    assert.equal(await sandbox.exists(`${old}.zip`), true);
    assert.equal(await sandbox.exists(recent), true);
    assert.equal(await sandbox.exists(current), true);
    assert.equal(await sandbox.exists(existing), true);
    assert.equal(await sandbox.read(`${existing}.zip`), "keep me");
  });

  it("stops archiving when cancelled", async () => {
    const old = await sandbox.writePiSession({ cwd: "/work/demo", name: "old.jsonl", mtime: daysAgo(10) });
    const result = await archiveOldSessions(undefined, 7, undefined, () => false, sandbox.paths, NOW);
    assert.deepEqual(result, { archived: 0, cancelled: true });
    assert.equal(await sandbox.exists(old), true);
    assert.equal(await sandbox.exists(`${old}.zip`), false);
  });

  it("restores archived sessions without overwriting sources", async () => {
    const old = await sandbox.writePiSession({
      cwd: "/work/demo",
      name: "old.jsonl",
      mtime: daysAgo(10),
      content: "{\"type\":\"session\"}\n",
    });
    await archiveOldSessions(undefined, 7, undefined, undefined, sandbox.paths, NOW);
    assert.equal(await sandbox.exists(old), false);
    assert.equal(await sandbox.exists(`${old}.zip`), true);

    const projectDir = sandbox.sessionDirFor("/work/demo");
    const updates: Array<[number, number]> = [];
    assert.equal(await unpackSessions(projectDir, (done, total) => updates.push([done, total])), 1);
    assert.deepEqual(updates, [[0, 1], [1, 1]]);
    assert.equal(await sandbox.read(old), "{\"type\":\"session\"}\n");
    assert.equal(await sandbox.exists(`${old}.zip`), true);
    const secondUpdates: Array<[number, number]> = [];
    assert.equal(await unpackSessions(projectDir, (done, total) => secondUpdates.push([done, total])), 0);
    assert.deepEqual(secondUpdates, [[0, 0]]);
  });

  it("ignores broken archives when restoring", async () => {
    await mkdir(sandbox.paths.sessionDir, { recursive: true });
    await writeFile(join(sandbox.paths.sessionDir, "broken.jsonl.zip"), "not a zip");
    assert.equal(await unpackSessions(sandbox.paths.sessionDir), 0);
  });

  it("imports a Claude session without cwd using its project folder name", async () => {
    const source = await sandbox.writeClaudeSession({
      cwd: "/work/demo",
      name: "no-cwd.jsonl",
      lines: [
        { type: "user", timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "hello" } },
      ],
    });
    const destination = await convertExternalSession(source, "claude", sandbox.paths);
    assert.ok(destination);
    assert.equal(dirname(destination), sandbox.sessionDirFor("/work/demo"));
    const entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries[0].cwd, "/work/demo");
  });

  it("skips a Codex session with no cwd", async () => {
    const source = await sandbox.writeCodexSession({
      cwd: "/work/codex",
      name: "no-cwd.jsonl",
      lines: [
        {
          type: "response_item",
          timestamp: "2026-01-01T00:00:00.000Z",
          payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
        },
      ],
    });
    assert.equal(await convertExternalSession(source, "codex", sandbox.paths), undefined);
  });

  it("does not collide when two sources share a basename", async () => {
    const firstSource = await sandbox.writeClaudeSession({
      cwd: "/work/demo",
      name: "same.jsonl",
      lines: [
        { type: "user", cwd: "/work/demo", timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "from first" } },
      ],
    });
    const otherDir = join(sandbox.paths.claudeDir, "-other-project");
    await mkdir(otherDir, { recursive: true });
    const secondSource = join(otherDir, "same.jsonl");
    await writeFile(secondSource, JSON.stringify({
      type: "user",
      cwd: "/work/demo",
      timestamp: "2026-01-01T00:00:00.000Z",
      message: { role: "user", content: "from second" },
    }) + "\n");

    const first = await convertExternalSession(firstSource, "claude", sandbox.paths);
    const second = await convertExternalSession(secondSource, "claude", sandbox.paths);
    assert.ok(first && second);
    assert.notEqual(first, second);
    assert.equal(dirname(first), dirname(second));
    assert.match(first, /claude-same-[0-9a-f]{8}\.jsonl$/);
    assert.match(second, /claude-same-[0-9a-f]{8}\.jsonl$/);
    assert.equal(await convertExternalSession(secondSource, "claude", sandbox.paths), undefined);
  });

  it("serializes concurrent config updates without losing changes", async () => {
    await writeConfig({ autoArchive: false, archiveAgeDays: 7 }, sandbox.paths);
    await Promise.all([
      updateConfig(sandbox.paths, (current) => ({ ...current, autoArchive: true })),
      updateConfig(sandbox.paths, (current) => ({ ...current, lastArchiveAt: 999 })),
    ]);
    assert.deepEqual(await readConfig(sandbox.paths), {
      autoArchive: true,
      archiveAgeDays: 7,
      lastArchiveAt: 999,
    });
  });

  it("warns once about an invalid config file", async () => {
    await writeFile(sandbox.paths.configFile, "{broken");
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
    try {
      await readConfig(sandbox.paths);
      await readConfig(sandbox.paths);
    } finally {
      console.warn = original;
    }
    assert.equal(warnings.length, 1);
  });

  it("warns once about an unreadable session folder", async (t) => {
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      t.skip("root can read mode 000");
      return;
    }
    const locked = join(sandbox.root, "locked");
    await mkdir(locked);
    await writeFile(join(locked, "x.jsonl"), "{}\n");
    await chmod(locked, 0o000);
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
    try {
      await findSessionFiles(locked);
      await findSessionFiles(locked);
    } finally {
      console.warn = original;
      await chmod(locked, 0o755);
    }
    assert.equal(warnings.length, 1);
  });

  it("reports archive progress only for eligible sessions", async () => {
    await sandbox.writePiSession({ cwd: "/work/demo", name: "old1.jsonl", mtime: daysAgo(10) });
    await sandbox.writePiSession({ cwd: "/work/demo", name: "old2.jsonl", mtime: daysAgo(10) });
    await sandbox.writePiSession({ cwd: "/work/demo", name: "recent.jsonl", mtime: daysAgo(1) });
    const already = await sandbox.writePiSession({ cwd: "/work/demo", name: "done.jsonl", mtime: daysAgo(10) });
    await writeFile(`${already}.zip`, "existing");
    const current = await sandbox.writePiSession({ cwd: "/work/demo", name: "current.jsonl", mtime: daysAgo(10) });

    const updates: Array<[number, number]> = [];
    const result = await archiveOldSessions(current, 7, (done, total) => updates.push([done, total]), undefined, sandbox.paths, NOW);
    assert.deepEqual(result, { archived: 2, cancelled: false });
    assert.deepEqual(updates, [[0, 2], [1, 2], [2, 2]]);
  });

  it("cancels an archive between files", async () => {
    await sandbox.writePiSession({ cwd: "/work/demo", name: "one.jsonl", mtime: daysAgo(10) });
    await sandbox.writePiSession({ cwd: "/work/demo", name: "two.jsonl", mtime: daysAgo(10) });
    const updates: Array<[number, number]> = [];
    let checks = 0;
    const result = await archiveOldSessions(
      undefined,
      7,
      (done, total) => updates.push([done, total]),
      () => ++checks <= 1,
      sandbox.paths,
      NOW,
    );
    assert.deepEqual(result, { archived: 1, cancelled: true });
    assert.deepEqual(updates, [[0, 2], [1, 2]]);
    const files = await sandbox.list(sandbox.sessionDirFor("/work/demo"));
    assert.equal(files.filter((name) => name.endsWith(".jsonl")).length, 1);
    assert.equal(files.filter((name) => name.endsWith(".jsonl.zip")).length, 1);
  });

  it("stops importing when cancelled", async () => {
    await sandbox.writeClaudeSession({ cwd: "/work/a", name: "a.jsonl" });
    await sandbox.writeClaudeSession({ cwd: "/work/b", name: "b.jsonl" });
    let checks = 0;
    const result = await importExternalSessions("claude", undefined, sandbox.paths, () => ++checks <= 1);
    assert.equal(result.cancelled, true);
    assert.equal(result.imported, 1);
  });

  it("handles session names that start with a dash", async () => {
    const source = await sandbox.writePiSession({
      cwd: "/work/demo",
      name: "-leading.jsonl",
      mtime: daysAgo(10),
      content: "{\"type\":\"session\"}\n",
    });
    const result = await archiveOldSessions(undefined, 7, undefined, undefined, sandbox.paths, NOW);
    assert.deepEqual(result, { archived: 1, cancelled: false });
    assert.equal(await sandbox.exists(`${source}.zip`), true);
    assert.equal(await unpackSessions(sandbox.sessionDirFor("/work/demo")), 1);
    assert.equal(await sandbox.read(source), "{\"type\":\"session\"}\n");
  });
});
