import { describe, expect, test } from "./helpers/expect.ts";
import {
  bsGreeks,
  hedgeDeltaShares,
  hedgeSharesPerPct,
  historicalVol,
  parseTpexWarrants,
  parseTwseWarrants,
  remainingFromRemark,
  toIsoDate,
  type Warrant,
} from "../lib/market/warrants.ts";

const twseRow = (o: Record<string, string>) => ({
  權證代號: "030001",
  權證簡稱: "友達台新6A購01",
  權證類型: "認購",
  類別: "一般型",
  最後交易日: "1160930",
  "發行單位數量(仟單位)": "5000",
  "標的證券/指數": "友達",
  "最新標的履約配發數量(每仟單位權證)": "65.00",
  "最新履約價格(元)/履約指數": "53.0000",
  備註: "",
  ...o,
});

describe("parsers", () => {
  test("ROC and western dates", () => {
    expect(toIsoDate("1151202")).toBe("2026-12-02");
    expect(toIsoDate("20270211")).toBe("2027-02-11");
    expect(toIsoDate("abc")).toBeNull();
  });

  test("last remaining units in remark", () => {
    const r = "◎2026/05/21申請自行註銷權證2,400仟單位，剩餘權證2,600仟單位。\r\n◎2026/11/25申請自行註銷權證500仟單位，剩餘權證500仟單位。";
    expect(remainingFromRemark(r)).toBe(500);
    expect(remainingFromRemark("◎ 2026/11/06增額上市5,000仟單位。")).toBeNull();
  });

  test("TWSE: remaining from remark, expired and capped skipped", () => {
    const rows = [
      twseRow({ 備註: "◎剩餘權證1,200仟單位。" }),
      twseRow({ 權證代號: "030002", 最後交易日: "1151201" }), // 已到期
      twseRow({ 權證代號: "030003", 類別: "上限型；重設型-單一單價" }),
      twseRow({ 權證代號: "030004", "標的證券/指數": "群創" }),
      twseRow({ 權證代號: "030005", 權證類型: "認售" }),
    ];
    const { warrants, skipped } = parseTwseWarrants(rows, "友達", "2026-12-02");
    expect(skipped).toBe(1);
    expect(warrants).toHaveLength(2);
    expect(warrants[0]).toMatchObject({ code: "030001", cp: "C", strike: 53, ratio: 0.065, units: 1_200_000, expiry: "2027-09-30" });
    expect(warrants[1]).toMatchObject({ code: "030005", cp: "P", units: 5_000_000 });
  });

  test("TPEx: issued + follow-on − cancelled", () => {
    const row = {
      Code: "700024",
      Name: "新應材統一64購02",
      UnderlyingCode: "4749",
      "Call /Put": "C",
      "WithCeiling-floorStyleOrNot": "",
      CallableBullOrBearStyle: "",
      LatestStrikePrice: "1300.64",
      "LatestExercise Ratio": ".0010",
      OriginalIssuedUnits: "5000",
      "AccumulatedFollow-OnIssuedUnits": "15000",
      AccumulatedCancellationUnits: "2000",
      ExpirationDate: "20270503",
    };
    const { warrants } = parseTpexWarrants([row, { ...row, UnderlyingCode: "6510" }], "4749", "2026-12-02");
    expect(warrants).toHaveLength(1);
    expect(warrants[0]).toMatchObject({ strike: 1300.64, ratio: 0.001, units: 18_000_000, expiry: "2027-05-03" });
  });
});

describe("greeks and hedging", () => {
  test("ATM call delta near 0.5+, put delta = call delta − 1, same gamma", () => {
    const c = bsGreeks(100, 100, 0.5, 0.3, "C");
    const p = bsGreeks(100, 100, 0.5, 0.3, "P");
    expect(c.delta).toBeGreaterThan(0.5);
    expect(c.delta).toBeLessThan(0.6);
    expect(p.delta).toBeCloseTo(c.delta - 1, 9);
    expect(p.gamma).toBeCloseTo(c.gamma, 12);
    // 解析值：φ(d1)/(Sσ√T)，d1=(0.017+0.045)·0.5/(0.3·√0.5)
    const d1 = ((0.017 + 0.045) * 0.5) / (0.3 * Math.sqrt(0.5));
    expect(c.gamma).toBeCloseTo(Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI) / (100 * 0.3 * Math.sqrt(0.5)), 10);
  });

  test("hedge per 1% = Γ × position shares × 1% × S, positive for calls and puts", () => {
    const w: Warrant = { code: "x", name: "x", cp: "P", strike: 100, ratio: 0.1, units: 1_000_000, expiry: "2027-06-02", source: "TWSE" };
    const g = bsGreeks(100, 100, 182 / 365, 0.3, "P").gamma;
    expect(hedgeSharesPerPct([w], 100, 0.3, "2026-12-02")).toBeCloseTo(g * 100_000 * 1, 6);
    expect(hedgeDeltaShares([w], 100, 0.3, "2026-12-02")).toBeLessThan(0);
  });

  test("historical vol of constant growth is 0, NaN with too few points", () => {
    expect(historicalVol([100, 101, 102.01, 103.0301])).toBeCloseTo(0, 9);
    expect(historicalVol([100])).toBeNaN();
  });
});
