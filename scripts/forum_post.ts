/**
 * 把一則訊息寫進論壇頻道的「當日貼文」：標題以日期開頭的貼文已存在就直接回覆（封存的先解除封存），
 * 沒有就建立新貼文（內容當作第一則訊息）。結果 JSON 輸出到 stdout。
 *
 * 用法：node scripts/forum_post.ts --forum <論壇頻道ID> --text <訊息檔> [--date YYYY-MM-DD] [--attach 檔案 ...]
 *   --text    訊息內容的文字檔（UTF-8，≤2000 字；避免在指令列處理引號與換行）
 *   --date    貼文日期（預設台北時間今天）
 *   --attach  附件，可重複；只接受專案內 output/ 底下的檔案
 *
 * Token 讀取順序同 push_message.js：~/.claude/channels/discord/.env → 專案 .env
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { taipeiToday } from "../lib/format.ts";
import {
  buildBody,
  DiscordClient,
  findDateThread,
  FORUM_CHANNEL_TYPE,
  threadName,
  validateContent,
  type ThreadInfo,
} from "../lib/discord_forum.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = path.join(ROOT, "output");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const SNOWFLAKE = /^\d{17,20}$/;

interface Args {
  forum: string;
  text: string;
  date: string;
  attach: string[];
}

function parseArgs(argv: readonly string[]): Args {
  const out: Partial<Args> & { attach: string[] } = { attach: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (v === undefined) throw new Error(`參數缺值：${k}`);
    if (k === "--forum") {
      if (!SNOWFLAKE.test(v)) throw new Error("--forum 需為頻道 ID");
      out.forum = v;
    } else if (k === "--text") out.text = v;
    else if (k === "--date") {
      if (!ISO.test(v)) throw new Error("--date 格式需為 YYYY-MM-DD");
      out.date = v;
    } else if (k === "--attach") out.attach.push(v);
    else throw new Error(`未知參數：${k}`);
  }
  if (!out.forum || !out.text) throw new Error("需要 --forum 與 --text");
  return { forum: out.forum, text: out.text, date: out.date ?? taipeiToday(), attach: out.attach };
}

/** 附件只能是 output/ 底下的檔案，避免把專案外或設定檔傳出去 */
function checkAttachment(file: string): string {
  const abs = fs.realpathSync(path.resolve(file));
  const rel = path.relative(fs.realpathSync(OUTPUT_DIR), abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`附件必須在 output/ 底下：${file}`);
  return abs;
}

function loadEnvFile(file: string): void {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf-8").split(/\r?\n/)) {
    const t = line.trim();
    const eq = t.indexOf("=");
    if (!t || t.startsWith("#") || eq === -1) continue;
    const key = t.slice(0, eq).trim();
    if (key && !(key in process.env)) process.env[key] = t.slice(eq + 1).trim();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const content = validateContent(fs.readFileSync(args.text, "utf-8"));
  const files = args.attach.map(checkAttachment);

  loadEnvFile(path.join(os.homedir(), ".claude/channels/discord/.env"));
  loadEnvFile(path.join(ROOT, ".env"));
  const client = new DiscordClient(process.env.DISCORD_BOT_TOKEN ?? "");

  const forum = await client.request<{ type: number; guild_id: string }>("GET", `/channels/${args.forum}`);
  if (forum.type !== FORUM_CHANNEL_TYPE) throw new Error(`頻道 ${args.forum} 不是論壇頻道（type ${forum.type}）`);

  const existing = findDateThread(await client.listForumThreads(args.forum, forum.guild_id), args.forum, args.date);
  let thread: ThreadInfo;
  let messageId: string;
  if (existing) {
    if (existing.thread_metadata?.archived) {
      await client.request("PATCH", `/channels/${existing.id}`, { archived: false });
    }
    const msg = await client.request<{ id: string }>("POST", `/channels/${existing.id}/messages`, buildBody({ content }, files));
    thread = existing;
    messageId = msg.id;
  } else {
    const created = await client.request<ThreadInfo & { message?: { id: string } }>(
      "POST",
      `/channels/${args.forum}/threads`,
      buildBody({ name: threadName(args.date), message: { content } }, files),
    );
    thread = created;
    messageId = created.message?.id ?? created.id;
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        created: !existing,
        threadId: thread.id,
        threadName: thread.name,
        messageId,
        url: `https://discord.com/channels/${forum.guild_id}/${thread.id}`,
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
