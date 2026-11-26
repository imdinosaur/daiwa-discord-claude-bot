/**
 * 證交所「三大法人買賣超日報」（T86，個股，單位：股）× 每日收盤價 → 各代號買賣超金額（億元，估計）。
 *
 * - 金額 = 買賣超股數 × 當日收盤價，與證交所以成交價計算的官方金額略有差距
 * - 權證等無收盤價（MI_INDEX ALLBUT0999 不含）的代號不計入，回報於 missingPrice
 * - T86 約 16:30 後公布；未公布時回「查無資料」
 */

import fs from "node:fs";
import path from "node:path";
import { NoDataError, parseClosePrices } from "./margin.ts";
import { REQUEST_GAP_MS, sleep, withRetry } from "./twse_fetch.ts";

const T86_URL = "https://www.twse.com.tw/rwd/zh/fund/T86";
const QUOTE_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX";
const YI = 1e8;

export const T86_FIELDS = {
  foreign: "外陸資買賣超股數(不含外資自營商)",
  trust: "投信買賣超股數",
  dealerSelf: "自營商買賣超股數(自行買賣)",
  dealerHedge: "自營商買賣超股數(避險)",
} as const;

export type Investor = keyof typeof T86_FIELDS;
export const INVESTORS = Object.keys(T86_FIELDS) as Investor[];

/** 單一代號的買賣超股數 */
export interface T86Row {
  code: string;
  name: string;
  shares: Record<Investor, number>;
}

/** 單一代號的買賣超金額（億元） */
export interface AmountRow {
  code: string;
  name: string;
  price: number;
  amount: Record<Investor, number>;
}

export interface GroupSummary {
  /** 淨額（億元） */
  net: number;
  /** 買超合計（億元，正值） */
  buys: number;
  /** 賣超合計（億元，負值） */
  sells: number;
  buyCount: number;
  sellCount: number;
}

export interface TopItem {
  code: string;
  name: string;
  amount: number;
}

export interface InvestorBreakdown {
  total: GroupSummary;
  etf: GroupSummary;
  stock: GroupSummary;
  /** ETF 淨額占總淨額比例（%）；總淨額為 0 時為 null */
  etfShareOfNet: number | null;
  topBuys: TopItem[];
  topSells: TopItem[];
}

export interface T86Breakdown {
  date: string;
  /** 有收盤價、計入金額的代號數 */
  priced: number;
  /** T86 有列、但當日無收盤價（多為權證）的代號數 */
  missingPrice: number;
  investors: Record<Investor, InvestorBreakdown>;
}

