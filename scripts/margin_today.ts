/**
 * 上市大盤融資維持率（估計值），JSON 輸出到 stdout。
 *
 * 用法：node scripts/margin_today.ts [YYYY-MM-DD]   （預設今天，台北時間）
 * 證交所約 21:00 後才公布當日融資融券餘額；未公布或非交易日會回報錯誤。
 */
import { taipeiToday } from "../lib/format.ts";
import { fetchMaintenance } from "../lib/market/margin.ts";

async function main(): Promise<void> {
  const date = process.argv[2] ?? taipeiToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("日期格式需為 YYYY-MM-DD");
  process.stderr.write(`讀取 ${date} 融資融券與收盤行情…\n`);
  const result = await fetchMaintenance(date);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`錯誤：${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
