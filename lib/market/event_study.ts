/**
 * 指數成分股調整的事件研究（純函式）：以加權指數的交易日為行事曆，計算個股在
 * 「公布 → 生效前一日」、「生效日當天」、「生效後 N 日」的報酬與相對加權指數的超額報酬。
 */

import type { DailyPoint } from "./yahoo_history.ts";

export interface Ret {
  /** 個股報酬（%） */
  ret: number;
  /** 個股報酬 − 加權指數報酬（%） */
  excess: number;
}

export interface EventMetrics {
  /** 生效日實際使用的交易日（生效日本身不是交易日時為其後第一個交易日）；尚未到生效日時為 null */
  effectiveUsed: string | null;
  /** pre 區間的終點：生效日前一交易日，尚未到生效日時為目前最新的交易日 */
  preEnd: string | null;
  /** 公布日前一交易日收盤 → preEnd 收盤 */
  pre: Ret | null;
  /** 生效日前一交易日收盤 → 生效日收盤（含尾盤集合競價） */
  effectiveDay: Ret | null;
  /** 生效日收盤 → 其後第 postDays 個交易日收盤 */
  post: Ret | null;
  /** 生效日成交量 ÷ 前 20 個交易日均量 */
  volumeRatio: number | null;
}

export interface Stat {
  n: number;
  /** 中位數（%） */
  median: number | null;
  /** 大於 0 的比例（%） */
  pctPositive: number | null;
}

const VOLUME_LOOKBACK = 20;
const round2 = (v: number): number => Math.round(v * 100) / 100;

/** 第一個 >= date 的交易日索引；沒有則 -1 */
export function firstOnOrAfter(calendar: readonly string[], date: string): number {
  return calendar.findIndex((d) => d >= date);
}

function retBetween(
  stock: ReadonlyMap<string, DailyPoint>,
  index: ReadonlyMap<string, DailyPoint>,
  from: string | undefined,
  to: string | undefined,
): Ret | null {
  if (!from || !to) return null;
  const s0 = stock.get(from);
  const s1 = stock.get(to);
  const i0 = index.get(from);
  const i1 = index.get(to);
  if (!s0 || !s1 || !i0 || !i1) return null;
  const r = (s1.close / s0.close - 1) * 100;
  const b = (i1.close / i0.close - 1) * 100;
  return { ret: round2(r), excess: round2(r - b) };
}

export function eventMetrics(
  stockPoints: readonly DailyPoint[],
  indexPoints: readonly DailyPoint[],
  announced: string,
  effective: string,
  postDays: number,
): EventMetrics | null {
  const calendar = indexPoints.map((p) => p.date);
  const iA = firstOnOrAfter(calendar, announced);
  if (iA < 1) return null;
  const stock = new Map(stockPoints.map((p) => [p.date, p]));
  const index = new Map(indexPoints.map((p) => [p.date, p]));
  const at = (i: number): string | undefined => calendar[i];
  const iE = firstOnOrAfter(calendar, effective);
  if (iE === -1) {
    // 尚未到生效日：只算公布以來的變化
    const last = calendar.length - 1;
    return {
      effectiveUsed: null,
      preEnd: at(last) ?? null,
      pre: last >= iA ? retBetween(stock, index, at(iA - 1), at(last)) : null,
      effectiveDay: null,
      post: null,
      volumeRatio: null,
    };
  }
  if (iE < 1) return null;

  const lookback = calendar.slice(Math.max(0, iE - VOLUME_LOOKBACK), iE).map((d) => stock.get(d)?.volume ?? 0);
  const avgVol = lookback.length > 0 ? lookback.reduce((a, b) => a + b, 0) / lookback.length : 0;
  const effVol = stock.get(calendar[iE])?.volume;

  return {
    effectiveUsed: calendar[iE],
    preEnd: at(iE - 1) ?? null,
    pre: iA <= iE - 1 ? retBetween(stock, index, at(iA - 1), at(iE - 1)) : null,
    effectiveDay: retBetween(stock, index, at(iE - 1), at(iE)),
    post: retBetween(stock, index, at(iE), at(iE + postDays)),
    volumeRatio: effVol !== undefined && avgVol > 0 ? round2(effVol / avgVol) : null,
  };
}

export function stat(values: readonly (number | null | undefined)[]): Stat {
  const xs = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return { n: 0, median: null, pctPositive: null };
  const mid = Math.floor(xs.length / 2);
  const median = xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
  return {
    n: xs.length,
    median: round2(median),
    pctPositive: round2((xs.filter((v) => v > 0).length / xs.length) * 100),
  };
}
