import { describe, expect, test } from "./helpers/expect.ts";
import { channelsFor, parseMis } from "../lib/market/twse_live.ts";

describe("twse live quotes", () => {
  test("channelsFor maps indices and tries both markets for stocks", () => {
    expect(channelsFor(["t00", "o00", "2330"])).toEqual(["tse_t00.tw", "otc_o00.tw", "tse_2330.tw", "otc_2330.tw"]);
  });

  test("index row uses z as last price", () => {
    const [q] = parseMis({
      msgArray: [
        { c: "t00", n: "發行量加權股價指數", ex: "tse", z: "38864.00", y: "38195.43", o: "38435.99", h: "39396.66", l: "38435.99", t: "10:54:10", d: "20261126" },
      ],
    });
    expect(q.price).toBe(38864);
    expect(q.priceSource).toBe("trade");
    expect(q.change).toBe(668.57);
    expect(q.changePct).toBe(1.75);
    expect(q.date).toBe("2026-11-26");
  });

  test("stock without z falls back to trade.z, then bid/ask mid", () => {
    const rows = parseMis({
      msgArray: [
        { c: "2330", n: "台積電", ex: "tse", z: "-", trade: { z: "2145.0000" }, y: "2150.0000", a: "2150_2155_", b: "2140_2135_", v: "25123" },
        { c: "6274", n: "台燿", ex: "otc", z: "-", y: "700", a: "742_743_", b: "738_737_" },
        { c: "9999", n: "無報價", ex: "tse", z: "-", y: "10", a: "-", b: "-" },
      ],
    });
    expect(rows[0].price).toBe(2145);
    expect(rows[0].priceSource).toBe("trade");
    expect(rows[0].volume).toBe(25123);
    expect(rows[1].price).toBe(740);
    expect(rows[1].priceSource).toBe("mid");
    expect(rows[1].market).toBe("otc");
    expect(rows[2].price).toBe(null);
    expect(rows[2].change).toBe(null);
  });

  test("malformed payload returns empty list", () => {
    expect(parseMis(null)).toEqual([]);
    expect(parseMis({ rtcode: "0000" })).toEqual([]);
    expect(parseMis({ msgArray: [{ ex: "tse" }, { c: "", ex: "otc" }] })).toEqual([]);
  });
});
