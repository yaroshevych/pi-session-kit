import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  addDays,
  aggregatePeriod,
  archiveMetadataPath,
  bucketDaysForRange,
  buildTimelineBuckets,
  createDemoStatsScan,
  daysInRange,
  extractSessionAnalyticsFile,
  localDateKey,
  parseDayKey,
  scanSessionStats,
  statsCachePath,
  totalTokens,
  type ScannedSession,
} from "../session-analytics.ts";
import { archiveOldSessions, unpackSessions } from "../session-core.ts";
import { formatCost } from "../session-charts.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
let entryCounter = 0;

function nextId(): string {
  entryCounter += 1;
  return entryCounter.toString(16).padStart(8, "0");
}

function localMs(year: number, month: number, day: number, hour = 10, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function header(id: string, cwd: string, timestampMs: number, options: { parentSession?: string; version?: number } = {}): Record<string, unknown> {
  return {
    type: "session",
    version: options.version ?? 3,
    id,
    timestamp: new Date(timestampMs).toISOString(),
    cwd,
    ...(options.parentSession ? { parentSession: options.parentSession } : {}),
  };
}

function usage(input: number, output: number, options: { cacheRead?: number; cacheWrite?: number; cost?: number } = {}): Record<string, unknown> {
  const cacheRead = options.cacheRead ?? 0;
  const cacheWrite = options.cacheWrite ?? 0;
  const result: Record<string, unknown> = {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
  };
  if (options.cost !== undefined) {
    result.cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: options.cost };
  }
  return result;
}

function userEntry(ts: number, text = "hello"): Record<string, unknown> {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date(ts).toISOString(),
    message: { role: "user", content: text, timestamp: ts },
  };
}

function assistantEntry(
  ts: number,
  options: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    cost?: number;
    model?: string;
    provider?: string;
    api?: string;
    toolCalls?: number;
    usageOverride?: unknown;
    omitUsage?: boolean;
  } = {},
): Record<string, unknown> {
  const model = options.model ?? "claude-sonnet";
  const provider = options.provider ?? "anthropic";
  const api = options.api ?? "anthropic-messages";
  const toolCalls = options.toolCalls ?? 0;
  const content: unknown[] = [{ type: "text", text: "ok" }];
  for (let index = 0; index < toolCalls; index++) {
    content.push({ type: "toolCall", id: `call-${index}`, name: "read", arguments: {} });
  }
  const message: Record<string, unknown> = {
    role: "assistant",
    content,
    api,
    provider,
    model,
    stopReason: "stop",
    timestamp: ts,
  };
  if (!options.omitUsage) {
    message.usage = options.usageOverride ?? usage(options.input ?? 0, options.output ?? 0, {
      cacheRead: options.cacheRead ?? 0,
      cacheWrite: options.cacheWrite ?? 0,
      cost: options.cost,
    });
  }
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date(ts).toISOString(),
    message,
  };
}

function importedAssistantEntry(ts: number): Record<string, unknown> {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date(ts).toISOString(),
    message: {
      role: "assistant",
      content: [{ type: "text", text: "imported reply" }],
      api: "imported",
      provider: "imported",
      model: "imported",
      stopReason: "stop",
      usage: usage(0, 0, { cost: 0 }),
      timestamp: ts,
    },
  };
}

function compactionEntry(ts: number, usageValue: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "compaction",
    id: nextId(),
    parentId: null,
    timestamp: new Date(ts).toISOString(),
    summary: "summary",
    firstKeptEntryId: "kept",
    tokensBefore: 1000,
    usage: usageValue,
  };
}

function usageEntry(ts: number, usageValue: Record<string, unknown>, provider: string, model: string): Record<string, unknown> {
  return {
    type: "usage",
    id: nextId(),
    parentId: null,
    timestamp: new Date(ts).toISOString(),
    kind: "cache_warm",
    provider,
    model,
    usage: usageValue,
  };
}

function jsonl(headerEntry: Record<string, unknown>, entries: Array<Record<string, unknown> | string>): string {
  return [headerEntry, ...entries].map((entry) => typeof entry === "string" ? entry : JSON.stringify(entry)).join("\n") + "\n";
}

function scanned(analytics: Awaited<ReturnType<typeof extractSessionAnalyticsFile>>, path: string): ScannedSession {
  return { analytics, path, kind: "jsonl", mtimeMs: 1, size: 1 };
}

