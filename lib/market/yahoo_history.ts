/**
 * Yahoo Finance 日資料（還原收盤價＋成交量，免 API key），用於台股個股（上市 .TW／上櫃 .TWO）與加權指數 ^TWII。
 * 快取在 cacheDir/yahoo/<symbol>.json；快取涵蓋所需區間就不重抓。
 */

import fs from "node:fs";
import path from "node:path";

const CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
const TAIPEI_OFFSET_MS = 8 * 3600 * 1000;
const DAY_S = 86_400;

export interface DailyPoint {
  date: string; // YYYY-MM-DD（台北日期）
  close: number; // 還原收盤價（無還原資料時用收盤價）
  volume: number;
}

export interface History {
  symbol: string;
  /** 抓取時要求的區間（用於判斷快取是否涵蓋） */
  from: string;
  to: string;
  /** 抓取當天（台北日期）；晚於 to 才代表區間資料已完整 */
  fetchedOn: string;
  points: DailyPoint[];
}

export class SymbolNotFoundError extends Error {}

const toDate = (epochS: number): string => new Date(epochS * 1000 + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
const toEpoch = (iso: string): number => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 1000);

export function parseChart(json: unknown): DailyPoint[] {
  const r = (json as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as
    | {
        timestamp?: number[];
        indicators?: {
          quote?: { close?: (number | null)[]; volume?: (number | null)[] }[];
          adjclose?: { adjclose?: (number | null)[] }[];
        };
      }
    | undefined;
  if (!r || !Array.isArray(r.timestamp)) return [];
  const q = r.indicators?.quote?.[0] ?? {};
  const adj = r.indicators?.adjclose?.[0]?.adjclose ?? q.close ?? [];
  const out: DailyPoint[] = [];
  r.timestamp.forEach((t, i) => {
    const c = adj[i];
    if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) return;
    out.push({ date: toDate(t), close: c, volume: q.volume?.[i] ?? 0 });
  });
  return out;
}

export interface OhlcBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** 未還原的日 K（畫圖、和權證履約價比較用；權證履約價已隨除權息調整，對應的是實際成交價） */
export function parseOhlc(json: unknown): OhlcBar[] {
  const r = (json as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as
    | { timestamp?: number[]; indicators?: { quote?: Record<string, (number | null)[] | undefined>[] } }
    | undefined;
  if (!r || !Array.isArray(r.timestamp)) return [];
  const q = r.indicators?.quote?.[0] ?? {};
  const out: OhlcBar[] = [];
  r.timestamp.forEach((t, i) => {
    const [open, high, low, close] = (["open", "high", "low", "close"] as const).map((k) => q[k]?.[i]);
    const vals = [open, high, low, close];
    if (!vals.every((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)) return;
    out.push({ date: toDate(t), open: open!, high: high!, low: low!, close: close! });
  });
  return out;
}

/** 完整 Yahoo 代號（2330.TW）的日 K，不快取 */
export async function fetchOhlc(symbol: string, from: string, to: string): Promise<OhlcBar[]> {
  const url = `${CHART_URL}/${encodeURIComponent(symbol)}?period1=${toEpoch(from)}&period2=${toEpoch(to) + DAY_S}&interval=1d`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Yahoo Finance 回應 HTTP ${res.status}（${symbol}）`);
  return parseOhlc(await res.json());
}

async function fetchChart(symbol: string, from: string, to: string): Promise<DailyPoint[]> {
  const url = `${CHART_URL}/${encodeURIComponent(symbol)}?period1=${toEpoch(from)}&period2=${toEpoch(to) + DAY_S}&interval=1d`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) throw new SymbolNotFoundError(symbol);
  if (!res.ok) throw new Error(`Yahoo Finance 回應 HTTP ${res.status}（${symbol}）`);
  return parseChart(await res.json());
}

/** 快取的要求區間涵蓋本次區間，且是在 to 之後抓的（to 當天或之前抓的，當天收盤可能還沒進來） */
export const covers = (h: History, from: string, to: string): boolean =>
  h.from <= from && h.to >= to && h.fetchedOn > to;

function cacheFile(cacheDir: string, key: string): string {
  return path.join(cacheDir, "yahoo", `${key.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

/**
 * 取得 symbol 在 [from, to] 的日資料。symbol 可以是完整代號（^TWII、2330.TW）或 4～6 碼台股代號
 * （先試上市 .TW、查無再試上櫃 .TWO）。
 */
export async function getHistory(symbol: string, from: string, to: string, cacheDir: string): Promise<History> {
  const file = cacheFile(cacheDir, symbol);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, "utf-8")) as History;
    if (covers(cached, from, to)) return cached;
  }
  const candidates = /^[0-9A-Z]{4,6}$/.test(symbol) ? [`${symbol}.TW`, `${symbol}.TWO`] : [symbol];
  for (const s of candidates) {
    try {
      const points = await fetchChart(s, from, to);
      if (points.length === 0) continue;
      const h: History = { symbol: s, from, to, fetchedOn: toDate(Date.now() / 1000), points };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(h));
      return h;
    } catch (e: unknown) {
      if (!(e instanceof SymbolNotFoundError)) throw e;
    }
  }
  throw new SymbolNotFoundError(`Yahoo Finance 查無 ${symbol}`);
}
