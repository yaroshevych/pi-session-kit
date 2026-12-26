import { mkdtemp, mkdir, writeFile, utimes, readFile, rm, readdir, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitPaths, sessionDirectoryForCwd, type SessionKitPaths } from "../session-core.ts";

export type PiSessionOptions = {
  cwd: string;
  name?: string;
  mtime?: Date;
  content?: string;
};

export type ExternalSessionOptions = {
  cwd: string;
  name?: string;
  mtime?: Date;
  lines?: unknown[];
};

export type Sandbox = {
  root: string;
  home: string;
  workDir: string;
  paths: SessionKitPaths;
  cleanup(): Promise<void>;
  sessionDirFor(cwd: string): string;
  writePiSession(options: PiSessionOptions): Promise<string>;
  writeClaudeSession(options: ExternalSessionOptions): Promise<string>;
  writeCodexSession(options: ExternalSessionOptions): Promise<string>;
  setMtime(file: string, date: Date): Promise<void>;
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  list(dir: string): Promise<string[]>;
};

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_TIME = "2026-01-01T00:00:00.000Z";

/** Build one isolated synthetic home tree for a single test. */
export async function createSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "session-kit-test-"));
  const home = join(root, "home");
  const workDir = join(root, "work");
  const paths = kitPaths(home, {});
  await mkdir(workDir, { recursive: true });
  await mkdir(paths.sessionDir, { recursive: true });
  await mkdir(paths.claudeDir, { recursive: true });
  await mkdir(paths.codexDir, { recursive: true });

  async function setMtime(file: string, date: Date): Promise<void> {
    await utimes(file, date, date);
  }

  return {
    root,
    home,
    workDir,
    paths,
    async cleanup() {
      await rm(root, { recursive: true, force: true });
    },
    setMtime,
    sessionDirFor(cwd: string) {
      return sessionDirectoryForCwd(cwd, paths);
    },
    async writePiSession({ cwd, name = "session.jsonl", mtime = new Date(), content }: PiSessionOptions) {
      const dir = sessionDirectoryForCwd(cwd, paths);
      await mkdir(dir, { recursive: true });
      const file = join(dir, name.endsWith(".jsonl") ? name : `${name}.jsonl`);
      const body = content ?? `${JSON.stringify({ type: "session", version: 3, id: name, timestamp: DEFAULT_TIME, cwd })}\n`;
      await writeFile(file, body, { mode: 0o600 });
      await setMtime(file, mtime);
      return file;
    },
    async writeClaudeSession({ cwd, name = "claude-session.jsonl", mtime = new Date(), lines }: ExternalSessionOptions) {
      const dir = join(paths.claudeDir, cwd.replace(/\//g, "-"));
      await mkdir(dir, { recursive: true });
      const file = join(dir, name.endsWith(".jsonl") ? name : `${name}.jsonl`);
      const defaultLines = [
        { type: "user", cwd, timestamp: DEFAULT_TIME, message: { role: "user", content: "hello" } },
        { type: "assistant", cwd, timestamp: DEFAULT_TIME, message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
      ];
      const body = (lines ?? defaultLines).map((line) => typeof line === "string" ? line : JSON.stringify(line)).join("\n") + "\n";
      await writeFile(file, body, { mode: 0o600 });
      await setMtime(file, mtime);
      return file;
    },
    async writeCodexSession({ cwd, name = "codex-session.jsonl", mtime = new Date(), lines }: ExternalSessionOptions) {
      const dir = join(paths.codexDir, "2026", "01", "01");
      await mkdir(dir, { recursive: true });
      const file = join(dir, name.endsWith(".jsonl") ? name : `${name}.jsonl`);
      const defaultLines = [
        { type: "session_meta", payload: { cwd } },
        { type: "response_item", timestamp: DEFAULT_TIME, payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] } },
        { type: "response_item", timestamp: DEFAULT_TIME, payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] } },
      ];
      const body = (lines ?? defaultLines).map((line) => typeof line === "string" ? line : JSON.stringify(line)).join("\n") + "\n";
      await writeFile(file, body, { mode: 0o600 });
      await setMtime(file, mtime);
      return file;
    },
    async exists(path: string) {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    read(path: string) {
      return readFile(path, "utf8");
    },
    async list(dir: string) {
      return (await readdir(dir)).sort();
    },
  };
}

export { HOUR_MS };
