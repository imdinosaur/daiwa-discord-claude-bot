/**
 * 上市大盤融資維持率（估計值）批次更新：補齊區間內尚未快取的交易日，摘要 JSON 輸出到 stdout。
 *
 * 用法：node scripts/margin_history.ts [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--max N]
 *   --since  起始日（預設一年前；更早的歷史要明確指定）；最早 2004-02-11
 *   --until  截止日（預設今天）
 *   --max    本次最多抓幾天（預設不限；每天約 2 秒）
 *
 * 快取：output/cache/margin_daily.json；區間序列另存 output/margin_series.json（畫圖用）。
 * 當日資料約 21:00 後才公布，之前執行時會列在 pending，下次再補。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shiftDate, taipeiToday } from "../lib/format.ts";
import { fetchMaintenance, NoDataError } from "../lib/market/margin.ts";
import { EARLIEST_DATE, loadCache, missingDays, saveCache, seriesBetween, withResult, type MarginCache } from "../lib/market/margin_cache.ts";
import { fetchTaiexMonthCached, REQUEST_GAP_MS, sleep } from "../lib/market/twse_fetch.ts";
import { monthChunks } from "../lib/monthly.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "output");
const CACHE_DIR = path.join(OUT_DIR, "cache");
const CACHE_FILE = path.join(CACHE_DIR, "margin_daily.json");
const SERIES_FILE = path.join(OUT_DIR, "margin_series.json");
const DEFAULT_LOOKBACK_DAYS = 365;
const SAVE_EVERY = 20;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

interface Args {
  since?: string;
  until?: string;
  max?: number;
}

function parseArgs(argv: readonly string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (v === undefined) throw new Error(`參數缺值：${k}`);
    if (k === "--since" || k === "--until") {
      if (!ISO.test(v)) throw new Error(`${k} 格式需為 YYYY-MM-DD`);
      out[k.slice(2) as "since" | "until"] = v;
    } else if (k === "--max") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) throw new Error("--max 需為正整數");
      out.max = n;
    } else throw new Error(`未知參數：${k}`);
  }
  return out;
}

async function tradingDays(since: string, until: string, today: string): Promise<string[]> {
  const days: string[] = [];
  for (const c of monthChunks(since, until, today)) {
    const bars = await fetchTaiexMonthCached(c.start, c.key < today.slice(0, 7), CACHE_DIR);
    days.push(...bars.map((b) => b.date).filter((d) => d >= since && d <= until));
  }
  return days;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const today = taipeiToday();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  let cache: MarginCache = loadCache(CACHE_FILE);

  const sinceRaw = args.since ?? shiftDate(today, -DEFAULT_LOOKBACK_DAYS);
  const since = sinceRaw < EARLIEST_DATE ? EARLIEST_DATE : sinceRaw;
  const until = args.until ?? today;
  if (since > until) throw new Error("--since 不可晚於 --until");

  process.stderr.write(`讀取 ${since} ～ ${until} 交易日…\n`);
  const todo = missingDays(await tradingDays(since, until, today), cache);
  const batch = args.max ? todo.slice(0, args.max) : todo;
  process.stderr.write(`需補 ${todo.length} 天，本次抓 ${batch.length} 天\n`);

  const fetched: string[] = [];
  const pending: string[] = [];
  const failed: { date: string; error: string }[] = [];
  try {
    for (const [i, date] of batch.entries()) {
      try {
        cache = withResult(cache, await fetchMaintenance(date));
        fetched.push(date);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        if (e instanceof NoDataError) pending.push(date);
        else failed.push({ date, error: msg });
        process.stderr.write(`${date}：${msg}\n`);
      }
      if ((i + 1) % SAVE_EVERY === 0) {
        saveCache(CACHE_FILE, cache);
        process.stderr.write(`進度 ${i + 1}/${batch.length}\n`);
      }
      await sleep(REQUEST_GAP_MS);
    }
  } finally {
    saveCache(CACHE_FILE, cache);
  }

  const series = seriesBetween(cache, since, until);
  fs.writeFileSync(SERIES_FILE, JSON.stringify(series));
  process.stdout.write(
    `${JSON.stringify(
      {
        since,
        until,
        cached: Object.keys(cache).length,
        fetched: fetched.length,
        remaining: todo.length - batch.length,
        pending,
        failed,
        latest: series.at(-1) ?? null,
        series: "output/margin_series.json",
      },
      null,
      2,
    )}\n`,
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`錯誤：${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
