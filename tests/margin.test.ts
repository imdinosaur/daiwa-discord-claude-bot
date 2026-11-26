import assert from "node:assert/strict";
import { describe, expect, test } from "./helpers/expect.ts";
import {
  estimateMaintenance,
  parseClosePrices,
  parseMarginByStock,
  parseMarginSummary,
} from "../lib/market/margin.ts";

const marginJson = {
  stat: "OK",
  tables: [
    {
      fields: ["項目", "買進", "賣出", "現金(券)償還", "前日餘額", "今日餘額"],
      data: [
        ["融資(交易單位)", "0", "0", "0", "40", "30"],
        ["融券(交易單位)", "0", "0", "0", "1", "1"],
        ["融資金額(仟元)", "0", "0", "0", "2,000", "1,500"],
      ],
    },
    {
      fields: ["代號", "名稱", "買進", "賣出", "現金償還", "前日餘額", "今日餘額"],
      data: [
        ["2330", "台積電", "0", "0", "0", "15", "10"],
        ["2317", "鴻海", "0", "0", "0", "10", "15"],
        ["9999", "停牌股", "0", "0", "0", "5", "5"],
        ["0050", "無融資", "0", "0", "0", "0", "0"],
      ],
    },
  ],
};

const quoteJson = {
  stat: "OK",
  tables: [
    { fields: ["指數", "收盤指數"], data: [["發行量加權股價指數", "40,000"]] },
    {
      fields: ["證券代號", "證券名稱", "成交股數", "收盤價"],
      data: [
        ["2330", "台積電", "1", "1,000.00"],
        ["2317", "鴻海", "1", "100.00"],
        ["9999", "停牌股", "0", "--"],
      ],
    },
  ],
};

describe("margin parsers", () => {
  test("summary converts 仟元 to 元", () => {
    expect(parseMarginSummary(marginJson)).toEqual({ lots: 30, amount: 1_500_000, prevAmount: 2_000_000 });
  });

  test("by-stock keeps only positive balances", () => {
    expect([...parseMarginByStock(marginJson)]).toEqual([["2330", 10], ["2317", 15], ["9999", 5]]);
  });

  test("close prices skip untraded stocks", () => {
    expect([...parseClosePrices(quoteJson)]).toEqual([["2330", 1000], ["2317", 100]]);
  });

  test("throws when TWSE has no data", () => {
    assert.throws(() => parseMarginSummary({ stat: "很抱歉，沒有符合條件的資料!" }), /查無資料/);
  });
});

describe("estimateMaintenance", () => {
  test("divides collateral value by loan amount and reports coverage", () => {
    const r = estimateMaintenance(
      "2026-11-20",
      parseMarginSummary(marginJson),
      parseMarginByStock(marginJson),
      parseClosePrices(quoteJson),
    );
    // 市值 = 10×1000×1000 + 15×1000×100 = 11,500,000；融資 1,500,000
    expect(r.ratio).toBe(766.67);
    expect(r.coverage).toBe(83.33);
    expect(r.missingPrice).toBe(1);
    expect(r.collateral).toBe(0.12);
    expect(r.loan).toBe(0.02);
  });

  test("throws on zero loan amount", () => {
    assert.throws(
      () => estimateMaintenance("2026-11-20", { lots: 0, amount: 0, prevAmount: 0 }, new Map(), new Map()),
      /無法計算/,
    );
  });
});

describe("margin cache", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { loadCache, missingDays, saveCache, seriesBetween, withResult } = await import("../lib/market/margin_cache.ts");
  const r = (date: string, ratio: number) => ({ date, ratio, collateral: 0, loan: 0, loanChange: 0, coverage: 100, missingPrice: 0 });

  test("missingDays skips cached dates, dedupes and sorts", () => {
    const cache = { "2026-11-19": r("2026-11-19", 147.9) };
    expect(missingDays(["2026-11-20", "2026-11-18", "2026-11-19", "2026-11-20"], cache)).toEqual(["2026-11-18", "2026-11-20"]);
  });

  test("withResult does not mutate the original cache", () => {
    const cache = {};
    const next = withResult(cache, r("2026-11-20", 140.4));
    expect(Object.keys(cache)).toHaveLength(0);
    expect(next["2026-11-20"].ratio).toBe(140.4);
  });

  test("seriesBetween filters and sorts by date", () => {
    const cache = { b: r("2026-11-20", 2), a: r("2026-11-18", 1), c: r("2026-12-01", 3) };
    expect(seriesBetween(cache, "2026-11-01", "2026-11-30").map((x) => x.ratio)).toEqual([1, 2]);
  });

  test("save then load round-trips, sorted by date", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "margin-")), "c.json");
    saveCache(file, { "2026-11-20": r("2026-11-20", 2), "2026-11-19": r("2026-11-19", 1) });
    expect(Object.keys(loadCache(file))).toEqual(["2026-11-19", "2026-11-20"]);
    expect(loadCache(path.join(path.dirname(file), "none.json"))).toEqual({});
  });
});
