import type { Theme } from "@earendil-works/pi-coding-agent";
import { mixColors, matchesKey, truncateToWidth, type Component, type KeybindingsManager, type TUI } from "@earendil-works/pi-tui";
import {
  addDays,
  aggregatePeriod,
  bucketDaysForRange,
  buildTimelineBuckets,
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
  nextHeatmapRange,
  previousHeatmapMetric,
  nextTimelineMetric,
  nextTimelineRange,
  renderErrorPanel,
  renderHeatmapBody,
  renderLoadingPanel,
  renderStatsChrome,
  renderStatsFooter,
  renderTimelineBody,
  type ChartStyle,
  type HeatmapRange,
  type StatsTab,
} from "./session-charts.ts";

export type SessionStatsComponentOptions = {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  done: () => void;
  paths: SessionKitPaths;
};

function styleForTheme(theme: Theme): ChartStyle {
  const base = theme.colors.borderMuted;
  const accent = theme.colors.accent;
  const levels = [
    base,
    mixColors(base, accent, 0.28, "oklch"),
    mixColors(base, accent, 0.5, "oklch"),
    mixColors(base, accent, 0.74, "oklch"),
    mixColors(base, accent, 0.96, "oklch"),
  ];
  return {
    accent: (text) => theme.fg("accent", text),
    text: (text) => theme.fg("text", text),
    muted: (text) => theme.fg("muted", text),
    dim: (text) => theme.fg("dim", text),
    bold: (text) => theme.bold(text),
    warning: (text) => theme.fg("warning", text),
    error: (text) => theme.fg("error", text),
    inverse: (text) => theme.inverse(text),
    tab: (active, text, focused = false) => {
      if (active) return theme.style(text, { fg: "text", bg: "selectedBg", bold: true });
      if (focused) return theme.style(text, { fg: "warning", bold: true });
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
  const { tui, theme, done, paths } = options;
  const today = localDateKey(Date.now());

  let disposed = false;
  let cancelRequested = false;
  let phase: "loading" | "ready" | "error" = "loading";
  let completed = 0;
  let total = 0;
  let errorMessage = "";
  let scan: ScanStatsResult | undefined;

  let tab: StatsTab = "heatmap";
  let focusRow: "main" | "sub" | "chart" = "main";
  let focusedMainTab: StatsTab = "heatmap";
  let focusedMetric: HeatmapMetric = "tokens";
  let heatmapMetric: HeatmapMetric = "tokens";
  let heatmapRange: HeatmapRange = 365;
  let timelineMetric: TimelineMetric = "tokens";
  let timelineRange: 7 | 30 | 90 | 365 = 30;
  let timelineSelectedIndex = 29;

  const periodCache = new Map<string, PeriodStats>();
  const bucketCache = new Map<string, TimelineBucket[]>();

  function activateTab(next: StatsTab): void {
    tab = next;
    focusedMainTab = next;
    focusedMetric = next === "heatmap" ? heatmapMetric : timelineMetric as HeatmapMetric;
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
    const key = `${timelineRange}|${timelineMetric}`;
    const cached = bucketCache.get(key);
    if (cached) return cached;
    const startDay = addDays(today, -(timelineRange - 1));
    const bucketDays = bucketDaysForRange(timelineRange);
    const buckets = buildTimelineBuckets(scan?.sessions ?? [], {
      fromDay: startDay,
      toDay: today,
      bucketDays,
      metric: timelineMetric,
    });
    bucketCache.set(key, buckets);
    return buckets;
  }

  function bucketCount(range: 7 | 30 | 90 | 365): number {
    return Math.ceil(range / bucketDaysForRange(range));
  }

  async function runScan(): Promise<void> {
    try {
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
        return renderLoadingPanel({ width, style, completed, total }).map((line) => truncateToWidth(line, width));
      }
      if (phase === "error") {
        return renderErrorPanel({ width, style, message: errorMessage }).map((line) => truncateToWidth(line, width));
      }
      const chrome = renderStatsChrome({
        activeTab: tab,
        focusedTab: focusRow === "main" ? focusedMainTab : null,
        width,
        style,
      });
      let body: string[];
      let warningsLine: string | undefined;
      if (tab === "heatmap") {
        const grid = heatmapGrid(today, width, heatmapRange);
        const period = getPeriod(grid.rangeStartDay, grid.rangeEndDay);
        body = renderHeatmapBody({
          today,
          rangeDays: heatmapRange,
          days: period.daily,
          metric: heatmapMetric,
          focusedMetric: focusRow === "sub" ? focusedMetric : null,
          periodStats: period,
          width,
          style,
        });
      } else {
        const startDay = addDays(today, -(timelineRange - 1));
        const buckets = getBuckets();
        if (timelineSelectedIndex < 0) timelineSelectedIndex = 0;
        if (timelineSelectedIndex >= buckets.length) timelineSelectedIndex = Math.max(0, buckets.length - 1);
        const period = getPeriod(startDay, today);
        const bucket = buckets[timelineSelectedIndex];
        const selectedStats = getPeriod(bucket.fromDay, bucket.toDay);
        body = renderTimelineBody({
          today,
          rangeDays: timelineRange,
          metric: timelineMetric,
          focusedMetric: focusRow === "sub" ? focusedMetric : null,
          buckets,
          selectedIndex: timelineSelectedIndex,
          periodStats: period,
          selectedStats,
          width,
          style,
        });
      }
      if (scan && scan.skippedFiles > 0) {
        warningsLine = style.warning(` ${scan.skippedFiles} file${scan.skippedFiles === 1 ? "" : "s"} skipped during scan`);
      }
      const footer = renderStatsFooter({ activeTab: tab, width, style, focusRow });
      const lines = [
        ...chrome,
        ...body,
        ...(warningsLine ? ["", warningsLine] : []),
        ...footer,
      ];
      return lines.map((line) => truncateToWidth(line, width));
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
          focusedMetric = heatmapMetric;
        } else {
          timelineMetric = nextTimelineMetric(timelineMetric);
          focusedMetric = timelineMetric as HeatmapMetric;
        }
        tui.requestRender();
        return;
      }
      if (data === "r" && tab === "heatmap") {
        heatmapRange = nextHeatmapRange(heatmapRange);
        tui.requestRender();
        return;
      }
      if (data === "r" && tab === "timeline") {
        timelineRange = nextTimelineRange(timelineRange);
        timelineSelectedIndex = bucketCount(timelineRange) - 1;
        tui.requestRender();
        return;
      }

      if (matchesKey(data, "up")) {
        if (focusRow === "chart") {
          focusRow = "sub";
          tui.requestRender();
        } else if (focusRow === "sub") {
          focusRow = "main";
          focusedMainTab = tab;
          focusedMetric = tab === "heatmap" ? heatmapMetric : timelineMetric as HeatmapMetric;
          tui.requestRender();
        }
        return;
      }
      if (matchesKey(data, "down")) {
        if (focusRow === "main") {
          focusRow = "sub";
          focusedMetric = tab === "heatmap" ? heatmapMetric : timelineMetric as HeatmapMetric;
          tui.requestRender();
        } else if (focusRow === "sub" && tab === "timeline") {
          focusRow = "chart";
          tui.requestRender();
        }
        return;
      }

      if (focusRow === "main") {
        if (matchesKey(data, "left") || matchesKey(data, "right")) {
          focusedMainTab = focusedMainTab === "heatmap" ? "timeline" : "heatmap";
          tui.requestRender();
          return;
        }
        if (matchesKey(data, "enter")) {
          activateTab(focusedMainTab);
          focusRow = "sub";
          focusedMetric = tab === "heatmap" ? heatmapMetric : timelineMetric as HeatmapMetric;
          tui.requestRender();
        }
        return;
      }

      if (focusRow === "chart") {
        if (matchesKey(data, "left")) {
          timelineSelectedIndex = Math.max(0, timelineSelectedIndex - 1);
        } else if (matchesKey(data, "right")) {
          timelineSelectedIndex = Math.min(bucketCount(timelineRange) - 1, timelineSelectedIndex + 1);
        } else {
          return;
        }
        tui.requestRender();
        return;
      }

      if (matchesKey(data, "left")) {
        focusedMetric = previousHeatmapMetric(focusedMetric);
      } else if (matchesKey(data, "right")) {
        focusedMetric = nextHeatmapMetric(focusedMetric);
      } else if (matchesKey(data, "enter")) {
        if (tab === "heatmap") {
          heatmapMetric = focusedMetric;
        } else {
          timelineMetric = focusedMetric;
        }
      } else {
        return;
      }
      tui.requestRender();
    },
  };
}
