import assert from "node:assert/strict";
import { describe, expect, test } from "./helpers/expect.ts";
import { NoDataError } from "../lib/market/margin.ts";
import { buildBreakdown, isEtf, parseT86, summarize, T86_FIELDS, toAmounts } from "../lib/market/t86.ts";

const fields = [
  "證券代號",
  "證券名稱",
  T86_FIELDS.foreign,
  T86_FIELDS.trust,
  T86_FIELDS.dealerSelf,
  T86_FIELDS.dealerHedge,
];

const t86Json = {
  stat: "OK",
  fields,
  data: [
    ["2330", "台積電  ", "-1,000,000", "200,000", "0", "100,000"],
    ["0050", "元大台灣50", "0", "0", "--", "-2,000,000"],
    ["00981A", "主動統一台股增長", "0", "0", "0", "5,000,000"],
    ["03001P", "某權證", "0", "0", "0", "1,000"],
  ],
};

const prices = new Map([
  ["2330", 2000],
  ["0050", 90],
  ["00981A", 20],
]);

describe("t86 parser", () => {
  test("reads shares by field name and trims names", () => {
    const rows = parseT86(t86Json);
    expect(rows[0]).toEqual({
      code: "2330",
      name: "台積電",
      shares: { foreign: -1_000_000, trust: 200_000, dealerSelf: 0, dealerHedge: 100_000 },
    });
    expect(rows[1].shares.dealerSelf).toBe(0);
  });

  test("no-data response throws NoDataError", () => {
    assert.throws(() => parseT86({ stat: "很抱歉，沒有符合條件的資料!", total: 0 }), NoDataError);
  });

  test("missing field throws a descriptive error", () => {
    assert.throws(() => parseT86({ stat: "OK", fields: ["證券代號", "證券名稱"], data: [] }), /投信買賣超股數|外陸資/);
  });
});

describe("t86 amounts", () => {
  test("converts shares × close to 億 and counts unpriced codes", () => {
    const { rows, missingPrice } = toAmounts(parseT86(t86Json), prices);
    expect(missingPrice).toBe(1);
    expect(rows.find((r) => r.code === "2330")?.amount.foreign).toBe(-20);
    expect(rows.find((r) => r.code === "00981A")?.amount.dealerHedge).toBe(1);
  });

  test("summarize splits buys and sells", () => {
    expect(summarize([1, -0.5, 2, 0])).toEqual({ net: 2.5, buys: 3, sells: -0.5, buyCount: 2, sellCount: 1 });
  });

  test("isEtf matches 00-prefixed codes only", () => {
    expect(isEtf("00981A")).toBe(true);
    expect(isEtf("2330")).toBe(false);
  });

  test("breakdown separates ETF from stocks and ranks top items", () => {
    const b = buildBreakdown("2026-11-26", parseT86(t86Json), prices, 5);
    const h = b.investors.dealerHedge;
    // 2330: 0.1M × 2000 = 2 億；0050: -2M × 90 = -1.8 億；00981A: 5M × 20 = 1 億
    expect(h.total).toEqual({ net: 1.2, buys: 3, sells: -1.8, buyCount: 2, sellCount: 1 });
    expect(h.etf.net).toBe(-0.8);
    expect(h.stock.net).toBe(2);
    expect(h.etfShareOfNet).toBe(-66.67);
    expect(h.topBuys.map((x) => x.code)).toEqual(["2330", "00981A"]);
    expect(h.topSells).toEqual([{ code: "0050", name: "元大台灣50", amount: -1.8 }]);
    expect(b.priced).toBe(3);
    expect(b.missingPrice).toBe(1);
  });

  test("etfShareOfNet is null when net is zero", () => {
    const b = buildBreakdown("2026-11-26", parseT86(t86Json), prices);
    expect(b.investors.dealerSelf.etfShareOfNet).toBe(null);
  });
});
