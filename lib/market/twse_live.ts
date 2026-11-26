/**
 * 證交所「基本市況報導」盤中即時報價（mis.twse.com.tw，延遲約 5 秒，免 API key）。
 * 上市用 tse_、上櫃用 otc_ 前綴；加權指數 t00、櫃買指數 o00。
 * 只在盤中使用；盤後的正式收盤價請用 MI_INDEX（margin.ts parseClosePrices）。
 */

const MIS_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp";
const MAX_CODES = 40;

export interface LiveQuote {
  code: string;
  name: string;
  market: "tse" | "otc";
  /** 最近成交價；該時點沒有成交時用最佳買賣價中點，仍無則為 null */
  price: number | null;
  /** price 的來源 */
  priceSource: "trade" | "mid" | null;
  prevClose: number | null;
  change: number | null;
  /** 漲跌幅（%） */
  changePct: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  /** 累積成交量（個股：張；指數：證交所原始欄位） */
  volume: number | null;
  /** 資料時間 HH:MM:SS */
  time: string | null;
  date: string | null;
}

const num = (s: unknown): number | null => {
  if (typeof s !== "string") return null;
  const v = Number(s.replace(/,/g, ""));
  return s.trim() !== "" && s.trim() !== "-" && Number.isFinite(v) && v > 0 ? v : null;
};

const firstOf = (s: unknown): number | null => (typeof s === "string" ? num(s.split("_")[0]) : null);
const round2 = (v: number): number => Math.round(v * 100) / 100;

/** 指數用 t00／o00，其餘視為個股代號 */
export function channelsFor(codes: readonly string[]): string[] {
  return codes.flatMap((c) => {
    if (c === "t00") return ["tse_t00.tw"];
    if (c === "o00") return ["otc_o00.tw"];
    return [`tse_${c}.tw`, `otc_${c}.tw`];
  });
}

export function parseMis(json: unknown): LiveQuote[] {
  const arr = (json as { msgArray?: Record<string, unknown>[] } | null)?.msgArray;
  if (!Array.isArray(arr)) return [];
  // 不存在的市場別（例如上市股查 otc_）會回空白列，略過
  return arr.filter((m) => typeof m.c === "string" && m.c.trim() !== "").map((m) => {
    const trade = (m.trade as { z?: unknown } | undefined)?.z;
    const last = num(m.z) ?? num(trade);
    const bid = firstOf(m.b);
    const ask = firstOf(m.a);
    const mid = bid !== null && ask !== null ? round2((bid + ask) / 2) : null;
    const price = last ?? mid;
    const prevClose = num(m.y);
    const change = price !== null && prevClose !== null ? round2(price - prevClose) : null;
    const d = typeof m.d === "string" && /^\d{8}$/.test(m.d) ? `${m.d.slice(0, 4)}-${m.d.slice(4, 6)}-${m.d.slice(6)}` : null;
    return {
      code: String(m.c ?? ""),
      name: String(m.n ?? ""),
      market: m.ex === "otc" ? "otc" : "tse",
      price,
      priceSource: last !== null ? "trade" : mid !== null ? "mid" : null,
      prevClose,
      change,
      changePct: change !== null && prevClose ? round2((change / prevClose) * 100) : null,
      open: num(m.o),
      high: num(m.h),
      low: num(m.l),
      volume: num(m.v),
      time: typeof m.t === "string" ? m.t : null,
      date: d,
    };
  });
}

export async function fetchLiveQuotes(codes: readonly string[]): Promise<LiveQuote[]> {
  if (codes.length === 0) return [];
  if (codes.length > MAX_CODES) throw new Error(`一次最多 ${MAX_CODES} 檔`);
  for (const c of codes) if (!/^[0-9A-Za-z]{2,6}$/.test(c)) throw new Error(`代號格式錯誤：${c}`);
  const url = `${MIS_URL}?ex_ch=${encodeURIComponent(channelsFor(codes).join("|"))}&json=1&delay=0`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: "https://mis.twse.com.tw/stock/index.jsp" },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`證交所即時報價回應 HTTP ${res.status}`);
  return parseMis(await res.json());
}
