/** 證交所查詢共用：頻率限制、重試、加權指數月資料快取 */
import fs from "node:fs";
import path from "node:path";
import { fetchTaiexMonth, type Bar } from "./twse.ts";

export const REQUEST_GAP_MS = 600; // 證交所有頻率限制
const MAX_TRIES = 4;
const BACKOFF_FACTOR = 5;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 「查無資料」類錯誤不重試（非交易日或尚未公布），其他錯誤退避後重試 */
export async function withRetry<T>(fn: () => Promise<T>, isFinal: (e: unknown) => boolean = () => false): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await fn();
    } catch (e: unknown) {
      if (isFinal(e) || tries >= MAX_TRIES) throw e;
      await sleep(REQUEST_GAP_MS * BACKOFF_FACTOR * tries);
    }
  }
}

/** 抓某月加權指數日 K；已結束的月份快取在 cacheDir/taiex_YYYY-MM.json */
export async function fetchTaiexMonthCached(monthStart: string, isClosed: boolean, cacheDir: string): Promise<Bar[]> {
  const file = path.join(cacheDir, `taiex_${monthStart.slice(0, 7)}.json`);
  if (isClosed && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf-8")) as Bar[];
  const bars = await withRetry(() => fetchTaiexMonth(monthStart));
  if (isClosed && bars.length > 0) fs.writeFileSync(file, JSON.stringify(bars));
  await sleep(REQUEST_GAP_MS);
  return bars;
}
