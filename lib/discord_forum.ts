/** Discord 論壇頻道：依日期找貼文（串），沒有就建立。純函式與 API 呼叫分開，方便測試。 */
import fs from "node:fs";
import path from "node:path";

const API = "https://discord.com/api/v10";
export const FORUM_CHANNEL_TYPE = 15;
export const MAX_CONTENT = 2000;
const MAX_FILES = 10;
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

export interface ThreadInfo {
  id: string;
  name: string;
  parent_id?: string;
  thread_metadata?: { archived?: boolean; locked?: boolean };
}

/** 貼文標題，例如「2026-11-24（二）日報」；以日期開頭，查找時只比對開頭 */
export function threadName(isoDate: string): string {
  const wd = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return `${isoDate}（${WEEKDAYS[wd]}）日報`;
}

/** 找標題以該日期開頭、屬於這個論壇的貼文；有多筆時取第一筆 */
export function findDateThread(threads: readonly ThreadInfo[], forumId: string, isoDate: string): ThreadInfo | null {
  return threads.find((t) => t.parent_id === forumId && t.name.startsWith(isoDate)) ?? null;
}

export function validateContent(content: string): string {
  const text = content.trim();
  if (!text) throw new Error("訊息內容是空的");
  if ([...text].length > MAX_CONTENT) throw new Error(`訊息超過 ${MAX_CONTENT} 字，請分成多則`);
  return text;
}

export class DiscordClient {
  private readonly token: string;

  constructor(token: string) {
    if (!token) throw new Error("DISCORD_BOT_TOKEN 未設定");
    this.token = token;
  }

  async request<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method, headers: { Authorization: `Bot ${this.token}` } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.headers = { ...init.headers, "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const res = await fetch(`${API}${endpoint}`, init);
    if (!res.ok) throw new Error(`Discord API ${method} ${endpoint} 失敗 ${res.status}: ${await res.text()}`);
    return (res.status === 204 ? null : await res.json()) as T;
  }

  /** 論壇內所有貼文：進行中的（全伺服器過濾）＋最近封存的 */
  async listForumThreads(forumId: string, guildId: string): Promise<ThreadInfo[]> {
    const active = await this.request<{ threads: ThreadInfo[] }>("GET", `/guilds/${guildId}/threads/active`);
    const archived = await this.request<{ threads: ThreadInfo[] }>(
      "GET",
      `/channels/${forumId}/threads/archived/public?limit=100`,
    );
    return [...active.threads, ...archived.threads].filter((t) => t.parent_id === forumId);
  }
}

/** JSON 內容＋附件組成 multipart；沒有附件時回傳 JSON 物件 */
export function buildBody(payload: Record<string, unknown>, files: readonly string[]): FormData | Record<string, unknown> {
  if (files.length === 0) return payload;
  if (files.length > MAX_FILES) throw new Error(`附件最多 ${MAX_FILES} 個`);
  const form = new FormData();
  form.append("payload_json", JSON.stringify(payload));
  files.forEach((f, i) => {
    form.append(`files[${i}]`, new Blob([fs.readFileSync(f)]), path.basename(f));
  });
  return form;
}
