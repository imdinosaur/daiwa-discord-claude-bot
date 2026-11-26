/**
 * MSCI 等指數成分股調整的事件研究，JSON 輸出到 stdout。名單在 config/msci_reviews.json。
 *
 * 用法：
 *   node scripts/index_event_study.ts                      # 全部歷史調整的統計（納入／剔除分開）
 *   node scripts/index_event_study.ts --review 2026-11     # 單次調整的逐檔結果（追蹤用；尚未發生的區間為 null）
 *   選項：--post N（生效後天數，預設 5）、--verified-only（排除名單未驗證的調整）
 *
 * 資料：Yahoo Finance 還原收盤價（含上櫃），以加權指數 ^TWII 的交易日為行事曆；快取在 output/cache/yahoo/。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { taipeiToday } from "../lib/format.ts";
import { eventMetrics, stat, type EventMetrics } from "../lib/market/event_study.ts";
import { getHistory } from "../lib/market/yahoo_history.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = path.join(ROOT, "output", "cache");
const CONFIG = path.join(ROOT, "config", "msci_reviews.json");
const INDEX_SYMBOL = "^TWII";
const LEAD_DAYS = 45; // 公布日前要多抓的日曆天（前一交易日＋20 日均量）
const TRAIL_DAYS = 30; // 生效日後要多抓的日曆天
const REQUEST_GAP_MS = 400;
const MAX_POST = 60;

interface Member {
  code: string;
  name: string;
}

interface Review {
  review: string;
  announced: string;
  effective: string;
  verified: boolean;
  adds: Member[];
  deletes: Member[];
  note?: string;
}

interface Row extends Member {
  review: string;
  side: "add" | "delete";
  metrics: EventMetrics | null;
  error?: string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const shift = (iso: string, days: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const minDate = (a: string, b: string): string => (a < b ? a : b);

function parseArgs(argv: readonly string[]): { review: string | null; post: number; verifiedOnly: boolean } {
  let review: string | null = null;
  let post = 5;
  let verifiedOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--review") review = argv[++i] ?? "";
    else if (a === "--post") {
      post = Number(argv[++i]);
      if (!Number.isInteger(post) || post < 1 || post > MAX_POST) throw new Error(`--post 需為 1～${MAX_POST} 的整數`);
    } else if (a === "--verified-only") verifiedOnly = true;
    else throw new Error(`未知參數：${a}`);
  }
  if (review !== null && !/^\d{4}-\d{2}$/.test(review)) throw new Error("--review 格式需為 YYYY-MM");
  return { review, post, verifiedOnly };
}

function loadReviews(): Review[] {
  const j = JSON.parse(fs.readFileSync(CONFIG, "utf-8")) as { reviews?: Review[] };
  if (!Array.isArray(j.reviews)) throw new Error("config/msci_reviews.json 缺少 reviews");
  return j.reviews;
}

async function studyReviews(reviews: readonly Review[], post: number): Promise<Row[]> {
  const today = taipeiToday();
  const from = shift(reviews.map((r) => r.announced).sort()[0], -LEAD_DAYS);
  const to = minDate(shift(reviews.map((r) => r.effective).sort().at(-1)!, TRAIL_DAYS), today);
  const index = await getHistory(INDEX_SYMBOL, from, to, CACHE_DIR);
  const rows: Row[] = [];
  for (const rv of reviews) {
    const members = [
      ...rv.adds.map((m) => ({ ...m, side: "add" as const })),
      ...rv.deletes.map((m) => ({ ...m, side: "delete" as const })),
    ];
    for (const m of members) {
      try {
        const h = await getHistory(m.code, from, to, CACHE_DIR); // 同一區間，讓重複出現的代號共用快取
        const metrics = eventMetrics(h.points, index.points, rv.announced, rv.effective, post);
        rows.push({ review: rv.review, code: m.code, name: m.name, side: m.side, metrics });
      } catch (e: unknown) {
        const error = e instanceof Error ? e.message : String(e);
        rows.push({ review: rv.review, code: m.code, name: m.name, side: m.side, metrics: null, error });
      }
      await sleep(REQUEST_GAP_MS);
    }
  }
  return rows;
}

function summary(rows: readonly Row[]) {
  const pick = (k: "pre" | "effectiveDay" | "post", f: "ret" | "excess") => stat(rows.map((r) => r.metrics?.[k]?.[f]));
  return {
    effectiveDay: { ret: pick("effectiveDay", "ret"), excess: pick("effectiveDay", "excess") },
    pre: { excess: pick("pre", "excess") },
    post: { excess: pick("post", "excess") },
    volumeRatio: stat(rows.map((r) => r.metrics?.volumeRatio)),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const all = loadReviews();
  if (args.review) {
    const rv = all.find((r) => r.review === args.review);
    if (!rv) throw new Error(`config 中沒有 ${args.review} 的調整`);
    process.stderr.write(`計算 ${rv.review}（生效 ${rv.effective}）…\n`);
    const rows = await studyReviews([rv], args.post);
    process.stdout.write(`${JSON.stringify({ ...rv, adds: undefined, deletes: undefined, postDays: args.post, rows }, null, 2)}\n`);
    return;
  }
  const today = taipeiToday();
  const reviews = all.filter((r) => r.effective < today && (!args.verifiedOnly || r.verified));
  process.stderr.write(`計算 ${reviews.length} 次調整…\n`);
  const rows = await studyReviews(reviews, args.post);
  process.stdout.write(
    `${JSON.stringify(
      {
        reviews: reviews.map((r) => ({ review: r.review, effective: r.effective, verified: r.verified })),
        postDays: args.post,
        note: "百分比單位；excess＝個股報酬−加權指數報酬；pre＝公布前一交易日→生效前一交易日",
        adds: summary(rows.filter((r) => r.side === "add")),
        deletes: summary(rows.filter((r) => r.side === "delete")),
        failed: rows.filter((r) => r.error).map((r) => ({ review: r.review, code: r.code, error: r.error })),
        rows,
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
