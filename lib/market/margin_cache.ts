/** 融資維持率每日快取：output/cache/margin_daily.json，{ "YYYY-MM-DD": MarginResult } */
import fs from "node:fs";
import type { MarginResult } from "./margin.ts";

export type MarginCache = Readonly<Record<string, MarginResult>>;

/** 證交所個股收盤行情最早只到這一天，再往前算不出維持率 */
export const EARLIEST_DATE = "2004-02-11";

export function loadCache(file: string): MarginCache {
  if (!fs.existsSync(file)) return {};
  const raw: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`快取格式錯誤：${file}`);
  return raw as MarginCache;
}

/**
 * 與磁碟上現有的快取合併後依日期排序寫入（同時有兩個程序在補資料時不會互相覆蓋）；
 * 先寫暫存檔再改名，中斷時不會留下半個檔案。
 */
export function saveCache(file: string, cache: MarginCache): void {
  const merged = { ...loadCache(file), ...cache };
  const sorted = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sorted));
  fs.renameSync(tmp, file);
}

/** 交易日中尚未快取的日期（遞增） */
export function missingDays(tradingDays: readonly string[], cache: MarginCache): string[] {
  return [...new Set(tradingDays)].filter((d) => !(d in cache)).sort();
}

export function withResult(cache: MarginCache, r: MarginResult): MarginCache {
  return { ...cache, [r.date]: r };
}

/** 區間內的序列（遞增） */
export function seriesBetween(cache: MarginCache, from: string, to: string): MarginResult[] {
  return Object.values(cache)
    .filter((r) => r.date >= from && r.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
}
