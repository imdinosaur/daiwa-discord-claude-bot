/**
 * 國安基金護盤追蹤：任務進行中時，抓臺銀證券總公司分點逐日買賣超，評估當日是否有異常買盤、
 * 授權以來累計淨買超與剩餘可動用額度（推估）。JSON 輸出到 stdout。
 *
 * 用法：
 *   node scripts/ntsf_track.ts [--date YYYY-MM-DD]          評估（預設今天）
 *   node scripts/ntsf_track.ts --end YYYY-MM-DD             宣布退場：結束進行中的任務，之後停止追蹤
 *   node scripts/ntsf_track.ts --start YYYY-MM-DD --ceiling N   新的授權（N 為上限，億元）
 *
 * 任務檔：bots/claude-ojousama/ntsf.json；分點快取：output/cache/broker_1040.json
 * 沒有進行中的任務時只輸出 { active: false }，不抓資料。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shiftDate, taipeiToday } from "../lib/format.ts";
import { fetchBranchDay } from "../lib/market/broker_branch.ts";
import {
  activeMission,
  BASELINE_DAYS,
  endMission,
  evaluateMission,
  parseMissions,
  summarizeDay,
  TRACK_BRANCH,
  type DaySummary,
  type Mission,
} from "../lib/market/ntsf.ts";
import { sleep } from "../lib/market/twse_fetch.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MISSION_FILE = path.join(ROOT, "bots", "claude-ojousama", "ntsf.json");
const CACHE_DIR = path.join(ROOT, "output", "cache");
const CACHE_FILE = path.join(CACHE_DIR, `broker_${TRACK_BRANCH}.json`);
/** 基準期需要 60 個交易日，往前抓約 100 個日曆日 */
const LOOKBACK_CALENDAR_DAYS = Math.ceil(BASELINE_DAYS * 1.7);
const REQUEST_GAP_MS = 400;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** 快取：日期 → 摘要；null＝非交易日 */
type Cache = Record<string, DaySummary | null>;

interface Args {
  date?: string;
  end?: string;
  start?: string;
  ceiling?: number;
}

function parseArgs(argv: readonly string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (v === undefined) throw new Error(`參數缺值：${k}`);
    if (k === "--date" || k === "--end" || k === "--start") {
      if (!ISO.test(v)) throw new Error(`${k} 格式需為 YYYY-MM-DD`);
      out[k.slice(2) as "date" | "end" | "start"] = v;
    } else if (k === "--ceiling") {
      const n = Number(v);
      if (!(n > 0)) throw new Error("--ceiling 需為正數（億元）");
      out.ceiling = n;
    } else throw new Error(`未知參數：${k}`);
  }
  if (out.end && out.start) throw new Error("--end、--start 不可同時使用");
  if (out.start && out.ceiling === undefined) throw new Error("--start 需搭配 --ceiling");
  return out;
}

function readMissionFile(): { raw: Record<string, unknown>; missions: Mission[] } {
  const raw = JSON.parse(fs.readFileSync(MISSION_FILE, "utf-8")) as Record<string, unknown>;
  return { raw, missions: parseMissions(raw) };
}

function writeMissions(raw: Record<string, unknown>, missions: Mission[]): void {
  const tmp = `${MISSION_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...raw, missions }, null, 2)}\n`);
  fs.renameSync(tmp, MISSION_FILE);
}

function loadCache(): Cache {
  if (!fs.existsSync(CACHE_FILE)) return {};
  return JSON.parse(fs.readFileSync(CACHE_FILE, "utf-8")) as Cache;
}

function saveCache(cache: Cache): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const sorted = Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)));
  const tmp = `${CACHE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sorted));
  fs.renameSync(tmp, CACHE_FILE);
}

function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d);
  }
  return out;
}

/**
 * 補齊快取。今天的資料若還沒更新（頁面日期不符）不寫入，列為 pending；
 * 過去的日期頁面日期不符代表非交易日，記為 null。
 */
async function fill(cache: Cache, from: string, to: string, today: string): Promise<{ cache: Cache; pending: string[]; failed: string[] }> {
  let next = { ...cache };
  const pending: string[] = [];
  const failed: string[] = [];
  for (const d of weekdays(from, to).filter((x) => !(x in cache))) {
    try {
      const summary = summarizeDay(d, await fetchBranchDay(TRACK_BRANCH, d));
      if (summary === null && d >= today) pending.push(d);
      else next = { ...next, [d]: summary };
    } catch (e: unknown) {
      failed.push(`${d}：${e instanceof Error ? e.message : String(e)}`);
    }
    await sleep(REQUEST_GAP_MS);
  }
  return { cache: next, pending, failed };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const today = taipeiToday();
  const { raw, missions } = readMissionFile();

  if (args.end) {
    const m = activeMission(missions);
    if (!m) throw new Error("沒有進行中的任務");
    writeMissions(raw, endMission(missions, m.id, args.end));
    process.stdout.write(`${JSON.stringify({ ended: { ...m, ended: args.end } }, null, 2)}\n`);
    return;
  }
  if (args.start) {
    if (activeMission(missions)) throw new Error("已有進行中的任務，請先 --end");
    const id = Math.max(0, ...missions.map((m) => m.id)) + 1;
    const m: Mission = { id, authorized: args.start, ceilingE8: args.ceiling as number, ended: null };
    writeMissions(raw, [...missions, m]);
    process.stdout.write(`${JSON.stringify({ started: m }, null, 2)}\n`);
    return;
  }

  const mission = activeMission(missions);
  if (!mission) {
    process.stdout.write(`${JSON.stringify({ active: false }, null, 2)}\n`);
    return;
  }
  const date = args.date ?? today;
  const from = shiftDate(mission.authorized, -LOOKBACK_CALENDAR_DAYS);
  const { cache, pending, failed } = await fill(loadCache(), from, date, today);
  saveCache(cache);

  const series = Object.values(cache).filter((d): d is DaySummary => d !== null);
  const result = evaluateMission(series, mission, date);
  const status = result ? "ok" : pending.includes(date) ? "pending" : cache[date] === null ? "non-trading" : "missing";
  process.stdout.write(
    `${JSON.stringify({ active: true, date, status, branch: `${TRACK_BRANCH} 臺銀總公司`, result, pending, failed }, null, 2)}\n`,
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`錯誤：${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
