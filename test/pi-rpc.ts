import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type PiUiRequest = {
  id: string;
  method: string;
  title?: string;
  options?: string[];
  message?: string;
  notifyType?: string;
  [key: string]: unknown;
};

export type PiRpcOptions = {
  cwd: string;
  home: string;
  agentDir: string;
  sessionDir: string;
  extensionPath: string;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Small JSONL RPC client for driving a real `pi` process in tests. */
export class PiRpc {
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 0;
  private pending = new Map<string, { resolve: (response: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private records: any[] = [];
  private uiRequests: PiUiRequest[] = [];
  private consumed = new Set<string>();
  private waiters: Array<() => void> = [];
  private exited = false;
  private exitCode: number | null = null;
  private spawnError: Error | undefined;
  stderr = "";

  constructor(options: PiRpcOptions) {
    this.child = spawn("pi", [
      "--mode", "rpc",
      "--agent-dir", options.agentDir,
      "--session-dir", options.sessionDir,
      "--no-extensions",
      "-e", options.extensionPath,
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--no-mcp",
      "--no-tools",
      "--offline",
    ], {
      cwd: options.cwd,
      env: {
        ...process.env,
        HOME: options.home,
        PI_CODING_AGENT_DIR: options.agentDir,
        PI_CODING_AGENT_SESSION_DIR: options.sessionDir,
        PI_OFFLINE: "1",
        PI_SKIP_VERSION_CHECK: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => { this.stderr += chunk; });
    this.child.on("error", (error) => {
      this.spawnError = error;
      this.exited = true;
      this.notifyAll();
    });
    this.child.on("exit", (code) => {
      this.exited = true;
      this.exitCode = code;
      this.notifyAll();
    });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let record: any;
      try {
        record = JSON.parse(line);
      } catch {
        this.records.push({ type: "unparsed", line });
        continue;
      }
      this.records.push(record);
      if (record.type === "response" && typeof record.id === "string") {
        const entry = this.pending.get(record.id);
        if (entry) {
          this.pending.delete(record.id);
          clearTimeout(entry.timer);
          entry.resolve(record);
        }
      }
      if (record.type === "extension_ui_request") {
        this.uiRequests.push(record as PiUiRequest);
      }
      this.notifyAll();
    }
  }

  private notifyAll(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private write(record: Record<string, unknown>): void {
    if (this.exited) throw new Error(`Pi process is not running: ${this.describeExit()}`);
    this.child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  private describeExit(): string {
    const code = this.exitCode === null ? "none" : String(this.exitCode);
    const spawn = this.spawnError ? ` spawn=${this.spawnError.message}` : "";
    return `exit=${code}${spawn} stderr=${JSON.stringify(this.stderr.slice(-1000))}`;
  }

  private recentRecords(): string {
    return JSON.stringify(this.records.slice(-8));
  }

  send(command: Record<string, unknown>, timeoutMs = 10000): Promise<any> {
    const id = `req-${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for response to ${String(command.type)}; recent=${this.recentRecords()} stderr=${JSON.stringify(this.stderr.slice(-1000))}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ ...command, id });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  prompt(message: string): Promise<any> {
    return this.send({ type: "prompt", message });
  }

  respond(id: string, response: Record<string, unknown>): void {
    this.write({ type: "extension_ui_response", id, ...response });
  }

  waitFor<T>(finder: () => T | undefined, description: string, timeoutMs = 10000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        const index = this.waiters.indexOf(onChange);
        if (index >= 0) this.waiters.splice(index, 1);
      };
      const check = (): boolean => {
        const value = finder();
        if (value !== undefined) {
          cleanup();
          resolve(value);
          return true;
        }
        if (this.exited) {
          cleanup();
          reject(new Error(`Pi exited before ${description}. ${this.describeExit()}`));
          return true;
        }
        return false;
      };
      const onChange = () => { check(); };
      this.waiters.push(onChange);
      if (!check()) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Timed out waiting for ${description}; recent=${this.recentRecords()} stderr=${JSON.stringify(this.stderr.slice(-1000))}`));
        }, timeoutMs);
      }
    });
  }

  waitForSelect(title: string, timeoutMs = 10000): Promise<PiUiRequest> {
    return this.waitFor(() => {
      const request = this.uiRequests.find((entry) => entry.method === "select" && entry.title === title && !this.consumed.has(entry.id));
      if (!request) return undefined;
      this.consumed.add(request.id);
      return request;
    }, `select "${title}"`, timeoutMs);
  }

  waitForNotification(predicate: string | ((message: string) => boolean), timeoutMs = 10000): Promise<PiUiRequest> {
    const matches = typeof predicate === "string" ? (message: string) => message === predicate : predicate;
    return this.waitFor(() => {
      const request = this.uiRequests.find((entry) => entry.method === "notify" && !this.consumed.has(entry.id) && matches(String(entry.message ?? "")));
      if (!request) return undefined;
      this.consumed.add(request.id);
      return request;
    }, `notification "${typeof predicate === "string" ? predicate : "predicate"}"`, timeoutMs);
  }

  async close(): Promise<void> {
    if (this.exited) return;
    this.child.stdin.end();
    if (await this.waitForExit(3000)) return;
    this.child.kill("SIGTERM");
    if (await this.waitForExit(2000)) return;
    this.child.kill("SIGKILL");
    await this.waitForExit(1000);
  }

  private waitForExit(ms: number): Promise<boolean> {
    if (this.exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const onExit = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.child.off("exit", onExit);
        resolve(false);
      }, ms);
      this.child.once("exit", onExit);
    });
  }
}

export async function waitUntil(check: () => Promise<boolean>, description: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting until ${description}`);
}
