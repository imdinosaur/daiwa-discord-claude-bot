/** 美股 ETF 選擇權鏈（Nasdaq 公開 API，OPRA 延遲報價）：解析未平倉量、找買權牆／賣權牆 */

const NASDAQ_URL = "https://api.nasdaq.com/api/quote";
const HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", Accept: "application/json" };

/** 牆只在現價 ±WALL_RANGE 內找，避免極深價外的避險部位被當成牆 */
export const WALL_RANGE = 0.3;
const TOP_N = 5;

export interface StrikeOi {
  expiry: string; // YYYY-MM-DD
  strike: number;
  callOi: number;
  putOi: number;
}

export interface Chain {
  symbol: string;
  price: number | null;
  lastTrade: string | null; // 原始字串，含報價時間
  rows: StrikeOi[];
}

export interface Level {
  strike: number;
  oi: number;
}

export interface ExpirySummary {
  expiry: string;
  callOi: number;
  putOi: number;
  topCall: Level | null;
  topPut: Level | null;
}

export interface Walls {
  symbol: string;
  price: number;
  lastTrade: string | null;
  totalCallOi: number;
  totalPutOi: number;
  putCallRatio: number | null;
  callWall: Level | null; // 現價以上、範圍內未平倉最大的買權
  putWall: Level | null; // 現價以下、範圍內未平倉最大的賣權
  topCalls: Level[];
  topPuts: Level[];
  byExpiry: ExpirySummary[];
  byStrike: { strike: number; callOi: number; putOi: number }[]; // 範圍內，畫圖用
}

/** 美東時間今天 YYYY-MM-DD（選擇權到期日以美東日期為準） */
export function newYorkToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
}

const MONTHS: Record<string, string> = {
  January: "01", February: "02", March: "03", April: "04", May: "05", June: "06",
  July: "07", August: "08", September: "09", October: "10", November: "11", December: "12",
};

/** "December 18, 2026" → "2026-12-18" */
export function parseExpiryGroup(s: string): string | null {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(s.trim());
  if (!m || !MONTHS[m[1]]) return null;
  return `${m[3]}-${MONTHS[m[1]]}-${m[2].padStart(2, "0")}`;
}

const toNum = (s: unknown): number => {
  if (typeof s !== "string") return NaN;
  const t = s.replace(/[,$]/g, "").trim();
  return t === "" || t === "--" ? NaN : Number(t);
};
const oi = (s: unknown): number => {
  const n = toNum(s);
  return Number.isFinite(n) ? n : 0;
};

/** "LAST TRADE: $460.29 (AS OF NOV 23, 2026 10:02 AM ET)" → 460.29 */
export function parseLastPrice(s: string | null | undefined): number | null {
  const m = /\$([\d,]+(?:\.\d+)?)/.exec(s ?? "");
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

export function parseNasdaqChain(symbol: string, json: unknown): Chain {
  const data = (json as { data?: { lastTrade?: string; table?: { rows?: unknown[] } } } | null)?.data;
  const rows: StrikeOi[] = [];
  let expiry: string | null = null;
  for (const raw of data?.table?.rows ?? []) {
    const r = raw as Record<string, unknown>;
    if (typeof r.expirygroup === "string" && r.expirygroup !== "") {
      expiry = parseExpiryGroup(r.expirygroup);
      continue;
    }
    const strike = toNum(r.strike);
    if (!expiry || !Number.isFinite(strike)) continue;
    rows.push({ expiry, strike, callOi: oi(r.c_Openinterest), putOi: oi(r.p_Openinterest) });
  }
  const lastTrade = data?.lastTrade ?? null;
  return { symbol, price: parseLastPrice(lastTrade), lastTrade, rows };
}

const maxBy = (xs: Level[]): Level | null => xs.reduce<Level | null>((a, b) => (a && a.oi >= b.oi ? a : b), null);
const top = (m: Map<number, number>): Level[] =>
  [...m].map(([strike, v]) => ({ strike, oi: v })).filter((l) => l.oi > 0).sort((a, b) => b.oi - a.oi).slice(0, TOP_N);

/** 依履約價彙總未平倉；只計 afterDate 之後到期的合約（當天到期的部位收盤就消失） */
export function computeWalls(chain: Chain, afterDate: string): Walls | null {
  const price = chain.price;
  if (price === null) return null;
  const live = chain.rows.filter((r) => r.expiry > afterDate);
  const lo = price * (1 - WALL_RANGE);
  const hi = price * (1 + WALL_RANGE);

  const calls = new Map<number, number>();
  const puts = new Map<number, number>();
  const exp = new Map<string, StrikeOi[]>();
  for (const r of live) {
    if (r.strike >= lo && r.strike <= hi) {
      calls.set(r.strike, (calls.get(r.strike) ?? 0) + r.callOi);
      puts.set(r.strike, (puts.get(r.strike) ?? 0) + r.putOi);
    }
    exp.set(r.expiry, [...(exp.get(r.expiry) ?? []), r]);
  }

  const totalCallOi = live.reduce((s, r) => s + r.callOi, 0);
  const totalPutOi = live.reduce((s, r) => s + r.putOi, 0);
  const levels = (m: Map<number, number>, keep: (k: number) => boolean): Level[] =>
    [...m].filter(([k, v]) => keep(k) && v > 0).map(([strike, v]) => ({ strike, oi: v }));

  const byExpiry = [...exp].sort(([a], [b]) => a.localeCompare(b)).map(([expiry, rs]): ExpirySummary => {
    const inRange = rs.filter((r) => r.strike >= lo && r.strike <= hi);
    return {
      expiry,
      callOi: rs.reduce((s, r) => s + r.callOi, 0),
      putOi: rs.reduce((s, r) => s + r.putOi, 0),
      topCall: maxBy(inRange.filter((r) => r.callOi > 0).map((r) => ({ strike: r.strike, oi: r.callOi }))),
      topPut: maxBy(inRange.filter((r) => r.putOi > 0).map((r) => ({ strike: r.strike, oi: r.putOi }))),
    };
  });

  return {
    symbol: chain.symbol,
    price,
    lastTrade: chain.lastTrade,
    totalCallOi,
    totalPutOi,
    putCallRatio: totalCallOi > 0 ? Math.round((totalPutOi / totalCallOi) * 100) / 100 : null,
    callWall: maxBy(levels(calls, (k) => k >= price)),
    putWall: maxBy(levels(puts, (k) => k <= price)),
    topCalls: top(calls),
    topPuts: top(puts),
    byExpiry,
    byStrike: [...calls.keys()].sort((a, b) => a - b)
      .map((strike) => ({ strike, callOi: calls.get(strike) ?? 0, putOi: puts.get(strike) ?? 0 }))
      .filter((s) => s.callOi + s.putOi > 0),
  };
}

export async function fetchChain(symbol: string, fromDate: string, toDate: string, assetClass = "etf"): Promise<Chain> {
  const q = new URLSearchParams({
    assetclass: assetClass, limit: "5000", fromdate: fromDate, todate: toDate,
    excode: "oprac", callput: "callput", money: "all", type: "all",
  });
  const res = await fetch(`${NASDAQ_URL}/${encodeURIComponent(symbol)}/option-chain?${q}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`${symbol} 選擇權鏈下載失敗：HTTP ${res.status}`);
  const chain = parseNasdaqChain(symbol, await res.json());
  if (chain.rows.length === 0) throw new Error(`${symbol} 查無選擇權資料`);
  return chain;
}
