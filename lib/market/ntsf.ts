/**
 * 國安基金護盤追蹤：用臺銀證券總公司分點的逐日買賣超，推估護盤動作與剩餘可動用額度。
 * 推估前提：任務期間臺銀總公司的淨買超都算成國安基金（實際上可能混有其他政府資金或臺銀自營）。
 */
import type { BranchDay } from "./broker_branch.ts";

export const TRACK_BRANCH = "1040"; // 臺銀證券總公司
export const TSMC = "2330";
/** 異常日：淨買超 > 前 N 日 |淨額| 第 90 百分位的 K 倍，且至少 MIN_E8 億 */
export const BASELINE_DAYS = 60;
export const MIN_BASELINE_DAYS = 20;
export const ABNORMAL_MULT = 3;
export const ABNORMAL_MIN_E8 = 10;
const PERCENTILE = 0.9;
const TOP_N = 3;
const RECENT_N = 5;

export interface Mission {
  id: number;
  /** 委員會授權日 */
  authorized: string;
  /** 授權上限（億元） */
  ceilingE8: number;
  /** 宣布結束（退場）日；null＝進行中 */
  ended: string | null;
  note?: string;
}

export interface DaySummary {
  date: string;
  /** 億元，正＝買超 */
  net: number;
  tsmcNet: number;
  top: { name: string; net: number }[];
}

export interface DayEval extends DaySummary {
  threshold: number | null;
  abnormal: boolean;
}

export interface MissionEval {
  mission: Mission;
  /** 授權日前基準期算出的異常門檻（億元）；樣本不足為 null */
  baselineThreshold: number | null;
  asOf: DayEval;
  sinceAuthorized: {
    days: number;
    netSum: number;
    tsmcSum: number;
    abnormalDays: number;
    abnormalSum: number;
    firstAbnormal: string | null;
  };
  /** 授權上限 − 期間淨買超合計（不低於 0） */
  remainingE8: number;
  usedPct: number;
  recent: DayEval[];
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

/** 分點頁轉成當日摘要；頁面日期不是要求的日期（非交易日或尚未更新）時回 null */
export function summarizeDay(date: string, page: BranchDay): DaySummary | null {
  if (page.dataDate !== date || page.rows.length === 0) return null;
  const net = page.rows.reduce((s, r) => s + r.net, 0);
  const tsmcNet = page.rows.filter((r) => r.code === TSMC).reduce((s, r) => s + r.net, 0);
  const top = [...page.rows]
    .sort((a, b) => b.net - a.net)
    .slice(0, TOP_N)
    .map((r) => ({ name: r.name, net: round1(r.net) }));
  return { date, net: round1(net), tsmcNet: round1(tsmcNet), top };
}

function percentile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

/** 由前幾個交易日的淨額算異常門檻；樣本不足回 null */
export function abnormalThreshold(previous: readonly number[]): number | null {
  const base = previous.slice(-BASELINE_DAYS).map(Math.abs);
  if (base.length < MIN_BASELINE_DAYS) return null;
  return round1(Math.max(ABNORMAL_MULT * percentile(base, PERCENTILE), ABNORMAL_MIN_E8));
}

/**
 * 評估任務到 asOf（含）為止的狀態；asOf 當天沒有資料時回 null。
 * 任務期間的異常門檻固定用「授權日前」的基準期計算，避免護盤大單本身把門檻墊高。
 */
export function evaluateMission(series: readonly DaySummary[], mission: Mission, asOf: string): MissionEval | null {
  const sorted = [...series].filter((d) => d.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  const today = sorted.at(-1);
  if (!today || today.date !== asOf) return null;
  const threshold = abnormalThreshold(sorted.filter((d) => d.date < mission.authorized).map((d) => d.net));
  const end = mission.ended ?? asOf;
  const during: DayEval[] = sorted
    .filter((d) => d.date >= mission.authorized && d.date <= end)
    .map((d) => ({ ...d, threshold, abnormal: threshold !== null && d.net > threshold }));
  const asOfEval = during.at(-1)?.date === asOf ? (during.at(-1) as DayEval) : { ...today, threshold, abnormal: false };
  const abnormal = during.filter((d) => d.abnormal);
  const netSum = round1(during.reduce((s, d) => s + d.net, 0));
  const remainingE8 = round1(Math.max(0, mission.ceilingE8 - Math.max(0, netSum)));
  return {
    mission,
    baselineThreshold: threshold,
    asOf: asOfEval,
    sinceAuthorized: {
      days: during.length,
      netSum,
      tsmcSum: round1(during.reduce((s, d) => s + d.tsmcNet, 0)),
      abnormalDays: abnormal.length,
      abnormalSum: round1(abnormal.reduce((s, d) => s + d.net, 0)),
      firstAbnormal: abnormal[0]?.date ?? null,
    },
    remainingE8,
    usedPct: round1((Math.max(0, netSum) / mission.ceilingE8) * 100),
    recent: during.slice(-RECENT_N),
  };
}

/** 進行中的任務（最新一筆 ended 為 null 者） */
export function activeMission(missions: readonly Mission[]): Mission | null {
  return [...missions].sort((a, b) => b.authorized.localeCompare(a.authorized)).find((m) => m.ended === null) ?? null;
}

/** 回傳結束後的新任務清單（不修改原陣列） */
export function endMission(missions: readonly Mission[], id: number, ended: string): Mission[] {
  if (!missions.some((m) => m.id === id && m.ended === null)) throw new Error(`沒有進行中的第 ${id} 次任務`);
  return missions.map((m) => (m.id === id ? { ...m, ended } : m));
}

/** 驗證任務檔內容 */
export function parseMissions(raw: unknown): Mission[] {
  const list = (raw as { missions?: unknown })?.missions;
  if (!Array.isArray(list)) throw new Error("任務檔需有 missions 陣列");
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  return list.map((m: Record<string, unknown>, i) => {
    const ok =
      Number.isInteger(m.id) &&
      typeof m.authorized === "string" && iso.test(m.authorized) &&
      typeof m.ceilingE8 === "number" && m.ceilingE8 > 0 &&
      (m.ended === null || (typeof m.ended === "string" && iso.test(m.ended)));
    if (!ok) throw new Error(`任務檔第 ${i + 1} 筆格式錯誤`);
    return m as unknown as Mission;
  });
}
