import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  bucketDaysForRange,
  formatDayLong,
  localDateKey,
  parseDayKey,
} from "../session-analytics.ts";
import {
  alignBodyHeights,
  formatCompact,
  formatCost,
  formatDayRange,
  formatDuration,
  formatPercent,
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
  statsClickTargets,
  timelineMetricValue,
  type ChartStyle,
} from "../session-charts.ts";
import type {
  AggregateTotals,
  BaseMetrics,
  BreakdownRow,
  DayMetrics,
  PeriodStats,
  TimelineBucket,
  TimelineMetric,
} from "../session-analytics.ts";

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\]8;;[^\x1b\x07]*(?:\x1b\\|\x07)/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

function plainStyle(): ChartStyle {
  const id = (text: string) => text;
  return {
    accent: id,
    text: id,
    muted: id,
    dim: id,
    bold: id,
    underline: id,
    warning: id,
    error: id,
    inverse: id,
    tab: (_active, text) => text,
    heat: (_level, text) => text,
    selected: id,
    bar: (_selected, text) => text,
    rule: id,
  };
}

function mockStyle(variant: "dark" | "light", calls?: { heat: number[]; tabs: boolean[] }): ChartStyle {
  const code = (n: number) => `\x1b[38;5;${variant === "dark" ? n : 150 + n}m`;
  const wrap = (n: number) => (text: string) => `${code(n)}${text}\x1b[0m`;
  return {
    accent: wrap(39),
    text: wrap(37),
    muted: wrap(90),
    dim: wrap(240),
    bold: (text) => `\x1b[1m${text}\x1b[0m`,
    underline: (text) => `\x1b[4m${text}\x1b[24m`,
    warning: wrap(33),
    error: wrap(31),
    inverse: (text) => `\x1b[7m${text}\x1b[0m`,
    tab: (active, text) => {
      calls?.tabs.push(active);
      if (active) return `\x1b[48;5;${variant === "dark" ? 238 : 254}m\x1b[1m${text}\x1b[0m`;
      return `${code(90)}${text}\x1b[0m`;
    },
    heat: (level, text) => {
      calls?.heat.push(level);
      return `${code(level === 0 ? 240 : level + 16)}${text}\x1b[0m`;
    },
    selected: (text) => `\x1b[7m${text}\x1b[0m`,
    bar: (selected, text) => selected ? `\x1b[1m${code(39)}${text}\x1b[0m` : `${code(39)}${text}\x1b[0m`,
    rule: wrap(240),
  };
}

function assertFits(lines: string[], width: number): void {
  for (const line of lines) {
    const visible = stripAnsi(line);
    assert.ok(visible.length <= width, `line exceeds ${width} (${visible.length}): ${JSON.stringify(visible)}`);
  }
}

function dayMetrics(overrides: Partial<DayMetrics> = {}): DayMetrics {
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
    ...overrides,
  };
}

function baseMetrics(overrides: Partial<BaseMetrics> = {}): BaseMetrics {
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
    ...overrides,
  };
}

function totals(overrides: Partial<AggregateTotals> = {}): AggregateTotals {
  return { ...baseMetrics(), sessions: 0, ...overrides };
}

function row(label: string, tokens: number, share: number, cost = 0): BreakdownRow {
  return {
    key: label,
    label,
    tokens,
    inputTokens: tokens,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost,
    prompts: 0,
    toolCalls: 0,
    sessions: 1,
    share,
  };
}

function periodStats(fromDay: string, toDay: string, overrides: Partial<PeriodStats> = {}): PeriodStats {
  return {
    fromDay,
    toDay,
    totals: totals(),
    longestStreakDays: 0,
    longestSessionMs: 0,
    peakDayTokens: 0,
    busiestDaySessions: 0,
    daily: {},
    historical: baseMetrics(),
    historicalDaily: {},
    models: [],
    providers: [],
    projects: [],
    importedSessions: 0,
    ...overrides,
  };
}

function makeBuckets(today: string, range: 30 | 90 | 365, values: number[]): TimelineBucket[] {
  const bucketDays = bucketDaysForRange(range);
  const start = addDays(today, -(range - 1));
  const buckets: TimelineBucket[] = [];
  let cursor = start;
  let index = 0;
  while (cursor <= today) {
    const endCandidate = addDays(cursor, bucketDays - 1);
    const toDay = endCandidate > today ? today : endCandidate;
    buckets.push({ fromDay: cursor, toDay, value: values[index % values.length] ?? 0 });
    cursor = addDays(toDay, 1);
    index++;
  }
  return buckets;
}

