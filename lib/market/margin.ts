/**
 * 上市大盤融資維持率估計（免 API key）：
 * - 證交所「融資融券餘額」（MI_MARGN，selectType=ALL）
 * - 證交所「每日收盤行情」（MI_INDEX，type=ALLBUT0999）
 *
 * 估計式：維持率 = Σ(個股融資今日餘額張數 × 1000 × 收盤價) ÷ 融資金額今日餘額
 * 證交所不公布官方大盤維持率；本值為估計，不含上櫃。
 */

import { REQUEST_GAP_MS, sleep, withRetry } from "./twse_fetch.ts";

/** 證交所回「查無資料」：非交易日、日期太早或當日資料尚未公布 */
export class NoDataError extends Error {}

const MARGIN_URL = "https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN";
const QUOTE_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX";
const SHARES_PER_LOT = 1000;
const THOUSAND = 1000;
const YI = 1e8;

interface TwseTable {
  title?: string;
  fields?: string[];
  data?: string[][];
}

export interface MarginSummary {
  /** 融資今日餘額（張） */
  lots: number;
  /** 融資金額今日餘額（元） */
  amount: number;
  /** 融資金額前日餘額（元） */
  prevAmount: number;
}

export interface MarginResult {
  date: string;
  /** 估計維持率（%） */
  ratio: number;
  /** 融資擔保品市值（億元） */
  collateral: number;
  /** 融資餘額（億元） */
  loan: number;
  /** 融資餘額增減（億元） */
  loanChange: number;
  /** 有收盤價、計入市值的融資張數占總融資張數比例（%） */
  coverage: number;
  /** 當日無收盤價、未計入市值的檔數 */
  missingPrice: number;
}

const toNum = (s: string | undefined): number => Number((s ?? "").replace(/,/g, "").trim());

function tablesOf(json: unknown, source: string): TwseTable[] {
  const j = json as { stat?: string; tables?: TwseTable[] } | null;
  if (!j || j.stat !== "OK" || !Array.isArray(j.tables)) throw new NoDataError(`${source}：查無資料（${j?.stat ?? "無回應"}）`);
  return j.tables;
}

const findTable = (tables: TwseTable[], firstField: string, source: string): TwseTable => {
  const t = tables.find((x) => x.fields?.[0] === firstField && Array.isArray(x.data));
  if (!t) throw new Error(`${source}：找不到「${firstField}」表格`);
  return t;
};

export function parseMarginSummary(json: unknown): MarginSummary {
  const t = findTable(tablesOf(json, "融資融券餘額"), "項目", "融資融券餘額");
  const row = (name: string) => {
    const r = t.data!.find((x) => x[0]?.startsWith(name));
    if (!r) throw new Error(`融資融券餘額：缺少「${name}」列`);
    return r;
  };
  const lots = row("融資(交易單位)");
  const money = row("融資金額");
  return { lots: toNum(lots[5]), amount: toNum(money[5]) * THOUSAND, prevAmount: toNum(money[4]) * THOUSAND };
}

/** 個股代號 → 融資今日餘額（張），只保留餘額 > 0 */
export function parseMarginByStock(json: unknown): Map<string, number> {
  const t = findTable(tablesOf(json, "融資融券餘額"), "代號", "融資融券餘額");
  const out = new Map<string, number>();
  for (const r of t.data!) {
    const lots = toNum(r[6]);
    if (Number.isFinite(lots) && lots > 0) out.set(r[0].trim(), lots);
  }
  return out;
}

/** 個股代號 → 收盤價；當日無成交（"--"）的不收錄 */
export function parseClosePrices(json: unknown): Map<string, number> {
  const t = findTable(tablesOf(json, "每日收盤行情"), "證券代號", "每日收盤行情");
  const iClose = t.fields!.indexOf("收盤價");
  if (iClose < 0) throw new Error("每日收盤行情：缺少「收盤價」欄位");
  const out = new Map<string, number>();
  for (const r of t.data!) {
    const px = toNum(r[iClose]);
    if (Number.isFinite(px) && px > 0) out.set(r[0].trim(), px);
  }
  return out;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function estimateMaintenance(
  date: string,
  summary: MarginSummary,
  byStock: ReadonlyMap<string, number>,
  prices: ReadonlyMap<string, number>,
): MarginResult {
  if (!(summary.amount > 0)) throw new Error("融資金額為 0，無法計算維持率");
  let value = 0;
  let pricedLots = 0;
  let totalLots = 0;
  let missingPrice = 0;
  for (const [code, lots] of byStock) {
    totalLots += lots;
    const px = prices.get(code);
    if (px === undefined) {
      missingPrice += 1;
      continue;
    }
    value += lots * SHARES_PER_LOT * px;
    pricedLots += lots;
  }
  return {
    date,
    ratio: round2((value / summary.amount) * 100),
    collateral: round2(value / YI),
    loan: round2(summary.amount / YI),
    loanChange: round2((summary.amount - summary.prevAmount) / YI),
    coverage: totalLots > 0 ? round2((pricedLots / totalLots) * 100) : 0,
    missingPrice,
  };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`證交所回應 HTTP ${res.status}`);
  return res.json();
}

/** 抓指定日（YYYY-MM-DD）的資料並估計維持率 */
export async function fetchMaintenance(date: string): Promise<MarginResult> {
  const d = date.replace(/-/g, "");
  const isFinal = (e: unknown) => e instanceof NoDataError;
  const margin = await withRetry(async () => {
    const j = await getJson(`${MARGIN_URL}?date=${d}&selectType=ALL&response=json`);
    return { summary: parseMarginSummary(j), byStock: parseMarginByStock(j) };
  }, isFinal);
  await sleep(REQUEST_GAP_MS);
  const prices = await withRetry(
    async () => parseClosePrices(await getJson(`${QUOTE_URL}?date=${d}&type=ALLBUT0999&response=json`)),
    isFinal,
  );
  return estimateMaintenance(date, margin.summary, margin.byStock, prices);
}
