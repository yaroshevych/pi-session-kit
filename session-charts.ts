import {
  addDays,
  dayOfWeek,
  formatDayShort,
  parseDayKey,
  totalTokens,
  type AggregateTotals,
  type BreakdownRow,
  type DayMetrics,
  type HeatmapMetric,
  type PeriodStats,
  type TimelineBucket,
  type TimelineMetric,
} from "./session-analytics.ts";

export type ChartStyle = {
  accent(text: string): string;
  text(text: string): string;
  muted(text: string): string;
  dim(text: string): string;
  bold(text: string): string;
  warning(text: string): string;
  error(text: string): string;
  inverse(text: string): string;
  tab(active: boolean, text: string, focused?: boolean): string;
  heat(level: number, text: string): string;
  selected(text: string): string;
  bar(selected: boolean, text: string): string;
  rule(text: string): string;
};

export type StatsTab = "heatmap" | "timeline";
export type HeatmapRange = 30 | 90 | 365;

export type HeatmapGrid = {
  weeks: number;
  columns: number;
  startDay: string;
  endDay: string;
  rangeStartDay: string;
  rangeEndDay: string;
  cellWidth: 1 | 2 | 3 | 4;
  blockWidth: 1 | 2 | 3;
  cellGap: 0 | 1;
  groupWeeks: number;
};

export type StatsChromeOptions = {
  activeTab: StatsTab;
  focusedTab?: StatsTab | null;
  width: number;
  style: ChartStyle;
};

export type HeatmapBodyOptions = {
  today: string;
  rangeDays: HeatmapRange;
  days: Record<string, DayMetrics>;
  metric: HeatmapMetric;
  focusedMetric?: HeatmapMetric | null;
  periodStats: PeriodStats;
  width: number;
  style: ChartStyle;
};

export type TimelineBodyOptions = {
  today: string;
  rangeDays: 7 | 30 | 90;
  metric: TimelineMetric;
  buckets: TimelineBucket[];
  selectedIndex: number;
  periodStats: PeriodStats;
  selectedStats: PeriodStats;
  width: number;
  style: ChartStyle;
};

type DisplayPart = { plain: string; styled: string };

const HEATMAP_METRICS: HeatmapMetric[] = ["tokens", "sessions", "prompts", "toolCalls"];
const TIMELINE_METRICS: TimelineMetric[] = ["tokens", "sessions", "prompts", "inputTokens", "outputTokens", "cacheTokens", "toolCalls"];
const HEATMAP_LABELS: Record<HeatmapMetric, string> = {
  sessions: "Sessions",
  prompts: "Prompts",
  tokens: "Tokens",
  toolCalls: "Tool calls",
};
const TIMELINE_LABELS: Record<TimelineMetric, string> = {
  tokens: "Tokens",
  sessions: "Sessions",
  prompts: "Prompts",
  inputTokens: "Input tokens",
  outputTokens: "Output tokens",
  cacheTokens: "Cache tokens",
  toolCalls: "Tool calls",
  cost: "Est. cost",
};
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const GRAPH_ROWS = 4;

export function nextHeatmapMetric(metric: HeatmapMetric): HeatmapMetric {
  return HEATMAP_METRICS[(HEATMAP_METRICS.indexOf(metric) + 1) % HEATMAP_METRICS.length];
}

export function previousHeatmapMetric(metric: HeatmapMetric): HeatmapMetric {
  return HEATMAP_METRICS[(HEATMAP_METRICS.indexOf(metric) - 1 + HEATMAP_METRICS.length) % HEATMAP_METRICS.length];
}

export function nextTimelineMetric(metric: TimelineMetric): TimelineMetric {
  return TIMELINE_METRICS[(TIMELINE_METRICS.indexOf(metric) + 1) % TIMELINE_METRICS.length];
}

export function nextTimelineRange(range: 7 | 30 | 90): 7 | 30 | 90 {
  return range === 7 ? 30 : range === 30 ? 90 : 7;
}

export function nextHeatmapRange(range: HeatmapRange): HeatmapRange {
  return range === 30 ? 90 : range === 90 ? 365 : 30;
}

export function timelineMetricValue(metrics: DayMetrics, metric: TimelineMetric): number {
  switch (metric) {
    case "tokens": return totalTokens(metrics);
    case "sessions": return metrics.sessions;
    case "prompts": return metrics.prompts;
    case "inputTokens": return metrics.inputTokens;
    case "outputTokens": return metrics.outputTokens;
    case "cacheTokens": return metrics.cacheReadTokens + metrics.cacheWriteTokens;
    case "toolCalls": return metrics.toolCalls;
    case "cost": return metrics.cost;
  }
}

