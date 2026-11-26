import assert from "node:assert/strict";
import { describe, expect, test } from "./helpers/expect.ts";
import { branchUrl, parseBranchPage } from "../lib/market/broker_branch.ts";
import {
  abnormalThreshold,
  activeMission,
  endMission,
  evaluateMission,
  parseMissions,
  summarizeDay,
  type DaySummary,
  type Mission,
} from "../lib/market/ntsf.ts";

const row = (cell: string, b: string, s: string, n: string): string =>
  `<tr>\n<td class="t4t1" nowrap id="oAddCheckbox">\n${cell}\n</td>\n<td class="t3n1" nowrap>${b}</td>\n<td class="t3n1" nowrap>${s}</td>\n<td class="t3n1" nowrap>${n}</td>\n</tr>`;

const page = [
  "單位：張數 ／ 資料日期：20261119",
  row("<SCRIPT LANGUAGE=javascript>\n<!--\n\tGenLink2stk('AS2330','台積電');\n//-->\n</SCRIPT>", "11,830,000", "100,000", "11,730,000"),
  row(`<a href="javascript:Link2Stk('00685L');">00685L群益臺灣加權正2</a>`, "1,000", "0", "1,000"),
  row("<SCRIPT LANGUAGE=javascript>\n<!--\n\tGenLink2stk('AS2454','聯發科');\n//-->\n</SCRIPT>", "0", "50,000", "-50,000"),
].join("\n");

const mission: Mission = { id: 10, authorized: "2026-11-06", ceilingE8: 5000, ended: null };

function days(n: number, start: string, net: (i: number) => number): DaySummary[] {
  const base = new Date(`${start}T00:00:00Z`).getTime();
  return Array.from({ length: n }, (_, i) => ({
    date: new Date(base + i * 86_400_000).toISOString().slice(0, 10),
    net: net(i),
    tsmcNet: net(i) / 2,
    top: [],
  }));
}

describe("parseBranchPage", () => {
  test("解析資料日期、兩種個股連結格式，金額由千元換成億元", () => {
    const p = parseBranchPage(page);
    expect(p.dataDate).toBe("2026-11-19");
    expect(p.rows).toHaveLength(3);
    expect(p.rows[0]).toEqual({ code: "2330", name: "台積電", buy: 118.3, sell: 1, net: 117.3 });
    expect(p.rows[1]).toMatchObject({ code: "00685L", name: "群益臺灣加權正2", net: 0.01 });
    expect(p.rows[2]).toMatchObject({ code: "2454", net: -0.5 });
  });

  test("沒有資料日期時為 null", () => {
    expect(parseBranchPage("<html></html>")).toEqual({ dataDate: null, rows: [] });
  });
});

describe("branchUrl", () => {
  test("日期不補零、金額模式", () => {
    expect(branchUrl("1040", "2026-11-06")).toBe(
      "https://fubon-ebrokerdj.fbs.com.tw/z/zg/zgb/zgb0.djhtm?a=1040&b=1040&c=B&e=2026-11-6&f=2026-11-6",
    );
  });

  test("拒絕不合法的分點代號", () => {
    assert.throws(() => branchUrl("10&40", "2026-11-06"));
  });
});

describe("summarizeDay", () => {
  test("合計淨額與台積電淨額", () => {
    const s = summarizeDay("2026-11-19", parseBranchPage(page));
    expect(s?.net).toBe(116.8);
    expect(s?.tsmcNet).toBe(117.3);
    expect(s?.top[0]).toEqual({ name: "台積電", net: 117.3 });
  });

  test("頁面日期不符（非交易日或尚未更新）回 null", () => {
    expect(summarizeDay("2026-11-21", parseBranchPage(page))).toBeNull();
  });
});

describe("abnormalThreshold", () => {
  test("樣本不足 20 天回 null", () => {
    expect(abnormalThreshold(Array(19).fill(5))).toBeNull();
  });

  test("3 倍第 90 百分位，下限 10 億", () => {
    expect(abnormalThreshold(Array(60).fill(2))).toBe(10);
    expect(abnormalThreshold(Array(60).fill(8))).toBe(24);
  });

  test("用絕對值，大賣超也會墊高門檻", () => {
    expect(abnormalThreshold([...Array(50).fill(1), ...Array(10).fill(-20)])).toBe(60);
  });
});

describe("evaluateMission", () => {
  const pre = days(60, "2026-09-07", () => 5); // 9/7～11/5
  const during = days(10, "2026-11-06", (i) => (i >= 5 ? 200 : 5)); // 11/6～11/15

  test("門檻用授權日前的基準，不被護盤大單墊高", () => {
    const r = evaluateMission([...pre, ...during], mission, "2026-11-15");
    expect(r?.baselineThreshold).toBe(15);
    expect(r?.asOf.abnormal).toBe(true);
    expect(r?.sinceAuthorized).toEqual({
      days: 10, netSum: 1025, tsmcSum: 512.5, abnormalDays: 5, abnormalSum: 1000, firstAbnormal: "2026-11-11",
    });
    expect(r?.remainingE8).toBe(3975);
    expect(r?.usedPct).toBe(20.5);
    expect(r?.recent).toHaveLength(5);
  });

  test("asOf 當天沒有資料回 null", () => {
    expect(evaluateMission(pre, mission, "2026-11-20")).toBeNull();
  });

  test("期間淨賣超時剩餘額度不超過上限", () => {
    const sells = days(3, "2026-11-06", () => -50);
    const r = evaluateMission([...pre, ...sells], mission, "2026-11-08");
    expect(r?.remainingE8).toBe(5000);
    expect(r?.usedPct).toBe(0);
  });

  test("已結束的任務只計到結束日", () => {
    const r = evaluateMission([...pre, ...during], { ...mission, ended: "2026-11-10" }, "2026-11-15");
    expect(r?.sinceAuthorized.days).toBe(5);
    expect(r?.sinceAuthorized.abnormalDays).toBe(0);
  });
});

describe("missions", () => {
  const list: Mission[] = [{ ...mission, id: 9, authorized: "2025-04-08", ended: "2026-01-12" }, mission];

  test("activeMission 取進行中的那一筆", () => {
    expect(activeMission(list)?.id).toBe(10);
    expect(activeMission([list[0]])).toBeNull();
  });

  test("endMission 回傳新陣列、不修改原本的", () => {
    const next = endMission(list, 10, "2027-03-01");
    expect(next[1].ended).toBe("2027-03-01");
    expect(list[1].ended).toBeNull();
    assert.throws(() => endMission(next, 10, "2027-03-02"));
  });

  test("parseMissions 驗證格式", () => {
    expect(parseMissions({ missions: list })).toHaveLength(2);
    assert.throws(() => parseMissions({}));
    assert.throws(() => parseMissions({ missions: [{ id: 1, authorized: "2026/11/06", ceilingE8: 5000, ended: null }] }));
  });
});
