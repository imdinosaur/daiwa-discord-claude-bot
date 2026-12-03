/**
 * 知識庫：依主題分檔存在 memory/knowledge/<主題>.md，每筆一個段落（日期、存入者、來源、內容）。
 * 和 memory/user_interactions.md 分開：那裡記「人」，這裡記「事」，需要時才讀對應主題的檔案。
 */
import fs from "node:fs";
import path from "node:path";
import { UserFacingError } from "./defer.ts";
import { PROJECT_ROOT } from "./run_script.ts";

export const KNOWLEDGE_DIR = path.join(PROJECT_ROOT, "memory", "knowledge");
export const MAX_TOPIC_LENGTH = 40;
export const MAX_MESSAGE_REFS = 10;

const FORBIDDEN_TOPIC_CHARS = /[\\/:*?"<>|#\u0000-\u001f]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const SNOWFLAKE = /^\d{15,21}$/;
const MESSAGE_LINK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d{15,21})\/(\d{15,21})\/?$/;

export interface MessageRef {
  channelId: string;
  messageId: string;
}

export interface Attachment {
  name: string;
  /** Discord 原始連結，或存成本機副本後相對於知識庫資料夾的路徑 */
  url: string;
  /** .md／.txt 附件的文字內容，會直接併入條目 */
  text?: string;
  /** 下載失敗的原因；有值時 url 仍是 Discord 原始連結 */
  error?: string;
}

export interface FetchedMessage {
  content: string;
  author: string;
  url: string;
  attachments: Attachment[];
}

export const FILES_SUBDIR = "files";
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_INLINE_CHARS = 100_000;
const INLINE_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);
const ATTACHMENT_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

export type Downloader = (url: string) => Promise<Buffer>;

/** 檔名只留安全字元，前面加日期與序號避免撞名 */
export function attachmentFileName(date: string, index: number, name: string): string {
  const ext = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 10).replace(/\.$/, ""); // Windows 會吃掉結尾的句點
  const base = path
    .basename(name, path.extname(name))
    .replace(/[\\/:*?"<>|#\u0000-\u001f\s]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 60) || "file";
  return `${date}_${index}_${base}${ext}`;
}

export function isInlineAttachment(name: string): boolean {
  return INLINE_EXTENSIONS.has(path.extname(name).toLowerCase());
}

const DOWNLOAD_TIMEOUT_MS = 60_000;

/** 只接受 https 的 Discord 附件網址，避免被拿來抓任意網址 */
export function isDiscordAttachmentUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && ATTACHMENT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export const fetchDownloader: Downloader = async (url) => {
  if (!isDiscordAttachmentUrl(url)) throw new UserFacingError("只接受 Discord 附件連結。");
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new UserFacingError(`附件下載失敗（HTTP ${res.status}）。`);
  const size = Number(res.headers.get("content-length") ?? 0);
  if (size > MAX_ATTACHMENT_BYTES) throw new UserFacingError("附件超過 25MB，不存。");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_ATTACHMENT_BYTES) throw new UserFacingError("附件超過 25MB，不存。");
  return buf;
};

/**
 * 把訊息附件下載到 <dir>/files/，回傳附件連結改成本機路徑的新訊息陣列（不改動傳入的物件）。
 * .md／.txt 另外把文字內容帶出來，併進條目，之後讀主題檔就看得到。
 */
export async function storeAttachments(
  messages: readonly FetchedMessage[],
  date: string,
  download: Downloader = fetchDownloader,
  dir = KNOWLEDGE_DIR,
): Promise<FetchedMessage[]> {
  const filesDir = path.join(dir, FILES_SUBDIR);
  let index = 0;
  const out: FetchedMessage[] = [];
  for (const m of messages) {
    const attachments: Attachment[] = [];
    for (const a of m.attachments) {
      index += 1;
      let data: Buffer;
      try {
        data = await download(a.url);
      } catch (error) {
        // 單一附件失敗不擋整筆存檔：留原始連結並註明原因
        const reason = error instanceof UserFacingError ? error.message : "下載失敗。";
        attachments.push({ name: a.name, url: a.url, error: reason });
        continue;
      }
      const fileName = attachmentFileName(date, index, a.name);
      fs.mkdirSync(filesDir, { recursive: true });
      fs.writeFileSync(path.join(filesDir, fileName), data);
      const stored: Attachment = { name: a.name, url: `${FILES_SUBDIR}/${fileName}` };
      if (isInlineAttachment(a.name)) {
        const text = data.toString("utf8").replace(/^﻿/, "");
        stored.text = text.length > MAX_INLINE_CHARS ? `${text.slice(0, MAX_INLINE_CHARS)}\n\n（以下省略，完整內容見附件檔）` : text;
      }
      attachments.push(stored);
    }
    out.push({ ...m, attachments });
  }
  return out;
}