const toInt = (s: string | undefined): number => {
  const t = (s ?? "").replace(/,/g, "").trim();
  if (t === "" || t === "--") return 0;
  const v = Number(t);
  return Number.isFinite(v) ? v : 0;
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** 代號以 00 開頭者視為 ETF（含主動式、槓桿、反向） */
export const isEtf = (code: string): boolean => code.startsWith("00");

export function parseT86(json: unknown): T86Row[] {
  const j = json as { stat?: string; fields?: string[]; data?: string[][] } | null;
  if (!j || j.stat !== "OK" || !Array.isArray(j.fields) || !Array.isArray(j.data)) {
    throw new NoDataError(`三大法人買賣超日報：查無資料（${j?.stat ?? "無回應"}）`);
  }
  const fields = j.fields;
  const idx = Object.fromEntries(
    INVESTORS.map((k) => {
      const i = fields.indexOf(T86_FIELDS[k]);
      if (i < 0) throw new Error(`三大法人買賣超日報：缺少「${T86_FIELDS[k]}」欄位`);
      return [k, i];
    }),
  ) as Record<Investor, number>;
  return j.data.map((r) => ({
    code: r[0].trim(),
    name: (r[1] ?? "").trim(),
    shares: Object.fromEntries(INVESTORS.map((k) => [k, toInt(r[idx[k]])])) as Record<Investor, number>,
  }));
}

export function toAmounts(
  rows: readonly T86Row[],
  prices: ReadonlyMap<string, number>,
): { rows: AmountRow[]; missingPrice: number } {
  const out: AmountRow[] = [];
  let missingPrice = 0;
  for (const r of rows) {
    const price = prices.get(r.code);
    if (price === undefined) {
      missingPrice += 1;
      continue;
    }
    const amount = Object.fromEntries(INVESTORS.map((k) => [k, (r.shares[k] * price) / YI])) as Record<
      Investor,
      number
    >;
    out.push({ code: r.code, name: r.name, price, amount });
  }
  return { rows: out, missingPrice };
}

export function summarize(values: readonly number[]): GroupSummary {
  const buys = values.filter((v) => v > 0);
  const sells = values.filter((v) => v < 0);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return {
    net: round2(sum([...buys, ...sells])),
    buys: round2(sum(buys)),
    sells: round2(sum(sells)),
    buyCount: buys.length,
    sellCount: sells.length,
  };
}

function breakdownFor(rows: readonly AmountRow[], who: Investor, top: number): InvestorBreakdown {
  const amt = (r: AmountRow) => r.amount[who];
  const total = summarize(rows.map(amt));
  const etf = summarize(rows.filter((r) => isEtf(r.code)).map(amt));
  const stock = summarize(rows.filter((r) => !isEtf(r.code)).map(amt));
  const item = (r: AmountRow): TopItem => ({ code: r.code, name: r.name, amount: round2(amt(r)) });
  const sorted = [...rows].sort((a, b) => amt(b) - amt(a));
  return {
    total,
    etf,
    stock,
    etfShareOfNet: total.net === 0 ? null : round2((etf.net / total.net) * 100),
    topBuys: sorted.filter((r) => amt(r) > 0).slice(0, top).map(item),
    topSells: sorted.filter((r) => amt(r) < 0).reverse().slice(0, top).map(item),
  };
}

export function buildBreakdown(
  date: string,
  rows: readonly T86Row[],
  prices: ReadonlyMap<string, number>,
  top = 10,
): T86Breakdown {
  const priced = toAmounts(rows, prices);
  return {
    date,
    priced: priced.rows.length,
    missingPrice: priced.missingPrice,
    investors: Object.fromEntries(INVESTORS.map((k) => [k, breakdownFor(priced.rows, k, top)])) as Record<
      Investor,
      InvestorBreakdown
    >,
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

interface CachedDay {
  rows: T86Row[];
  prices: [string, number][];
}

/**
 * 抓指定日（YYYY-MM-DD）的 T86 與收盤價；成功後快取於 cacheDir/t86_YYYYMMDD.json（已公布的資料不會再變）。
 */
export async function fetchT86Day(
  date: string,
  cacheDir: string,
): Promise<{ rows: T86Row[]; prices: Map<string, number> }> {
  const d = date.replace(/-/g, "");
  const file = path.join(cacheDir, `t86_${d}.json`);
  if (fs.existsSync(file)) {
    const c = JSON.parse(fs.readFileSync(file, "utf-8")) as CachedDay;
    return { rows: c.rows, prices: new Map(c.prices) };
  }
  const isFinal = (e: unknown) => e instanceof NoDataError;
  const rows = await withRetry(
    async () => parseT86(await getJson(`${T86_URL}?date=${d}&selectType=ALL&response=json`)),
    isFinal,
  );
  await sleep(REQUEST_GAP_MS);
  const prices = await withRetry(
    async () => parseClosePrices(await getJson(`${QUOTE_URL}?date=${d}&type=ALLBUT0999&response=json`)),
    isFinal,
  );
  fs.mkdirSync(cacheDir, { recursive: true });
  const cached: CachedDay = { rows, prices: [...prices] };
  fs.writeFileSync(file, JSON.stringify(cached));
  return { rows, prices };
}
