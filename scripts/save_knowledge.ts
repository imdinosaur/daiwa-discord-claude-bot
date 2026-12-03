/**
 * 把一段內容存進知識庫（memory/knowledge/<主題>.md），給 Claude 在對話中使用。
 *
 * 用法：
 *   node scripts/save_knowledge.ts --topic GPU租價 --by siegfriedr --file output/analysis.md [--source "<訊息連結>"]
 *   node scripts/save_knowledge.ts --topic GPU租價 --by siegfriedr --text "一段文字"
 *   node scripts/save_knowledge.ts --topic 熱度地圖 --by siegfriedr --url "<Discord 附件連結>" [--url ...] [--text "說明"]
 *   node scripts/save_knowledge.ts --topic 熱度地圖 --by siegfriedr --attach "<收件匣檔案路徑>|<原始檔名>" [--attach ...]
 *     （對話中收到的附件：download_attachment 下載到 Discord 收件匣後用這個；只接受專案內或收件匣裡的檔案）
 *   node scripts/save_knowledge.ts --list
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserFacingError } from "../lib/commands/defer.ts";
import {
  fetchDownloader,
  isDiscordAttachmentUrl,
  MAX_ATTACHMENT_BYTES,
  listTopics,
  messagesToBody,
  saveEntry,
  storeAttachments,
  todayInTaipei,
  type FetchedMessage,
} from "../lib/commands/knowledge.ts";
import { PROJECT_ROOT } from "../lib/commands/run_script.ts";

interface Args {
  topic?: string;
  by?: string;
  text?: string;
  file?: string;
  sources: string[];
  urls: string[];
  attach: string[];
  list: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { sources: [], urls: [], attach: [], list: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new UserFacingError(`${flag} 後面缺少值`);
      return v;
    };
    if (flag === "--topic") args.topic = value();
    else if (flag === "--by") args.by = value();
    else if (flag === "--text") args.text = value();
    else if (flag === "--file") args.file = value();
    else if (flag === "--source") args.sources.push(value());
    else if (flag === "--url") args.urls.push(value());
    else if (flag === "--attach") args.attach.push(value());
    else if (flag === "--list") args.list = true;
    else throw new UserFacingError(`不認得的參數：${flag}`);
  }
  return args;
}

/** 只讀專案內的檔案（例如 output/ 底下整理好的分析） */
function readProjectFile(file: string): string {
  const full = path.resolve(PROJECT_ROOT, file);
  const rel = path.relative(PROJECT_ROOT, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new UserFacingError("--file 只能指定專案內的檔案");
  return fs.readFileSync(full, "utf8");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    console.info(JSON.stringify({ topics: listTopics() }));
    return;
  }
  if (!args.topic || !args.by) throw new UserFacingError("需要 --topic 與 --by");
  if (args.text && args.file) throw new UserFacingError("--text 與 --file 擇一");
  if (!args.text && !args.file && args.urls.length === 0 && args.attach.length === 0) {
    throw new UserFacingError("需要 --text、--file、--url 或 --attach 其中之一");
  }
  const date = todayInTaipei();
  const text = args.text ?? (args.file ? readProjectFile(args.file) : "");
  // --url：Discord 附件連結，下載成本機副本，.md／.txt 併入內容（對話中收到的附件用這個）
  const upload: FetchedMessage[] = [];
  if (args.urls.length) {
    upload.push({ content: "", author: args.by, url: "（save_knowledge --url）", attachments: args.urls.map(urlToAttachment) });
  }
  // --attach：本機檔案，用 local:<路徑> 當作 url，交給同一套存檔流程
  if (args.attach.length) {
    upload.push({ content: "", author: args.by, url: "（save_knowledge --attach）", attachments: args.attach.map(localToAttachment) });
  }
  const stored = await storeAttachments(upload, date, readAttachment);
  const fromFiles = messagesToBody(stored).body;
  const body = [text.trim(), fromFiles].filter(Boolean).join("\n\n");
  const file = saveEntry(args.topic, { date, savedBy: args.by, sources: args.sources, body });
  const attachments = stored.flatMap((m) => m.attachments).map((a) => ({ name: a.name, path: a.url, inlined: a.text !== undefined, error: a.error }));
  console.info(JSON.stringify({ saved: path.relative(PROJECT_ROOT, file), chars: body.length, attachments }));
}

const LOCAL_PREFIX = "local:";

/** Discord 收件匣（插件把附件下載到這裡） */
function inboxDir(): string {
  const state = process.env.DISCORD_STATE_DIR || path.join(os.homedir(), ".claude", "channels", "discord");
  return path.resolve(state, "inbox");
}

function isInside(file: string, dir: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** "<路徑>|<原始檔名>"；只接受專案內或收件匣裡的檔案 */
function localToAttachment(spec: string): { name: string; url: string } {
  const [rawPath, rawName] = spec.split("|");
  const full = path.resolve(PROJECT_ROOT, rawPath!.trim());
  if (!isInside(full, PROJECT_ROOT) && !isInside(full, inboxDir())) {
    throw new UserFacingError(`--attach 只接受專案內或 Discord 收件匣裡的檔案：${rawPath}`);
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new UserFacingError(`找不到檔案：${rawPath}`);
  const name = rawName?.trim() || path.basename(full);
  return { name, url: `${LOCAL_PREFIX}${full}` };
}

async function readAttachment(url: string): Promise<Buffer> {
  if (!url.startsWith(LOCAL_PREFIX)) return fetchDownloader(url);
  const file = url.slice(LOCAL_PREFIX.length);
  if (fs.statSync(file).size > MAX_ATTACHMENT_BYTES) throw new UserFacingError("附件超過 25MB，不存。");
  return fs.readFileSync(file);
}

/** 檔名取自網址路徑最後一段（去掉查詢參數） */
function urlToAttachment(url: string): { name: string; url: string } {
  if (!isDiscordAttachmentUrl(url)) throw new UserFacingError(`--url 只接受 Discord 附件連結：${url}`);
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "file");
  return { name, url };
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
