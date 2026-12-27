import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, basename, resolve, relative, sep, isAbsolute } from "node:path";
import { writeArchiveMetadataFromSource } from "./session-analytics.ts";

export const DEFAULT_ARCHIVE_AGE_DAYS = 7;

export type Config = { autoArchive: boolean; archiveAgeDays: number; lastArchiveAt?: number };

export type SessionKitPaths = {
  home: string;
  agentDir: string;
  sessionDir: string;
  configFile: string;
  claudeDir: string;
  codexDir: string;
};

export const defaultConfig: Config = { autoArchive: false, archiveAgeDays: DEFAULT_ARCHIVE_AGE_DAYS };

const warned = new Set<string>();
let tempCounter = 0;
const configQueues = new Map<string, Promise<unknown>>();

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

function queueConfigWrite<T>(configFile: string, action: () => Promise<T>): Promise<T> {
  const previous = configQueues.get(configFile) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(action);
  configQueues.set(configFile, next);
  return next.finally(() => {
    if (configQueues.get(configFile) === next) configQueues.delete(configFile);
  });
}

export function kitPaths(home = homedir(), env: Record<string, string | undefined> = process.env): SessionKitPaths {
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent");
  const sessionDir = env.PI_CODING_AGENT_SESSION_DIR?.trim() || join(agentDir, "sessions");
  return {
    home,
    agentDir,
    sessionDir,
    configFile: join(agentDir, "session-kit.json"),
    claudeDir: join(home, ".claude", "projects"),
    codexDir: join(home, ".codex", "sessions"),
  };
}

export async function readConfig(paths: SessionKitPaths = kitPaths()): Promise<Config> {
  let raw: string;
  try {
    raw = await fs.readFile(paths.configFile, "utf8");
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== "ENOENT") {
      warnOnce(`config-read:${paths.configFile}`, `[session-kit] could not read config ${paths.configFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ...defaultConfig };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<Config>;
    const archiveAgeDays = typeof parsed.archiveAgeDays === "number" && Number.isFinite(parsed.archiveAgeDays)
      ? Math.max(1, Math.min(3650, Math.floor(parsed.archiveAgeDays)))
      : DEFAULT_ARCHIVE_AGE_DAYS;
    const lastArchiveAt = typeof parsed.lastArchiveAt === "number" && Number.isFinite(parsed.lastArchiveAt)
      ? parsed.lastArchiveAt
      : undefined;
    return { autoArchive: parsed.autoArchive === true, archiveAgeDays, lastArchiveAt };
  } catch (error) {
    warnOnce(`config-parse:${paths.configFile}`, `[session-kit] ignored invalid config ${paths.configFile}: ${error instanceof Error ? error.message : String(error)}`);
    return { ...defaultConfig };
  }
}

async function writeConfigFile(config: Config, paths: SessionKitPaths): Promise<void> {
  await fs.mkdir(paths.agentDir, { recursive: true });
  const temporary = `${paths.configFile}.${process.pid}.${++tempCounter}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, paths.configFile);
}

export function writeConfig(config: Config, paths: SessionKitPaths = kitPaths()): Promise<void> {
  return queueConfigWrite(paths.configFile, () => writeConfigFile(config, paths));
}

export function updateConfig(
  paths: SessionKitPaths,
  mutate: (current: Config) => Config,
): Promise<Config> {
  return queueConfigWrite(paths.configFile, async () => {
    const current = await readConfig(paths);
    const next = mutate(current);
    await writeConfigFile(next, paths);
    return next;
  });
}

export async function findSessionFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== "ENOENT") {
      warnOnce(`readdir:${directory}`, `[session-kit] could not read session folder ${directory}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return files;
  }

  const nested = entries.filter((entry) => entry.isDirectory()).map((entry) => findSessionFiles(join(directory, entry.name)));
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(join(directory, entry.name));
  }
  for (const found of await Promise.all(nested)) files.push(...found);
  return files;
}

export async function unzipFile(archive: string, destinationDir: string): Promise<void> {
  const archivePath = resolve(archive);
  const destination = resolve(destinationDir);
  return new Promise((resolvePromise, reject) => {
    const child = spawn("unzip", ["-q", "-n", "-d", destination, "--", archivePath], { stdio: "ignore" });
    child.once("error", (error) => reject(new Error(`failed to run unzip: ${error.message}. Install the zip and unzip command-line tools.`)));
    child.once("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`unzip exited with code ${code ?? "unknown"}`));
    });
  });
}

export async function zipFile(file: string): Promise<void> {
  const absoluteFile = resolve(file);
  const archive = `${absoluteFile}.zip`;
  const temporaryArchive = `${archive}.${process.pid}.${++tempCounter}.tmp`;
  try {
    await new Promise<void>((resolvePromise, reject) => {
      const child = spawn("zip", ["-q", "-9", "-j", temporaryArchive, absoluteFile], { stdio: "ignore" });
      child.once("error", (error) => reject(new Error(`failed to run zip: ${error.message}. Install the zip and unzip command-line tools.`)));
      child.once("exit", (code) => {
        if (code === 0) resolvePromise();
        else reject(new Error(`zip exited with code ${code ?? "unknown"}`));
      });
    });
    await fs.rename(temporaryArchive, archive);
  } catch (error) {
    await fs.rm(temporaryArchive, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function sessionDirectoryForCwd(cwd: string, paths: SessionKitPaths = kitPaths()): string {
  const safe = `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(paths.sessionDir, safe);
}

export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (!part || typeof part !== "object") return "";
    const item = part as { type?: string; text?: unknown };
    return typeof item.text === "string" && ["text", "input_text", "output_text"].includes(item.type ?? "") ? item.text : "";
  }).filter(Boolean).join("\n");
}

