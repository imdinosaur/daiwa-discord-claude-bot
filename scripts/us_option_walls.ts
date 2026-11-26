/**
 * 美股 ETF 選擇權的買權牆／賣權牆（費半相關預設 SMH、SOXX），輸出 JSON 到 stdout。
 * 用法：node scripts/us_option_walls.ts [SYMBOL ...] [--days N]
 *   --days：涵蓋今天起幾個日曆天內到期的合約，預設 45
 * 未平倉量是上一個交易日收盤的 OCC 數字；當天到期的合約不計入。
 */
import { shiftDate } from "../lib/format.ts";
import { computeWalls, fetchChain, newYorkToday, type Walls } from "../lib/market/us_options.ts";

const DEFAULT_SYMBOLS = ["SMH", "SOXX"];
const DEFAULT_DAYS = 45;
const REQUEST_GAP_MS = 1500;
const SYMBOL_RE = /^[A-Z]{1,6}$/;

function parseArgs(argv: string[]): { symbols: string[]; days: number } {
  const symbols: string[] = [];
  let days = DEFAULT_DAYS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--days") {
      days = Number(argv[++i]);
      if (!Number.isInteger(days) || days < 1 || days > 400) throw new Error("--days 需為 1～400 的整數");
      continue;
    }
    const s = argv[i].toUpperCase();
    if (!SYMBOL_RE.test(s)) throw new Error(`代號格式不正確：${argv[i]}`);
    symbols.push(s);
  }
  return { symbols: symbols.length > 0 ? symbols : DEFAULT_SYMBOLS, days };
}

async function main(): Promise<void> {
  const { symbols, days } = parseArgs(process.argv.slice(2));
  const today = newYorkToday();
  const to = shiftDate(today, days);
  const results: Walls[] = [];
  const failed: { symbol: string; error: string }[] = [];
  for (const [i, symbol] of symbols.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, REQUEST_GAP_MS));
    process.stderr.write(`下載 ${symbol} 選擇權鏈…\n`);
    try {
      const walls = computeWalls(await fetchChain(symbol, today, to), today);
      if (walls) results.push(walls);
      else failed.push({ symbol, error: "查無現價" });
    } catch (e: unknown) {
      failed.push({ symbol, error: e instanceof Error ? e.message : String(e) });
    }
  }
  console.log(JSON.stringify({ date: today, to, results, failed }, null, 2));
  if (results.length === 0) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
