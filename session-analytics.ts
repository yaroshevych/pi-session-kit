import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { SessionKitPaths } from "./session-core.ts";

export const STATS_VERSION = 3;
export const IMPORTED_MARKER = "imported";

const DAY_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_KEY = "(unknown)";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let tempCounter = 0;

export class StatsCancelledError extends Error {
  constructor() {
    super("analytics scan cancelled");
    this.name = "StatsCancelledError";
  }
}

export type HeatmapMetric = "sessions" | "prompts" | "tokens" | "toolCalls";
export type TimelineMetric = "tokens" | "sessions" | "prompts" | "inputTokens" | "outputTokens" | "cacheTokens" | "toolCalls" | "cost";

export type BaseMetrics = {
  prompts: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
  usageRecords: number;
  costRecords: number;
  missingUsage: number;
};

export type DayMetrics = BaseMetrics & { sessions: number };

export type BucketCell = {
  prompts: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
};

export type DayBucket = DayMetrics & {
  models: Record<string, BucketCell>;
  providers: Record<string, BucketCell>;
  firstEventMs?: number;
  lastEventMs?: number;
};

export type SessionAnalytics = {
  statsVersion: number;
  sessionId: string;
  headerTimestamp: string | null;
  headerTimestampMs: number | null;
  cwd: string;
  parentSession?: string;
  imported: boolean;
  sessionVersion: number | null;
  days: Record<string, DayBucket>;
  historicalDays: Record<string, BaseMetrics>;
  malformedLines: number;
  undatedEvents: number;
};

export type StatsEnvelope = {
  statsVersion: number;
  sourceMtimeMs: number;
  sourceSize: number;
  analytics: SessionAnalytics;
};

export type ScannedSession = {
  analytics: SessionAnalytics;
  path: string;
  kind: "jsonl" | "archive";
  mtimeMs: number;
  size: number;
};

export type ScanStatsResult = {
  sessions: ScannedSession[];
  cancelled: boolean;
  skippedFiles: number;
  warnings: string[];
  totalFiles: number;
  cacheHits: number;
  backfilledArchives: number;
};

export type ScanStatsOptions = {
  paths: SessionKitPaths;
  onProgress?: (completed: number, total: number) => void;
  shouldContinue?: () => boolean;
  useCache?: boolean;
};

export type AggregateTotals = BaseMetrics & { sessions: number };

export type HistoricalTotals = BaseMetrics;

export type BreakdownRow = {
  key: string;
  label: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
  prompts: number;
  toolCalls: number;
  sessions: number;
  share: number;
};

export type PeriodStats = {
  fromDay: string;
  toDay: string;
  totals: AggregateTotals;
  longestStreakDays: number;
  longestSessionMs: number;
  peakDayTokens: number;
  busiestDaySessions: number;
  daily: Record<string, DayMetrics>;
  historical: HistoricalTotals;
  historicalDaily: Record<string, BaseMetrics>;
  models: BreakdownRow[];
  providers: BreakdownRow[];
  projects: BreakdownRow[];
  importedSessions: number;
};

export type TimelineBucket = {
  fromDay: string;
  toDay: string;
  value: number;
};

// ---------------------------------------------------------------------------
// Date helpers (local timezone, date keys as YYYY-MM-DD)
// ---------------------------------------------------------------------------

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function localDateKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseDayKey(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}

export function addDays(day: string, delta: number): string {
  const date = parseDayKey(day);
  date.setDate(date.getDate() + delta);
  return localDateKey(date.getTime());
}

export function dayOfWeek(day: string): number {
  return parseDayKey(day).getDay();
}

