import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  mixColors,
  rgbColor,
  matchesKey,
  truncateToWidth,
  type Component,
  type KeybindingsManager,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
  addDays,
  aggregatePeriod,
  bucketDaysForRange,
  buildTimelineBuckets,
  createDemoStatsScan,
  localDateKey,
  scanSessionStats,
  type PeriodStats,
  type ScanStatsResult,
  type TimelineBucket,
} from "./session-analytics.ts";
import type { SessionKitPaths } from "./session-core.ts";
import {
  heatmapGrid,
  renderErrorPanel,
  renderHeatmapBody,
  renderLoadingPanel,
  renderStatsChrome,
  renderStatsFooter,
  renderTimelineBody,
  alignBodyHeights,
  statsClickTargets,
  type ChartStyle,
  type HeatmapRange,
  type StatsClickTarget,
  type StatsTab,
} from "./session-charts.ts";
import {
  createStatsViewState,
  cycleStatsMetric,
  cycleStatsRange,
  handleStatsMouse,
  moveStatsBucket,
  selectStatsTab,
  type StatsViewState,
} from "./session-stats-state.ts";

export type SessionStatsComponentOptions = {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  done: () => void;
  paths: SessionKitPaths;
  demo?: boolean;
};

function styleForTheme(theme: Theme): ChartStyle {
  const base = theme.colors.borderMuted;
  const accent = theme.colors.accent;
  const black = rgbColor(0, 0, 0);
  const white = rgbColor(255, 255, 255);
  const levels = theme.appearance === "dark"
    ? [
        base,
        mixColors(accent, black, 0.55, "oklch"),
        mixColors(accent, black, 0.25, "oklch"),
        accent,
        mixColors(accent, white, 0.45, "oklch"),
      ]
    : [
        base,
        mixColors(accent, white, 0.7, "oklch"),
        mixColors(accent, white, 0.35, "oklch"),
        accent,
        mixColors(accent, black, 0.35, "oklch"),
      ];
  return {
    accent: (text) => theme.fg("accent", text),
    text: (text) => theme.fg("text", text),
    muted: (text) => theme.fg("muted", text),
    dim: (text) => theme.fg("dim", text),
    bold: (text) => theme.bold(text),
    underline: (text) => theme.style(text, { underline: true }),
    warning: (text) => theme.fg("warning", text),
    error: (text) => theme.fg("error", text),
    inverse: (text) => theme.inverse(text),
    tab: (active, text) => {
      if (active) return theme.style(text, { fg: "text", bg: "selectedBg", bold: true });
      return theme.fg("muted", text);
    },
    heat: (level, text) => {
      const index = Math.max(0, Math.min(4, Math.round(level)));
      if (index === 0) return theme.fg("borderMuted", text);
      return theme.style(text, { fg: levels[index] });
    },
    selected: (text) => theme.inverse(text),
    bar: (selected, text) => selected ? theme.bold(theme.fg("accent", text)) : theme.fg("accent", text),
    rule: (text) => theme.fg("borderMuted", text),
  };
}

