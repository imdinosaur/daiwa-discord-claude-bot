import assert from "node:assert/strict";
import { describe, expect, test } from "./helpers/expect.ts";
import { UserFacingError } from "../lib/commands/defer.ts";
import { formatWarrantReply, parseSymbol, userFacingScriptError, type WarrantReport } from "../lib/commands/warrant_format.ts";
import { findCommand } from "../lib/commands/registry.ts";

describe("parseSymbol", () => {
  test("accepts plain codes and Yahoo-style suffixes", () => {
    expect(parseSymbol("2330")).toBe("2330");
    expect(parseSymbol(" 2330.TW ")).toBe("2330");
    expect(parseSymbol("6510.two")).toBe("6510");
    expect(parseSymbol("00631L")).toBe("00631L");
  });
  test("rejects other input", () => {
    for (const bad of [null, "", "TSMC", "2330.US", "23", "2330;rm"]) assert.throws(() => parseSymbol(bad), UserFacingError);
  });
});

const report: WarrantReport = {
  code: "2330",
  name: "台積電",
  market: "上市",
  asOf: "2026-12-02",
  close: 2310,
  histVol: 0.38,
  advLots: 46163,
  warrants: { calls: 1244, puts: 128, skipped: 1 },
  hedge: { lotsPerPct: 401, pctOfAdv: 0.9, callLotsPerPct: 371, putLotsPerPct: 30, deltaLots: 9508 },
  peak: { price: 2772, lotsPerPct: 499 },
  topStrikes: [
    { strike: 2494.8, cp: "C", lotsPerPct: 15, count: 39 },
    { strike: 2200, cp: "P", lotsPerPct: 3, count: 4 },
  ],
};

describe("formatWarrantReply", () => {
  const text = formatWarrantReply(report);
  test("has the title and key numbers", () => {
    assert.match(text, /^\*\*權證避險壓力（上限）｜台積電 2330（上市）｜2026-12-02\*\*/);
    assert.match(text, /約 401 張（日均量的 0.9%；認購 371、認售 30）/);
    assert.match(text, /排除上下限型 1 檔/);
    assert.match(text, /認購 2,494.8（15 張）｜認售 2,200（3 張）/);
  });
  test("states the upper bound and disclaimer as subtext", () => {
    assert.match(text, /^-# 部位以發行餘額計算.*上限值/m);
    assert.match(text, /^-# 本報告為權證結構分析，不構成投資建議。$/m);
  });
  test("stays within a Discord message", () => expect(text.length).toBeLessThan(2000));
});

describe("userFacingScriptError", () => {
  test("passes through known script errors", () => {
    expect(userFacingScriptError("scripts/warrant_gamma.ts failed: 查無股票代號 9999（只支援上市、上櫃普通股）")).toBe(
      "查無股票代號 9999（只支援上市、上櫃普通股）",
    );
    expect(userFacingScriptError("scripts/warrant_gamma.ts failed: 精測（6510）沒有存續中的一般型權證")).toBe(
      "精測（6510）沒有存續中的一般型權證",
    );
  });
  test("hides other errors", () => expect(userFacingScriptError("fetch failed: ECONNRESET")).toBeNull());
});

describe("/warrant registration", () => {
  test("is public with a required symbol option", () => {
    const c = findCommand("warrant");
    expect(c?.adminOnly).toBe(false);
    expect(c?.options[0]).toMatchObject({ name: "symbol", required: true });
  });
});
