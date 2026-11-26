import { describe, expect, test } from "./helpers/expect.ts";
import {
  computeWalls,
  newYorkToday,
  parseExpiryGroup,
  parseLastPrice,
  parseNasdaqChain,
  type Chain,
} from "../lib/market/us_options.ts";

const row = (strike: string, c: string, p: string) => ({ expirygroup: "", strike, c_Openinterest: c, p_Openinterest: p });

const sample = {
  data: {
    lastTrade: "LAST TRADE: $100.50 (AS OF NOV 23, 2026 10:02 AM ET)",
    table: {
      rows: [
        { expirygroup: "November 23, 2026", strike: null },
        row("50.00", "10", "9,999"), // 今天到期、極深價外：不應成為牆
        row("100.00", "500", "400"),
        { expirygroup: "December 18, 2026", strike: null },
        row("90.00", "100", "2,000"),
        row("95.00", "50", "3,000"),
        row("110.00", "4,000", "10"),
        row("120.00", "1,500", "--"),
        row("200.00", "9,000", "0"), // 超出 ±30%
      ],
    },
  },
};

describe("parsers", () => {
  test("expiry group to ISO date", () => {
    expect(parseExpiryGroup("December 18, 2026")).toBe("2026-12-18");
    expect(parseExpiryGroup("March 5, 2027")).toBe("2027-03-05");
    expect(parseExpiryGroup("Dec 18")).toBeNull();
  });

  test("last trade price", () => {
    expect(parseLastPrice("LAST TRADE: $1,460.29 (AS OF NOV 23, 2026)")).toBe(1460.29);
    expect(parseLastPrice(null)).toBeNull();
  });

  test("chain rows inherit the preceding expiry group and treat -- as zero", () => {
    const chain = parseNasdaqChain("TEST", sample);
    expect(chain.price).toBe(100.5);
    expect(chain.rows).toHaveLength(7);
    expect(chain.rows[0]).toEqual({ expiry: "2026-11-23", strike: 50, callOi: 10, putOi: 9999 });
    expect(chain.rows[5]).toEqual({ expiry: "2026-12-18", strike: 120, callOi: 1500, putOi: 0 });
  });

  test("garbage input gives an empty chain", () => {
    expect(parseNasdaqChain("X", null).rows).toHaveLength(0);
    expect(parseNasdaqChain("X", { data: null }).price).toBeNull();
  });
});

describe("computeWalls", () => {
  const chain = parseNasdaqChain("TEST", sample);

  test("drops contracts expiring on or before the as-of date and strikes outside ±30%", () => {
    const w = computeWalls(chain, "2026-11-23")!;
    expect(w.callWall).toEqual({ strike: 110, oi: 4000 });
    expect(w.putWall).toEqual({ strike: 95, oi: 3000 });
    expect(w.byStrike.map((s) => s.strike)).toEqual([90, 95, 110, 120]);
    expect(w.byExpiry.map((e) => e.expiry)).toEqual(["2026-12-18"]);
  });

  test("totals cover every live strike and give a put/call ratio", () => {
    const w = computeWalls(chain, "2026-11-23")!;
    expect(w.totalCallOi).toBe(14650);
    expect(w.totalPutOi).toBe(5010);
    expect(w.putCallRatio).toBe(0.34);
  });

  test("per-expiry summary picks the largest strike in range", () => {
    const w = computeWalls(chain, "2026-11-22")!;
    const nov = w.byExpiry.find((e) => e.expiry === "2026-11-23")!;
    expect(nov.topPut).toEqual({ strike: 100, oi: 400 }); // 50 在範圍外
  });

  test("returns null without a price", () => {
    const noPrice: Chain = { ...chain, price: null };
    expect(computeWalls(noPrice, "2026-11-23")).toBeNull();
  });

  test("does not mutate the chain", () => {
    const before = JSON.stringify(chain);
    computeWalls(chain, "2026-11-23");
    expect(JSON.stringify(chain)).toBe(before);
  });
});

test("New York date lags Taipei in the morning", () => {
  expect(newYorkToday(new Date("2026-11-24T02:00:00Z"))).toBe("2026-11-23");
});
