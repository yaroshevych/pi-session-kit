import { DynamicBorder, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, SelectList, Text, type SelectItem } from "@earendil-works/pi-tui";
import { promises as fs } from "node:fs";
import { aggregatePeriod, addDays, localDateKey, scanSessionStats, totalTokens } from "./session-analytics.ts";
import { formatCompact } from "./session-charts.ts";
import { createSessionStatsComponent } from "./session-stats-ui.ts";
import {
  archiveOldSessions,
  countOldSessions,
  defaultConfig,
  importExternalSessions,
  findSessionFiles,
  kitPaths,
  readConfig,
  sessionDirectoryForCwd,
  unpackSessions,
  updateConfig,
  type Config,
  type SessionKitPaths,
} from "./session-core.ts";

const STARTUP_ARCHIVE_DELAY_MS = 1000;

export default function sessionKitExtension(pi: ExtensionAPI) {
  let config: Config = { ...defaultConfig };

  function pathsFor(ctx: ExtensionContext): SessionKitPaths {
    const paths = kitPaths();
    const activeSessionDir = ctx.sessionManager.getSessionDir();
    if (activeSessionDir && activeSessionDir !== sessionDirectoryForCwd(ctx.cwd, paths)) {
      paths.sessionDir = activeSessionDir;
    }
    return paths;
  }

  async function selectMenu(
    ctx: ExtensionCommandContext,
    title: string,
    items: Array<{ value: string; label: string; description?: string }>,
  ): Promise<string | null> {
    if (ctx.mode !== "tui") {
      const selectedLabel = await ctx.ui.select(title, items.map((item) => item.label));
      return items.find((item) => item.label === selectedLabel)?.value ?? null;
    }
    return ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
      const container = new Container();
      container.addChild(new DynamicBorder((s: string) => theme.fg("accent", s)));
      container.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));
      const selectList = new SelectList(items as SelectItem[], Math.min(items.length, 10), {
        selectedPrefix: (t) => theme.fg("accent", t),
        selectedText: (t) => theme.fg("accent", t),
        description: (t) => theme.fg("muted", t),
        scrollInfo: (t) => theme.fg("dim", t),
        noMatch: (t) => theme.fg("warning", t),
      });
      selectList.onSelect = (item) => done(String(item.value));
      selectList.onCancel = () => done(null);
      container.addChild(selectList);
      container.addChild(new Text(theme.fg("dim", "↑↓ navigate · enter select · esc cancel"), 1, 0));
      container.addChild(new DynamicBorder((s: string) => theme.fg("accent", s)));
      return {
        render: (width: number) => container.render(width),
        invalidate: () => container.invalidate(),
        handleInput: (data: string) => { selectList.handleInput(data); tui.requestRender(); },
      };
    });
  }
  let running = false;
  let lifecycleGeneration = 0;
  let activeSessionFile: string | undefined;

  const runArchive = async (
    ctx: ExtensionContext,
    report = false,
    onProgress?: (completed: number, total: number) => void,
    shouldContinue: () => boolean = () => true,
  ): Promise<boolean> => {
    if (running) return false;
    running = true;
    try {
      const result = await archiveOldSessions(
        activeSessionFile ?? ctx.sessionManager.getSessionFile(),
        config.archiveAgeDays,
        onProgress,
        shouldContinue,
        pathsFor(ctx),
      );
      if (report) {
        if (result.cancelled) {
          ctx.ui.notify("Archiving cancelled.", "warning");
        } else {
          ctx.ui.notify(result.archived ? `Zipped ${result.archived} old session${result.archived === 1 ? "" : "s"}.` : "No old sessions to zip.", "info");
        }
      }
      return !result.cancelled;
    } finally {
      running = false;
    }
  };

  pi.on("session_start", (_event, ctx) => {
    lifecycleGeneration++;
    activeSessionFile = ctx.sessionManager.getSessionFile();
    const sessionGeneration = lifecycleGeneration;
    void (async () => {
      config = await readConfig(pathsFor(ctx));
      if (!config.autoArchive) return;
      const lastArchiveAt = config.lastArchiveAt ?? 0;
      if (Date.now() - lastArchiveAt < 24 * 60 * 60 * 1000) return;

      await new Promise((resolve) => setTimeout(resolve, STARTUP_ARCHIVE_DELAY_MS));
      config = await readConfig(pathsFor(ctx));
      if (!config.autoArchive || Date.now() - (config.lastArchiveAt ?? 0) < 24 * 60 * 60 * 1000) return;

      if (!await runArchive(ctx, false, undefined, () => sessionGeneration === lifecycleGeneration)) return;
      await updateConfig(pathsFor(ctx), (current) => ({ ...current, lastArchiveAt: Date.now() }));
    })().catch((error) => {
      console.warn(`[session-kit] startup archive failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  });

  pi.on("session_shutdown", async () => {
    lifecycleGeneration++;
    activeSessionFile = undefined;
  });

  async function showSettings(ctx: ExtensionCommandContext): Promise<boolean> {
    const paths = pathsFor(ctx);
    let ageChanged = false;
    while (true) {
      config = await readConfig(paths);
      const choice = await selectMenu(ctx, "Session kit · Settings", [
        { value: "auto-zip", label: `Archive sessions automatically: ${config.autoArchive ? "ON" : "OFF"}` },
        { value: "zip-age", label: `Session age threshold: ${config.archiveAgeDays} day${config.archiveAgeDays === 1 ? "" : "s"}`, description: "Never archive sessions below this age (automatic or manual)" },
        { value: "Back", label: "Back" },
      ]);
      if (!choice || choice === "Back") return ageChanged;

      if (choice === "auto-zip") {
        config = await updateConfig(paths, (current) => ({ ...current, autoArchive: !current.autoArchive }));
        ctx.ui.notify(`Auto-zip turned ${config.autoArchive ? "on" : "off"}.`, "info");
      } else if (choice === "zip-age") {
        const value = await ctx.ui.input("Auto-zip threshold", "Enter 1–3650 days");
        if (value === undefined) continue;
        const days = value.trim() ? Number(value.trim()) : NaN;
        if (!Number.isInteger(days) || days < 1 || days > 3650) {
          ctx.ui.notify("Zip age must be a whole number from 1 to 3650.", "error");
          continue;
        }
        config = await updateConfig(paths, (current) => ({ ...current, archiveAgeDays: days }));
        ageChanged = true;
        ctx.ui.notify(`Zip age set to ${days} day${days === 1 ? "" : "s"}.`, "info");
      }
    }
  }

  type CancelSignal = { cancelled: boolean };

  async function runWithProgress<T>(
    ctx: ExtensionCommandContext,
    title: string,
    operation: (update: (completed: number, total: number) => void, signal: CancelSignal) => Promise<T>,
    cancelable = false,
  ): Promise<{ value: T; cancelled: boolean }> {
    const signal: CancelSignal = { cancelled: false };
    if (ctx.mode !== "tui") return { value: await operation(() => undefined, signal), cancelled: false };
    let result!: T;
    let failure: unknown;
    await ctx.ui.custom<void>((tui, theme, _kb, done) => {
      const text = new Text(theme.fg("accent", `${title}\nStarting...`), 1, 0);
      const container = new Container();
      container.addChild(text);
      const update = (completed: number, total: number) => {
        const width = 30;
        const ratio = total > 0 ? completed / total : 1;
        const filled = Math.round(width * ratio);
        const bar = "█".repeat(filled) + "░".repeat(width - filled);
        text.setText(theme.fg("accent", `${title}\n[${bar}] ${completed}/${total}`));
        tui.requestRender();
      };
      void operation(update, signal).then(
        (value) => { result = value; done(); },
        (error) => { failure = error; done(); },
      );
      return {
        render: (width: number) => container.render(width),
        invalidate: () => container.invalidate(),
        handleInput: (data: string) => {
          if (!cancelable || signal.cancelled) return;
          if (data === "\x1b" || data === "escape") {
            signal.cancelled = true;
            text.setText(theme.fg("warning", `${title}\nCancelling...`));
            tui.requestRender();
          }
        },
      };
    });
    if (failure) throw failure;
    return { value: result, cancelled: signal.cancelled };
  }

  async function showImportMenu(ctx: ExtensionCommandContext): Promise<number> {
    const paths = pathsFor(ctx);
    const claudeCount = (await findSessionFiles(paths.claudeDir)).length;
    const codexCount = (await findSessionFiles(paths.codexDir)).length;
    const choice = await selectMenu(ctx, "Session kit · Import sessions", [
      { value: "claude", label: `Import Claude sessions (${claudeCount})` },
      { value: "codex", label: `Import Codex sessions (${codexCount})` },
      { value: "Back", label: "Back" },
    ]);
    if (!choice || choice === "Back") return 0;

    const source = choice === "claude" ? "claude" : "codex";
    const outcome = await runWithProgress(
      ctx,
      `Importing ${source} sessions`,
      (update, signal) => importExternalSessions(source, update, paths, () => !signal.cancelled),
      true,
    );
    const result = outcome.value;
    const noun = `session${result.imported === 1 ? "" : "s"}`;
    if (outcome.cancelled) {
      ctx.ui.notify(`Import cancelled. Imported ${result.imported} ${source} ${noun}.`, "warning");
    } else {
      ctx.ui.notify(`Imported ${result.imported} ${source} ${noun}.`, "info");
    }
    return result.imported;
  }

  async function countArchives(sessionDir: string | undefined): Promise<number> {
    if (!sessionDir) return 0;
    const entries = await fs.readdir(sessionDir, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl.zip")).length;
  }

  async function showStats(ctx: ExtensionCommandContext, demo = false): Promise<void> {
    const paths = pathsFor(ctx);
    if (ctx.mode === "tui") {
      await ctx.ui.custom<void>((tui, theme, keybindings, done) => createSessionStatsComponent({
        tui,
        theme,
        keybindings,
        done,
        paths,
        demo,
      }));
      return;
    }
    if (demo) {
      ctx.ui.notify("Session stats demo requires interactive UI.", "warning");
      return;
    }

    const scan = await scanSessionStats({ paths });
    const today = localDateKey(Date.now());
    const stats = aggregatePeriod(scan.sessions, {
      fromDay: addDays(today, -29),
      toDay: today,
    });
    const totals = stats.totals;
    const parts = [
      `${formatCompact(totals.sessions)} sessions`,
      `${formatCompact(totals.prompts)} prompts`,
      `${formatCompact(totalTokens(totals))} tokens`,
      `${formatCompact(totals.toolCalls)} tools`,
    ];
    let message = `Session Stats (30d, all projects): ${parts.join(" · ")}`;
    const historicalTokens = totalTokens(stats.historical);
    if (historicalTokens > 0 || stats.historical.prompts > 0) {
      message += ` · historical copies excluded: ${formatCompact(historicalTokens)} tokens`;
    }
    if (scan.skippedFiles > 0) message += ` · ${scan.skippedFiles} files skipped`;
    ctx.ui.notify(message, "info");
  }

  async function showMainMenu(ctx: ExtensionCommandContext): Promise<void> {
    const paths = pathsFor(ctx);
    const sessionDir = ctx.sessionManager.getSessionDir();
    let archiveCount = await countArchives(sessionDir);
    let configSnapshot = await readConfig(paths);
    let oldSessionCount = await countOldSessions(ctx.sessionManager.getSessionFile(), configSnapshot.archiveAgeDays, paths);
    while (true) {
      const choice = await selectMenu(ctx, "Session kit", [
        { value: "settings", label: "Settings..." },
        { value: "stats", label: "Session stats...", description: "Activity heatmap and session timeline" },
        { value: "stats-demo", label: "Session stats demo...", description: "Screenshot mode with generated sample data" },
        { value: "import", label: "Import sessions..." },
        { value: "unzip", label: `Restore sessions (${archiveCount})`, description: "Make archived sessions available for /resume in the current project" },
        { value: "zip", label: `Archive old sessions (${oldSessionCount})`, description: "Compress old Pi sessions" },
      ]);
      if (!choice) return;

      if (choice === "settings") {
        const ageChanged = await showSettings(ctx);
        if (ageChanged) {
          configSnapshot = await readConfig(paths);
          oldSessionCount = await countOldSessions(ctx.sessionManager.getSessionFile(), configSnapshot.archiveAgeDays, paths);
        }
      } else if (choice === "stats") {
        await showStats(ctx);
      } else if (choice === "stats-demo") {
        await showStats(ctx, true);
      } else if (choice === "import") {
        const imported = await showImportMenu(ctx);
        if (imported > 0) {
          configSnapshot = await readConfig(paths);
          oldSessionCount = await countOldSessions(ctx.sessionManager.getSessionFile(), configSnapshot.archiveAgeDays, paths);
        }
      } else if (choice === "unzip") {
        if (!sessionDir) {
          ctx.ui.notify("No persistent session directory is active.", "warning");
        } else {
          const outcome = await runWithProgress(
            ctx,
            "Unzipping sessions",
            (update) => unpackSessions(sessionDir, update),
          );
          const unpacked = outcome.value;
          ctx.ui.notify(unpacked ? `Unzipped ${unpacked} session${unpacked === 1 ? "" : "s"}.` : "No sessions needed unpacking.", "info");
          if (unpacked > 0) {
            configSnapshot = await readConfig(paths);
            oldSessionCount = await countOldSessions(ctx.sessionManager.getSessionFile(), configSnapshot.archiveAgeDays, paths);
          }
        }
      } else if (choice === "zip") {
        if (running) {
          ctx.ui.notify("Archiving is already in progress.", "warning");
          continue;
        }
        configSnapshot = await readConfig(paths);
        config = configSnapshot;
        await runWithProgress(
          ctx,
          "Zipping old sessions",
          (update, signal) => runArchive(ctx, true, update, () => !signal.cancelled),
          true,
        );
        archiveCount = await countArchives(sessionDir);
        configSnapshot = await readConfig(paths);
        oldSessionCount = await countOldSessions(ctx.sessionManager.getSessionFile(), configSnapshot.archiveAgeDays, paths);
      }
    }
  }

  pi.registerCommand("session-kit", {
    description: "Archive, restore, import, and configure Pi sessions",
    handler: async (_args, ctx: ExtensionCommandContext) => {
      config = await readConfig(pathsFor(ctx));
      if (!ctx.hasUI) {
        ctx.ui.notify(`Auto-zip is ${config.autoArchive ? "on" : "off"}; zip age is ${config.archiveAgeDays} days.`, "info");
        return;
      }
      await showMainMenu(ctx);
    },
  });

  pi.registerCommand("session-stats", {
    description: "View session activity analytics (use 'demo' for generated screenshot data)",
    handler: async (args, ctx: ExtensionCommandContext) => {
      const value = args.trim().toLowerCase();
      await showStats(ctx, value === "demo" || value === "--demo" || value === "-d");
    },
  });
}