describe("session stats rendering", () => {
  const today = "2026-12-26";

  it("renders a 1y default-style heatmap with centered grid and three-column stats", () => {
    const days: Record<string, DayMetrics> = {};
    days[today] = dayMetrics({
      sessions: 4,
      prompts: 6,
      toolCalls: 8,
      inputTokens: 120_000,
      outputTokens: 30_000,
      cacheReadTokens: 10_000,
      cacheWriteTokens: 5_000,
      cost: 1.25,
      usageRecords: 4,
      costRecords: 3,
      missingUsage: 1,
    });
    days[addDays(today, -1)] = dayMetrics({ sessions: 1, prompts: 1, inputTokens: 40_000 });
    days[addDays(today, -2)] = dayMetrics({ sessions: 2, prompts: 2, inputTokens: 80_000 });
    days[addDays(today, -3)] = dayMetrics({ sessions: 3, prompts: 3, inputTokens: 120_000 });
    days[addDays(today, -4)] = dayMetrics({ sessions: 4, prompts: 4, inputTokens: 160_000 });

    const heatPeriod = periodStats(today, today, {
      totals: totals({
        sessions: 4,
        prompts: 6,
        toolCalls: 8,
        inputTokens: 120_000,
        outputTokens: 30_000,
        cacheReadTokens: 10_000,
        cacheWriteTokens: 5_000,
        cost: 1.25,
        usageRecords: 4,
        costRecords: 3,
        missingUsage: 1,
      }),
      historical: baseMetrics({ prompts: 2, toolCalls: 1, inputTokens: 5_000 }),
      importedSessions: 1,
      projects: [row("/work/demo", 1000, 1)],
      longestStreakDays: 14,
      longestSessionMs: (3 * 24 + 14) * 60 * 60 * 1000,
      peakDayTokens: 123_000_000,
      busiestDaySessions: 55,
    });
    const calls = { heat: [] as number[], tabs: [] as boolean[] };
    const styled = mockStyle("dark", calls);
    const lines = renderHeatmapBody({
      today,
      rangeDays: 365,
      days,
      metric: "tokens",
      periodStats: heatPeriod,
      width: 80,
      style: styled,
    });
    const visible = lines.map(stripAnsi);
    const text = visible.join("\n");
    assertFits(lines, 80);
    assert.ok(!text.includes("Activity"));
    assert.ok(text.includes("Sessions"));
    assert.ok(text.includes("Prompts"));
    assert.ok(text.includes("Tokens"));
    assert.ok(text.includes("Tool calls"));
    assert.ok(text.includes("m metric"));
    const metricLine = visible.find((line) => line.includes("Tool calls"));
    assert.ok(metricLine);
    assert.ok(metricLine!.startsWith(" ".repeat(20) + " Tokens"));
    assert.ok(!metricLine!.includes("Activity"));
    assert.ok(metricLine!.endsWith("m metric"));
    assert.ok(text.includes("1y · Dec 27, 2025 – Dec 26, 2026"));
    // Three centered stat columns under the heatmap.
    assert.ok(text.includes("sessions 4"));
    assert.ok(text.includes("folders 1"));
    assert.ok(text.includes("prompts 6"));
    assert.ok(text.includes("tools 8"));
    assert.ok(text.includes("tokens 165k"));
    assert.ok(text.includes("in 120k"));
    assert.ok(text.includes("out 30k"));
    assert.ok(text.includes("cache 15k"));
    assert.ok(text.includes("max streak 14d"));
    assert.ok(text.includes("max session 3d 14h"));
    assert.ok(text.includes("peak day 123m tokens"));
    assert.ok(text.includes("most in a day 55 sessions"));
    const expectedStatPad = Math.floor((80 - ((8 + 1 + 1) + 4 + (6 + 1 + 6) + 4 + (13 + 1 + 11))) / 2);
    const heatStatLine = visible.find((line) => line.includes("sessions 4") && line.includes("tokens 165k"));
    assert.ok(heatStatLine);
    assert.equal(heatStatLine.indexOf("sessions 4"), expectedStatPad);
    const altPeriod = periodStats(today, today, {
      totals: totals({
        sessions: 1234,
        prompts: 9876,
        toolCalls: 5432,
        inputTokens: 1_000_000,
        outputTokens: 2_000_000,
        cacheReadTokens: 500_000,
        usageRecords: 1234,
      }),
      projects: [row("/a", 1, 1), row("/b", 1, 1)],
      longestStreakDays: 365,
      longestSessionMs: (20 * 24) * 60 * 60 * 1000,
      peakDayTokens: 999_900_000,
      busiestDaySessions: 999,
    });
    const altHeat = renderHeatmapBody({
      today,
      rangeDays: 30,
      days: {},
      metric: "tokens",
      periodStats: altPeriod,
      width: 80,
      style: plainStyle(),
    });
    assertFits(altHeat, 80);
    const altStatLine = altHeat.map(stripAnsi).find((line) => line.includes("sessions 1.2k") && line.includes("tokens 3.5m"));
    assert.ok(altStatLine);
    assert.ok(altStatLine.indexOf("sessions 1.2k") < altStatLine.indexOf("tokens"));
    assert.ok(!text.includes("cost"));
    assert.ok(!text.includes("Less"));
    assert.ok(!text.includes("More"));
    assert.ok(text.includes("historical copies excluded"));
    assert.ok(!text.includes("imported"));
    assert.ok(text.includes("response without usage"));
    assert.ok(!text.includes("cost"));
    assert.ok(!text.includes(formatDayLong(today)));
    assert.ok(calls.heat.includes(0));
    assert.ok(calls.heat.includes(1));
    assert.ok(calls.heat.includes(2));
    assert.ok(calls.heat.includes(3));
    assert.ok(calls.heat.includes(4));

    // Range label and grid are horizontally centered.
    const rangeText = "1y · Dec 27, 2025 – Dec 26, 2026";
    const rangeIndex = visible.findIndex((line) => line.includes(rangeText));
    assert.ok(rangeIndex >= 0);
    const expectedPad = " ".repeat(Math.floor((80 - rangeText.length) / 2));
    assert.ok(visible[rangeIndex].startsWith(expectedPad + rangeText));
    assert.ok(visible[rangeIndex].endsWith("r range"));
    assert.equal(visible[rangeIndex - 1], "");
    assert.equal(visible[rangeIndex - 2], "");
    assert.equal(visible[rangeIndex + 1], "");
    const monthIndex = visible.findIndex((line, index) => index > rangeIndex && visible[index - 1] === "" && /[A-Z][a-z]{2}/.test(line));
    assert.ok(monthIndex > rangeIndex);
    const grid = heatmapGrid(today, 80, 365);
    const contentWidth = 3 + grid.columns * grid.cellWidth - (grid.cellWidth === 2 && grid.columns > 0 ? 1 : 0);
    const gridPad = Math.floor((80 - contentWidth) / 2);
    assert.ok(visible[monthIndex].startsWith(" ".repeat(gridPad + 3)));
    const moLine = visible.slice(monthIndex + 1, monthIndex + 8).find((line) => line.trimStart().startsWith("Mo "));
    assert.ok(moLine);
    assert.ok(moLine.startsWith(" ".repeat(gridPad) + "Mo "));

    // One empty line above the grid and two below it.
    assert.equal(visible[monthIndex - 1], "");
    assert.equal(visible[monthIndex - 2].includes(rangeText), true);
    assert.equal(visible[monthIndex + 8], "");
    assert.equal(visible[monthIndex + 9], "");

    // Stats columns are centered and appear after the heatmap.
    const statLine = visible.find((line) => line.includes("sessions 4") && line.includes("tokens 165k") && line.includes("max streak 14d"));
    assert.ok(statLine);
    assert.ok(statLine.startsWith(" ".repeat(expectedStatPad)));
    assert.ok(statLine.indexOf("sessions 4") < statLine.indexOf("tokens 165k"));
    assert.ok(statLine.indexOf("tokens 165k") < statLine.indexOf("max streak 14d"));
    const statLine2 = visible.find((line) => line.includes("folders 1") && line.includes("in 120k") && line.includes("max session 3d 14h"));
    assert.ok(statLine2);
    assert.ok(visible.findIndex((line) => line.includes("sessions 4")) > monthIndex + 7);

    // Ranges and widths adapt.
    const g30 = heatmapGrid(today, 80, 30);
    const g90 = heatmapGrid(today, 80, 90);
    const gYearWide = heatmapGrid(today, 120, 365);
    const gYearMedium = heatmapGrid(today, 80, 365);
    const gYearNarrow = heatmapGrid(today, 40, 365);
    assert.ok(g30.columns >= 4 && g30.columns <= 6);
    assert.equal(g30.blockWidth, 3);
    assert.equal(g30.cellGap, 1);
    assert.equal(g30.cellWidth, 4);
    assert.ok(g90.columns >= 13 && g90.columns <= 14);
    assert.equal(g90.blockWidth, 2);
    assert.equal(g90.cellGap, 1);
    assert.equal(g90.cellWidth, 3);
    assert.ok(gYearWide.weeks >= 52 && gYearWide.weeks <= 54);
    assert.equal(gYearWide.blockWidth, 1);
    assert.equal(gYearWide.cellGap, 1);
    assert.equal(gYearWide.cellWidth, 2);
    assert.equal(gYearMedium.cellWidth, 1);
    assert.ok(3 + gYearWide.columns * gYearWide.cellWidth <= 120);
    assert.ok(3 + gYearMedium.columns * gYearMedium.cellWidth <= 80);
    assert.ok(gYearNarrow.groupWeeks > 1);
    assert.ok(3 + gYearNarrow.columns * gYearNarrow.cellWidth <= 40);
    assert.equal(heatmapGrid(today, 16, 30).blockWidth, 1);
    assert.equal(heatmapGrid(today, 16, 30).cellWidth, 2);
    assert.equal(heatmapGrid(today, 40, 90).blockWidth, 1);
    assert.equal(heatmapGrid(today, 40, 90).cellWidth, 2);
    assert.equal(heatmapGrid(today, 24, 90).blockWidth, 1);
    assert.equal(heatmapGrid(today, 24, 90).cellWidth, 1);

    const heat30 = renderHeatmapBody({
      today,
      rangeDays: 30,
      days,
      metric: "prompts",
      periodStats: heatPeriod,
      width: 80,
      style: plainStyle(),
    });
    assert.ok(heat30.join("\n").includes("■■■"));
    const heat90 = renderHeatmapBody({
      today,
      rangeDays: 90,
      days,
      metric: "prompts",
      periodStats: heatPeriod,
      width: 80,
      style: plainStyle(),
    });
    assert.ok(heat90.join("\n").includes("■■"));

    for (const width of [16, 24, 40, 60, 80]) {
      for (const rangeDays of [30, 90, 365] as const) {
        const narrow = renderHeatmapBody({
          today,
          rangeDays,
          days,
          metric: "prompts",
          periodStats: periodStats(today, today, { totals: totals({ sessions: 1, prompts: 2 }) }),
          width,
          style: plainStyle(),
        });
        assertFits(narrow, width);
        const narrowGrid = heatmapGrid(today, width, rangeDays);
        assert.ok(narrowGrid.columns >= 1);
        assert.ok(3 + narrowGrid.columns * narrowGrid.cellWidth <= width);
        if (width >= 24 && rangeDays === 30) {
          assert.ok(narrow.join("\n").includes("Prompts"));
        }
        if (width >= 40 && rangeDays === 30) {
          assert.ok(!narrow.join("\n").includes("Activity"));
        }
      }
    }
  });

  it("renders timeline tabs, chart, selected-bucket stats, and honesty notes", () => {
    const start = addDays(today, -29);
    const totalsFixture = totals({
      sessions: 42,
      prompts: 318,
      toolCalls: 962,
      inputTokens: 912_400,
      outputTokens: 188_200,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 142_100,
      cost: 4.18,
      usageRecords: 42,
      costRecords: 40,
      missingUsage: 1,
    });
    const selectedTotals = totals({
      sessions: 3,
      prompts: 5,
      toolCalls: 11,
      inputTokens: 40_000,
      outputTokens: 5_000,
      cost: 0.2,
      usageRecords: 1,
      costRecords: 1,
    });
    const period = periodStats(start, today, {
      totals: totalsFixture,
      historical: baseMetrics({ prompts: 3, toolCalls: 2, inputTokens: 40_000, outputTokens: 10_000, cacheReadTokens: 10_000 }),
      importedSessions: 2,
      models: [
        row("claude-sonnet", 1_200_000, 0.65, 2.5),
        row("gpt-5", 500_000, 0.27),
        row("gemini-pro", 242_700, 0.08),
      ],
      providers: [
        row("anthropic", 1_500_000, 0.81),
        row("openai", 342_700, 0.19),
      ],
      projects: [
        row("pi-session-kit", 1_100_000, 0.6),
        row("other", 742_700, 0.4),
      ],
    });
    const selected = periodStats("2026-12-18", "2026-12-20", {
      totals: selectedTotals,
      longestStreakDays: 2,
      longestSessionMs: 5 * 60 * 60 * 1000,
      peakDayTokens: 50_000,
      busiestDaySessions: 4,
    });
    const buckets = makeBuckets(today, 30, [0, 0, 5, 12, 0, 2, 9, 30, 0, 4, 16, 7]);
    const selectedIndex = 25;

    for (const width of [42, 60, 80, 120]) {
      const lines = renderTimelineBody({
        today,
        rangeDays: 30,
        metric: "tokens",
        buckets,
        selectedIndex,
        periodStats: period,
        selectedStats: selected,
        width,
        style: plainStyle(),
      });
      assertFits(lines, width);
      const text = lines.join("\n");
      const visible = lines.map(stripAnsi);
      assert.ok(text.includes(`30d · ${formatDayRange(addDays(today, -29), today)}`));
      assert.ok(text.includes("m metric"));
      if (width >= 60) {
        assert.ok(text.includes("Tokens"));
        assert.ok(text.includes("Sessions"));
        assert.ok(text.includes("Prompts"));
        assert.ok(text.includes("Tool calls"));
        assert.ok(text.includes("r range"));
      }
      assert.ok(!text.includes("Activity"));
      assert.ok(!text.includes("sessions 42"));
      assert.ok(!text.includes("prompts 318"));
      assert.ok(!text.includes("Models"));
      assert.ok(!text.includes("Providers"));
      assert.ok(!text.includes("Projects"));
      const baseline = visible.find((line) => /^ *─+$/.test(line));
      assert.ok(baseline);
      const baselineWidth = baseline.trim().length;
      assert.equal(baseline.length - baseline.trimStart().length, Math.floor((width - baselineWidth) / 2));
      if (width >= 80) {
        assert.ok(text.includes("historical copies excluded"));
      }
      const caretLine = visible.find((line) => line.includes("^"));
      assert.ok(caretLine);
      const clampIndex = Math.max(0, Math.min(buckets.length - 1, selectedIndex));
      const graphWidth = Math.max(10, width - 2);
      const cellWidth = buckets.length * 2 <= graphWidth ? 2 : 1;
      const maxBars = Math.max(1, Math.floor(graphWidth / cellWidth));
      const visibleCount = Math.min(buckets.length, maxBars);
      const startIndex = Math.max(0, Math.min(selectedIndex - Math.floor(visibleCount / 2), buckets.length - visibleCount));
      const chartWidth = Math.max(1, visibleCount * cellWidth - (cellWidth - 1));
      const chartPad = Math.max(0, Math.floor((width - chartWidth) / 2));
      assert.equal(caretLine.indexOf("^"), chartPad + (clampIndex - startIndex) * cellWidth);
      if (width >= 60) {
        assert.ok(caretLine.endsWith("←→ bucket"));
      }
    }

    const medium = renderTimelineBody({
      today,
      rangeDays: 30,
      metric: "tokens",
      buckets,
      selectedIndex,
      periodStats: period,
      selectedStats: selected,
      width: 100,
      style: plainStyle(),
    });
    const text = medium.join("\n");
    assert.ok(!text.includes("▸"));
    const mediumCaret = medium.map(stripAnsi).find((line) => line.includes("^"));
    assert.ok(mediumCaret);
    assert.ok(mediumCaret!.includes(`^ ${formatDayRange(buckets[selectedIndex].fromDay, buckets[selectedIndex].toDay)}`));
    assert.ok(text.includes("sessions 3"));
    assert.ok(text.includes("folders 0"));
    assert.ok(text.includes("prompts 5"));
    assert.ok(text.includes("tools 11"));
    assert.ok(text.includes("tokens 45k"));
    assert.ok(text.includes("in 40k"));
    assert.ok(text.includes("out 5k"));
    assert.ok(text.includes("cache 0"));
    assert.ok(text.includes("max streak 2d"));
    assert.ok(text.includes("max session 5h"));
    assert.ok(text.includes("peak day 50k tokens"));
    assert.ok(text.includes("most in a day 4 sessions"));
    const mediumColumns = medium.map(stripAnsi);
    const statLine = mediumColumns.find((line) => line.includes("sessions 3") && line.includes("tokens 45k"));
    assert.ok(statLine);
    const boundColumnWidths = [
      Math.max(8 + 1 + 2, 7 + 1 + 1, 7 + 1 + 3, 5 + 1 + 3),
      Math.max(6 + 1 + 6, 2 + 1 + 6, 3 + 1 + 6, 5 + 1 + 6),
      Math.max(10 + 1 + 2, 11 + 1 + 8, 8 + 1 + 8, 13 + 1 + 10),
    ];
    const expectedPad = Math.floor((100 - (boundColumnWidths.reduce((sum, value) => sum + value, 0) + 4 * 2)) / 2);
    assert.equal(statLine.indexOf("sessions 3"), expectedPad);
    const otherSelected = periodStats("2026-12-15", "2026-12-17", {
      totals: totals({
        sessions: 18,
        prompts: 104,
        toolCalls: 202,
        inputTokens: 1_300_000,
        outputTokens: 171_100,
        cacheReadTokens: 41_000_000,
        usageRecords: 18,
        costRecords: 18,
      }),
    });
    const other = renderTimelineBody({
      today,
      rangeDays: 30,
      metric: "tokens",
      buckets,
      selectedIndex: 24,
      periodStats: period,
      selectedStats: otherSelected,
      width: 100,
      style: plainStyle(),
    }).map(stripAnsi);
    const otherLine = other.find((line) => line.includes("sessions 18") && line.includes(`tokens ${formatCompact(42_471_100)}`));
    assert.ok(otherLine);
    assert.equal(otherLine.indexOf("sessions 18"), expectedPad);
    assert.equal(otherLine.indexOf("tokens"), statLine.indexOf("tokens"));
    assert.ok(text.includes("historical copies excluded: 3 prompts, 60k tokens, 2 tools"));
    assert.ok(!text.includes("imported"));
    assert.ok(text.includes("1 response without usage"));
    assert.ok(!text.includes("cost"));
    assert.ok(!text.includes("Models"));
    assert.ok(!text.includes("Providers"));
    assert.ok(!text.includes("Projects"));
    assert.ok(!text.includes("claude-sonnet"));

    // 90-day and 1-year buckets render with their labels.
    const quarterBuckets = makeBuckets(today, 90, [1, 0, 3, 5, 2, 4, 1, 0]);
    assert.equal(quarterBuckets.length, 30);
    const quarter = renderTimelineBody({
      today,
      rangeDays: 90,
      metric: "sessions",
      buckets: quarterBuckets,
      selectedIndex: 0,
      periodStats: periodStats(addDays(today, -89), today, { totals: totalsFixture }),
      selectedStats: periodStats(quarterBuckets[0].fromDay, quarterBuckets[0].toDay, { totals: selectedTotals }),
      width: 100,
      style: plainStyle(),
    });
    assertFits(quarter, 100);
    assert.ok(quarter.join("\n").includes(`90d · ${formatDayRange(addDays(today, -89), today)}`));
    assert.ok(quarter.join("\n").includes(formatDayRange(quarterBuckets[0].fromDay, quarterBuckets[0].toDay)));

    const yearBuckets = makeBuckets(today, 365, [1, 2, 0, 4, 3, 5, 2]);
    assert.equal(yearBuckets.length, 53);
    const year = renderTimelineBody({
      today,
      rangeDays: 365,
      metric: "tokens",
      buckets: yearBuckets,
      selectedIndex: yearBuckets.length - 1,
      periodStats: periodStats(addDays(today, -364), today, { totals: totalsFixture }),
      selectedStats: periodStats(today, today, { totals: selectedTotals }),
      width: 80,
      style: plainStyle(),
    });
    assertFits(year, 80);
    assert.ok(year.join("\n").includes(`1y · ${formatDayRange(addDays(today, -364), today)}`));
    assert.ok(year.join("\n").includes("r range"));
  });

  it("does not show cost estimates or fabricate usage when values are unavailable", () => {
    const deterministic = periodStats(today, today, {
      totals: totals({ sessions: 2, prompts: 3, usageRecords: 2, costRecords: 0 }),
      importedSessions: 1,
    });
    const buckets = makeBuckets(today, 30, [0]).map((bucket) => ({ ...bucket, value: 0 }));
    const lines = renderTimelineBody({
      today,
      rangeDays: 30,
      metric: "tokens",
      buckets,
      selectedIndex: 29,
      periodStats: deterministic,
      selectedStats: periodStats(today, today, { totals: totals({ sessions: 1, usageRecords: 1, costRecords: 0 }) }),
      width: 100,
      style: plainStyle(),
    });
    const text = lines.join("\n");
    assertFits(lines, 100);
    assert.ok(!text.includes("$"));
    assert.ok(!text.includes("cost"));
    assert.ok(!text.includes("imported"));
    assert.ok(!text.includes("usage unavailable"));

    const empty = renderTimelineBody({
      today,
      rangeDays: 30,
      metric: "tokens",
      buckets,
      selectedIndex: 29,
      periodStats: periodStats(addDays(today, -29), today, { totals: totals({ sessions: 1 }) }),
      selectedStats: periodStats(today, today, { totals: totals({ sessions: 1 }) }),
      width: 80,
      style: plainStyle(),
    });
    assert.ok(empty.join("\n").includes("no recorded token usage"));
    assert.ok(!empty.join("\n").includes("cost"));

    // Cost is not part of the timeline metric cycle for now.
    let metric: TimelineMetric = "sessions";
    const seen = new Set<string>();
    for (let index = 0; index < 10; index++) {
      metric = nextTimelineMetric(metric);
      seen.add(metric);
    }
    assert.ok(!seen.has("cost"));
  });

  it("renders chrome, footer, loading and error panels within width", () => {
    for (const width of [40, 80, 120]) {
      const chrome = renderStatsChrome({ activeTab: "heatmap", width, style: mockStyle("dark") });
      assertFits(chrome, width);
      assert.ok(stripAnsi(chrome.join(" ")).includes("Session Stats"));
      assert.ok(stripAnsi(chrome.join(" ")).includes("1 Heatmap"));
      assert.ok(!stripAnsi(chrome.join(" ")).includes("All projects"));
      assert.ok(stripAnsi(chrome[0]).startsWith("───"));
      assert.ok(stripAnsi(chrome[1]).startsWith("Session Stats"));
      assert.ok(stripAnsi(chrome[1]).endsWith("esc close"));
      assert.equal(stripAnsi(chrome[2]), "─".repeat(width));
      const tabsLine = stripAnsi(chrome[3]);
      const tabsText = " 1 Heatmap  2 Timeline ";
      assert.ok(tabsLine.includes(tabsText));
      assert.ok(tabsLine.endsWith("tab switch"));
      if (width === 80) {
        assert.ok(tabsLine.startsWith(`${" ".repeat(Math.floor((width - tabsText.length) / 2))}${tabsText}`));
      }
      assert.equal(chrome.length, 4);
      const mainFooter = renderStatsFooter({ activeTab: "heatmap", width, style: plainStyle() });
      assertFits(mainFooter, width);
      assert.equal(mainFooter.length, 3);
      assert.equal(mainFooter[0], "");
      assert.ok(!mainFooter.join(" ").includes("tabs"));
      assert.ok(!mainFooter.join(" ").includes("enter"));
      assert.ok(mainFooter[1].startsWith("───"));
      assert.match(stripAnsi(mainFooter[2]), /^ +pi-session-kit \d+\.\d+\.\d+ \(github\.com\)$/);
      assert.ok(mainFooter[2].includes("\x1b]8;;https://github.com/yaroshevych/pi-session-kit\x1b\\"));
      assert.equal(stripAnsi(mainFooter[2]).indexOf("pi-session-kit"), Math.floor((width - stripAnsi(mainFooter[2]).trim().length) / 2));
      const heatmapFooter = renderStatsFooter({ activeTab: "heatmap", width, style: plainStyle() });
      assertFits(heatmapFooter, width);
      assert.equal(heatmapFooter.length, 3);
      assert.equal(heatmapFooter[0], "");
      assert.ok(heatmapFooter[1].startsWith("───"));
      assert.ok(!heatmapFooter.join(" ").includes("metric"));
      assert.ok(!heatmapFooter.join(" ").includes("esc"));
      assert.match(stripAnsi(heatmapFooter[2]), /^ +pi-session-kit \d+\.\d+\.\d+ \(github\.com\)$/);
      const timelineFooter = renderStatsFooter({ activeTab: "timeline", width, style: plainStyle() });
      assertFits(timelineFooter, width);
      assert.equal(timelineFooter.length, 3);
      assert.equal(timelineFooter[0], "");
      assert.ok(!timelineFooter.join(" ").includes("bucket"));
      assert.ok(!timelineFooter.join(" ").includes("esc"));
      assert.match(stripAnsi(timelineFooter[2]), /^ +pi-session-kit \d+\.\d+\.\d+ \(github\.com\)$/);
      const narrowFooter = renderStatsFooter({ activeTab: "heatmap", width: 20, style: plainStyle() });
      assertFits(narrowFooter, 20);
      const loading = renderLoadingPanel({ width, style: mockStyle("light"), completed: 3, total: 10 });
      assertFits(loading, width);
      assert.ok(stripAnsi(loading.join("\n")).includes("3/10"));
      const error = renderErrorPanel({ width, style: plainStyle(), message: "something failed while reading a very long file path" });
      assertFits(error, width);
      assert.ok(error.join("\n").includes("something failed"));
    }
    assert.ok(formatCompact(1234) === "1.2k");
    assert.ok(formatCompact(1_200_000) === "1.2m");
    assert.equal(formatCost(0, 0, 0), "—");
    assert.equal(formatCost(0.5, 1, 1), "$0.50");
    assert.equal(formatCost(0.5, 1, 2), "~$0.50");
    assert.equal(formatDuration((3 * 24 + 14) * 60 * 60 * 1000), "3d 14h");
    assert.equal(formatDuration((5 * 60 + 30) * 60 * 1000), "5h 30m");
    assert.equal(formatDuration(45 * 60 * 1000), "45m");
    assert.equal(formatDuration(0), "—");
    assert.equal(formatPercent(0.655), "66%");
    assert.equal(formatPercent(0.001), "<1%");
    assert.equal(nextHeatmapMetric("sessions"), "prompts");
    assert.equal(previousHeatmapMetric("sessions"), "tokens");
    assert.equal(nextHeatmapMetric("tokens"), "sessions");
    assert.equal(nextHeatmapRange(30), 90);
    assert.equal(nextHeatmapRange(90), 365);
    assert.equal(nextHeatmapRange(365), 30);
    assert.equal(nextTimelineMetric("cost"), "tokens");
    assert.equal(nextTimelineRange(30), 90);
    assert.equal(nextTimelineRange(90), 365);
    assert.equal(nextTimelineRange(365), 30);
    assert.equal(timelineMetricValue(dayMetrics({ cacheReadTokens: 5, cacheWriteTokens: 2 }), "cacheTokens"), 7);
  });

  it("keeps visible content stable and uses theme-specific styling for light and dark themes", () => {
    const days: Record<string, DayMetrics> = {
      [today]: dayMetrics({ sessions: 2, prompts: 3, toolCalls: 1, inputTokens: 5000, outputTokens: 1000, cost: 0.25, usageRecords: 1, costRecords: 1 }),
      [addDays(today, -1)]: dayMetrics({ sessions: 1, prompts: 1, toolCalls: 2, inputTokens: 2000 }),
    };
    const heatPeriod = periodStats(today, today, {
      totals: totals({ sessions: 2, prompts: 3, toolCalls: 1, inputTokens: 5000, outputTokens: 1000, cost: 0.25, usageRecords: 1, costRecords: 1 }),
    });
    const heatmapOptions = {
      today,
      rangeDays: 90 as const,
      days,
      metric: "tokens" as const,
      periodStats: heatPeriod,
      width: 80,
    };
    const plainHeatmap = renderHeatmapBody({ ...heatmapOptions, style: plainStyle() });
    const darkSubset = renderHeatmapBody({ ...heatmapOptions, style: mockStyle("dark") });
    const lightSubset = renderHeatmapBody({ ...heatmapOptions, style: mockStyle("light") });
    assert.notDeepEqual(darkSubset, lightSubset);
    assert.deepEqual(darkSubset.map(stripAnsi), plainHeatmap);
    assert.deepEqual(lightSubset.map(stripAnsi), plainHeatmap);

    const chromeDark = renderStatsChrome({ activeTab: "timeline", width: 80, style: mockStyle("dark") });
    const chromeLight = renderStatsChrome({ activeTab: "timeline", width: 80, style: mockStyle("light") });
    const calls = { heat: [] as number[], tabs: [] as boolean[] };
    renderStatsChrome({ activeTab: "timeline", width: 80, style: mockStyle("dark", calls) });
    assert.deepEqual(calls.tabs, [false, true]);
    assert.notDeepEqual(chromeDark, chromeLight);
    assert.deepEqual(chromeDark.map(stripAnsi), chromeLight.map(stripAnsi));
    assert.ok(stripAnsi(chromeDark.join("\n")).includes("2 Timeline"));
  });

  it("maps mouse clicks to main and metric tab regions", () => {
    const period = periodStats(today, today, { totals: totals({ sessions: 1 }) });
    const heatLines = [
      ...renderStatsChrome({ activeTab: "heatmap", width: 80, style: mockStyle("dark") }),
      ...renderHeatmapBody({
        today,
        rangeDays: 30,
        days: {},
        metric: "tokens",
        periodStats: period,
        width: 80,
        style: mockStyle("dark"),
      }),
    ];
    const heatTargets = statsClickTargets(heatLines);
    const mainTargets = heatTargets.filter((target) => target.kind === "main");
    assert.deepEqual(mainTargets.map((target) => target.tab), ["heatmap", "timeline"]);
    assert.ok(mainTargets.every((target) => target.y === 3));
    for (const target of mainTargets) {
      const label = target.tab === "heatmap" ? "1 Heatmap" : "2 Timeline";
      assert.equal(stripAnsi(heatLines[target.y]).slice(target.x1, target.x2), ` ${label} `);
    }
    const metricTargets = heatTargets.filter((target) => target.kind === "metric");
    assert.deepEqual(metricTargets.map((target) => target.metric), ["tokens", "sessions", "prompts", "toolCalls"]);
    assert.ok(metricTargets.every((target) => target.y === 5));
    for (const target of metricTargets) {
      const label = target.metric === "toolCalls" ? "Tool calls" : target.metric[0].toUpperCase() + target.metric.slice(1);
      assert.equal(stripAnsi(heatLines[target.y]).slice(target.x1, target.x2), ` ${label} `);
    }

    const buckets = makeBuckets(today, 30, [1, 2, 3, 4, 5, 6, 7]);
    const timelineLines = [
      ...renderStatsChrome({ activeTab: "timeline", width: 80, style: plainStyle() }),
      ...renderTimelineBody({
        today,
        rangeDays: 30,
        metric: "sessions",
        buckets,
        selectedIndex: 29,
        periodStats: periodStats(addDays(today, -29), today, { totals: totals({ sessions: 7 }) }),
        selectedStats: periodStats(today, today, { totals: totals({ sessions: 1 }) }),
        width: 80,
        style: plainStyle(),
      }),
    ];
    const timelineTargets = statsClickTargets(timelineLines);
    assert.deepEqual(timelineTargets.filter((target) => target.kind === "metric").map((target) => target.metric), ["tokens", "sessions", "prompts", "toolCalls"]);
  });

  it("aligns heatmap and timeline stat columns and height", () => {
    const plain = plainStyle();
    const period = periodStats(today, today, {
      totals: totals({
        sessions: 10,
        prompts: 20,
        toolCalls: 30,
        inputTokens: 50_000,
        outputTokens: 10_000,
        cacheReadTokens: 5_000,
        usageRecords: 10,
        missingUsage: 1,
      }),
    });
    const selectedPeriod = periodStats(today, today, {
      totals: totals({ sessions: 3, prompts: 9, toolCalls: 12, inputTokens: 20_000, outputTokens: 5_000, usageRecords: 1 }),
      longestStreakDays: 1,
      longestSessionMs: 60_000,
      peakDayTokens: 25_000,
      busiestDaySessions: 3,
    });
    const heatmapBody = renderHeatmapBody({
      today,
      rangeDays: 30,
      days: {},
      metric: "tokens",
      periodStats: period,
      width: 80,
      style: plain,
    });
    const timelineBody = renderTimelineBody({
      today,
      rangeDays: 30,
      metric: "tokens",
      buckets: makeBuckets(today, 30, [1, 2, 3]),
      selectedIndex: 29,
      periodStats: period,
      selectedStats: selectedPeriod,
      width: 80,
      style: plain,
    });
    assert.equal(heatmapBody.length, timelineBody.length);
    const heatmapLines = heatmapBody.map(stripAnsi);
    const timelineLines = timelineBody.map(stripAnsi);
    const heatmapStatLine = heatmapLines.find((line) => line.includes("sessions 1") && line.includes("tokens") && line.includes("max streak"));
    const timelineStatLine = timelineLines.find((line) => line.includes("sessions 3") && line.includes("tokens") && line.includes("max streak"));
    assert.ok(heatmapStatLine);
    assert.ok(timelineStatLine);
    assert.equal(heatmapLines.indexOf(heatmapStatLine), timelineLines.indexOf(timelineStatLine));
    for (const label of ["sessions", "tokens", "max streak"]) {
      assert.equal(heatmapStatLine.indexOf(label), timelineStatLine.indexOf(label));
    }
    const aligned = alignBodyHeights(heatmapBody, timelineBody);
    assert.equal(aligned.heatmap.length, aligned.timeline.length);
    assert.deepEqual(aligned.timeline, timelineBody);
    const shortAligned = alignBodyHeights(["a", "b"], ["c"]);
    assert.deepEqual(shortAligned.heatmap, ["a", "b"]);
    assert.deepEqual(shortAligned.timeline, ["c", ""]);
  });

  it("formats local calendar dates at month and year boundaries", () => {
    const date = parseDayKey("2026-12-31");
    assert.equal(date.getFullYear(), 2026);
    assert.equal(localDateKey(new Date(2026, 11, 31, 23, 59).getTime()), "2026-12-31");
    assert.equal(formatDayRange("2026-12-30", "2027-01-02"), "Dec 30, 2026 – Jan 2, 2027");
    assert.equal(formatDayRange("2026-12-18", "2026-12-20"), "Dec 18–20");
    assert.equal(formatDayRange("2026-12-18", "2026-12-18"), "Dec 18");
  });
});