export function entryId(source: string, index: number): string {
  return createHash("sha1").update(`${source}:${index}`).digest("hex").slice(0, 8);
}

export type ImportedMessageUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export function piSessionJsonl(
  source: string,
  cwd: string,
  timestamp: string,
  messages: Array<{ role: "user" | "assistant"; text: string; timestamp: string; usage?: ImportedMessageUsage }>,
): string {
  const sessionId = createHash("sha1").update(source).digest("hex").slice(0, 32);
  const header = { type: "session", version: 3, id: sessionId, timestamp, cwd };
  let parentId: string | null = null;
  const entries = messages.map((message, index) => {
    const id = entryId(source, index);
    const usage = message.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    const value = message.role === "assistant"
      ? {
          role: "assistant",
          content: [{ type: "text", text: message.text }],
          api: "imported",
          provider: "imported",
          model: "imported",
          usage: {
            input: usage.input,
            output: usage.output,
            cacheRead: usage.cacheRead,
            cacheWrite: usage.cacheWrite,
            totalTokens,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.parse(message.timestamp) || Date.now(),
        }
      : { role: "user", content: message.text, timestamp: Date.parse(message.timestamp) || Date.now() };
    const entry = { type: "message", id, parentId, timestamp: message.timestamp, message: value };
    parentId = id;
    return entry;
  });
  return [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function cwdFromClaudeProject(file: string, paths: SessionKitPaths): string | undefined {
  const rel = relative(paths.claudeDir, file);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  const projectDir = rel.split(sep)[0];
  if (!projectDir.startsWith("-")) return undefined;
  return projectDir.replace(/-/g, "/");
}

export async function convertExternalSession(
  file: string,
  sourceType: "claude" | "codex",
  paths: SessionKitPaths = kitPaths(),
): Promise<string | undefined> {
  const raw = await fs.readFile(file, "utf8");
  const sourceStat = await fs.stat(file);
  const messages: Array<{ role: "user" | "assistant"; text: string; timestamp: string; usage?: ImportedMessageUsage }> = [];
  let cwd: string | undefined;
  let firstTimestamp = new Date(sourceStat.mtimeMs).toISOString();
  let pendingCodexUsage: ImportedMessageUsage | undefined;
  let lastCodexTotal: { input: number; cached: number; output: number } | undefined;
  const finiteNonNegative = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  const addCodexUsage = (usage: ImportedMessageUsage): void => {
    if (!pendingCodexUsage) {
      pendingCodexUsage = usage;
      return;
    }
    pendingCodexUsage = {
      input: pendingCodexUsage.input + usage.input,
      output: pendingCodexUsage.output + usage.output,
      cacheRead: pendingCodexUsage.cacheRead + usage.cacheRead,
      cacheWrite: pendingCodexUsage.cacheWrite + usage.cacheWrite,
    };
  };
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line) as any;
      const timestamp = typeof item.timestamp === "string" ? item.timestamp : firstTimestamp;
      if (sourceType === "claude") {
        if (typeof item.cwd === "string") cwd = item.cwd;
        if (item.type !== "user" && item.type !== "assistant") continue;
        if (item.isMeta || item.isSidechain) continue;
        const text = textFromContent(item.message?.content);
        if (text.trim()) messages.push({ role: item.type, text, timestamp });
      } else {
        if (item.type === "session_meta" && typeof item.payload?.cwd === "string") {
          cwd = item.payload.cwd;
          continue;
        }
        if (item.type === "event_msg" && item.payload?.type === "token_count") {
          const totals = item.payload.info?.total_token_usage;
          if (totals && typeof totals === "object") {
            const input = finiteNonNegative(totals.input_tokens) ?? 0;
            const cached = Math.min(finiteNonNegative(totals.cached_input_tokens) ?? 0, input);
            const output = finiteNonNegative(totals.output_tokens) ?? 0;
            const previous = lastCodexTotal
              && input >= lastCodexTotal.input
              && cached >= lastCodexTotal.cached
              && output >= lastCodexTotal.output
              ? lastCodexTotal
              : { input: 0, cached: 0, output: 0 };
            const deltaInput = input - previous.input;
            const deltaCached = cached - previous.cached;
            const deltaOutput = output - previous.output;
            lastCodexTotal = { input, cached, output };
            const cacheRead = Math.min(deltaCached, deltaInput);
            const uncachedInput = deltaInput - cacheRead;
            if (uncachedInput > 0 || deltaOutput > 0 || cacheRead > 0) {
              addCodexUsage({
                input: uncachedInput,
                output: deltaOutput,
                cacheRead,
                cacheWrite: 0,
              });
            }
          }
          continue;
        }
        const payload = item.type === "response_item" ? item.payload : undefined;
        if (payload?.type !== "message" || (payload.role !== "user" && payload.role !== "assistant")) continue;
        const text = textFromContent(payload.content);
        if (!text.trim()) continue;
        if (payload.role === "assistant" && pendingCodexUsage) {
          messages.push({ role: payload.role, text, timestamp, usage: pendingCodexUsage });
          pendingCodexUsage = undefined;
        } else {
          messages.push({ role: payload.role, text, timestamp });
        }
      }
    } catch {
      // Ignore malformed or partially-written lines.
    }
  }
  if (pendingCodexUsage) {
    const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
    if (lastAssistant) {
      const existing = lastAssistant.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      lastAssistant.usage = {
        input: existing.input + pendingCodexUsage.input,
        output: existing.output + pendingCodexUsage.output,
        cacheRead: existing.cacheRead + pendingCodexUsage.cacheRead,
        cacheWrite: existing.cacheWrite + pendingCodexUsage.cacheWrite,
      };
    }
  }
  if (messages.length === 0) return undefined;
  if (!cwd && sourceType === "claude") cwd = cwdFromClaudeProject(file, paths);
  if (!cwd) {
    warnOnce(`no-cwd:${file}`, `[session-kit] import skipped: no working directory in ${file}`);
    return undefined;
  }
  const destinationDir = sessionDirectoryForCwd(cwd, paths);
  await fs.mkdir(destinationDir, { recursive: true });
  const base = basename(file).replace(/[^a-zA-Z0-9._-]/g, "-");
  const stem = base.endsWith(".jsonl") ? base.slice(0, -".jsonl".length) : base;
  const sourceHash = createHash("sha1").update(resolve(file)).digest("hex").slice(0, 8);
  const destination = join(destinationDir, `${sourceType}-${stem}-${sourceHash}.jsonl`);
  const legacyDestination = join(destinationDir, `${sourceType}-${base.endsWith(".jsonl") ? base : `${base}.jsonl`}`);
  const body = piSessionJsonl(file, cwd, firstTimestamp, messages);
  const legacyBody = messages.some((message) => message.usage)
    ? piSessionJsonl(file, cwd, firstTimestamp, messages.map(({ usage: _usage, ...message }) => message))
    : body;
  for (const existing of [destination, legacyDestination]) {
    try {
      await fs.access(existing);
      const existingBody = await fs.readFile(existing, "utf8").catch(() => undefined);
      if (existingBody !== undefined && existingBody === legacyBody && body !== existingBody) {
        await fs.writeFile(existing, body, { mode: 0o600 });
      }
      // Existing imports may predate timestamp preservation; refresh their mtime.
      await fs.utimes(existing, sourceStat.atime, sourceStat.mtime);
      return undefined;
    } catch {
      // This candidate does not exist.
    }
  }
  await fs.writeFile(destination, body, { mode: 0o600 });
  // Preserve source modification time so imported sessions remain archiveable.
  await fs.utimes(destination, sourceStat.atime, sourceStat.mtime);
  return destination;
}