export function createSessionStatsComponent(options: SessionStatsComponentOptions): Component {
  const { tui, theme, done, paths, demo = false } = options;
  const today = localDateKey(Date.now());

  let disposed = false;
  let cancelRequested = false;
  let phase: "loading" | "ready" | "error" = "loading";
  let completed = 0;
  let total = 0;
  let errorMessage = "";
  let scan: ScanStatsResult | undefined;
  let clickTargets: StatsClickTarget[] = [];
  let view: StatsViewState = createStatsViewState();

  const periodCache = new Map<string, PeriodStats>();
  const bucketCache = new Map<string, TimelineBucket[]>();

  function activateTab(next: StatsTab): void {
    view = selectStatsTab(view, next);
  }

  function clearCaches(): void {
    periodCache.clear();
    bucketCache.clear();
  }

  function getPeriod(fromDay: string, toDay: string): PeriodStats {
    const key = `${fromDay}|${toDay}`;
    const cached = periodCache.get(key);
    if (cached) return cached;
    const stats = aggregatePeriod(scan?.sessions ?? [], { fromDay, toDay });
    if (periodCache.size > 80) {
      const first = periodCache.keys().next().value;
      if (first !== undefined) periodCache.delete(first);
    }
    periodCache.set(key, stats);
    return stats;
  }

  function getBuckets(): TimelineBucket[] {
    const key = `${view.range}|${view.timelineMetric}`;
    const cached = bucketCache.get(key);
    if (cached) return cached;
    const startDay = addDays(today, -(view.range - 1));
    const bucketDays = bucketDaysForRange(view.range);
    const buckets = buildTimelineBuckets(scan?.sessions ?? [], {
      fromDay: startDay,
      toDay: today,
      bucketDays,
      metric: view.timelineMetric,
    });
    bucketCache.set(key, buckets);
    return buckets;
  }

  function bucketCount(range: HeatmapRange): number {
    return Math.ceil(range / bucketDaysForRange(range));
  }

  async function runScan(): Promise<void> {
    try {
      if (demo) {
        const result = createDemoStatsScan(today);
        scan = result;
        phase = "ready";
        completed = result.totalFiles;
        total = result.totalFiles;
        clearCaches();
        const buckets = getBuckets();
        view = { ...view, timelineSelectedIndex: Math.max(0, buckets.length - 1) };
        tui.requestRender();
        return;
      }
      const result = await scanSessionStats({
        paths,
        onProgress: (doneCount, totalCount) => {
          if (disposed) return;
          completed = doneCount;
          total = totalCount;
          tui.requestRender();
        },
        shouldContinue: () => !disposed && !cancelRequested,
      });
      if (disposed) return;
      if (result.cancelled) {
        phase = "error";
        errorMessage = "Scan cancelled.";
        tui.requestRender();
        return;
      }
      scan = result;
      phase = "ready";
      clearCaches();
      const buckets = getBuckets();
      view = { ...view, timelineSelectedIndex: Math.max(0, buckets.length - 1) };
      tui.requestRender();
    } catch (error) {
      if (disposed) return;
      phase = "error";
      errorMessage = error instanceof Error ? error.message : String(error);
      tui.requestRender();
    }
  }

  function close(): void {
    if (disposed) return;
    disposed = true;
    done();
  }

  void runScan();

  return {
    render(width: number): string[] {
      const style = styleForTheme(theme);
      if (phase === "loading") {
        clickTargets = [];
        return renderLoadingPanel({ width, style, completed, total }).map((line) => truncateToWidth(line, width));
      }
      if (phase === "error") {
        clickTargets = [];
        return renderErrorPanel({ width, style, message: errorMessage }).map((line) => truncateToWidth(line, width));
      }
      const chrome = renderStatsChrome({
        activeTab: view.tab,
        width,
        style,
      });
      let warningsLine: string | undefined;
      const grid = heatmapGrid(today, width, view.range);
      const heatmapPeriod = getPeriod(grid.rangeStartDay, grid.rangeEndDay);
      const heatmapBody = renderHeatmapBody({
        today,
        rangeDays: view.range,
        days: heatmapPeriod.daily,
        metric: view.heatmapMetric,
        periodStats: heatmapPeriod,
        width,
        style,
      });
      const startDay = addDays(today, -(view.range - 1));
      const buckets = getBuckets();
      if (view.timelineSelectedIndex < 0 || view.timelineSelectedIndex >= buckets.length) {
        view = { ...view, timelineSelectedIndex: Math.max(0, buckets.length - 1) };
      }
      const selectedIndex = view.timelineSelectedIndex;
      const timelinePeriod = getPeriod(startDay, today);
      const bucket = buckets[selectedIndex];
      const selectedStats = bucket ? getPeriod(bucket.fromDay, bucket.toDay) : timelinePeriod;
      const timelineBody = renderTimelineBody({
        today,
        rangeDays: view.range,
        metric: view.timelineMetric,
        buckets,
        selectedIndex,
        periodStats: timelinePeriod,
        selectedStats,
        width,
        style,
      });
      const aligned = alignBodyHeights(heatmapBody, timelineBody);
      const body = view.tab === "heatmap" ? aligned.heatmap : aligned.timeline;
      if (scan && scan.skippedFiles > 0) {
        warningsLine = style.warning(` ${scan.skippedFiles} file${scan.skippedFiles === 1 ? "" : "s"} skipped during scan`);
      }
      const footer = renderStatsFooter({ activeTab: view.tab, width, style });
      const lines = [
        ...chrome,
        ...body,
        ...(warningsLine ? ["", warningsLine] : []),
        ...footer,
      ].map((line) => truncateToWidth(line, width));
      clickTargets = statsClickTargets(lines);
      return lines;
    },
    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
      if (phase !== "ready") return undefined;
      const result = handleStatsMouse(view, clickTargets, event);
      if (!result) return undefined;
      if (result.render) {
        view = result.state;
        tui.requestRender();
      }
      return { handled: result.handled, render: result.render };
    },
    invalidate(): void {
      // Rendering is computed per frame; derived period data is cached by date range.
    },
    handleInput(data: string): void {
      if (disposed) return;
      if (phase === "loading") {
        if (matchesKey(data, "escape") || data === "q") {
          cancelRequested = true;
          close();
        }
        return;
      }
      if (phase === "error") {
        if (matchesKey(data, "escape") || matchesKey(data, "enter") || data === "q") close();
        return;
      }
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        close();
        return;
      }
      if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
        activateTab(view.tab === "heatmap" ? "timeline" : "heatmap");
        tui.requestRender();
        return;
      }
      if (data === "1") {
        activateTab("heatmap");
        tui.requestRender();
        return;
      }
      if (data === "2") {
        activateTab("timeline");
        tui.requestRender();
        return;
      }
      if (data === "m") {
        view = cycleStatsMetric(view);
        tui.requestRender();
        return;
      }
      if (data === "r") {
        view = cycleStatsRange(view, bucketCount);
        tui.requestRender();
        return;
      }

      if (view.tab === "timeline") {
        if (matchesKey(data, "left") || matchesKey(data, "right")) {
          const next = moveStatsBucket(view, matchesKey(data, "left") ? -1 : 1, bucketCount);
          if (next !== view) {
            view = next;
            tui.requestRender();
          }
        }
      }
    },
  };
}