export function heatmapMetricValue(metrics: DayMetrics, metric: HeatmapMetric): number {
  switch (metric) {
    case "tokens": return totalTokens(metrics);
    case "sessions": return metrics.sessions;
    case "prompts": return metrics.prompts;
    case "toolCalls": return metrics.toolCalls;
  }
}

function emptyDayMetrics(): DayMetrics {
  return {
    sessions: 0,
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

function trimFixed(value: string): string {
  return value.replace(/\.0$/, "");
}

export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${sign}${trimFixed((abs / 1_000_000_000).toFixed(1))}b`;
  if (abs >= 1_000_000) return `${sign}${trimFixed((abs / 1_000_000).toFixed(1))}m`;
  if (abs >= 1_000) return `${sign}${trimFixed((abs / 1_000).toFixed(1))}k`;
  return `${sign}${Math.round(abs)}`;
}

export function formatCount(value: number): string {
  return formatCompact(value);
}

export function formatCost(cost: number, costRecords: number, usageRecords: number): string {
  if (!Number.isFinite(cost) || usageRecords === 0 || costRecords === 0) return "—";
  const prefix = costRecords < usageRecords ? "~" : "";
  if (cost === 0) return `${prefix}$0.00`;
  if (cost < 0.01) return `${prefix}<$0.01`;
  if (cost >= 1000) return `${prefix}$${formatCompact(cost)}`;
  return `${prefix}$${cost.toFixed(2)}`;
}

export function formatPercent(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return "0%";
  const pct = share * 100;
  if (pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const totalMinutes = Math.floor(ms / 60000);
  if (totalMinutes < 1) return "<1m";
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

export function formatDayRange(fromDay: string, toDay: string): string {
  if (fromDay === toDay) return formatDayShort(fromDay);
  const from = parseDayKey(fromDay);
  const to = parseDayKey(toDay);
  if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear()) {
    return `${MONTH_LABELS[from.getMonth()]} ${from.getDate()}–${to.getDate()}`;
  }
  if (from.getFullYear() === to.getFullYear()) return `${formatDayShort(fromDay)} – ${formatDayShort(toDay)}`;
  return `${formatDayShort(fromDay)}, ${from.getFullYear()} – ${formatDayShort(toDay)}, ${to.getFullYear()}`;
}

export function heatmapGrid(today: string, width: number, rangeDays: HeatmapRange = 365): HeatmapGrid {
  const rangeEndDay = today;
  const rangeStartDay = addDays(today, -(rangeDays - 1));
  const startDay = addDays(rangeStartDay, -dayOfWeek(rangeStartDay));
  const endDay = addDays(today, 6 - dayOfWeek(today));
  let weeks = 0;
  for (let cursor = startDay; cursor <= endDay; cursor = addDays(cursor, 7)) weeks += 1;
  weeks = Math.max(1, weeks);
  const available = Math.max(1, width - 3);
  const attempts: Array<[1 | 2 | 3, 0 | 1]> = rangeDays <= 30
    ? [[3, 1], [2, 1], [1, 1], [1, 0]]
    : rangeDays <= 90
      ? [[2, 1], [1, 1], [1, 0]]
      : [[1, 1], [1, 0]];
  const [blockWidth, cellGap] = attempts.find(([bw, gap]) => weeks * bw + Math.max(0, weeks - 1) * gap <= available)
    ?? attempts[attempts.length - 1];
  const cellWidth = (blockWidth + cellGap) as 1 | 2 | 3 | 4;
  const gridContentWidth = (columnCount: number): number =>
    columnCount * blockWidth + Math.max(0, columnCount - 1) * cellGap;
  let groupWeeks = 1;
  let columns = weeks;
  if (gridContentWidth(weeks) > available) {
    const maxColumns = Math.max(1, Math.floor((available + cellGap) / cellWidth));
    groupWeeks = Math.ceil(weeks / maxColumns);
    columns = Math.ceil(weeks / groupWeeks);
  }
  return {
    weeks,
    columns,
    startDay,
    endDay,
    rangeStartDay,
    rangeEndDay,
    cellWidth,
    blockWidth,
    cellGap,
    groupWeeks,
  };
}

function fitParts(parts: DisplayPart[], maxWidth: number, separator = "  ·  "): string {
  if (maxWidth <= 0) return "";
  let plainLength = 0;
  const chosen: DisplayPart[] = [];
  for (const part of parts) {
    if (!part.plain) continue;
    const nextLength = plainLength + (chosen.length > 0 ? separator.length : 0) + part.plain.length;
    if (nextLength > maxWidth) break;
    chosen.push(part);
    plainLength = nextLength;
  }
  if (chosen.length === 0 && parts.length > 0) {
    const first = parts[0];
    return truncatePlainStyled(first, maxWidth);
  }
  return chosen.map((part) => part.styled).join(separator);
}

const ANSI_PATTERN = /^(\x1b\[[0-9;?]*[ -/]*[@-~])/;

function sliceVisible(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  let visible = 0;
  let index = 0;
  let result = "";
  while (index < text.length) {
    const ansi = ANSI_PATTERN.exec(text.slice(index));
    if (ansi) {
      result += ansi[0];
      index += ansi[0].length;
      continue;
    }
    const codePoint = text.codePointAt(index);
    const char = codePoint === undefined ? text[index] : String.fromCodePoint(codePoint);
    if (visible + 1 > maxChars) break;
    result += char;
    visible += 1;
    index += char.length;
  }
  return result;
}

function visibleLength(text: string): number {
  let visible = 0;
  let index = 0;
  while (index < text.length) {
    const ansi = ANSI_PATTERN.exec(text.slice(index));
    if (ansi) {
      index += ansi[0].length;
      continue;
    }
    const codePoint = text.codePointAt(index);
    const char = codePoint === undefined ? text[index] : String.fromCodePoint(codePoint);
    visible += 1;
    index += char.length;
  }
  return visible;
}

function clampAnsi(line: string, width: number): string {
  if (visibleLength(line) <= width) return line;
  if (width <= 1) return "…";
  return `${sliceVisible(line, width - 1)}…`;
}

function truncatePlainStyled(part: DisplayPart, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (part.plain.length <= maxWidth) return part.styled;
  if (maxWidth === 1) return "…";
  return `${sliceVisible(part.styled, maxWidth - 1)}…`;
}

function joinLeftRight(left: DisplayPart, right: DisplayPart, width: number, style: ChartStyle): string {
  if (left.plain.length + right.plain.length + 1 > width) {
    if (left.plain.length <= width) return left.styled;
    return truncatePlainStyled(left, width);
  }
  const gap = Math.max(1, width - left.plain.length - right.plain.length);
  return `${left.styled}${" ".repeat(gap)}${right.styled}`;
}

function centerWithRight(center: DisplayPart, right: DisplayPart, width: number): string {
  const rightStart = width - right.plain.length;
  const fullPad = Math.max(0, Math.floor((width - center.plain.length) / 2));
  if (fullPad + center.plain.length < rightStart) {
    return `${" ".repeat(fullPad)}${center.styled}${" ".repeat(rightStart - fullPad - center.plain.length)}${right.styled}`;
  }
  const leftWidth = width - right.plain.length - 1;
  if (center.plain.length <= leftWidth) {
    const pad = Math.floor((leftWidth - center.plain.length) / 2);
    const gap = leftWidth - pad - center.plain.length;
    return `${" ".repeat(pad)}${center.styled}${" ".repeat(gap + 1)}${right.styled}`;
  }
  if (center.plain.length <= width) {
    return `${" ".repeat(Math.floor((width - center.plain.length) / 2))}${center.styled}`;
  }
  return truncatePlainStyled(center, width);
}

function packNotes(notes: string[], width: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const note of notes) {
    if (!note) continue;
    const candidate = current ? `${current} · ${note}` : note;
    if (` ${candidate}`.length <= width) {
      current = candidate;
    } else if (current) {
      lines.push(` ${current}`);
      current = note;
    } else {
      const max = Math.max(1, width - 2);
      lines.push(` ${note.slice(0, max)}${note.length > max ? "…" : ""}`);
      current = "";
    }
  }
  if (current) lines.push(` ${current}`);
  return lines;
}

function packParts(parts: DisplayPart[], maxWidth: number, separator = "  ·  "): string[] {
  const lines: string[] = [];
  let current: DisplayPart[] = [];
  let plainLength = 0;
  const flush = (): void => {
    if (current.length === 0) return;
    lines.push(current.map((part) => part.styled).join(separator));
    current = [];
    plainLength = 0;
  };
  for (const part of parts) {
    if (!part.plain) continue;
    const addition = (current.length > 0 ? separator.length : 0) + part.plain.length;
    if (current.length > 0 && plainLength + addition > maxWidth) flush();
    current.push(part);
    plainLength += (current.length > 1 ? separator.length : 0) + part.plain.length;
  }
  flush();
  return lines.length > 0 ? lines : [""];
}

function summaryParts(totals: AggregateTotals, style: ChartStyle): DisplayPart[] {
  const part = (label: string, value: string): DisplayPart => ({
    plain: `${label} ${value}`,
    styled: `${style.muted(label)} ${style.accent(value)}`,
  });
  return [
    part("sessions", formatCount(totals.sessions)),
    part("prompts", formatCount(totals.prompts)),
    part("tools", formatCount(totals.toolCalls)),
    part("tokens", formatCount(totalTokens(totals))),
    part("in", formatCount(totals.inputTokens)),
    part("out", formatCount(totals.outputTokens)),
    part("cache", formatCount(totals.cacheReadTokens + totals.cacheWriteTokens)),
  ];
}

function buildSummaryLines(totals: AggregateTotals, width: number, style: ChartStyle): string[] {
  return packParts(summaryParts(totals, style), Math.max(1, width - 1));
}

function buildPeriodNotes(periodStats: PeriodStats, width: number, style: ChartStyle): string[] {
  const notes: string[] = [];
  const historicalTokens = totalTokens(periodStats.historical);
  if (periodStats.historical.prompts > 0 || historicalTokens > 0 || periodStats.historical.toolCalls > 0) {
    notes.push(`historical copies excluded: ${formatCount(periodStats.historical.prompts)} prompts, ${formatCount(historicalTokens)} tokens, ${formatCount(periodStats.historical.toolCalls)} tools`);
  }
  if (periodStats.totals.missingUsage > 0) {
    notes.push(`${formatCount(periodStats.totals.missingUsage)} ${periodStats.totals.missingUsage === 1 ? "response" : "responses"} without usage`);
  }
  if (periodStats.totals.usageRecords === 0 && periodStats.totals.sessions > 0) notes.push("no recorded token usage");
  return packNotes(notes, width).map((line) => style.dim(line));
}

function centerStyled(plain: string, styled: string, width: number): string {
  if (plain.length >= width) return clampAnsi(styled, width);
  const pad = Math.floor((width - plain.length) / 2);
  return " ".repeat(pad) + styled;
}

function centerRendered(line: string, width: number): string {
  const len = visibleLength(line);
  if (len >= width) return clampAnsi(line, width);
  return " ".repeat(Math.floor((width - len) / 2)) + line;
}

function renderHeatmapColumns(periodStats: PeriodStats, width: number, style: ChartStyle): string[] {
  const totals = periodStats.totals;
  const row = (label: string, value: string): DisplayPart => ({
    plain: `${label} ${value}`,
    styled: `${style.muted(label)} ${style.accent(value)}`,
  });
  const columns = [
    [
      row("sessions", formatCount(totals.sessions)),
      row("directories", formatCount(periodStats.projects.length)),
      row("prompts", formatCount(totals.prompts)),
      row("tools", formatCount(totals.toolCalls)),
    ],
    [
      row("tokens", formatCount(totalTokens(totals))),
      row("in", formatCount(totals.inputTokens)),
      row("out", formatCount(totals.outputTokens)),
      row("cache", formatCount(totals.cacheReadTokens + totals.cacheWriteTokens)),
    ],
    [
      row("longest streak", `${formatCount(periodStats.longestStreakDays)}d`),
      row("longest session", formatDuration(periodStats.longestSessionMs)),
      row("peak day", `${formatCount(periodStats.peakDayTokens)} tokens`),
      row("busiest day", `${formatCount(periodStats.busiestDaySessions)} sessions`),
    ],
  ];
  const widths = columns.map((column) => Math.max(...column.map((entry) => entry.plain.length)));
  let gap = 4;
  let totalWidth = widths.reduce((sum, value) => sum + value, 0) + gap * (columns.length - 1);
  if (totalWidth > width) {
    gap = 2;
    totalWidth = widths.reduce((sum, value) => sum + value, 0) + gap * (columns.length - 1);
  }
  const lines: string[] = [];
  if (totalWidth <= width) {
    const leftPad = Math.floor((width - totalWidth) / 2);
    for (let rowIndex = 0; rowIndex < 4; rowIndex++) {
      let line = " ".repeat(leftPad);
      for (let colIndex = 0; colIndex < columns.length; colIndex++) {
        const entry = columns[colIndex][rowIndex];
        line += entry.styled;
        if (colIndex < columns.length - 1) {
          line += " ".repeat(widths[colIndex] - entry.plain.length + gap);
        }
      }
      lines.push(clampAnsi(line, width));
    }
  } else {
    for (const column of columns) {
      for (const entry of column) {
        lines.push(clampAnsi(centerStyled(entry.plain, entry.styled, width), width));
      }
    }
  }
  return lines;
}

function trims(line: string): string {
  return line.replace(/[ \t]+$/u, "");
}

function tabPart(active: boolean, focused: boolean, label: string, style: ChartStyle): DisplayPart {
  const button = ` ${label} `;
  return { plain: button, styled: style.tab(active, button, focused) };
}

export function renderStatsChrome(options: StatsChromeOptions): string[] {
  const { activeTab, width, style } = options;
  const focusedTab = options.focusedTab ?? null;
  const title: DisplayPart = {
    plain: "Session-kit stats",
    styled: style.bold(style.accent("Session-kit stats")),
  };
  const closeHint: DisplayPart = {
    plain: "esc close",
    styled: `${style.bold(style.text("esc"))} ${style.muted("close")}`,
  };
  const titleLine = clampAnsi(joinLeftRight(title, closeHint, width, style), width);

  const heatmapTab = tabPart(activeTab === "heatmap", focusedTab === "heatmap", "1 Heatmap", style);
  const timelineTab = tabPart(activeTab === "timeline", focusedTab === "timeline", "2 Timeline", style);
  const tabsPlain = `${heatmapTab.plain}${timelineTab.plain}`;
  const tabs = `${heatmapTab.styled}${timelineTab.styled}`;
  const switchHint: DisplayPart = {
    plain: "tab switch",
    styled: `${style.bold(style.text("tab"))} ${style.muted("switch")}`,
  };
  const tabsLine = clampAnsi(centerWithRight({ plain: tabsPlain, styled: tabs }, switchHint, width), width);
  const rule = style.rule("─".repeat(Math.max(1, width)));
  return [rule, titleLine, rule, tabsLine];
}

export function renderStatsFooter(options: { activeTab: StatsTab; width: number; style: ChartStyle; focusRow?: "main" | "sub" }): string[] {
  const { activeTab, width, style } = options;
  const focusRow = options.focusRow ?? "main";
  if (activeTab === "heatmap") {
    return ["", style.rule("─".repeat(Math.max(1, width)))];
  }
  const pairs: Array<[string, string]> = focusRow === "main"
    ? [["←→", "tabs"], ["enter", "open"], ["↓", "content"]]
    : activeTab === "heatmap"
      ? [["←→", "metric"], ["enter", "select"], ["↑", "tabs"]]
      : [["←→", "bucket"], ["↑", "tabs"], ["r", "range"], ["m", "metric"]];
  const formatPair = (key: string, label: string): string => `${style.bold(style.text(key))} ${style.muted(label)}`;
  const chosen: Array<[string, string]> = [];
  let plainLength = 1;
  for (const pair of pairs) {
    const plain = `${pair[0]} ${pair[1]}`;
    const addition = (chosen.length ? 3 : 0) + plain.length;
    if (plainLength + addition > width) continue;
    chosen.push(pair);
    plainLength += addition;
  }
  const styled = style.dim(" ") + chosen
    .map(([key, label]) => formatPair(key, label))
    .join(style.dim(" · "));
  return ["", clampAnsi(styled, width), style.rule("─".repeat(Math.max(1, width)))];
}

function heatCellStyle(level: number, char: string, style: ChartStyle): string {
  return style.heat(level, char);
}

export function renderHeatmapBody(options: HeatmapBodyOptions): string[] {
  const { today, rangeDays, days, metric, periodStats, width, style } = options;
  const grid = heatmapGrid(today, width, rangeDays);
  const lines: string[] = [];
  lines.push("");

  const focusedMetric = options.focusedMetric ?? null;
  const metricTabs = HEATMAP_METRICS.map((m) => tabPart(m === metric, focusedMetric === m, HEATMAP_LABELS[m], style));
  const leftPlain = metricTabs.map((part) => part.plain).join("");
  const leftStyled = metricTabs.map((part) => part.styled).join("");

  const rightPlain = "m metric";
  const rightStyled = `${style.bold(style.text("m"))} ${style.muted("metric")}`;
  const leftMax = Math.max(0, width - rightPlain.length - 1);
  let leftPart: DisplayPart;
  if (leftPlain.length <= leftMax) {
    leftPart = { plain: leftPlain, styled: leftStyled };
  } else {
    const barMetric = focusedMetric ?? metric;
    const activeTab = tabPart(barMetric === metric, true, HEATMAP_LABELS[barMetric], style);
    const compactPlain = activeTab.plain;
    if (compactPlain.length <= leftMax) {
      leftPart = { plain: compactPlain, styled: activeTab.styled };
    } else {
      leftPart = activeTab.plain.length <= leftMax
        ? activeTab
        : {
            plain: activeTab.plain.slice(0, Math.max(0, leftMax - 1)) + (leftMax > 0 ? "…" : ""),
            styled: truncatePlainStyled(activeTab, leftMax),
          };
    }
  }
  lines.push(centerWithRight(leftPart, { plain: rightPlain, styled: rightStyled }, width));
  lines.push("");
  lines.push("");

  const rangeLabel = rangeDays === 365 ? "1y" : `${rangeDays}d`;
  const groupNote = grid.groupWeeks > 1 ? ` · ${grid.groupWeeks}w/col` : "";
  const rangeText = `${rangeLabel} · ${formatDayRange(grid.rangeStartDay, grid.rangeEndDay)}${groupNote}`;
  const rangeHintPlain = "r range";
  const rangeHintStyled = `${style.bold(style.text("r"))} ${style.muted("range")}`;
  const rangePad = Math.max(0, Math.floor((width - rangeText.length) / 2));
  const hintStart = width - rangeHintPlain.length;
  if (rangePad + rangeText.length + 1 <= hintStart) {
    lines.push(clampAnsi(
      `${" ".repeat(rangePad)}${style.dim(rangeText)}${" ".repeat(hintStart - (rangePad + rangeText.length))}${rangeHintStyled}`,
      width,
    ));
  } else {
    lines.push(centerStyled(rangeText, style.dim(rangeText), width));
  }

  lines.push("");

  const cellValues: number[][] = Array.from({ length: 7 }, () => new Array(grid.columns).fill(0));
  const cellHas: boolean[][] = Array.from({ length: 7 }, () => new Array(grid.columns).fill(false));
  let maxValue = 0;
  for (let row = 0; row < 7; row++) {
    for (let column = 0; column < grid.columns; column++) {
      let value = 0;
      let hasDay = false;
      for (let group = 0; group < grid.groupWeeks; group++) {
        const weekIndex = column * grid.groupWeeks + group;
        if (weekIndex >= grid.weeks) break;
        const day = addDays(grid.startDay, weekIndex * 7 + row);
        if (day < grid.rangeStartDay || day > grid.rangeEndDay) continue;
        hasDay = true;
        value += heatmapMetricValue(days[day] ?? emptyDayMetrics(), metric);
      }
      cellValues[row][column] = value;
      cellHas[row][column] = hasDay;
      if (value > maxValue) maxValue = value;
    }
  }

  const contentWidth = 3 + grid.columns * grid.blockWidth + Math.max(0, grid.columns - 1) * grid.cellGap;
  const gridPad = Math.max(0, Math.floor((width - contentWidth) / 2));

  const monthChars = new Array(contentWidth).fill(" ");
  let lastMonthLabelEnd = -1;
  for (let column = 0; column < grid.columns; column++) {
    let day = addDays(grid.startDay, column * grid.groupWeeks * 7);
    if (day < grid.rangeStartDay) day = grid.rangeStartDay;
    if (day > grid.rangeEndDay) continue;
    const month = parseDayKey(day).getMonth();
    let previousMonth = -1;
    if (column > 0) {
      let previousDay = addDays(grid.startDay, (column - 1) * grid.groupWeeks * 7);
      if (previousDay < grid.rangeStartDay) previousDay = grid.rangeStartDay;
      if (previousDay <= grid.rangeEndDay) previousMonth = parseDayKey(previousDay).getMonth();
    }
    if (month !== previousMonth) {
      const startColumn = 3 + column * grid.cellWidth;
      const label = MONTH_LABELS[month];
      if (startColumn > lastMonthLabelEnd && startColumn + label.length <= contentWidth) {
        for (let index = 0; index < label.length; index++) monthChars[startColumn + index] = label[index];
        lastMonthLabelEnd = startColumn + label.length;
      }
    }
  }
  const monthLine = trims(monthChars.join(""));
  if (monthLine) lines.push(" ".repeat(gridPad) + style.dim(monthLine));

  const rowLabels: Record<number, string> = { 1: "Mo", 3: "We", 5: "Fr" };
  for (let row = 0; row < 7; row++) {
    const label = rowLabels[row] ?? "";
    let styledLine = label ? `${style.muted(label)} ` : "   ";
    for (let column = 0; column < grid.columns; column++) {
      let chunk = " ".repeat(grid.blockWidth);
      if (cellHas[row][column]) {
        const value = cellValues[row][column];
        const level = value <= 0 || maxValue <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((value / maxValue) * 4)));
        if (level === 0) {
          const padLeft = Math.floor((grid.blockWidth - 1) / 2);
          chunk = `${" ".repeat(padLeft)}${heatCellStyle(0, "·", style)}${" ".repeat(grid.blockWidth - 1 - padLeft)}`;
        } else {
          chunk = heatCellStyle(level, "■".repeat(grid.blockWidth), style);
        }
      }
      styledLine += chunk;
      if (column < grid.columns - 1) styledLine += " ".repeat(grid.cellGap);
    }
    lines.push(" ".repeat(gridPad) + trims(styledLine));
  }

  lines.push("");
  lines.push("");

  lines.push(...renderHeatmapColumns(periodStats, width, style));
  const notes = buildPeriodNotes(periodStats, width, style);
  for (const note of notes) lines.push(centerRendered(note, width));

  return lines.map((line) => clampAnsi(line, width));
}

export function renderTimelineBody(options: TimelineBodyOptions): string[] {
  const { today, rangeDays, metric, buckets, selectedIndex, periodStats, selectedStats, width, style } = options;
  const lines: string[] = [];
  if (buckets.length === 0) return [style.dim("No data")];

  const startDay = addDays(today, -(rangeDays - 1));
  const metricLabel = TIMELINE_LABELS[metric];
  const titleLeft: DisplayPart = {
    plain: `Activity · ${metricLabel} · ${rangeDays}d`,
    styled: `${style.bold(style.accent("Activity"))}${style.dim(" · ")}${style.text(metricLabel)}${style.dim(` · ${rangeDays}d`)}`,
  };
  const titleRight: DisplayPart = {
    plain: formatDayRange(startDay, today),
    styled: style.dim(formatDayRange(startDay, today)),
  };
  lines.push(joinLeftRight(titleLeft, titleRight, width, style));

  const totals = periodStats.totals;
  lines.push(...buildSummaryLines(totals, width, style));

  const clampIndex = Math.max(0, Math.min(buckets.length - 1, selectedIndex));
  const graphWidth = Math.max(10, width - 2);
  const cellWidth = buckets.length * 2 <= graphWidth ? 2 : 1;
  const maxBars = Math.max(1, Math.floor(graphWidth / cellWidth));
  const visibleCount = Math.min(buckets.length, maxBars);
  const startIndex = Math.max(0, Math.min(selectedIndex - Math.floor(visibleCount / 2), buckets.length - visibleCount));
  const visible = buckets.slice(startIndex, startIndex + visibleCount);
  const selectedVisible = clampIndex - startIndex;

  const maxValue = Math.max(0, ...buckets.map((bucket) => bucket.value));
  lines.push("");
  for (let row = 0; row < GRAPH_ROWS; row++) {
    let line = "  ";
    for (let index = 0; index < visible.length; index++) {
      const bucket = visible[index];
      const height = bucket.value <= 0 || maxValue <= 0
        ? 0
        : Math.min(GRAPH_ROWS, Math.max(1, Math.ceil((bucket.value / maxValue) * GRAPH_ROWS)));
      const filled = row >= GRAPH_ROWS - height;
      const char = filled ? "█" : " ";
      const selected = index === selectedVisible;
      const styled = filled ? style.bar(selected, char) : char;
      line += styled + (cellWidth === 2 ? " " : "");
    }
    lines.push(trims(line));
  }
  lines.push("  " + style.rule("─".repeat(Math.min(graphWidth, visibleCount * cellWidth))));

  // X-axis labels: start / middle / end of the visible window.
  const axis = new Array(Math.max(0, visibleCount * cellWidth)).fill(" ");
  const placeLabel = (text: string, startColumn: number): void => {
    if (startColumn < 0) startColumn = 0;
    if (startColumn + text.length > axis.length) startColumn = Math.max(0, axis.length - text.length);
    if (startColumn < 0) return;
    for (let i = 0; i < text.length && startColumn + i < axis.length; i++) axis[startColumn + i] = text[i];
  };
  const firstVisible = visible[0];
  const lastVisible = visible[visible.length - 1];
  if (firstVisible) placeLabel(formatDayShort(firstVisible.fromDay), 0);
  if (lastVisible && axis.length >= formatDayShort(lastVisible.toDay).length + 1) {
    placeLabel(formatDayShort(lastVisible.toDay), axis.length - formatDayShort(lastVisible.toDay).length);
  }
  if (visible.length >= 4) {
    const middleBucket = visible[Math.floor(visible.length / 2)];
    const midLabel = formatDayShort(middleBucket.fromDay);
    const midCol = Math.floor((axis.length - midLabel.length) / 2);
    const startLabel = firstVisible ? formatDayShort(firstVisible.fromDay).length : 0;
    const endLabel = lastVisible ? formatDayShort(lastVisible.toDay).length : 0;
    if (midCol >= startLabel + 2 && midCol + midLabel.length <= axis.length - endLabel - 2) placeLabel(midLabel, midCol);
  }
  lines.push("  " + style.muted(trims(axis.join(""))));

  const selectedBucket = buckets[clampIndex];
  const bucketLabel = formatDayRange(selectedBucket.fromDay, selectedBucket.toDay);
  const st = selectedStats.totals;
  const bucketTokens = totalTokens(st);
  lines.push("");
  lines.push(fitParts([
    { plain: `▸ ${bucketLabel}`, styled: `${style.accent("▸ ")}${style.bold(style.text(bucketLabel))}` },
    { plain: `${formatCount(st.sessions)} sessions`, styled: `${style.muted("sessions ")}${style.accent(formatCount(st.sessions))}` },
    { plain: `${formatCount(st.prompts)} prompts`, styled: `${style.muted("prompts ")}${style.accent(formatCount(st.prompts))}` },
    { plain: `${formatCount(st.toolCalls)} tools`, styled: `${style.muted("tools ")}${style.accent(formatCount(st.toolCalls))}` },
    { plain: `${formatCount(bucketTokens)} tokens`, styled: `${style.muted("tokens ")}${style.accent(formatCount(bucketTokens))}` },
  ], width - 1, "  ·  "));

  lines.push("");

  const totalT = totalTokens(totals);
  lines.push(renderBreakdownLine("Models", periodStats.models, totalT, width, style));
  lines.push(renderBreakdownLine("Providers", periodStats.providers, totalT, width, style));
  lines.push(renderBreakdownLine("Projects", periodStats.projects, totalT, width, style));

  lines.push(...buildPeriodNotes(periodStats, width, style));

  return lines.map((line) => clampAnsi(line, width));
}

function renderBreakdownLine(
  label: string,
  rows: BreakdownRow[],
  totalTokensValue: number,
  width: number,
  style: ChartStyle,
): string {
  const prefixPlain = label.padEnd(10);
  const prefixStyled = style.dim(prefixPlain);
  if (rows.length === 0 || totalTokensValue <= 0) {
    return `${prefixStyled}${style.dim("—")}`;
  }
  const top = rows.slice(0, 3);
  const entries: DisplayPart[] = [];
  for (const row of top) {
    const name = truncateText(row.label, Math.max(8, Math.min(24, Math.floor(width / 3))));
    const pct = formatPercent(row.share);
    entries.push({
      plain: `${name} ${pct}`,
      styled: `${style.text(name)} ${style.accent(pct)}`,
    });
  }
  const shownTokens = top.reduce((sum, row) => sum + row.tokens, 0);
  const remaining = rows.slice(3);
  if (remaining.length > 0) {
    const otherShare = totalTokensValue > 0 ? Math.max(0, (totalTokensValue - shownTokens) / totalTokensValue) : 0;
    entries.push({
      plain: `other ${formatPercent(otherShare)}`,
      styled: `${style.text("other")} ${style.accent(formatPercent(otherShare))}`,
    });
  }
  const available = Math.max(0, width - prefixPlain.length);
  const content = fitParts(entries, available, "  ·  ");
  return `${prefixStyled}${content}`;
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return "…";
  return `${text.slice(0, maxLength - 1)}…`;
}

export function renderLoadingPanel(options: {
  width: number;
  style: ChartStyle;
  completed: number;
  total: number;
}): string[] {
  const { width, style, completed, total } = options;
  const suffix = total > 0 ? `  ${completed}/${total}` : "";
  const prefix = total > 0 ? "Collecting sessions  " : "Collecting sessions...";
  const barWidth = Math.max(2, Math.min(30, width - prefix.length - suffix.length));
  const ratio = total > 0 ? Math.max(0, Math.min(1, completed / total)) : 0;
  const filled = Math.round(barWidth * ratio);
  const bar = `${style.accent("█".repeat(filled))}${style.dim("░".repeat(barWidth - filled))}`;
  const label = total > 0 ? `${prefix}${bar}${suffix}` : prefix;
  return [
    style.bold(style.accent("Session-kit stats")),
    "",
    label,
    "",
    style.dim("esc cancel"),
  ].map((line) => clampAnsi(line, width));
}

export function renderErrorPanel(options: { width: number; style: ChartStyle; message: string }): string[] {
  const { width, style, message } = options;
  return [
    style.bold(style.accent("Session-kit stats")),
    "",
    style.error("Could not load session analytics"),
    style.error(truncateText(message, Math.max(1, width))),
    "",
    style.dim("esc close"),
  ].map((line) => clampAnsi(line, width));
}

export const __test = {
  HEATMAP_METRICS,
  TIMELINE_METRICS,
  GRAPH_ROWS,
};
