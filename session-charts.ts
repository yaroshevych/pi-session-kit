import {
  addDays,
  daysInRange,
  formatDayLong,
  formatDayShort,
  parseDayKey,
  totalTokens,
  type AggregateTotals,
  type BaseMetrics,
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
  tab(active: boolean, text: string): string;
  heat(level: number, text: string): string;
  selected(text: string): string;
  bar(selected: boolean, text: string): string;
  rule(text: string): string;
};

export type StatsTab = "heatmap" | "timeline";
export type StatsScope = "project" | "all";

export type HeatmapGrid = {
  weeks: number;
  startDay: string;
  endDay: string;
};

export type StatsChromeOptions = {
  activeTab: StatsTab;
  scope: StatsScope;
  width: number;
  style: ChartStyle;
};

export type HeatmapBodyOptions = {
  today: string;
  selectedDay: string;
  days: Record<string, DayMetrics>;
  metric: HeatmapMetric;
  dayStats: AggregateTotals;
  dayHistorical?: BaseMetrics;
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

const HEATMAP_METRICS: HeatmapMetric[] = ["sessions", "prompts", "tokens", "toolCalls"];
const TIMELINE_METRICS: TimelineMetric[] = ["tokens", "sessions", "prompts", "inputTokens", "outputTokens", "cacheTokens", "toolCalls", "cost"];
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

export function nextTimelineMetric(metric: TimelineMetric): TimelineMetric {
  return TIMELINE_METRICS[(TIMELINE_METRICS.indexOf(metric) + 1) % TIMELINE_METRICS.length];
}

export function nextTimelineRange(range: 7 | 30 | 90): 7 | 30 | 90 {
  return range === 7 ? 30 : range === 30 ? 90 : 7;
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
    case "tokens": return totalTokens(metrics);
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

export function formatDayRange(fromDay: string, toDay: string): string {
  if (fromDay === toDay) return formatDayShort(fromDay);
  const from = parseDayKey(fromDay);
  const to = parseDayKey(toDay);
  if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear()) {
    return `${MONTH_LABELS[from.getMonth()]} ${from.getDate()}–${to.getDate()}`;
  }
  return `${formatDayShort(fromDay)} – ${formatDayShort(toDay)}`;
}

export function heatmapGrid(today: string, width: number): HeatmapGrid {
  const available = Math.max(1, Math.floor((width - 3) / 2));
  const weeks = Math.max(1, Math.min(12, available));
  const todayDate = parseDayKey(today);
  const weekStart = addDays(today, -todayDate.getDay());
  const startDay = addDays(weekStart, -(weeks - 1) * 7);
  const endDay = addDays(startDay, weeks * 7 - 1);
  return { weeks, startDay, endDay };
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

function trims(line: string): string {
  return line.replace(/[ \t]+$/u, "");
}

export function renderStatsChrome(options: StatsChromeOptions): string[] {
  const { activeTab, scope, width, style } = options;
  const title: DisplayPart = { plain: "Session analytics", styled: style.bold(style.accent("Session analytics")) };
  const projectPart = scope === "project" ? style.accent(style.bold("Project")) : style.dim("Project");
  const allPart = scope === "all" ? style.accent(style.bold("All projects")) : style.dim("All projects");
  const scopeStyled = `${projectPart}${style.dim(" · ")}${allPart}`;
  const scopePlain = "Project · All projects";
  const firstLine = joinLeftRight(title, { plain: scopePlain, styled: scopeStyled }, width, style);

  const heatmapTab = style.tab(activeTab === "heatmap", " 1 Heatmap ");
  const timelineTab = style.tab(activeTab === "timeline", " 2 Timeline ");
  const tabs = `${heatmapTab} ${timelineTab}`;
  const tabsPlain = " 1 Heatmap  2 Timeline";
  const secondLine = tabsPlain.length > width ? truncatePlainStyled({ plain: tabsPlain, styled: tabs }, width) : tabs;

  const rule = style.rule("─".repeat(Math.max(1, width)));
  return [firstLine, secondLine, rule];
}

export function renderStatsFooter(options: { activeTab: StatsTab; width: number; style: ChartStyle }): string[] {
  const { activeTab, width, style } = options;
  const pairs = activeTab === "heatmap"
    ? [
        ["←→", "day"], ["↑↓", "week"], ["m", "metric"], ["p", "scope"], ["tab", "timeline"],
      ]
    : [
        ["←→", "bucket"], ["r", "range"], ["m", "metric"], ["p", "scope"], ["tab", "heatmap"],
      ];
  const escPair: [string, string] = ["esc", "close"];
  const formatPair = (key: string, label: string): string => `${style.bold(style.text(key))} ${style.muted(label)}`;
  const chosen: Array<[string, string]> = [];
  let plainLength = 1; // leading space
  for (const pair of pairs) {
    const plain = `${pair[0]} ${pair[1]}`;
    const addition = (chosen.length ? 3 : 0) + plain.length;
    // Reserve space for the always-visible close hint when possible.
    const reserved = 3 + escPair[0].length + 1 + escPair[1].length;
    if (plainLength + addition + reserved > width) continue;
    chosen.push(pair);
    plainLength += addition;
  }
  chosen.push(escPair);
  const styled = style.dim(" ") + chosen
    .map(([key, label]) => formatPair(key, label))
    .join(style.dim(" · "));
  return [clampAnsi(styled, width)];
}

function heatCellStyle(level: number, char: string, style: ChartStyle): string {
  return style.heat(level, char);
}

export function renderHeatmapBody(options: HeatmapBodyOptions): string[] {
  const { today, selectedDay, days, metric, dayStats, dayHistorical, width, style } = options;
  const grid = heatmapGrid(today, width);
  const lines: string[] = [];

  const metricLabel = HEATMAP_LABELS[metric];
  const titleLeft: DisplayPart = {
    plain: `Activity · ${metricLabel}`,
    styled: `${style.bold(style.accent("Activity"))}${style.dim(" · ")}${style.text(metricLabel)}`,
  };
  const rangeLabel = formatDayRange(grid.startDay, today);
  const titleRight: DisplayPart = {
    plain: `${grid.weeks}w · ${rangeLabel}`,
    styled: style.dim(`${grid.weeks}w · ${rangeLabel}`),
  };
  lines.push(joinLeftRight(titleLeft, titleRight, width, style));

  // Month labels.
  const monthChars = new Array(Math.max(0, width)).fill(" ");
  let lastMonthLabelEnd = -1;
  for (let week = 0; week < grid.weeks; week++) {
    const weekStart = addDays(grid.startDay, week * 7);
    const month = parseDayKey(weekStart).getMonth();
    const previousWeekMonth = week > 0 ? parseDayKey(addDays(grid.startDay, (week - 1) * 7)).getMonth() : -1;
    if (month !== previousWeekMonth) {
      const column = 3 + week * 2;
      const label = MONTH_LABELS[month];
      if (column > lastMonthLabelEnd && column + label.length <= width) {
        for (let index = 0; index < label.length; index++) monthChars[column + index] = label[index];
        lastMonthLabelEnd = column + label.length;
      }
    }
  }
  const monthLine = trims(monthChars.join(""));
  if (monthLine) lines.push(style.dim(monthLine));

  // Compute intensity scale from the visible window.
  let maxValue = 0;
  for (const day of daysInRange(grid.startDay, today)) {
    const metrics = days[day] ?? emptyDayMetrics();
    maxValue = Math.max(maxValue, heatmapMetricValue(metrics, metric));
  }

  const rowLabels: Record<number, string> = { 1: "Mo", 3: "We", 5: "Fr" };
  for (let row = 0; row < 7; row++) {
    const label = rowLabels[row] ?? "";
    let line = label ? `${style.muted(label)} ` : "   ";
    for (let week = 0; week < grid.weeks; week++) {
      const day = addDays(grid.startDay, week * 7 + row);
      if (day > today) {
        line += "  ";
        continue;
      }
      const metrics = days[day] ?? emptyDayMetrics();
      const value = heatmapMetricValue(metrics, metric);
      const level = value <= 0 || maxValue <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((value / maxValue) * 4)));
      const char = level === 0 ? "·" : "■";
      const styled = day === selectedDay
        ? style.selected(heatCellStyle(level, char, style))
        : heatCellStyle(level, char, style);
      line += `${styled} `;
    }
    lines.push(trims(line));
  }

  // Legend.
  const legendParts: string[] = [style.dim("   Less ")];
  for (let level = 0; level <= 4; level++) {
    legendParts.push(heatCellStyle(level, level === 0 ? "·" : "■", style));
    if (level < 4) legendParts.push(" ");
  }
  legendParts.push(style.dim(" More"));
  lines.push(legendParts.join(""));

  lines.push("");

  // Selected day details.
  const dateTitle = style.bold(style.text(formatDayLong(selectedDay)));
  lines.push(trims(dateTitle));

  const sessions = dayStats.sessions;
  const prompts = dayStats.prompts;
  const tools = dayStats.toolCalls;
  const tokens = totalTokens(dayStats);
  lines.push(fitParts([
    { plain: `${formatCount(sessions)} sessions`, styled: `${style.muted("sessions ")}${style.accent(formatCount(sessions))}` },
    { plain: `${formatCount(prompts)} prompts`, styled: `${style.muted("prompts ")}${style.accent(formatCount(prompts))}` },
    { plain: `${formatCount(tools)} tool calls`, styled: `${style.muted("tools ")}${style.accent(formatCount(tools))}` },
  ], width - 1));

  const costText = formatCost(dayStats.cost, dayStats.costRecords, dayStats.usageRecords);
  const tokenParts: DisplayPart[] = [
    { plain: `${formatCount(tokens)} tokens`, styled: `${style.muted("tokens ")}${style.accent(formatCount(tokens))}` },
    { plain: `in ${formatCount(dayStats.inputTokens)}`, styled: `${style.muted("in ")}${style.text(formatCount(dayStats.inputTokens))}` },
    { plain: `out ${formatCount(dayStats.outputTokens)}`, styled: `${style.muted("out ")}${style.text(formatCount(dayStats.outputTokens))}` },
    { plain: `cache ${formatCount(dayStats.cacheReadTokens + dayStats.cacheWriteTokens)}`, styled: `${style.muted("cache ")}${style.text(formatCount(dayStats.cacheReadTokens + dayStats.cacheWriteTokens))}` },
    { plain: `est. cost ${costText}`, styled: `${style.muted("est. cost ")}${style.accent(costText)}` },
  ];
  lines.push(fitParts(tokenParts, width - 1));

  const notes: string[] = [];
  if (dayHistorical) {
    const histTokens = totalTokens(dayHistorical);
    if (dayHistorical.prompts > 0 || histTokens > 0 || dayHistorical.toolCalls > 0) {
      notes.push(`+${formatCount(dayHistorical.prompts)} prompts, ${formatCount(histTokens)} tokens, ${formatCount(dayHistorical.toolCalls)} tools from historical copies (excluded)`);
    }
  }
  if (dayStats.missingUsage > 0) notes.push(`${formatCount(dayStats.missingUsage)} ${dayStats.missingUsage === 1 ? "response" : "responses"} without usage`);
  if (dayStats.usageRecords > 0 && dayStats.costRecords < dayStats.usageRecords) notes.push(`cost from ${dayStats.costRecords}/${dayStats.usageRecords} usage records`);
  for (const noteLine of packNotes(notes, width)) lines.push(style.dim(noteLine));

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
  const totalCost = formatCost(totals.cost, totals.costRecords, totals.usageRecords);
  lines.push(fitParts([
    { plain: `${formatCount(totals.sessions)} sessions`, styled: `${style.muted("sessions ")}${style.accent(formatCount(totals.sessions))}` },
    { plain: `${formatCount(totals.prompts)} prompts`, styled: `${style.muted("prompts ")}${style.accent(formatCount(totals.prompts))}` },
    { plain: `${formatCount(totals.toolCalls)} tools`, styled: `${style.muted("tools ")}${style.accent(formatCount(totals.toolCalls))}` },
    { plain: `est. cost ${totalCost}`, styled: `${style.muted("est. cost ")}${style.accent(totalCost)}` },
  ], width - 1));
  const tokens = totalTokens(totals);
  lines.push(fitParts([
    { plain: `${formatCount(tokens)} tokens`, styled: `${style.muted("tokens ")}${style.accent(formatCount(tokens))}` },
    { plain: `${formatCount(totals.inputTokens)} input`, styled: `${style.muted("input ")}${style.text(formatCount(totals.inputTokens))}` },
    { plain: `${formatCount(totals.outputTokens)} output`, styled: `${style.muted("output ")}${style.text(formatCount(totals.outputTokens))}` },
    { plain: `${formatCount(totals.cacheReadTokens + totals.cacheWriteTokens)} cache`, styled: `${style.muted("cache ")}${style.text(formatCount(totals.cacheReadTokens + totals.cacheWriteTokens))}` },
  ], width - 1));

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
  const bucketCost = formatCost(st.cost, st.costRecords, st.usageRecords);
  const bucketTokens = totalTokens(st);
  lines.push("");
  lines.push(fitParts([
    { plain: `▸ ${bucketLabel}`, styled: `${style.accent("▸ ")}${style.bold(style.text(bucketLabel))}` },
    { plain: `${formatCount(st.sessions)} sessions`, styled: `${style.muted("sessions ")}${style.accent(formatCount(st.sessions))}` },
    { plain: `${formatCount(st.prompts)} prompts`, styled: `${style.muted("prompts ")}${style.accent(formatCount(st.prompts))}` },
    { plain: `${formatCount(st.toolCalls)} tools`, styled: `${style.muted("tools ")}${style.accent(formatCount(st.toolCalls))}` },
    { plain: `${formatCount(bucketTokens)} tokens`, styled: `${style.muted("tokens ")}${style.accent(formatCount(bucketTokens))}` },
    { plain: `est. cost ${bucketCost}`, styled: `${style.muted("est. cost ")}${style.accent(bucketCost)}` },
  ], width - 1, "  ·  "));

  lines.push("");

  const totalT = totalTokens(totals);
  lines.push(renderBreakdownLine("Models", periodStats.models, totalT, width, style));
  lines.push(renderBreakdownLine("Providers", periodStats.providers, totalT, width, style));
  lines.push(renderBreakdownLine("Projects", periodStats.projects, totalT, width, style));

  const notes: string[] = [];
  const historicalTokens = totalTokens(periodStats.historical);
  if (periodStats.historical.prompts > 0 || historicalTokens > 0 || periodStats.historical.toolCalls > 0) {
    notes.push(`historical copies excluded: ${formatCount(periodStats.historical.prompts)} prompts, ${formatCount(historicalTokens)} tokens, ${formatCount(periodStats.historical.toolCalls)} tools`);
  }
  if (periodStats.importedSessions > 0) notes.push(`${formatCount(periodStats.importedSessions)} imported ${periodStats.importedSessions === 1 ? "session" : "sessions"} · usage unavailable`);
  if (totals.missingUsage > 0) notes.push(`${formatCount(totals.missingUsage)} ${totals.missingUsage === 1 ? "response" : "responses"} without usage`);
  if (totals.usageRecords > 0 && totals.costRecords === 0) notes.push("cost unavailable");
  else if (totals.usageRecords > 0 && totals.costRecords < totals.usageRecords) notes.push(`cost from ${totals.costRecords}/${totals.usageRecords} usage records`);
  if (totals.usageRecords === 0 && totals.sessions > 0) notes.push("no recorded token usage");
  for (const noteLine of packNotes(notes, width)) lines.push(style.dim(noteLine));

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
    style.bold(style.accent("Session analytics")),
    "",
    label,
    "",
    style.dim("esc cancel"),
  ].map((line) => clampAnsi(line, width));
}

export function renderErrorPanel(options: { width: number; style: ChartStyle; message: string }): string[] {
  const { width, style, message } = options;
  return [
    style.bold(style.accent("Session analytics")),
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
