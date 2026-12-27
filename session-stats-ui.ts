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
  type HeatmapMetric,
  type PeriodStats,
  type ScanStatsResult,
  type TimelineBucket,
  type TimelineMetric,
} from "./session-analytics.ts";
import type { SessionKitPaths } from "./session-core.ts";
import {
  heatmapGrid,
  nextHeatmapMetric,
  nextTimelineMetric,
  nextTimelineRange,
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

  let tab: StatsTab = "heatmap";
  let heatmapMetric: HeatmapMetric = "tokens";
  let analyticsRange: HeatmapRange = 365;
  let timelineMetric: TimelineMetric = "tokens";
  let timelineSelectedIndex = 52;

  const periodCache = new Map<string, PeriodStats>();
  const bucketCache = new Map<string, TimelineBucket[]>();

  function activateTab(next: StatsTab): void {
    tab = next;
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
    const key = `${analyticsRange}|${timelineMetric}`;
    const cached = bucketCache.get(key);
    if (cached) return cached;
    const startDay = addDays(today, -(analyticsRange - 1));
    const bucketDays = bucketDaysForRange(analyticsRange);
    const buckets = buildTimelineBuckets(scan?.sessions ?? [], {
      fromDay: startDay,
      toDay: today,
      bucketDays,
      metric: timelineMetric,
    });
    bucketCache.set(key, buckets);
    return buckets;
  }

  function bucketCount(range: HeatmapRange): number {
    return Math.ceil(range / bucketDaysForRange(range));
  }

  function clickTargetAt(event: TuiMouseEvent): StatsClickTarget | undefined {
    return clickTargets.find((target) => event.y === target.y && event.x >= target.x1 && event.x < target.x2);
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
        timelineSelectedIndex = Math.max(0, buckets.length - 1);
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
      timelineSelectedIndex = Math.max(0, buckets.length - 1);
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
        activeTab: tab,
        width,
        style,
      });
      let warningsLine: string | undefined;
      const grid = heatmapGrid(today, width, analyticsRange);
      const heatmapPeriod = getPeriod(grid.rangeStartDay, grid.rangeEndDay);
      const heatmapBody = renderHeatmapBody({
        today,
        rangeDays: analyticsRange,
        days: heatmapPeriod.daily,
        metric: heatmapMetric,
        periodStats: heatmapPeriod,
        width,
        style,
      });
      const startDay = addDays(today, -(analyticsRange - 1));
      const buckets = getBuckets();
      if (timelineSelectedIndex < 0) timelineSelectedIndex = 0;
      if (timelineSelectedIndex >= buckets.length) timelineSelectedIndex = Math.max(0, buckets.length - 1);
      const timelinePeriod = getPeriod(startDay, today);
      const bucket = buckets[timelineSelectedIndex];
      const selectedStats = bucket ? getPeriod(bucket.fromDay, bucket.toDay) : timelinePeriod;
      const timelineBody = renderTimelineBody({
        today,
        rangeDays: analyticsRange,
        metric: timelineMetric,
        buckets,
        selectedIndex: timelineSelectedIndex,
        periodStats: timelinePeriod,
        selectedStats,
        width,
        style,
      });
      const aligned = alignBodyHeights(heatmapBody, timelineBody);
      const body = tab === "heatmap" ? aligned.heatmap : aligned.timeline;
      if (scan && scan.skippedFiles > 0) {
        warningsLine = style.warning(` ${scan.skippedFiles} file${scan.skippedFiles === 1 ? "" : "s"} skipped during scan`);
      }
      const footer = renderStatsFooter({ activeTab: tab, width, style });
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
      if (phase !== "ready" || event.button !== "left") return undefined;
      if (event.type === "press") {
        return clickTargetAt(event) ? { handled: true, render: false } : undefined;
      }
      if (event.type !== "click") return undefined;
      const hit = clickTargetAt(event);
      if (!hit) return undefined;
      if (hit.kind === "main") {
        if (tab === hit.tab) return { handled: true, render: false };
        activateTab(hit.tab);
        tui.requestRender();
        return { handled: true };
      }
      if (tab === "heatmap") {
        if (heatmapMetric === hit.metric) return { handled: true, render: false };
        heatmapMetric = hit.metric;
      } else {
        if (timelineMetric === hit.metric) return { handled: true, render: false };
        timelineMetric = hit.metric;
      }
      tui.requestRender();
      return { handled: true };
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
        activateTab(tab === "heatmap" ? "timeline" : "heatmap");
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
        if (tab === "heatmap") {
          heatmapMetric = nextHeatmapMetric(heatmapMetric);
        } else {
          timelineMetric = nextTimelineMetric(timelineMetric);
        }
        tui.requestRender();
        return;
      }
      if (data === "r") {
        analyticsRange = nextTimelineRange(analyticsRange);
        timelineSelectedIndex = bucketCount(analyticsRange) - 1;
        tui.requestRender();
        return;
      }

      if (tab === "timeline") {
        if (matchesKey(data, "left")) {
          timelineSelectedIndex = Math.max(0, timelineSelectedIndex - 1);
        } else if (matchesKey(data, "right")) {
          timelineSelectedIndex = Math.min(bucketCount(analyticsRange) - 1, timelineSelectedIndex + 1);
        } else {
          return;
        }
        tui.requestRender();
      }
    },
  };
}
