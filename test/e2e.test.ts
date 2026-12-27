import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { archiveOldSessions, readConfig, writeConfig } from "../session-core.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";
import { PiRpc, waitUntil } from "./pi-rpc.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const EXTENSION_PATH = fileURLToPath(new URL("../session-kit.ts", import.meta.url));
const PI_AVAILABLE = spawnSync("pi", ["--version"], { encoding: "utf8" }).status === 0;
const skip = PI_AVAILABLE ? false : "pi binary is not on PATH";

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

function launch(sandbox: Sandbox): PiRpc {
  return new PiRpc({
    cwd: sandbox.workDir,
    home: sandbox.home,
    agentDir: sandbox.paths.agentDir,
    sessionDir: sandbox.paths.sessionDir,
    extensionPath: EXTENSION_PATH,
  });
}

describe("e2e: pi with a fake agent dir and session dir", () => {
  let sandbox: Sandbox;
  let pi: PiRpc | undefined;

  beforeEach(async () => {
    sandbox = await createSandbox();
    pi = undefined;
  });

  afterEach(async () => {
    try {
      await pi?.close();
    } finally {
      await sandbox.cleanup();
    }
  });

  it("opens the main menu with counts from the fake environment", { skip }, async () => {
    await sandbox.writePiSession({ cwd: sandbox.workDir, name: "old.jsonl", mtime: daysAgo(10) });
    await sandbox.writePiSession({ cwd: sandbox.workDir, name: "recent.jsonl", mtime: daysAgo(1) });
    pi = launch(sandbox);

    const promptResponse = pi.prompt("/session-kit");
    const menu = await pi.waitForSelect("Session kit");
    assert.deepEqual(menu.options, [
      "Settings...",
      "Session stats...",
      "Import sessions...",
      "Restore sessions (0)",
      "Archive old sessions (1)",
    ]);

    pi.respond(menu.id, { value: "Session stats..." });
    const statsNotification = await pi.waitForNotification((message) => message.startsWith("Session Stats (30d, all projects):"));
    assert.equal(statsNotification.notifyType, "info");
    const menuAgain = await pi.waitForSelect("Session kit");
    pi.respond(menuAgain.id, { cancelled: true });
    const response = await promptResponse;
    assert.equal(response.success, true);
    assert.equal(response.data.disposition, "handled");
  });

  it("archives old sessions through the menu and keeps the config safe", { skip }, async () => {
    await writeConfig({ autoArchive: false, archiveAgeDays: 7 }, sandbox.paths);
    const old = await sandbox.writePiSession({ cwd: sandbox.workDir, name: "old.jsonl", mtime: daysAgo(10) });
    const recent = await sandbox.writePiSession({ cwd: sandbox.workDir, name: "recent.jsonl", mtime: daysAgo(1) });
    pi = launch(sandbox);

    const promptResponse = pi.prompt("/session-kit");
    const menu = await pi.waitForSelect("Session kit");
    pi.respond(menu.id, { value: "Archive old sessions (1)" });

    const notification = await pi.waitForNotification("Zipped 1 old session.");
    assert.equal(notification.notifyType, "info");
    assert.equal(await sandbox.exists(old), false);
    assert.equal(await sandbox.exists(`${old}.zip`), true);
    assert.equal(await sandbox.exists(recent), true);
    assert.deepEqual(await readConfig(sandbox.paths), {
      autoArchive: false,
      archiveAgeDays: 7,
      lastArchiveAt: undefined,
    });

    const nextMenu = await pi.waitForSelect("Session kit");
    assert.ok(nextMenu.options?.includes("Archive old sessions (0)"));
    pi.respond(nextMenu.id, { cancelled: true });
    await promptResponse;
    await pi.close();
  });

  it("imports Claude sessions through the menu", { skip }, async () => {
    await writeConfig({ autoArchive: false, archiveAgeDays: 7 }, sandbox.paths);
    await sandbox.writeClaudeSession({ cwd: sandbox.workDir, name: "claude-e2e.jsonl", mtime: daysAgo(2) });
    pi = launch(sandbox);

    const promptResponse = pi.prompt("/session-kit");
    const menu = await pi.waitForSelect("Session kit");
    pi.respond(menu.id, { value: "Import sessions..." });

    const importMenu = await pi.waitForSelect("Session kit · Import sessions");
    assert.deepEqual(importMenu.options, [
      "Import Claude sessions (1)",
      "Import Codex sessions (0)",
      "Back",
    ]);
    pi.respond(importMenu.id, { value: "Import Claude sessions (1)" });

    const notification = await pi.waitForNotification("Imported 1 claude session.");
    assert.equal(notification.notifyType, "info");
    const projectDir = sandbox.sessionDirFor(sandbox.workDir);
    const names = (await sandbox.list(projectDir)).filter((name) => /^claude-claude-e2e-[0-9a-f]{8}\.jsonl$/.test(name));
    assert.equal(names.length, 1);
    const destination = join(projectDir, names[0]);
    assert.equal(await sandbox.exists(destination), true);
    const entries = (await readFile(destination, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries[0].cwd, sandbox.workDir);
    assert.deepEqual(entries.slice(1).map((entry) => entry.message.role), ["user", "assistant"]);

    const nextMenu = await pi.waitForSelect("Session kit");
    pi.respond(nextMenu.id, { cancelled: true });
    await promptResponse;
    await pi.close();
  });

  it("restores archived sessions through the menu", { skip }, async () => {
    await writeConfig({ autoArchive: false, archiveAgeDays: 7 }, sandbox.paths);
    const archived = join(sandbox.paths.sessionDir, "restore-me.jsonl");
    const body = "{\"type\":\"session\",\"version\":3,\"id\":\"restore\",\"timestamp\":\"2026-01-01T00:00:00.000Z\",\"cwd\":\"/work\"}\n";
    await writeFile(archived, body);
    await sandbox.setMtime(archived, daysAgo(10));
    const result = await archiveOldSessions(undefined, 7, undefined, undefined, sandbox.paths);
    assert.deepEqual(result, { archived: 1, cancelled: false });
    assert.equal(await sandbox.exists(archived), false);

    pi = launch(sandbox);
    const promptResponse = pi.prompt("/session-kit");
    const menu = await pi.waitForSelect("Session kit");
    assert.ok(menu.options?.includes("Restore sessions (1)"));
    pi.respond(menu.id, { value: "Restore sessions (1)" });

    const notification = await pi.waitForNotification("Unzipped 1 session.");
    assert.equal(notification.notifyType, "info");
    assert.equal(await sandbox.exists(archived), true);
    assert.equal(await sandbox.read(archived), body);

    const nextMenu = await pi.waitForSelect("Session kit");
    pi.respond(nextMenu.id, { cancelled: true });
    await promptResponse;
    await pi.close();
  });

  it("summarizes session analytics through /session-stats", { skip }, async () => {
    const now = Date.now();
    const stamp = new Date(now - DAY_MS).toISOString();
    const content = [
      JSON.stringify({ type: "session", version: 3, id: "stats-e2e", timestamp: stamp, cwd: sandbox.workDir }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: stamp, message: { role: "user", content: "hello", timestamp: now - DAY_MS } }),
      JSON.stringify({
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: stamp,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "hi" }],
          api: "test",
          provider: "test-provider",
          model: "test-model",
          stopReason: "stop",
          usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 } },
          timestamp: now - DAY_MS,
        },
      }),
    ].join("\n") + "\n";
    await sandbox.writePiSession({ cwd: sandbox.workDir, name: "stats.jsonl", mtime: new Date(now), content });
    pi = launch(sandbox);

    const promptResponse = pi.prompt("/session-stats");
    const notification = await pi.waitForNotification(
      (message) => message.startsWith("Session Stats (30d, all projects):"),
      15000,
    );
    assert.equal(notification.notifyType, "info");
    const message = String(notification.message);
    assert.ok(message.includes("1 sessions"), message);
    assert.ok(message.includes("1 prompts"), message);
    assert.ok(message.includes("120 tokens"), message);
    assert.ok(!message.includes("est. cost"), message);
    const response = await promptResponse;
    assert.equal(response.success, true);
    assert.equal(response.data.disposition, "handled");

    const demoPrompt = pi.prompt("/session-stats demo");
    const demoNotification = await pi.waitForNotification(
      (message) => message.includes("Session stats demo requires interactive UI."),
      5000,
    );
    assert.equal(demoNotification.notifyType, "warning");
    const demoResponse = await demoPrompt;
    assert.equal(demoResponse.success, true);
    assert.equal(demoResponse.data.disposition, "handled");
    await pi.close();
  });

  it("runs the automatic startup archive once", { skip }, async () => {
    await writeConfig({ autoArchive: true, archiveAgeDays: 7 }, sandbox.paths);
    const old = join(sandbox.paths.sessionDir, "old-auto.jsonl");
    const recent = join(sandbox.paths.sessionDir, "recent-auto.jsonl");
    await writeFile(old, "{\"type\":\"session\",\"version\":3,\"id\":\"old\"}\n");
    await writeFile(recent, "{\"type\":\"session\",\"version\":3,\"id\":\"recent\"}\n");
    await sandbox.setMtime(old, daysAgo(10));
    await sandbox.setMtime(recent, daysAgo(1));

    pi = launch(sandbox);
    await waitUntil(async () => {
      const config = await readConfig(sandbox.paths);
      return await sandbox.exists(`${old}.zip`)
        && !await sandbox.exists(old)
        && await sandbox.exists(recent)
        && typeof config.lastArchiveAt === "number";
    }, "startup auto-archive to finish");
    const afterArchive = await readConfig(sandbox.paths);

    const promptResponse = pi.prompt("/session-kit");
    const menu = await pi.waitForSelect("Session kit");
    pi.respond(menu.id, { value: "Settings..." });
    const settings = await pi.waitForSelect("Session kit · Settings");
    assert.ok(settings.options?.includes("Archive sessions automatically: ON"));
    pi.respond(settings.id, { value: "Archive sessions automatically: ON" });
    const notification = await pi.waitForNotification("Auto-zip turned off.");
    assert.equal(notification.notifyType, "info");
    const settingsAgain = await pi.waitForSelect("Session kit · Settings");
    assert.ok(settingsAgain.options?.includes("Archive sessions automatically: OFF"));
    pi.respond(settingsAgain.id, { value: "Back" });
    const menuAgain = await pi.waitForSelect("Session kit");
    pi.respond(menuAgain.id, { cancelled: true });
    await promptResponse;
    await pi.close();

    const updated = await readConfig(sandbox.paths);
    assert.equal(updated.autoArchive, false);
    assert.equal(updated.lastArchiveAt, afterArchive.lastArchiveAt);
  });
});
