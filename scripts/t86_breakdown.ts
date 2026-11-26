/**
 * 三大法人個股買賣超拆解（證交所 T86 × 收盤價），JSON 輸出到 stdout。
 *
 * 用法：node scripts/t86_breakdown.ts [YYYY-MM-DD] [--top N]
 *   日期預設今天（台北時間）；--top 每位法人列出前 N 大買超／賣超（預設 10）
 * 輸出：各法人（外資、投信、自營商自行買賣、自營商避險）的淨額、ETF／個股拆分、前 N 大。
 * 金額為「股數 × 收盤價」估計（億元），權證等無收盤價者不計入。
 * T86 約 16:30 後公布；成功抓到的日期快取在 output/cache/。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { taipeiToday } from "../lib/format.ts";
import { buildBreakdown, fetchT86Day } from "../lib/market/t86.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = path.join(ROOT, "output", "cache");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TOP = 50;

function parseArgs(argv: readonly string[]): { date: string; top: number } {
  let date = taipeiToday();
  let top = 10;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--top") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > MAX_TOP) throw new Error(`--top 需為 1～${MAX_TOP} 的整數`);
      top = n;
    } else if (ISO.test(a)) date = a;
    else throw new Error(`未知參數：${a}`);
  }
  return { date, top };
}

async function main(): Promise<void> {
  const { date, top } = parseArgs(process.argv.slice(2));
  process.stderr.write(`讀取 ${date} 三大法人買賣超日報與收盤行情…\n`);
  const { rows, prices } = await fetchT86Day(date, CACHE_DIR);
  process.stdout.write(`${JSON.stringify(buildBreakdown(date, rows, prices, top), null, 2)}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`錯誤：${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
