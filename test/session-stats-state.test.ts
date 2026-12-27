import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bucketDaysForRange } from "../session-analytics.ts";
import type { StatsClickTarget } from "../session-charts.ts";
import {
  createStatsViewState,
  cycleStatsMetric,
  cycleStatsRange,
  handleStatsMouse,
  moveStatsBucket,
  selectStatsMetric,
  selectStatsTab,
} from "../session-stats-state.ts";

const bucketCount = (range: 30 | 90 | 365): number => Math.ceil(range / bucketDaysForRange(range));

const targets: StatsClickTarget[] = [
  { kind: "main", tab: "heatmap", y: 3, x1: 10, x2: 21 },
  { kind: "main", tab: "timeline", y: 3, x1: 22, x2: 35 },
  { kind: "metric", metric: "tokens", y: 5, x1: 40, x2: 50 },
  { kind: "metric", metric: "sessions", y: 5, x1: 51, x2: 64 },
];

describe("session stats view state", () => {
  it("shares range changes across tabs and resets timeline selection", () => {
    const initial = createStatsViewState();
    assert.equal(initial.range, 365);
    assert.equal(initial.tab, "heatmap");
    const timeline = selectStatsTab(initial, "timeline");
    const ranged = cycleStatsRange(timeline, bucketCount);
    assert.equal(ranged.range, 30);
    assert.equal(ranged.tab, "timeline");
    assert.equal(ranged.timelineSelectedIndex, 29);
    const backToHeatmap = cycleStatsRange(selectStatsTab(ranged, "heatmap"), bucketCount);
    assert.equal(backToHeatmap.range, 90);
    assert.equal(backToHeatmap.timelineSelectedIndex, 29);
    assert.equal(selectStatsTab(ranged, "timeline"), ranged);
  });

  it("keeps metric state separate per tab", () => {
    let state = cycleStatsMetric(createStatsViewState());
    assert.equal(state.heatmapMetric, "sessions");
    assert.equal(state.timelineMetric, "tokens");
    state = cycleStatsMetric(selectStatsTab(state, "timeline"));
    assert.equal(state.heatmapMetric, "sessions");
    assert.equal(state.timelineMetric, "sessions");
    assert.equal(selectStatsMetric(state, "sessions"), state);
    const heatmap = selectStatsMetric(selectStatsTab(state, "heatmap"), "prompts");
    assert.equal(heatmap.heatmapMetric, "prompts");
    assert.equal(heatmap.timelineMetric, "sessions");
  });

  it("moves timeline bucket selection with clamping", () => {
    const state = createStatsViewState({ tab: "timeline", range: 30, timelineSelectedIndex: 29 });
    const left = moveStatsBucket(state, -1, bucketCount);
    assert.equal(left.timelineSelectedIndex, 28);
    const atStart = moveStatsBucket({ ...state, timelineSelectedIndex: 0 }, -1, bucketCount);
    assert.equal(atStart.timelineSelectedIndex, 0);
    const atEnd = { ...state, timelineSelectedIndex: 29 };
    assert.equal(moveStatsBucket(atEnd, 1, bucketCount), atEnd);
    const heatmap = createStatsViewState({ timelineSelectedIndex: 29 });
    assert.equal(moveStatsBucket(heatmap, -1, bucketCount), heatmap);
  });

  it("acknowledges mouse press and applies clicks to tabs and metrics", () => {
    const initial = createStatsViewState();
    const press = handleStatsMouse(initial, targets, { type: "press", button: "left", x: 12, y: 3 });
    assert.deepEqual(press, { state: initial, handled: true, render: false });
    assert.equal(handleStatsMouse(initial, targets, { type: "press", button: "left", x: 1, y: 1 }), undefined);
    assert.equal(handleStatsMouse(initial, targets, { type: "press", button: "right", x: 12, y: 3 }), undefined);

    const toTimeline = handleStatsMouse(initial, targets, { type: "click", button: "left", x: 24, y: 3 });
    assert.ok(toTimeline);
    assert.equal(toTimeline.handled, true);
    assert.equal(toTimeline.render, true);
    assert.equal(toTimeline.state.tab, "timeline");
    const sameTab = handleStatsMouse(toTimeline.state, targets, { type: "click", button: "left", x: 24, y: 3 });
    assert.ok(sameTab);
    assert.equal(sameTab.render, false);

    const metricClick = handleStatsMouse(toTimeline.state, targets, { type: "click", button: "left", x: 54, y: 5 });
    assert.ok(metricClick);
    assert.equal(metricClick.render, true);
    assert.equal(metricClick.state.tab, "timeline");
    assert.equal(metricClick.state.timelineMetric, "sessions");
    assert.equal(metricClick.state.heatmapMetric, "tokens");
    const sameMetric = handleStatsMouse(metricClick.state, targets, { type: "click", button: "left", x: 54, y: 5 });
    assert.ok(sameMetric);
    assert.equal(sameMetric.render, false);
    assert.equal(handleStatsMouse(initial, targets, { type: "click", button: "left", x: 1, y: 1 }), undefined);
  });
});