export function formatDayShort(day: string): string {
  const date = parseDayKey(day);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

export function formatDayLong(day: string): string {
  const date = parseDayKey(day);
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return `${weekdays[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export function daysInRange(fromDay: string, toDay: string): string[] {
  const days: string[] = [];
  if (fromDay > toDay) return days;
  let current = fromDay;
  while (current <= toDay) {
    days.push(current);
    current = addDays(current, 1);
  }
  return days;
}

export function projectLabel(cwd: string): string {
  if (!cwd) return "(unknown)";
  return basename(cwd) || cwd;
}

export function totalTokens(metrics: Pick<BaseMetrics, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">): number {
  return metrics.inputTokens + metrics.outputTokens + metrics.cacheReadTokens + metrics.cacheWriteTokens;
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

function emptyBase(): BaseMetrics {
  return {
    prompts: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    usageRecords: 0,
    costRecords: 0,
    missingUsage: 0,
  };
}

function emptyDayBucket(): DayBucket {
  return { ...emptyBase(), sessions: 0, models: {}, providers: {} };
}

function emptyCell(): BucketCell {
  return {
    prompts: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
  };
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseUsage(usage: unknown): {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: number;
} | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const record = usage as Record<string, unknown>;
  const input = finiteNonNegative(record.input);
  const output = finiteNonNegative(record.output);
  const cacheRead = finiteNonNegative(record.cacheRead);
  const cacheWrite = finiteNonNegative(record.cacheWrite);
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined;
  const costRecord = record.cost && typeof record.cost === "object" ? record.cost as Record<string, unknown> : undefined;
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite: cacheWrite ?? 0,
    cost: finiteNonNegative(costRecord?.total),
  };
}

function isImportedAssistant(message: Record<string, unknown>): boolean {
  return message.api === IMPORTED_MARKER && message.provider === IMPORTED_MARKER && message.model === IMPORTED_MARKER;
}

function entryTimeMs(entry: Record<string, unknown>): number | undefined {
  if (entry.type === "message" && entry.message && typeof entry.message === "object") {
    const message = entry.message as Record<string, unknown>;
    const messageTime = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) && message.timestamp > 0
      ? message.timestamp
      : undefined;
    if (messageTime !== undefined) return messageTime;
  }
  if (typeof entry.timestamp === "string") {
    const parsed = Date.parse(entry.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

async function readLinesFromStream(
  stream: AsyncIterable<string | Buffer>,
  onLine: (line: string) => void,
  shouldContinue: () => boolean,
): Promise<void> {
  let buffer = "";
  for await (const chunk of stream) {
    if (!shouldContinue()) throw new StatsCancelledError();
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      let line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.trim()) onLine(line);
      if (!shouldContinue()) throw new StatsCancelledError();
    }
  }
  if (buffer.trim()) onLine(buffer.trim());
}

function parseSessionLines(
  emit: (onLine: (line: string) => void) => Promise<void>,
  fallbackIdentity: string,
  shouldContinue: () => boolean,
): Promise<SessionAnalytics> {
  const analytics: SessionAnalytics = {
    statsVersion: STATS_VERSION,
    sessionId: "",
    headerTimestamp: null,
    headerTimestampMs: null,
    cwd: "",
    imported: false,
    sessionVersion: null,
    days: {},
    historicalDays: {},
    malformedLines: 0,
    undatedEvents: 0,
  };
  let headerSeen = false;
  let headerMs: number | null = null;
  let parentSession: string | undefined;
  const activeDays = new Set<string>();

  const getDay = (day: string): DayBucket => {
    let bucket = analytics.days[day];
    if (!bucket) {
      bucket = emptyDayBucket();
      analytics.days[day] = bucket;
    }
    return bucket;
  };

  const getHistorical = (day: string): BaseMetrics => {
    let bucket = analytics.historicalDays[day];
    if (!bucket) {
      bucket = emptyBase();
      analytics.historicalDays[day] = bucket;
    }
    return bucket;
  };

  const getCell = (record: Record<string, BucketCell>, key: string): BucketCell => {
    let cell = record[key];
    if (!cell) {
      cell = emptyCell();
      record[key] = cell;
    }
    return cell;
  };

  const addActive = (day: string, historical: boolean, time: number): void => {
    if (historical) return;
    activeDays.add(day);
    const bucket = getDay(day);
    if (bucket.firstEventMs === undefined || time < bucket.firstEventMs) bucket.firstEventMs = time;
    if (bucket.lastEventMs === undefined || time > bucket.lastEventMs) bucket.lastEventMs = time;
  };

  const addUsage = (day: string, historical: boolean, usage: unknown, provider: string, model: string): boolean => {
    const parsed = parseUsage(usage);
    if (!parsed) return false;
    if (historical) {
      const bucket = getHistorical(day);
      bucket.inputTokens += parsed.input;
      bucket.outputTokens += parsed.output;
      bucket.cacheReadTokens += parsed.cacheRead;
      bucket.cacheWriteTokens += parsed.cacheWrite;
      bucket.usageRecords += 1;
      if (parsed.cost !== undefined) {
        bucket.cost += parsed.cost;
        bucket.costRecords += 1;
      }
      return true;
    }
    const bucket = getDay(day);
    bucket.inputTokens += parsed.input;
    bucket.outputTokens += parsed.output;
    bucket.cacheReadTokens += parsed.cacheRead;
    bucket.cacheWriteTokens += parsed.cacheWrite;
    bucket.usageRecords += 1;
    if (parsed.cost !== undefined) {
      bucket.cost += parsed.cost;
      bucket.costRecords += 1;
    }
    const modelCell = getCell(bucket.models, model || UNKNOWN_KEY);
    const providerCell = getCell(bucket.providers, provider || UNKNOWN_KEY);
    for (const cell of [modelCell, providerCell]) {
      cell.inputTokens += parsed.input;
      cell.outputTokens += parsed.output;
      cell.cacheReadTokens += parsed.cacheRead;
      cell.cacheWriteTokens += parsed.cacheWrite;
      if (parsed.cost !== undefined) cell.cost += parsed.cost;
    }
    return true;
  };

  const addToolCall = (day: string, historical: boolean, provider: string, model: string): void => {
    if (historical) {
      getHistorical(day).toolCalls += 1;
      return;
    }
    const bucket = getDay(day);
    bucket.toolCalls += 1;
    if (provider && model) {
      getCell(bucket.providers, provider).toolCalls += 1;
      getCell(bucket.models, model).toolCalls += 1;
    }
  };

  const processLine = (line: string): void => {
    let entry: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      entry = parsed as Record<string, unknown>;
    } catch {
      if (!headerSeen) throw new Error("invalid session header");
      analytics.malformedLines += 1;
      return;
    }

    if (!headerSeen) {
      if (entry.type !== "session") throw new Error("missing session header");
      headerSeen = true;
      const id = typeof entry.id === "string" && entry.id ? entry.id : createHash("sha1").update(fallbackIdentity).digest("hex").slice(0, 32);
      analytics.sessionId = id;
      analytics.sessionVersion = typeof entry.version === "number" && Number.isFinite(entry.version) ? entry.version : null;
      analytics.cwd = typeof entry.cwd === "string" ? entry.cwd : "";
      analytics.headerTimestamp = typeof entry.timestamp === "string" ? entry.timestamp : null;
      const parsedHeaderTime = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
      headerMs = Number.isFinite(parsedHeaderTime) ? parsedHeaderTime : null;
      analytics.headerTimestampMs = headerMs;
      if (typeof entry.parentSession === "string" && entry.parentSession) {
        parentSession = entry.parentSession;
        analytics.parentSession = parentSession;
      }
      return;
    }

    const time = entryTimeMs(entry);
    if (time === undefined) {
      analytics.undatedEvents += 1;
      return;
    }
    const day = localDateKey(time);
    const historical = Boolean(parentSession && headerMs !== null && time < headerMs);

    if (entry.type === "message" && entry.message && typeof entry.message === "object") {
      const message = entry.message as Record<string, unknown>;
      const role = message.role;
      if (role === "user") {
        addActive(day, historical, time);
        if (historical) getHistorical(day).prompts += 1;
        else getDay(day).prompts += 1;
        return;
      }
      if (role === "assistant") {
        addActive(day, historical, time);
        const imported = isImportedAssistant(message);
        if (imported) analytics.imported = true;
        const provider = imported ? "" : typeof message.provider === "string" ? message.provider : "";
        const model = imported ? "" : typeof message.model === "string" ? message.model : "";
        if (Array.isArray(message.content)) {
          for (const block of message.content) {
            if (block && typeof block === "object" && (block as Record<string, unknown>).type === "toolCall") {
              addToolCall(day, historical, provider, model);
            }
          }
        }
        if (imported) {
          const parsed = parseUsage(message.usage);
          if (parsed && parsed.input + parsed.output + parsed.cacheRead + parsed.cacheWrite > 0) {
            const tokenUsage: Record<string, unknown> = { ...(message.usage as Record<string, unknown>) };
            delete tokenUsage.cost;
            addUsage(day, historical, tokenUsage, "", "");
          }
          return;
        }
        if (!addUsage(day, historical, message.usage, provider, model)) {
          if (historical) {
            getHistorical(day).missingUsage += 1;
          } else {
            getDay(day).missingUsage += 1;
          }
        }
        return;
      }
      if (role === "toolResult") {
        addActive(day, historical, time);
        if (message.usage) addUsage(day, historical, message.usage, "", "");
        return;
      }
      if (role === "bashExecution") {
        addActive(day, historical, time);
        return;
      }
      return;
    }

    if (entry.type === "compaction" || entry.type === "branch_summary") {
      addActive(day, historical, time);
      if (entry.usage) {
        const provider = typeof entry.provider === "string" ? entry.provider : "";
        const model = typeof entry.model === "string" ? entry.model : "";
        addUsage(day, historical, entry.usage, provider, model);
      }
      return;
    }

    if (entry.type === "usage") {
      addActive(day, historical, time);
      if (entry.usage) {
        const provider = typeof entry.provider === "string" ? entry.provider : "";
        const model = typeof entry.model === "string" ? entry.model : "";
        addUsage(day, historical, entry.usage, provider, model);
      }
    }
  };

  return emit((line) => processLine(line)).then(() => {
    if (!headerSeen) throw new Error("missing session header");
    if (!analytics.sessionId) {
      analytics.sessionId = createHash("sha1").update(fallbackIdentity).digest("hex").slice(0, 32);
    }
    for (const day of activeDays) {
      const bucket = getDay(day);
      bucket.sessions = 1;
    }
    return analytics;
  });
}

async function canonicalizeCwd(analytics: SessionAnalytics): Promise<SessionAnalytics> {
  if (analytics.cwd) {
    try {
      analytics.cwd = await fs.realpath(analytics.cwd);
    } catch {
      // Keep the recorded path when it no longer exists.
    }
  }
  return analytics;
}

export async function extractSessionAnalyticsFile(
  file: string,
  options: { shouldContinue?: () => boolean } = {},
): Promise<SessionAnalytics> {
  const shouldContinue = options.shouldContinue ?? (() => true);
  const analytics = await parseSessionLines(async (onLine) => {
    const stream = createReadStream(file, { encoding: "utf8" });
    try {
      await readLinesFromStream(stream, onLine, shouldContinue);
    } finally {
      stream.destroy();
    }
  }, file, shouldContinue);
  return canonicalizeCwd(analytics);
}

async function runCapture(command: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { if (stderr.length < 2000) stderr += chunk; });
    child.once("error", (error) => reject(new Error(`failed to run ${command}: ${error.message}`)));
    child.once("close", (code) => {
      if (code === 0) resolvePromise(stdout);
      else reject(new Error(`${command} exited with code ${code ?? "unknown"}${stderr.trim() ? `: ${stderr.trim()}` : ""}`));
    });
  });
}

async function listArchiveEntries(archivePath: string): Promise<string[]> {
  const output = await runCapture("unzip", ["-Z1", resolve(archivePath)]);
  return output.split("\n").map((line) => line.trim()).filter(Boolean);
}

async function readArchiveSessionLines(
  archivePath: string,
  onLine: (line: string) => void,
  shouldContinue: () => boolean,
): Promise<void> {
  const entries = await listArchiveEntries(archivePath);
  const entry = entries.find((name) => name.endsWith(".jsonl")) ?? entries[0];
  if (!entry) throw new Error("archive contains no session file");
  const child = spawn("unzip", ["-p", resolve(archivePath), entry], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { if (stderr.length < 2000) stderr += chunk; });
  const exitPromise = new Promise<number>((resolvePromise, reject) => {
    child.once("error", (error) => reject(new Error(`failed to run unzip: ${error.message}`)));
    child.once("close", (code) => resolvePromise(code ?? -1));
  });
  let readError: unknown;
  try {
    await readLinesFromStream(child.stdout, onLine, shouldContinue);
  } catch (error) {
    readError = error;
    child.kill();
  }
  let code: number;
  try {
    code = await exitPromise;
  } catch (error) {
    if (readError) throw readError;
    throw error;
  }
  if (readError) throw readError;
  if (code !== 0) throw new Error(`unzip exited with code ${code}${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
}

export async function extractSessionAnalyticsArchive(
  archivePath: string,
  options: { shouldContinue?: () => boolean } = {},
): Promise<SessionAnalytics> {
  const shouldContinue = options.shouldContinue ?? (() => true);
  const analytics = await parseSessionLines(
    (onLine) => readArchiveSessionLines(archivePath, onLine, shouldContinue),
    archivePath,
    shouldContinue,
  );
  return canonicalizeCwd(analytics);
}

// ---------------------------------------------------------------------------
// Archive metadata and disposable stats cache
// ---------------------------------------------------------------------------

export function archiveMetadataPath(archivePath: string): string {
  return `${archivePath}.meta.json`;
}

export function statsCachePath(paths: SessionKitPaths): string {
  return join(paths.agentDir, "session-kit-stats-cache.json");
}

async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${++tempCounter}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
    await fs.rename(temporary, path);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

function isEnvelope(value: unknown): value is StatsEnvelope {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StatsEnvelope>;
  return candidate.statsVersion === STATS_VERSION
    && typeof candidate.sourceMtimeMs === "number"
    && typeof candidate.sourceSize === "number"
    && Boolean(candidate.analytics)
    && (candidate.analytics as SessionAnalytics).statsVersion === STATS_VERSION;
}

async function readEnvelope(path: string): Promise<StatsEnvelope | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(path, "utf8"));
    return isEnvelope(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function writeArchiveMetadataFromSource(sourceFile: string, archivePath: string): Promise<void> {
  const analytics = await extractSessionAnalyticsFile(sourceFile);
  const stat = await fs.stat(archivePath);
  const envelope: StatsEnvelope = {
    statsVersion: STATS_VERSION,
    sourceMtimeMs: stat.mtimeMs,
    sourceSize: stat.size,
    analytics,
  };
  await writeJsonAtomic(archiveMetadataPath(archivePath), envelope);
}

async function readArchiveAnalytics(
  archivePath: string,
  archiveStat: { mtimeMs: number; size: number },
  options: { shouldContinue?: () => boolean },
): Promise<{ analytics: SessionAnalytics; backfilled: boolean }> {
  const metadataPath = archiveMetadataPath(archivePath);
  const envelope = await readEnvelope(metadataPath);
  if (envelope && envelope.sourceMtimeMs === archiveStat.mtimeMs && envelope.sourceSize === archiveStat.size) {
    return { analytics: envelope.analytics, backfilled: false };
  }
  const analytics = await extractSessionAnalyticsArchive(archivePath, options);
  const next: StatsEnvelope = {
    statsVersion: STATS_VERSION,
    sourceMtimeMs: archiveStat.mtimeMs,
    sourceSize: archiveStat.size,
    analytics,
  };
  await writeJsonAtomic(metadataPath, next).catch(() => undefined);
  return { analytics, backfilled: true };
}

type FileCandidate = { path: string; kind: "jsonl" | "archive" };

async function listStatsFiles(directory: string, warnings: string[]): Promise<string[]> {
  const files: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== "ENOENT") warnings.push(`Could not read ${directory}: ${error instanceof Error ? error.message : String(error)}`);
    return files;
  }
  const nested = entries.filter((entry) => entry.isDirectory()).map((entry) => listStatsFiles(join(directory, entry.name), warnings));
  for (const entry of entries) {
    if (entry.isFile() && (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zip"))) {
      files.push(join(directory, entry.name));
    }
  }
  for (const found of await Promise.all(nested)) files.push(...found);
  return files;
}

function betterCandidate(candidate: ScannedSession, existing: ScannedSession): boolean {
  if (candidate.kind !== existing.kind) return candidate.kind === "jsonl";
  if (candidate.mtimeMs !== existing.mtimeMs) return candidate.mtimeMs > existing.mtimeMs;
  return candidate.path < existing.path;
}

export async function scanSessionStats(options: ScanStatsOptions): Promise<ScanStatsResult> {
  const shouldContinue = options.shouldContinue ?? (() => true);
  const warnings: string[] = [];
  const allFiles = await listStatsFiles(options.paths.sessionDir, warnings);
  allFiles.sort();
  const jsonlPaths = allFiles.filter((path) => path.endsWith(".jsonl"));
  const jsonlSet = new Set(jsonlPaths);
  const candidates: FileCandidate[] = jsonlPaths.map((path) => ({ path, kind: "jsonl" as const }));
  for (const archive of allFiles.filter((path) => path.endsWith(".jsonl.zip"))) {
    // A restored session has both the zip and the uncompressed JSONL. Prefer the JSONL.
    if (jsonlSet.has(archive.slice(0, -4))) continue;
    candidates.push({ path: archive, kind: "archive" });
  }

  const totalFiles = candidates.length;
  const result: ScanStatsResult = {
    sessions: [],
    cancelled: false,
    skippedFiles: 0,
    warnings,
    totalFiles,
    cacheHits: 0,
    backfilledArchives: 0,
  };
  options.onProgress?.(0, totalFiles);

  let cacheEntries: Record<string, StatsEnvelope> = {};
  const cacheFile = statsCachePath(options.paths);
  if (options.useCache !== false) {
    try {
      const parsed = JSON.parse(await fs.readFile(cacheFile, "utf8")) as { statsVersion?: number; entries?: Record<string, StatsEnvelope> };
      if (parsed.statsVersion === STATS_VERSION && parsed.entries && typeof parsed.entries === "object") {
        cacheEntries = parsed.entries;
      }
    } catch {
      // Disposable cache; ignore missing or corrupt cache.
    }
  }
  const nextCache: Record<string, StatsEnvelope> = {};

  for (let index = 0; index < candidates.length; index++) {
    if (!shouldContinue()) {
      result.cancelled = true;
      return result;
    }
    const candidate = candidates[index];
    try {
      const stat = await fs.stat(candidate.path);
      if (candidate.kind === "jsonl") {
        let analytics: SessionAnalytics | undefined;
        const cached = cacheEntries[candidate.path];
        if (cached && cached.sourceMtimeMs === stat.mtimeMs && cached.sourceSize === stat.size) {
          analytics = cached.analytics;
          result.cacheHits += 1;
        } else {
          analytics = await extractSessionAnalyticsFile(candidate.path, { shouldContinue });
        }
        result.sessions.push({ analytics, path: candidate.path, kind: "jsonl", mtimeMs: stat.mtimeMs, size: stat.size });
        nextCache[candidate.path] = {
          statsVersion: STATS_VERSION,
          sourceMtimeMs: stat.mtimeMs,
          sourceSize: stat.size,
          analytics,
        };
      } else {
        const loaded = await readArchiveAnalytics(candidate.path, stat, { shouldContinue });
        if (loaded.backfilled) result.backfilledArchives += 1;
        result.sessions.push({
          analytics: loaded.analytics,
          path: candidate.path,
          kind: "archive",
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        });
      }
    } catch (error) {
      if (error instanceof StatsCancelledError) {
        result.cancelled = true;
        return result;
      }
      result.skippedFiles += 1;
      if (result.warnings.length < 20) {
        result.warnings.push(`${candidate.path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    options.onProgress?.(index + 1, totalFiles);
  }

  const deduped = new Map<string, ScannedSession>();
  for (const session of result.sessions) {
    const existing = deduped.get(session.analytics.sessionId);
    if (!existing || betterCandidate(session, existing)) deduped.set(session.analytics.sessionId, session);
  }
  result.sessions = [...deduped.values()].sort((a, b) => a.path.localeCompare(b.path));

  if (options.useCache !== false) {
    await writeJsonAtomic(cacheFile, { statsVersion: STATS_VERSION, entries: nextCache }).catch(() => undefined);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

function emptyTotals(): AggregateTotals {
  return { ...emptyBase(), sessions: 0 };
}

function emptyHistorical(): HistoricalTotals {
  return emptyBase();
}

function matchesProject(session: ScannedSession, projectCwd?: string | null): boolean {
  if (!projectCwd) return true;
  if (!session.analytics.cwd) return false;
  return resolve(session.analytics.cwd) === resolve(projectCwd);
}

function metricValueFromTotal(metrics: Pick<BaseMetrics, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "cost">, metric: TimelineMetric): number {
  switch (metric) {
    case "tokens": return totalTokens(metrics);
    case "inputTokens": return metrics.inputTokens;
    case "outputTokens": return metrics.outputTokens;
    case "cacheTokens": return metrics.cacheReadTokens + metrics.cacheWriteTokens;
    case "cost": return metrics.cost;
    default: return 0;
  }
}

type GroupAccumulator = {
  key: string;
  label: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
  prompts: number;
  toolCalls: number;
  sessions: Set<string>;
};

function accFor(map: Map<string, GroupAccumulator>, key: string, label: string): GroupAccumulator {
  let acc = map.get(key);
  if (!acc) {
    acc = {
      key,
      label,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cost: 0,
      prompts: 0,
      toolCalls: 0,
      sessions: new Set(),
    };
    map.set(key, acc);
  }
  return acc;
}

function finalizeBreakdown(map: Map<string, GroupAccumulator>, totalTokenCount: number): BreakdownRow[] {
  return [...map.values()].map((acc) => ({
    key: acc.key,
    label: acc.label,
    tokens: acc.inputTokens + acc.outputTokens + acc.cacheReadTokens + acc.cacheWriteTokens,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    cost: acc.cost,
    prompts: acc.prompts,
    toolCalls: acc.toolCalls,
    sessions: acc.sessions.size,
    share: totalTokenCount > 0 ? (acc.inputTokens + acc.outputTokens + acc.cacheReadTokens + acc.cacheWriteTokens) / totalTokenCount : 0,
  })).sort((a, b) => (b.tokens - a.tokens) || (b.cost - a.cost) || a.label.localeCompare(b.label));
}

export function aggregatePeriod(
  sessions: ScannedSession[],
  options: { fromDay: string; toDay: string; projectCwd?: string | null },
): PeriodStats {
  const totals = emptyTotals();
  const daily: Record<string, DayMetrics> = {};
  const historical = emptyHistorical();
  const historicalDaily: Record<string, BaseMetrics> = {};
  const modelMap = new Map<string, GroupAccumulator>();
  const providerMap = new Map<string, GroupAccumulator>();
  const projectMap = new Map<string, GroupAccumulator>();
  const rangeSessionIds = new Set<string>();
  const importedIds = new Set<string>();
  let longestSessionMs = 0;

  const mergeCell = (acc: GroupAccumulator, cell: BucketCell, sessionId: string): void => {
    acc.inputTokens += cell.inputTokens;
    acc.outputTokens += cell.outputTokens;
    acc.cacheReadTokens += cell.cacheReadTokens;
    acc.cacheWriteTokens += cell.cacheWriteTokens;
    acc.cost += cell.cost;
    acc.toolCalls += cell.toolCalls;
    acc.prompts += cell.prompts;
    acc.sessions.add(sessionId);
  };

  for (const session of sessions) {
    if (!matchesProject(session, options.projectCwd)) continue;
    const { analytics } = session;
    let sessionActive = false;
    let sessionFirstMs: number | undefined;
    let sessionLastMs: number | undefined;
    for (const [day, bucket] of Object.entries(analytics.days)) {
      if (day < options.fromDay || day > options.toDay) continue;
      if (bucket.sessions === 0 && bucket.prompts === 0 && bucket.toolCalls === 0 && bucket.usageRecords === 0) continue;
      sessionActive = true;
      if (bucket.firstEventMs !== undefined && (sessionFirstMs === undefined || bucket.firstEventMs < sessionFirstMs)) {
        sessionFirstMs = bucket.firstEventMs;
      }
      if (bucket.lastEventMs !== undefined && (sessionLastMs === undefined || bucket.lastEventMs > sessionLastMs)) {
        sessionLastMs = bucket.lastEventMs;
      }
      const target = daily[day] ?? (daily[day] = { ...emptyBase(), sessions: 0 });
      target.sessions += bucket.sessions;
      target.prompts += bucket.prompts;
      target.toolCalls += bucket.toolCalls;
      target.inputTokens += bucket.inputTokens;
      target.outputTokens += bucket.outputTokens;
      target.cacheReadTokens += bucket.cacheReadTokens;
      target.cacheWriteTokens += bucket.cacheWriteTokens;
      target.cost += bucket.cost;
      target.usageRecords += bucket.usageRecords;
      target.costRecords += bucket.costRecords;
      target.missingUsage += bucket.missingUsage;

      totals.prompts += bucket.prompts;
      totals.toolCalls += bucket.toolCalls;
      totals.inputTokens += bucket.inputTokens;
      totals.outputTokens += bucket.outputTokens;
      totals.cacheReadTokens += bucket.cacheReadTokens;
      totals.cacheWriteTokens += bucket.cacheWriteTokens;
      totals.cost += bucket.cost;
      totals.usageRecords += bucket.usageRecords;
      totals.costRecords += bucket.costRecords;
      totals.missingUsage += bucket.missingUsage;

      for (const [key, cell] of Object.entries(bucket.models)) {
        mergeCell(accFor(modelMap, key, key), cell, analytics.sessionId);
      }
      for (const [key, cell] of Object.entries(bucket.providers)) {
        mergeCell(accFor(providerMap, key, key), cell, analytics.sessionId);
      }
      const projectKey = analytics.cwd || "";
      const projectAcc = accFor(projectMap, projectKey, projectLabel(projectKey));
      projectAcc.inputTokens += bucket.inputTokens;
      projectAcc.outputTokens += bucket.outputTokens;
      projectAcc.cacheReadTokens += bucket.cacheReadTokens;
      projectAcc.cacheWriteTokens += bucket.cacheWriteTokens;
      projectAcc.cost += bucket.cost;
      projectAcc.prompts += bucket.prompts;
      projectAcc.toolCalls += bucket.toolCalls;
      projectAcc.sessions.add(analytics.sessionId);
    }
    for (const [day, bucket] of Object.entries(analytics.historicalDays)) {
      if (day < options.fromDay || day > options.toDay) continue;
      const hTarget = historicalDaily[day] ?? (historicalDaily[day] = emptyBase());
      hTarget.prompts += bucket.prompts;
      hTarget.toolCalls += bucket.toolCalls;
      hTarget.inputTokens += bucket.inputTokens;
      hTarget.outputTokens += bucket.outputTokens;
      hTarget.cacheReadTokens += bucket.cacheReadTokens;
      hTarget.cacheWriteTokens += bucket.cacheWriteTokens;
      hTarget.cost += bucket.cost;
      hTarget.usageRecords += bucket.usageRecords;
      hTarget.costRecords += bucket.costRecords;
      hTarget.missingUsage += bucket.missingUsage;
      historical.prompts += bucket.prompts;
      historical.toolCalls += bucket.toolCalls;
      historical.inputTokens += bucket.inputTokens;
      historical.outputTokens += bucket.outputTokens;
      historical.cacheReadTokens += bucket.cacheReadTokens;
      historical.cacheWriteTokens += bucket.cacheWriteTokens;
      historical.cost += bucket.cost;
      historical.usageRecords += bucket.usageRecords;
      historical.costRecords += bucket.costRecords;
      historical.missingUsage += bucket.missingUsage;
    }
    if (sessionActive) {
      rangeSessionIds.add(analytics.sessionId);
      if (analytics.imported) importedIds.add(analytics.sessionId);
      if (sessionFirstMs !== undefined && sessionLastMs !== undefined) {
        longestSessionMs = Math.max(longestSessionMs, Math.max(0, sessionLastMs - sessionFirstMs));
      }
    }
  }
  totals.sessions = rangeSessionIds.size;
  const totalT = totalTokens(totals);

  let longestStreakDays = 0;
  let currentStreak = 0;
  let peakDayTokens = 0;
  let busiestDaySessions = 0;
  for (const day of daysInRange(options.fromDay, options.toDay)) {
    const dayStats = daily[day];
    if (dayStats && dayStats.sessions > 0) {
      currentStreak += 1;
      longestStreakDays = Math.max(longestStreakDays, currentStreak);
    } else {
      currentStreak = 0;
    }
    if (dayStats) {
      peakDayTokens = Math.max(peakDayTokens, totalTokens(dayStats));
      busiestDaySessions = Math.max(busiestDaySessions, dayStats.sessions);
    }
  }

  return {
    fromDay: options.fromDay,
    toDay: options.toDay,
    totals,
    longestStreakDays,
    longestSessionMs,
    peakDayTokens,
    busiestDaySessions,
    daily,
    historical,
    historicalDaily,
    models: finalizeBreakdown(modelMap, totalT),
    providers: finalizeBreakdown(providerMap, totalT),
    projects: finalizeBreakdown(projectMap, totalT),
    importedSessions: importedIds.size,
  };
}

export function createDemoStatsScan(today: string = localDateKey(Date.now())): ScanStatsResult {
  let state = 0x5eed1234;
  for (let index = 0; index < today.length; index++) {
    state = (Math.imul(state, 31) + today.charCodeAt(index)) >>> 0;
  }
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const projects = [
    "pi-session-manager",
    "api-gateway",
    "dashboard",
    "billing-service",
    "mobile-app",
    "design-system",
    "data-pipeline",
    "docs-site",
    "auth-service",
  ];
  const models: Array<{ model: string; provider: string }> = [
    { model: "claude-sonnet-4.5", provider: "anthropic" },
    { model: "gpt-5-codex", provider: "openai-codex" },
    { model: "deepseek-v4.1-flash", provider: "opencode-go" },
    { model: "gemini-2.5-pro", provider: "google" },
  ];
  const sessions: ScannedSession[] = [];
  let sessionIndex = 0;
  const dayCount = 365;
  const vacationWindows = [
    { start: 85, end: 98 },
    { start: 230, end: 243 },
  ];
  const isVacation = (offset: number): boolean =>
    vacationWindows.some((window) => offset >= window.start && offset <= window.end);
  for (let offset = dayCount - 1; offset >= 0; offset--) {
    if (isVacation(offset)) continue;
    const day = addDays(today, -offset);
    const date = parseDayKey(day);
    const weekday = date.getDay();
    const recent = offset < 12;
    const weekend = weekday === 0 || weekday === 6;
    const active = recent || random() < (weekend ? 0.18 : 0.86);
    if (!active) continue;
    const sessionCount = weekend
      ? 1
      : recent
        ? 2 + Math.floor(random() * 3)
        : 1 + Math.floor(random() * 3) + (random() < 0.18 ? 1 : 0);
    const dayStartMs = date.getTime();
    for (let session = 0; session < sessionCount; session++) {
      const project = projects[Math.floor(random() * projects.length)];
      const selectedModel = models[Math.floor(random() * models.length)];
      const magnitude = weekend
        ? 0.04 + Math.pow(random(), 2) * 0.36
        : 0.12 + Math.pow(random(), 2.1) * 2.4;
      const inputTokens = Math.round(120_000 * magnitude * (0.75 + random() * 0.7));
      const cacheReadTokens = Math.round(inputTokens * (0.55 + random() * 0.3));
      const outputTokens = Math.round(inputTokens * (0.08 + random() * 0.08));
      const cacheWriteTokens = Math.round(inputTokens * (0.015 + random() * 0.03));
      const prompts = weekend
        ? Math.max(1, Math.round(1 + random() * 2))
        : Math.max(1, Math.round(1 + random() * 4 + magnitude * 2));
      const toolCalls = Math.floor(prompts * (0.7 + random() * 2.2));
      const startMinute = 8 * 60 + Math.floor(random() * 11 * 60);
      const durationMinutes = 12 + Math.floor(random() * 230);
      const firstEventMs = dayStartMs + startMinute * 60_000;
      const lastEventMs = firstEventMs + durationMinutes * 60_000;
      const cell: BucketCell = {
        prompts,
        toolCalls,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cost: 0,
      };
      const bucket: DayBucket = {
        sessions: 1,
        prompts,
        toolCalls,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cost: 0,
        usageRecords: 1,
        costRecords: 0,
        missingUsage: 0,
        models: { [selectedModel.model]: cell },
        providers: { [selectedModel.provider]: cell },
        firstEventMs,
        lastEventMs,
      };
      const sessionId = `demo-session-${sessionIndex}`;
      const analytics: SessionAnalytics = {
        statsVersion: STATS_VERSION,
        sessionId,
        headerTimestamp: new Date(firstEventMs).toISOString(),
        headerTimestampMs: firstEventMs,
        cwd: `/Users/demo/Projects/${project}`,
        imported: false,
        sessionVersion: 3,
        days: { [day]: bucket },
        historicalDays: {},
        malformedLines: 0,
        undatedEvents: 0,
      };
      sessions.push({
        analytics,
        path: `demo://${sessionId}`,
        kind: "jsonl",
        mtimeMs: lastEventMs,
        size: 4_096 + Math.floor(random() * 20_000),
      });
      sessionIndex++;
    }
  }
  return {
    sessions,
    cancelled: false,
    skippedFiles: 0,
    warnings: [],
    totalFiles: sessions.length,
    cacheHits: 0,
    backfilledArchives: 0,
  };
}

export function bucketDaysForRange(rangeDays: 30 | 90 | 365): number {
  return rangeDays === 365 ? 7 : rangeDays === 90 ? 3 : 1;
}

export function buildTimelineBuckets(
  sessions: ScannedSession[],
  options: {
    fromDay: string;
    toDay: string;
    bucketDays: number;
    metric: TimelineMetric;
    projectCwd?: string | null;
  },
): TimelineBucket[] {
  const buckets: TimelineBucket[] = [];
  let cursor = options.fromDay;
  while (cursor <= options.toDay) {
    const endCandidate = addDays(cursor, options.bucketDays - 1);
    const toDay = endCandidate > options.toDay ? options.toDay : endCandidate;
    buckets.push({ fromDay: cursor, toDay, value: 0 });
    cursor = addDays(toDay, 1);
  }

  const dayToBucket = new Map<string, number>();
  for (let index = 0; index < buckets.length; index++) {
    for (const day of daysInRange(buckets[index].fromDay, buckets[index].toDay)) {
      dayToBucket.set(day, index);
    }
  }
  const filtered = sessions.filter((session) => matchesProject(session, options.projectCwd));

  if (options.metric === "sessions") {
    const sets = buckets.map(() => new Set<string>());
    for (const session of filtered) {
      for (const day of Object.keys(session.analytics.days)) {
        const index = dayToBucket.get(day);
        if (index !== undefined) sets[index].add(session.analytics.sessionId);
      }
    }
    for (let index = 0; index < buckets.length; index++) buckets[index].value = sets[index].size;
    return buckets;
  }

  for (const session of filtered) {
    for (const [day, bucket] of Object.entries(session.analytics.days)) {
      const index = dayToBucket.get(day);
      if (index === undefined) continue;
      if (options.metric === "prompts") buckets[index].value += bucket.prompts;
      else if (options.metric === "toolCalls") buckets[index].value += bucket.toolCalls;
      else buckets[index].value += metricValueFromTotal(bucket, options.metric);
    }
  }
  return buckets;
}

export { DAY_MS };
