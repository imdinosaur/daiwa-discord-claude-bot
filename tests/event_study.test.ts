import { describe, expect, test } from "./helpers/expect.ts";
import { eventMetrics, firstOnOrAfter, stat } from "../lib/market/event_study.ts";
import { covers, parseChart, type DailyPoint, type History } from "../lib/market/yahoo_history.ts";

const dates = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"];
const series = (closes: number[], vols: number[] = closes.map(() => 100)): DailyPoint[] =>
  dates.map((date, i) => ({ date, close: closes[i], volume: vols[i] }));

describe("event study", () => {
  test("firstOnOrAfter skips non-trading days", () => {
    expect(firstOnOrAfter(dates, "2026-11-07")).toBe(5);
    expect(firstOnOrAfter(dates, "2026-12-01")).toBe(-1);
  });

  test("computes pre, effective-day and post returns against the index", () => {
    const idx = series([100, 100, 100, 110, 110, 110]);
    const stk = series([10, 11, 12, 12, 12, 15], [100, 100, 100, 400, 100, 100]);
    // announced 11-03 → pre from 11-02 to 11-04; effective 11-05; post 1 day → 11-06
    const m = eventMetrics(stk, idx, "2026-11-03", "2026-11-05", 1)!;
    expect(m.effectiveUsed).toBe("2026-11-05");
    expect(m.preEnd).toBe("2026-11-04");
    expect(m.pre).toEqual({ ret: 20, excess: 20 });
    expect(m.effectiveDay).toEqual({ ret: 0, excess: -10 });
    expect(m.post).toEqual({ ret: 0, excess: 0 });
    expect(m.volumeRatio).toBe(4);
  });

  test("post window beyond available data is null", () => {
    const idx = series([100, 100, 100, 100, 100, 100]);
    const m = eventMetrics(idx, idx, "2026-11-03", "2026-11-06", 5)!;
    expect(m.post).toBe(null);
    expect(m.effectiveDay).toEqual({ ret: 0, excess: 0 });
  });

  test("before the effective date, pre runs to the latest trading day", () => {
    const idx = series([100, 100, 100, 100, 100, 100]);
    const stk = series([10, 10, 10, 10, 10, 8]);
    const m = eventMetrics(stk, idx, "2026-11-03", "2026-11-30", 5)!;
    expect(m.effectiveUsed).toBe(null);
    expect(m.preEnd).toBe("2026-11-09");
    expect(m.pre).toEqual({ ret: -20, excess: -20 });
    expect(m.effectiveDay).toBe(null);
  });

  test("missing stock day yields null for that window", () => {
    const idx = series([100, 100, 100, 100, 100, 100]);
    const stk = series([10, 10, 10, 10, 10, 10]).filter((p) => p.date !== "2026-11-05");
    const m = eventMetrics(stk, idx, "2026-11-03", "2026-11-05", 1)!;
    expect(m.effectiveDay).toBe(null);
    expect(m.volumeRatio).toBe(null);
  });

  test("stat gives median and share positive, ignoring nulls", () => {
    expect(stat([1, -2, 3, null, 4])).toEqual({ n: 4, median: 2, pctPositive: 75 });
    expect(stat([])).toEqual({ n: 0, median: null, pctPositive: null });
  });
});

describe("yahoo history", () => {
  test("parseChart uses adjclose, Taipei dates, and drops null closes", () => {
    const json = {
      chart: {
        result: [
          {
            timestamp: [1795660200, 1795746600],
            indicators: {
              quote: [{ close: [100, null], volume: [5, 6] }],
              adjclose: [{ adjclose: [99.5, null] }],
            },
          },
        ],
      },
    };
    expect(parseChart(json)).toEqual([{ date: "2026-11-26", close: 99.5, volume: 5 }]);
    expect(parseChart({ chart: { result: [] } })).toEqual([]);
  });

  test("cache covers only ranges fetched after their end date", () => {
    const h: History = { symbol: "2330.TW", from: "2026-01-01", to: "2026-11-20", fetchedOn: "2026-11-21", points: [] };
    expect(covers(h, "2026-02-01", "2026-11-20")).toBe(true);
    expect(covers({ ...h, fetchedOn: "2026-11-20" }, "2026-02-01", "2026-11-20")).toBe(false);
    expect(covers(h, "2025-12-01", "2026-11-20")).toBe(false);
  });
});
