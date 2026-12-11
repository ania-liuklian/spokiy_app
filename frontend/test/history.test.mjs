import test from "node:test";
import assert from "node:assert/strict";
import { formatDuration, rangeStart } from "../src/historyFormat.ts";

test("formats durations", () => {
  assert.deepEqual([0, 59.9, 60, 3599, 3600, 5400].map(formatDuration), ["0 s", "59 s", "1 min", "59 min", "1 h 0 min", "1 h 30 min"]);
});

test("ranges start at local midnight and include today", () => {
  const now = new Date(2026, 2, 3, 15, 30);
  assert.deepEqual(rangeStart(now, 1), new Date(2026, 2, 3));
  assert.deepEqual(rangeStart(now, 7), new Date(2026, 1, 25));
});
