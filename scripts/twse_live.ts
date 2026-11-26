/**
 * 盤中即時報價（證交所基本市況報導，延遲約 5 秒），JSON 輸出到 stdout。
 *
 * 用法：node scripts/twse_live.ts [代號 ...]
 *   預設 t00（加權指數）。t00＝加權指數、o00＝櫃買指數；個股上市、上櫃都可以（自動判斷）。
 * 例：node scripts/twse_live.ts t00 2330 0050 00981A 6274
 * 只適合盤中；盤後的正式收盤價以證交所收盤行情為準。
 */
import { fetchLiveQuotes } from "../lib/market/twse_live.ts";

async function main(): Promise<void> {
  const codes = process.argv.slice(2);
  const quotes = await fetchLiveQuotes(codes.length > 0 ? codes : ["t00"]);
  const found = new Set(quotes.map((q) => q.code));
  const missing = (codes.length > 0 ? codes : ["t00"]).filter((c) => !found.has(c));
  process.stdout.write(`${JSON.stringify({ quotes, missing }, null, 2)}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`錯誤：${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