export interface KnowledgeEntry {
  date: string;
  savedBy: string;
  sources: string[];
  body: string;
}

/** 主題就是檔名，所以擋掉路徑字元與 Windows 保留名稱 */
export function normalizeTopic(raw: string): string {
  const topic = raw.replace(/\s+/g, " ").trim();
  if (topic.length === 0) throw new UserFacingError("主題是空的。");
  if (topic.length > MAX_TOPIC_LENGTH) throw new UserFacingError(`主題請在 ${MAX_TOPIC_LENGTH} 字以內。`);
  if (FORBIDDEN_TOPIC_CHARS.test(topic) || topic.startsWith(".") || topic.endsWith(".") || WINDOWS_RESERVED.test(topic)) {
    throw new UserFacingError('主題不能包含 \\ / : * ? " < > | # 等字元，也不能以句點開頭或結尾。');
  }
  return topic;
}

export function topicFilePath(topic: string, dir = KNOWLEDGE_DIR): string {
  const file = path.resolve(dir, `${normalizeTopic(topic)}.md`);
  if (path.dirname(file) !== path.resolve(dir)) throw new UserFacingError("主題名稱不合法。");
  return file;
}

/** 解析訊息連結或訊息 ID（以空白或逗號分隔）；只給 ID 時視為目前頻道的訊息 */
export function parseMessageRefs(raw: string, currentChannelId: string | null): MessageRef[] {
  const tokens = raw.split(/[\s,，]+/).filter(Boolean);
  if (tokens.length > MAX_MESSAGE_REFS) throw new UserFacingError(`一次最多 ${MAX_MESSAGE_REFS} 則訊息。`);
  return tokens.map((token) => {
    const link = MESSAGE_LINK.exec(token);
    if (link) return { channelId: link[1]!, messageId: link[2]! };
    if (SNOWFLAKE.test(token)) {
      if (!currentChannelId) throw new UserFacingError("這裡只能用訊息連結，不能只給 ID。");
      return { channelId: currentChannelId, messageId: token };
    }
    throw new UserFacingError(`看不懂「${token}」，請貼訊息連結（右鍵訊息 → 複製訊息連結）或訊息 ID。`);
  });
}

/** 附件裡的標題降三級，避免和主題檔的「# 主題」「## 條目」搶層級 */
export function demoteHeadings(text: string): string {
  return text.replace(/^(#{1,6})(?=\s)/gm, (h) => "#".repeat(Math.min(6, h.length + 3)));
}

/** 把抓到的訊息組成一筆的內容與來源；附件只留名稱與連結（Discord 附件連結會過期） */
export function messagesToBody(messages: readonly FetchedMessage[]): { body: string; sources: string[] } {
  const parts = messages.map((m) => {
    const files = m.attachments
      .map((a) => `- 附件：[${a.name}](${a.url})${a.error ? `（未存檔：${a.error}）` : ""}`)
      .join("\n");
    const inlined = m.attachments
      .filter((a) => a.text !== undefined && a.text.trim() !== "")
      .map((a) => `### 附件內容：${a.name}\n\n${demoteHeadings(a.text!.trim())}`);
    return [m.content.trim(), files, ...inlined].filter(Boolean).join("\n\n");
  });
  return { body: parts.filter(Boolean).join("\n\n"), sources: messages.map((m) => `${m.author} ${m.url}`) };
}

export function formatEntry(entry: KnowledgeEntry): string {
  const lines = [`## ${entry.date}｜存入：${entry.savedBy}`];
  for (const source of entry.sources) lines.push(`- 來源：${source}`);
  lines.push("", entry.body.trim(), "");
  return lines.join("\n");
}

/** 新檔案加上主題標題；既有檔案接在最後，中間空一行 */
export function appendEntry(existing: string | null, topic: string, entryText: string): string {
  if (existing === null || existing.trim() === "") return `# ${topic}\n\n${entryText}`;
  return `${existing.replace(/\s*$/, "")}\n\n${entryText}`;
}

export function saveEntry(topic: string, entry: KnowledgeEntry, dir = KNOWLEDGE_DIR): string {
  const name = normalizeTopic(topic);
  if (entry.body.trim() === "") throw new UserFacingError("沒有可以存的內容。");
  const file = topicFilePath(name, dir);
  fs.mkdirSync(dir, { recursive: true });
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  fs.writeFileSync(file, appendEntry(existing, name, formatEntry(entry)), "utf8");
  return file;
}

export function listTopics(dir = KNOWLEDGE_DIR): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3))
    .sort();
}

export function todayInTaipei(now = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(now);
}
