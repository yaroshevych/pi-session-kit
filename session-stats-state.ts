import type { HeatmapMetric, TimelineMetric } from "./session-analytics.ts";
import {
  nextHeatmapMetric,
  nextTimelineMetric,
  nextTimelineRange,
  type HeatmapRange,
  type StatsClickTarget,
  type StatsTab,
} from "./session-charts.ts";

export type StatsViewState = {
  tab: StatsTab;
  heatmapMetric: HeatmapMetric;
  timelineMetric: TimelineMetric;
  range: HeatmapRange;
  timelineSelectedIndex: number;
};

export type StatsMouseInput = {
  type: string;
  button: string;
  x: number;
  y: number;
};

export type StatsMouseResult = {
  state: StatsViewState;
  handled: boolean;
  render: boolean;
};

export function createStatsViewState(overrides: Partial<StatsViewState> = {}): StatsViewState {
  return {
    tab: "heatmap",
    heatmapMetric: "tokens",
    timelineMetric: "tokens",
    range: 365,
    timelineSelectedIndex: 52,
    ...overrides,
  };
}

export function selectStatsTab(state: StatsViewState, tab: StatsTab): StatsViewState {
  return state.tab === tab ? state : { ...state, tab };
}

export function cycleStatsMetric(state: StatsViewState): StatsViewState {
  if (state.tab === "heatmap") {
    return { ...state, heatmapMetric: nextHeatmapMetric(state.heatmapMetric) };
  }
  return { ...state, timelineMetric: nextTimelineMetric(state.timelineMetric) };
}

export function selectStatsMetric(state: StatsViewState, metric: HeatmapMetric): StatsViewState {
  if (state.tab === "heatmap") {
    return state.heatmapMetric === metric ? state : { ...state, heatmapMetric: metric };
  }
  return state.timelineMetric === metric ? state : { ...state, timelineMetric: metric };
}

export function cycleStatsRange(
  state: StatsViewState,
  bucketCount: (range: HeatmapRange) => number,
): StatsViewState {
  const range = nextTimelineRange(state.range);
  return {
    ...state,
    range,
    timelineSelectedIndex: Math.max(0, bucketCount(range) - 1),
  };
}

export function moveStatsBucket(
  state: StatsViewState,
  delta: number,
  bucketCount: (range: HeatmapRange) => number,
): StatsViewState {
  if (state.tab !== "timeline") return state;
  const maximum = Math.max(0, bucketCount(state.range) - 1);
  const nextIndex = Math.max(0, Math.min(maximum, state.timelineSelectedIndex + delta));
  return nextIndex === state.timelineSelectedIndex ? state : { ...state, timelineSelectedIndex: nextIndex };
}

export function hitStatsTarget(
  targets: StatsClickTarget[],
  event: Pick<StatsMouseInput, "x" | "y">,
): StatsClickTarget | undefined {
  return targets.find((target) => event.y === target.y && event.x >= target.x1 && event.x < target.x2);
}

export function handleStatsMouse(
  state: StatsViewState,
  targets: StatsClickTarget[],
  event: StatsMouseInput,
): StatsMouseResult | undefined {
  if (event.button !== "left") return undefined;
  const hit = hitStatsTarget(targets, event);
  if (event.type === "press") {
    return hit ? { state, handled: true, render: false } : undefined;
  }
  if (event.type !== "click" || !hit) return undefined;
  const next = hit.kind === "main"
    ? selectStatsTab(state, hit.tab)
    : selectStatsMetric(state, hit.metric);
  return { state: next, handled: true, render: next !== state };
}