export async function importExternalSessions(
  sourceType: "claude" | "codex",
  onProgress?: (completed: number, total: number) => void,
  paths: SessionKitPaths = kitPaths(),
  shouldContinue: () => boolean = () => true,
): Promise<{ imported: number; files: string[]; cancelled: boolean }> {
  const root = sourceType === "claude" ? paths.claudeDir : paths.codexDir;
  const files = await findSessionFiles(root);
  const imported: string[] = [];
  onProgress?.(0, files.length);
  for (let index = 0; index < files.length; index++) {
    if (!shouldContinue()) return { imported: imported.length, files: imported, cancelled: true };
    const file = files[index];
    try {
      const destination = await convertExternalSession(file, sourceType, paths);
      if (destination) imported.push(destination);
    } catch (error) {
      console.warn(`[session-kit] import failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    onProgress?.(index + 1, files.length);
  }
  return { imported: imported.length, files: imported, cancelled: false };
}

export async function unpackSessions(sessionDir: string, onProgress?: (completed: number, total: number) => void): Promise<number> {
  const archives = (await fs.readdir(sessionDir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl.zip"))
    .map((entry) => join(sessionDir, entry.name));
  const pending: string[] = [];
  for (const archive of archives) {
    try {
      await fs.access(archive.slice(0, -4));
    } catch {
      pending.push(archive);
    }
  }
  let unpacked = 0;
  onProgress?.(0, pending.length);

  for (let index = 0; index < pending.length; index++) {
    const archive = pending[index];
    const target = archive.slice(0, -4);
    try {
      await unzipFile(archive, sessionDir);
      // unzip -n leaves an existing target untouched.
      try { await fs.access(target); unpacked++; } catch { /* no session in archive */ }
    } catch (error) {
      console.warn(`[session-kit] unpack failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    onProgress?.(index + 1, pending.length);
  }
  return unpacked;
}

export async function findArchivableSessions(
  currentSession: string | undefined,
  archiveAgeDays: number,
  paths: SessionKitPaths = kitPaths(),
  now = Date.now(),
): Promise<string[]> {
  const cutoff = now - archiveAgeDays * 24 * 60 * 60 * 1000;
  const current = currentSession ? resolve(currentSession) : undefined;
  const files = await findSessionFiles(paths.sessionDir);
  const eligible: string[] = [];
  for (const file of files) {
    if (current && resolve(file) === current) continue;
    try {
      const stat = await fs.stat(file);
      if (stat.mtimeMs > cutoff) continue;
      if (await fs.access(`${file}.zip`).then(() => true).catch(() => false)) continue;
      eligible.push(file);
    } catch {
      // Ignore files that disappear during scanning.
    }
  }
  return eligible;
}

export async function countOldSessions(
  currentSession: string | undefined,
  archiveAgeDays: number,
  paths: SessionKitPaths = kitPaths(),
  now = Date.now(),
): Promise<number> {
  return (await findArchivableSessions(currentSession, archiveAgeDays, paths, now)).length;
}

export async function archiveOldSessions(
  currentSession: string | undefined,
  archiveAgeDays: number,
  onProgress?: (completed: number, total: number) => void,
  shouldContinue: () => boolean = () => true,
  paths: SessionKitPaths = kitPaths(),
  now = Date.now(),
): Promise<{ archived: number; cancelled: boolean }> {
  const files = await findArchivableSessions(currentSession, archiveAgeDays, paths, now);
  let archived = 0;
  onProgress?.(0, files.length);

  for (let index = 0; index < files.length; index++) {
    if (!shouldContinue()) return { archived, cancelled: true };
    const file = files[index];
    try {
      try {
        await fs.access(`${file}.zip`);
        // Do not overwrite an archive created after the scan.
        onProgress?.(index + 1, files.length);
        continue;
      } catch {
        // The archive does not exist; continue.
      }
      await zipFile(file);
      try {
        await writeArchiveMetadataFromSource(file, `${file}.zip`);
      } catch (error) {
        console.warn(`[session-kit] stats metadata failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      await fs.unlink(file);
      archived++;
    } catch (error) {
      console.warn(`[session-kit] archive failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    onProgress?.(index + 1, files.length);
  }

  return { archived, cancelled: false };
}