describe("session analytics extraction and aggregation", () => {
  let sandbox: Sandbox;
  const now = Date.now();
  const NOW = now;

  beforeEach(async () => {
    sandbox = await createSandbox();
  });

  afterEach(async () => {
    await sandbox.cleanup();
  });

  it("attributes activity to event dates and breaks down models, providers, and projects", async () => {
    const day1 = localMs(2026, 6, 10, 10, 0);
    const day2 = localMs(2026, 6, 11, 9, 0);
    const day3 = localMs(2026, 6, 12, 11, 0);
    const d1 = localDateKey(day1);
    const d2 = localDateKey(day2);
    const d3 = localDateKey(day3);
    const cwd = "/work/alpha";
    const content = jsonl(header("s-activity", cwd, day1), [
      userEntry(day1),
      assistantEntry(day1, { input: 100, output: 20, cacheRead: 10, cost: 0.5, toolCalls: 2, model: "claude-sonnet", provider: "anthropic" }),
      userEntry(day2),
      assistantEntry(day2, { input: 200, output: 40, cacheRead: 30, cacheWrite: 5, cost: 1.0, toolCalls: 1, model: "claude-sonnet", provider: "anthropic" }),
      compactionEntry(day2, usage(50, 5, { cost: 0.25 })),
      usageEntry(day3, usage(1000, 100, { cacheRead: 50, cost: 2.0 }), "openai", "gpt"),
    ]);
    const file = await sandbox.writePiSession({ cwd, name: "activity.jsonl", content });
    const analytics = await extractSessionAnalyticsFile(file);

    assert.equal(analytics.sessionId, "s-activity");
    assert.equal(analytics.cwd, cwd);
    assert.equal(analytics.imported, false);
    assert.equal(analytics.malformedLines, 0);
    assert.equal(analytics.undatedEvents, 0);

    assert.deepEqual(
      {
        sessions: analytics.days[d1].sessions,
        prompts: analytics.days[d1].prompts,
        toolCalls: analytics.days[d1].toolCalls,
        inputTokens: analytics.days[d1].inputTokens,
        outputTokens: analytics.days[d1].outputTokens,
        cacheReadTokens: analytics.days[d1].cacheReadTokens,
        cost: analytics.days[d1].cost,
        usageRecords: analytics.days[d1].usageRecords,
        costRecords: analytics.days[d1].costRecords,
      },
      { sessions: 1, prompts: 1, toolCalls: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, cost: 0.5, usageRecords: 1, costRecords: 1 },
    );
    assert.equal(analytics.days[d2].sessions, 1);
    assert.equal(analytics.days[d2].prompts, 1);
    assert.equal(analytics.days[d2].toolCalls, 1);
    assert.equal(analytics.days[d2].inputTokens, 250);
    assert.equal(analytics.days[d2].outputTokens, 45);
    assert.equal(analytics.days[d2].cacheReadTokens, 30);
    assert.equal(analytics.days[d2].cacheWriteTokens, 5);
    assert.equal(analytics.days[d2].cost, 1.25);
    assert.equal(analytics.days[d2].usageRecords, 2);
    assert.equal(analytics.days[d3].prompts, 0);
    assert.equal(analytics.days[d3].inputTokens, 1000);
    assert.equal(analytics.days[d3].cacheReadTokens, 50);
    assert.equal(analytics.days[d3].cost, 2);
    assert.equal(analytics.days[d3].sessions, 1);
    assert.equal(analytics.days[d1].models["claude-sonnet"].toolCalls, 2);
    assert.equal(analytics.days[d2].models["claude-sonnet"].inputTokens, 200);
    assert.equal(analytics.days[d2].models["(unknown)"].inputTokens, 50);
    assert.equal(analytics.days[d3].providers.openai.cost, 2);

    const session = scanned(analytics, file);
    const all = aggregatePeriod([session], { fromDay: d1, toDay: d3 });
    assert.equal(all.totals.sessions, 1);
    assert.equal(all.totals.prompts, 2);
    assert.equal(all.totals.toolCalls, 3);
    assert.equal(all.totals.inputTokens, 1350);
    assert.equal(all.totals.outputTokens, 165);
    assert.equal(all.totals.cacheReadTokens, 90);
    assert.equal(all.totals.cacheWriteTokens, 5);
    assert.equal(all.totals.cost, 3.75);
    assert.equal(all.totals.usageRecords, 4);
    assert.equal(all.totals.costRecords, 4);
    assert.equal(totalTokens(all.totals), 1610);
    assert.equal(all.daily[d1].sessions, 1);
    assert.equal(all.daily[d2].sessions, 1);
    assert.equal(all.daily[d3].sessions, 1);
    assert.equal(all.models.find((row) => row.key === "claude-sonnet")!.tokens, 405);
    assert.equal(all.models.find((row) => row.key === "(unknown)")!.tokens, 55);
    assert.equal(all.models.find((row) => row.key === "gpt")!.tokens, 1150);
    assert.equal(all.providers.find((row) => row.key === "anthropic")!.tokens, 405);
    assert.equal(all.projects.find((row) => row.key === cwd)!.tokens, 1610);
    assert.equal(all.projects.find((row) => row.key === cwd)!.sessions, 1);

    const alpha = aggregatePeriod([session], { fromDay: d1, toDay: d3, projectCwd: cwd });
    assert.equal(alpha.totals.sessions, 1);
    const missingProject = aggregatePeriod([session], { fromDay: d1, toDay: d3, projectCwd: "/work/other" });
    assert.equal(missingProject.totals.sessions, 0);
    assert.equal(missingProject.totals.inputTokens, 0);
    assert.equal(missingProject.models.length, 0);

    // Second project is separate.
    const beta = await extractSessionAnalyticsFile(await sandbox.writePiSession({
      cwd: "/work/beta",
      name: "beta.jsonl",
      content: jsonl(header("s-beta", "/work/beta", day2), [
        userEntry(day2),
        assistantEntry(day2, { input: 10, output: 5, cost: 0.1, model: "gpt", provider: "openai" }),
      ]),
    }));
    const both = aggregatePeriod([session, scanned(beta, "beta.jsonl")], { fromDay: d1, toDay: d3 });
    assert.equal(both.totals.sessions, 2);
    assert.equal(both.projects.length, 2);
    assert.equal(both.projects.find((row) => row.key === "/work/beta")!.tokens, 15);
  });

  it("handles missing usage, malformed lines, and undated events without fabricating values", async () => {
    const day1 = localMs(2026, 6, 10, 10, 0);
    const day2 = localMs(2026, 6, 11, 10, 0);
    const d1 = localDateKey(day1);
    const d2 = localDateKey(day2);
    const content = [
      JSON.stringify(header("s-missing", "/work/demo", day1)),
      JSON.stringify(userEntry(day1)),
      JSON.stringify(assistantEntry(day1, { omitUsage: true })),
      JSON.stringify(assistantEntry(day2, { usageOverride: usage(10, 2) })),
      "{not valid json",
      JSON.stringify({
        type: "message",
        id: "undated",
        parentId: null,
        timestamp: "not-a-date",
        message: { role: "user", content: "no date", timestamp: "also-bad" },
      }),
      "",
    ].join("\n") + "\n";
    const file = await sandbox.writePiSession({ cwd: "/work/demo", name: "missing.jsonl", content });
    const analytics = await extractSessionAnalyticsFile(file);
    assert.equal(analytics.malformedLines, 1);
    assert.equal(analytics.undatedEvents, 1);
    assert.equal(analytics.days[d1].missingUsage, 1);
    assert.equal(analytics.days[d1].usageRecords, 0);
    assert.equal(analytics.days[d2].usageRecords, 1);
    assert.equal(analytics.days[d2].costRecords, 0);
    assert.equal(analytics.days[d2].inputTokens, 10);
    assert.equal(analytics.days[d2].missingUsage, 0);

    const stats = aggregatePeriod([scanned(analytics, file)], { fromDay: d1, toDay: d2 });
    assert.equal(stats.totals.prompts, 1);
    assert.equal(stats.totals.usageRecords, 1);
    assert.equal(stats.totals.costRecords, 0);
    assert.equal(stats.totals.cost, 0);
    assert.equal(stats.totals.missingUsage, 1);
    assert.equal(formatCost(stats.totals.cost, stats.totals.costRecords, stats.totals.usageRecords), "—");
  });

  it("counts imported session activity but does not treat placeholder usage as recorded", async () => {
    const day1 = localMs(2026, 6, 10, 10, 0);
    const day2 = localMs(2026, 6, 12, 10, 0);
    const d1 = localDateKey(day1);
    const d2 = localDateKey(day2);
    const content = jsonl(header("s-imported", "/work/imported", day1), [
      userEntry(day1),
      importedAssistantEntry(day1),
      userEntry(day2),
      importedAssistantEntry(day2),
    ]);
    const file = await sandbox.writePiSession({ cwd: "/work/imported", name: "imported.jsonl", content });
    const analytics = await extractSessionAnalyticsFile(file);
    assert.equal(analytics.imported, true);
    assert.equal(analytics.days[d1].sessions, 1);
    assert.equal(analytics.days[d1].prompts, 1);
    assert.equal(analytics.days[d1].inputTokens, 0);
    assert.equal(analytics.days[d1].usageRecords, 0);
    assert.equal(analytics.days[d1].missingUsage, 0);
    assert.equal(analytics.days[d2].prompts, 1);

    const stats = aggregatePeriod([scanned(analytics, file)], { fromDay: d1, toDay: d2 });
    assert.equal(stats.totals.sessions, 1);
    assert.equal(stats.totals.prompts, 2);
    assert.equal(stats.totals.usageRecords, 0);
    assert.equal(stats.totals.costRecords, 0);
    assert.equal(stats.importedSessions, 1);
    assert.equal(totalTokens(stats.totals), 0);
    assert.equal(formatCost(0, 0, 0), "—");
  });

  it("counts imported token usage when it contains real recorded values", async () => {
    const day = localMs(2026, 6, 10, 10, 0);
    const dayKey = localDateKey(day);
    const imported = importedAssistantEntry(day);
    imported.message = {
      ...(imported.message as Record<string, unknown>),
      usage: usage(80, 10, { cacheRead: 20 }),
    };
    const content = jsonl(header("s-imported-tokens", "/work/imported", day), [
      userEntry(day),
      imported,
    ]);
    const file = await sandbox.writePiSession({ cwd: "/work/imported", name: "imported-tokens.jsonl", content });
    const analytics = await extractSessionAnalyticsFile(file);
    assert.equal(analytics.imported, true);
    assert.equal(analytics.days[dayKey].inputTokens, 80);
    assert.equal(analytics.days[dayKey].outputTokens, 10);
    assert.equal(analytics.days[dayKey].cacheReadTokens, 20);
    assert.equal(analytics.days[dayKey].usageRecords, 1);
    assert.equal(analytics.days[dayKey].missingUsage, 0);
    const stats = aggregatePeriod([scanned(analytics, file)], { fromDay: dayKey, toDay: dayKey });
    assert.equal(stats.totals.sessions, 1);
    assert.equal(stats.totals.usageRecords, 1);
    assert.equal(stats.totals.costRecords, 0);
    assert.equal(stats.importedSessions, 1);
    assert.equal(totalTokens(stats.totals), 110);
  });

  it("excludes copied fork history from recorded totals and reports it separately", async () => {
    const day1 = localMs(2026, 6, 10, 10, 0);
    const day2 = localMs(2026, 6, 12, 10, 0);
    const d1 = localDateKey(day1);
    const d2 = localDateKey(day2);
    const cwd = "/work/fork";
    const parentContent = jsonl(header("s-parent", cwd, day1), [
      userEntry(day1),
      assistantEntry(day1, { input: 100, output: 10, cost: 0.1, toolCalls: 1, model: "claude-sonnet", provider: "anthropic" }),
    ]);
    const parentFile = await sandbox.writePiSession({ cwd, name: "parent.jsonl", content: parentContent });
    const forkContent = jsonl(header("s-fork", cwd, day2, { parentSession: parentFile }), [
      userEntry(day1),
      assistantEntry(day1, { input: 100, output: 10, cost: 0.1, toolCalls: 1, model: "claude-sonnet", provider: "anthropic" }),
      userEntry(day2 + 5 * 60 * 1000),
      assistantEntry(day2 + 6 * 60 * 1000, { input: 50, output: 5, cost: 0.05, toolCalls: 1, model: "claude-sonnet", provider: "anthropic" }),
    ]);
    const forkFile = await sandbox.writePiSession({ cwd, name: "fork.jsonl", content: forkContent });

    const parent = await extractSessionAnalyticsFile(parentFile);
    const fork = await extractSessionAnalyticsFile(forkFile);
    assert.equal(parent.days[d1].prompts, 1);
    assert.equal(fork.days[d1], undefined);
    assert.equal(fork.days[d2].sessions, 1);
    assert.equal(fork.days[d2].prompts, 1);
    assert.equal(fork.days[d2].toolCalls, 1);
    assert.equal(fork.days[d2].inputTokens, 50);
    assert.equal(fork.days[d2].cost, 0.05);
    assert.equal(fork.historicalDays[d1].prompts, 1);
    assert.equal(fork.historicalDays[d1].toolCalls, 1);
    assert.equal(fork.historicalDays[d1].inputTokens, 100);
    assert.equal(fork.historicalDays[d1].outputTokens, 10);
    assert.equal(fork.historicalDays[d1].cost, 0.1);
    assert.equal(fork.historicalDays[d1].usageRecords, 1);
    assert.equal(fork.historicalDays[d1].costRecords, 1);

    const combined = aggregatePeriod([scanned(parent, parentFile), scanned(fork, forkFile)], { fromDay: d1, toDay: d2 });
    assert.equal(combined.totals.sessions, 2);
    assert.equal(combined.totals.prompts, 2);
    assert.equal(combined.totals.toolCalls, 2);
    assert.equal(combined.totals.inputTokens, 150);
    assert.equal(combined.totals.outputTokens, 15);
    assert.ok(Math.abs(combined.totals.cost - 0.15) < 1e-9);
    assert.equal(combined.historical.prompts, 1);
    assert.equal(combined.historical.toolCalls, 1);
    assert.equal(combined.historical.inputTokens, 100);
    assert.equal(combined.historical.cost, 0.1);
    assert.equal(combined.historicalDaily[d1].inputTokens, 100);

    const forkOnly = aggregatePeriod([scanned(fork, forkFile)], { fromDay: d1, toDay: d2 });
    assert.equal(forkOnly.totals.sessions, 1);
    assert.equal(forkOnly.totals.prompts, 1);
    assert.equal(forkOnly.totals.inputTokens, 50);
    assert.equal(forkOnly.historical.inputTokens, 100);
  });

  it("generates deterministic demo stats data without reading files", () => {
    const today = "2026-12-27";
    const first = createDemoStatsScan(today);
    const second = createDemoStatsScan(today);
    assert.deepEqual(first, second);
    assert.ok(first.sessions.length > 500);
    assert.ok(first.sessions.every((session) => session.path.startsWith("demo://")));
    assert.equal(first.skippedFiles, 0);
    const start = addDays(today, -364);
    const stats = aggregatePeriod(first.sessions, { fromDay: start, toDay: today });
    assert.ok(stats.totals.sessions > 350);
    assert.ok(stats.totals.prompts > 1000);
    assert.ok(stats.totals.toolCalls > 1500);
    assert.ok(totalTokens(stats.totals) > 50_000_000);
    assert.ok(stats.projects.length >= 5);
    assert.ok(stats.longestStreakDays > 0);
    assert.ok(stats.longestSessionMs > 0);
    assert.ok(stats.peakDayTokens > 0);
    assert.ok(stats.busiestDaySessions >= 4);
    assert.equal(stats.totals.missingUsage, 0);
    assert.equal(totalTokens(stats.historical), 0);
    assert.ok(stats.totals.usageRecords > 0);
    for (const window of [{ start: 85, end: 98 }, { start: 230, end: 243 }]) {
      for (let offset = window.start; offset <= window.end; offset++) {
        assert.equal(stats.daily[addDays(today, -offset)], undefined);
      }
    }
    let weekdayTokens = 0;
    let weekendTokens = 0;
    let weekdayCount = 0;
    let weekendCount = 0;
    for (let offset = 0; offset < 365; offset++) {
      const day = addDays(today, -offset);
      const weekday = parseDayKey(day).getDay();
      const tokens = stats.daily[day]
        ? totalTokens(stats.daily[day])
        : 0;
      if (weekday === 0 || weekday === 6) {
        weekendTokens += tokens;
        weekendCount += 1;
      } else {
        weekdayTokens += tokens;
        weekdayCount += 1;
      }
    }
    assert.ok(weekendTokens / weekendCount < (weekdayTokens / weekdayCount) * 0.25);
    assert.notDeepEqual(createDemoStatsScan("2026-01-15").sessions, first.sessions);
  });

  it("builds timeline buckets and session metrics across days", async () => {
    const day1 = localMs(2026, 6, 10, 10, 0);
    const day2 = localMs(2026, 6, 11, 10, 0);
    const day3 = localMs(2026, 6, 12, 10, 0);
    const d1 = localDateKey(day1);
    const d2 = localDateKey(day2);
    const d3 = localDateKey(day3);
    const a = await extractSessionAnalyticsFile(await sandbox.writePiSession({
      cwd: "/work/a",
      name: "a.jsonl",
      content: jsonl(header("a", "/work/a", day1), [
        userEntry(day1),
        assistantEntry(day1, { input: 10, output: 2, cost: 0.1 }),
        userEntry(day3),
      ]),
    }));
    const b = await extractSessionAnalyticsFile(await sandbox.writePiSession({
      cwd: "/work/a",
      name: "b.jsonl",
      content: jsonl(header("b", "/work/a", day2), [
        userEntry(day2),
        assistantEntry(day2, { input: 20, output: 4, cost: 0.2 }),
      ]),
    }));
    const sessions = [scanned(a, "a"), scanned(b, "b")];

    const promptBuckets = buildTimelineBuckets(sessions, { fromDay: d1, toDay: d3, bucketDays: 1, metric: "prompts" });
    assert.deepEqual(promptBuckets.map((bucket) => bucket.value), [1, 1, 1]);
    const tokenBuckets = buildTimelineBuckets(sessions, { fromDay: d1, toDay: d3, bucketDays: 1, metric: "inputTokens" });
    assert.deepEqual(tokenBuckets.map((bucket) => bucket.value), [10, 20, 0]);
    const sessionBuckets = buildTimelineBuckets(sessions, { fromDay: d1, toDay: d3, bucketDays: 1, metric: "sessions" });
    assert.deepEqual(sessionBuckets.map((bucket) => bucket.value), [1, 1, 1]);
    const groupedSessions = buildTimelineBuckets(sessions, { fromDay: d1, toDay: d3, bucketDays: 2, metric: "sessions" });
    assert.equal(groupedSessions.length, 2);
    assert.equal(groupedSessions[0].value, 2);
    assert.equal(groupedSessions[1].value, 1);
    assert.equal(bucketDaysForRange(30), 1);
    assert.equal(bucketDaysForRange(90), 3);
    assert.equal(bucketDaysForRange(365), 7);
    assert.deepEqual(daysInRange("2026-12-30", "2027-01-02"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("derives streaks, session duration, peak tokens, and busiest day for the period", async () => {
    const day1 = localMs(2026, 6, 10, 9, 0);
    const day2 = localMs(2026, 6, 11, 12, 15);
    const d1 = localDateKey(day1);
    const d2 = localDateKey(day2);
    const day4 = localMs(2026, 6, 13, 10, 0);
    const cwd = "/work/derived";
    const a = await extractSessionAnalyticsFile(await sandbox.writePiSession({
      cwd,
      name: "a.jsonl",
      content: jsonl(header("derived-a", cwd, day1), [
        userEntry(day1),
        assistantEntry(localMs(2026, 6, 10, 10, 30), { input: 100, output: 10, cost: 0.1 }),
        userEntry(localMs(2026, 6, 11, 11, 0)),
        assistantEntry(day2, { input: 500, output: 50, cacheRead: 100, cost: 0.5 }),
      ]),
    }));
    const b = await extractSessionAnalyticsFile(await sandbox.writePiSession({
      cwd,
      name: "b.jsonl",
      content: jsonl(header("derived-b", cwd, day2), [
        userEntry(localMs(2026, 6, 11, 8, 0)),
        assistantEntry(localMs(2026, 6, 11, 8, 30), { input: 200, output: 20, cost: 0.2 }),
      ]),
    }));
    const c = await extractSessionAnalyticsFile(await sandbox.writePiSession({
      cwd,
      name: "c.jsonl",
      content: jsonl(header("derived-c", cwd, day4), [
        userEntry(localMs(2026, 6, 13, 9, 0)),
        assistantEntry(day4, { input: 1000, output: 100, cost: 1 }),
      ]),
    }));
    const sessions = [scanned(a, "a"), scanned(b, "b"), scanned(c, "c")];
    const stats = aggregatePeriod(sessions, { fromDay: d1, toDay: localDateKey(day4) });
    assert.equal(stats.longestStreakDays, 2);
    assert.equal(stats.longestSessionMs, day2 - day1);
    assert.equal(stats.peakDayTokens, 1100);
    assert.equal(stats.busiestDaySessions, 2);
    assert.equal(stats.daily[d2].sessions, 2);
    assert.equal(stats.daily[d2].prompts, 2);
  });

  it("deduplicates restored sessions and prefers the uncompressed copy", async () => {
    const ts = localMs(2026, 6, 10, 10, 0);
    const day = localDateKey(ts);
    const cwd = sandbox.workDir;
    const source = await sandbox.writePiSession({
      cwd,
      name: "restored.jsonl",
      mtime: new Date(NOW - 10 * DAY_MS),
      content: jsonl(header("s-restored", cwd, ts), [
        userEntry(ts),
        assistantEntry(ts, { input: 100, output: 20, cost: 0.5 }),
      ]),
    });
    const archived = await archiveOldSessions(undefined, 7, undefined, undefined, sandbox.paths, NOW);
    assert.deepEqual(archived, { archived: 1, cancelled: false });
    assert.equal(await sandbox.exists(source), false);
    const zip = `${source}.zip`;
    assert.equal(await sandbox.exists(zip), true);
    const metadataPath = archiveMetadataPath(zip);
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    assert.equal(metadata.statsVersion, 3);
    assert.equal(metadata.analytics.sessionId, "s-restored");
    assert.equal(metadata.analytics.days[day].inputTokens, 100);

    let scan = await scanSessionStats({ paths: sandbox.paths, useCache: false });
    assert.equal(scan.sessions.length, 1);
    assert.equal(scan.sessions[0].kind, "archive");
    let stats = aggregatePeriod(scan.sessions, { fromDay: day, toDay: day });
    assert.equal(stats.totals.sessions, 1);
    assert.equal(stats.totals.inputTokens, 100);

    // Restored state has both archive and JSONL; count once and use JSONL.
    const restored = await unpackSessions(sandbox.sessionDirFor(cwd));
    assert.equal(restored, 1);
    assert.equal(await sandbox.exists(source), true);
    await writeFile(source, jsonl(header("s-restored", cwd, ts), [
      userEntry(ts),
      assistantEntry(ts, { input: 100, output: 20, cost: 0.5 }),
      userEntry(ts + 60_000, "continued after restore"),
    ]));
    scan = await scanSessionStats({ paths: sandbox.paths, useCache: false });
    assert.equal(scan.sessions.length, 1);
    assert.equal(scan.sessions[0].kind, "jsonl");
    assert.equal(scan.sessions[0].analytics.days[day].prompts, 2);

    // Remove the uncompressed copy and metadata; scanning the archive lazily backfills metadata.
    await writeFile(source, "");
    const { rm } = await import("node:fs/promises");
    await rm(source);
    await rm(metadataPath);
    scan = await scanSessionStats({ paths: sandbox.paths, useCache: false });
    assert.equal(scan.sessions.length, 1);
    assert.equal(scan.sessions[0].kind, "archive");
    assert.equal(scan.backfilledArchives, 1);
    assert.equal(await sandbox.exists(metadataPath), true);
    stats = aggregatePeriod(scan.sessions, { fromDay: day, toDay: day });
    assert.equal(stats.totals.inputTokens, 100);
  });

  it("deduplicates duplicate session IDs and reports skipped corrupt files", async () => {
    const ts = localMs(2026, 6, 10, 10, 0);
    const day = localDateKey(ts);
    const content = jsonl(header("dup-id", "/work/a", ts), [userEntry(ts)]);
    await sandbox.writePiSession({ cwd: "/work/a", name: "one.jsonl", content });
    await sandbox.writePiSession({ cwd: "/work/b", name: "two.jsonl", content: content.replace('"hello"', '"hello"') });
    await writeFile(join(sandbox.paths.sessionDir, "broken.jsonl"), "{\"type\":\"message\"}\n");
    await writeFile(join(sandbox.paths.sessionDir, "broken-archive.jsonl.zip"), "not a zip");

    const scan = await scanSessionStats({ paths: sandbox.paths, useCache: false });
    assert.equal(scan.sessions.length, 1);
    assert.equal(scan.sessions[0].analytics.sessionId, "dup-id");
    assert.equal(scan.skippedFiles, 2);
    assert.equal(scan.warnings.length >= 2, true);
    const stats = aggregatePeriod(scan.sessions, { fromDay: day, toDay: day });
    assert.equal(stats.totals.sessions, 1);
    assert.equal(stats.totals.prompts, 1);
  });

  it("uses a disposable cache invalidated by file mtime and size", async () => {
    const ts = localMs(2026, 6, 10, 10, 0);
    const day = localDateKey(ts);
    const cwd = sandbox.workDir;
    const file = await sandbox.writePiSession({
      cwd,
      name: "cached.jsonl",
      content: jsonl(header("s-cache", cwd, ts), [userEntry(ts)]),
    });

    let scan = await scanSessionStats({ paths: sandbox.paths });
    assert.equal(scan.cacheHits, 0);
    assert.equal(scan.sessions[0].analytics.days[day].prompts, 1);
    assert.equal(await sandbox.exists(statsCachePath(sandbox.paths)), true);
    scan = await scanSessionStats({ paths: sandbox.paths });
    assert.equal(scan.cacheHits, 1);
    assert.equal(scan.sessions.length, 1);

    await writeFile(file, jsonl(header("s-cache", cwd, ts), [userEntry(ts), userEntry(ts + 60_000)]));
    const future = new Date(Date.now() + 5000);
    await sandbox.setMtime(file, future);
    scan = await scanSessionStats({ paths: sandbox.paths });
    assert.equal(scan.cacheHits, 0);
    assert.equal(scan.sessions[0].analytics.days[day].prompts, 2);

    scan = await scanSessionStats({ paths: sandbox.paths });
    assert.equal(scan.cacheHits, 1);
  });

  it("reports progress, supports cancellation, and handles timezone date keys", async () => {
    const base = localMs(2026, 12, 31, 23, 59);
    assert.equal(localDateKey(base), "2026-12-31");
    assert.equal(addDays(localDateKey(base), 1), "2027-01-01");
    assert.equal(localDateKey(localMs(2027, 1, 1, 0, 5)), "2027-01-01");
    await sandbox.writePiSession({ cwd: sandbox.workDir, name: "p1.jsonl", content: jsonl(header("p1", sandbox.workDir, base), [userEntry(base)]) });
    await sandbox.writePiSession({ cwd: sandbox.workDir, name: "p2.jsonl", content: jsonl(header("p2", sandbox.workDir, base), [userEntry(base)]) });

    const updates: Array<[number, number]> = [];
    let scan = await scanSessionStats({
      paths: sandbox.paths,
      useCache: false,
      onProgress: (completed, total) => updates.push([completed, total]),
    });
    assert.equal(scan.cancelled, false);
    assert.deepEqual(updates, [[0, 2], [1, 2], [2, 2]]);

    scan = await scanSessionStats({ paths: sandbox.paths, useCache: false, shouldContinue: () => false });
    assert.equal(scan.cancelled, true);
    assert.equal(scan.sessions.length, 0);
  });

  it("handles files with no events and missing sessions", async () => {
    const ts = localMs(2026, 6, 10, 10, 0);
    const file = await sandbox.writePiSession({
      cwd: sandbox.workDir,
      name: "empty.jsonl",
      content: jsonl(header("empty", sandbox.workDir, ts), []),
    });
    const analytics = await extractSessionAnalyticsFile(file);
    assert.equal(Object.keys(analytics.days).length, 0);
    const scan = await scanSessionStats({ paths: sandbox.paths, useCache: false });
    assert.equal(scan.sessions.length, 1);
    const stats = aggregatePeriod(scan.sessions, { fromDay: localDateKey(ts), toDay: localDateKey(ts) });
    assert.equal(stats.totals.sessions, 0);
    assert.equal(stats.totals.prompts, 0);
  });
});
