/**
 * Slash command 定義。每個 bot 在 bots/<bot>/commands.json 列出要啟用哪些指令。
 * 這些指令不經過 Claude，直接呼叫專案裡既有的腳本，所以回應快、不佔用 Claude session。
 */
import fs from "node:fs";
import path from "node:path";
import { UserFacingError, type CommandReply } from "./defer.ts";
import { formatGammaReply } from "./gamma_format.ts";
import { messagesToBody, normalizeTopic, parseMessageRefs, saveEntry, storeAttachments, todayInTaipei, type Attachment, type FetchedMessage, type MessageRef } from "./knowledge.ts";
import { formatWarrantReply, parseSymbol, userFacingScriptError, type WarrantReport } from "./warrant_format.ts";
import { memoryUserName, sanitizeNote } from "./remember.ts";
import { PROJECT_ROOT, runNodeScript, runPythonScript } from "./run_script.ts";
import { joinUserChannel, leaveVoice } from "./voice.ts";
import type { GuildVoiceContext } from "./voice.ts";
import type { GammaSnapshot } from "../snapshot.ts";

const GUILD_CONTEXT = 0; // InteractionContextType.Guild：只能在伺服器裡使用

const STRING_OPTION = 3; // ApplicationCommandOptionType.String
const ATTACHMENT_OPTION = 11; // ApplicationCommandOptionType.Attachment
const GAMMA_TIMEOUT_MS = 90_000;
const QUICK_SCRIPT_TIMEOUT_MS = 15_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface CommandContext {
  username: string;
  getString(name: string): string | null;
  /** 在伺服器裡下指令時才有；DM 中為 null */
  voice: GuildVoiceContext | null;
  /** 下指令的頻道 */
  channelId?: string | null;
  /** 讀取 bot 看得到的訊息（/note 用） */
  fetchMessage?: (ref: MessageRef) => Promise<FetchedMessage>;
  /** 讀取附件型選項（/note 的 file） */
  getAttachment?: (name: string) => Attachment | null;
}

export interface OptionSpec {
  type: number;
  name: string;
  description: string;
  required: boolean;
  max_length?: number;
}

export interface CommandSpec {
  name: string;
  description: string;
  options: OptionSpec[];
  /** 只有管理員能用；其他人會收到只有自己看得到的拒絕訊息 */
  adminOnly: boolean;
  /** 回覆只有觸發者看得到 */
  ephemeral: boolean;
  /** 只在伺服器裡註冊（DM 裡看不到） */
  guildOnly?: boolean;
  run(ctx: CommandContext): Promise<CommandReply>;
}

// 同一個日期同時有人查時共用同一次執行，避免公開指令被連按開出一堆子程序
const gammaInFlight = new Map<string, Promise<string>>();

function fetchGamma(date: string | null): Promise<string> {
  const key = date ?? "latest";
  const existing = gammaInFlight.get(key);
  if (existing) return existing;
  const run = runNodeScript("scripts/gamma_today.ts", date === null ? [] : [date], GAMMA_TIMEOUT_MS)
    .then((stdout) => formatGammaReply(JSON.parse(stdout) as GammaSnapshot))
    .finally(() => gammaInFlight.delete(key));
  gammaInFlight.set(key, run);
  return run;
}

async function runGamma(ctx: CommandContext): Promise<string> {
  const date = ctx.getString("date");
  if (date !== null && !DATE_PATTERN.test(date)) throw new UserFacingError("日期格式需為 YYYY-MM-DD。");
  return fetchGamma(date);
}

const WARRANT_TIMEOUT_MS = 60_000;
const CHART_TIMEOUT_MS = 60_000;
const WARRANT_DIR = path.join(PROJECT_ROOT, "output", "warrant");
const CHART_FAILED_NOTE = "\n-# 圖表產生失敗，只附文字。";

// 同一檔同時有人查時共用同一次執行（也避免兩次執行寫同一個檔案）
const warrantInFlight = new Map<string, Promise<CommandReply>>();

async function buildWarrantReply(code: string): Promise<CommandReply> {
  let stdout: string;
  try {
    stdout = await runNodeScript("scripts/warrant_gamma.ts", [code], WARRANT_TIMEOUT_MS);
  } catch (error) {
    const msg = error instanceof Error ? userFacingScriptError(error.message) : null;
    if (msg) throw new UserFacingError(msg);
    throw error;
  }
  const text = formatWarrantReply(JSON.parse(stdout) as WarrantReport);
  fs.mkdirSync(WARRANT_DIR, { recursive: true });
  const jsonFile = path.join(WARRANT_DIR, `${code}.json`);
  const pngFile = path.join(WARRANT_DIR, `${code}.png`);
  fs.writeFileSync(jsonFile, stdout);
  try {
    await runPythonScript("scripts/warrant_chart.py", [jsonFile, pngFile], CHART_TIMEOUT_MS);
  } catch (error) {
    console.error("warrant chart failed:", error);
    return text + CHART_FAILED_NOTE;
  }
  return { content: text, files: [pngFile] };
}

async function runWarrant(ctx: CommandContext): Promise<CommandReply> {
  const code = parseSymbol(ctx.getString("symbol"));
  const existing = warrantInFlight.get(code);
  if (existing) return existing;
  const run = buildWarrantReply(code).finally(() => warrantInFlight.delete(code));
  warrantInFlight.set(code, run);
  return run;
}

/** /note 的來源：訊息連結／ID 抓到的訊息，加上直接上傳的檔案（當成一則只有附件的訊息） */
async function collectNoteMessages(ctx: CommandContext): Promise<FetchedMessage[]> {
  const refsRaw = ctx.getString("messages")?.trim() ?? "";
  const upload = ctx.getAttachment?.("file") ?? null;
  const messages: FetchedMessage[] = [];
  if (refsRaw) {
    const refs = parseMessageRefs(refsRaw, ctx.channelId ?? null);
    const fetchMessage = ctx.fetchMessage;
    if (!fetchMessage) throw new UserFacingError("這裡無法讀取訊息，請改用 content。");
    messages.push(...(await Promise.all(refs.map((ref) => fetchMessage(ref)))));
  }
  if (upload) messages.push({ content: "", author: ctx.username, url: "（/note 直接上傳）", attachments: [upload] });
  return messages;
}

async function runNote(ctx: CommandContext): Promise<string> {
  const topic = normalizeTopic(ctx.getString("topic") ?? "");
  const text = ctx.getString("content")?.trim() ?? "";
  const messages = await collectNoteMessages(ctx);
  if (!text && messages.length === 0) {
    throw new UserFacingError("請至少給一個：messages（訊息連結或 ID）、content（文字）或 file（上傳檔案）。");
  }
  const date = todayInTaipei();
  // 附件連結會過期，存入時就下載成本機副本；.md／.txt 的文字直接併進條目
  const stored = await storeAttachments(messages, date);
  const fromMessages = messagesToBody(stored);
  const body = [text, fromMessages.body].filter(Boolean).join("\n\n");
  saveEntry(topic, { date, savedBy: ctx.username, sources: fromMessages.sources, body });

  const files = stored.flatMap((m) => m.attachments);
  const saved = files.filter((a) => !a.error).length;
  const inlined = files.filter((a) => a.text !== undefined).length;
  const failed = files.length - saved;
  const fileNote =
    files.length === 0
      ? ""
      : `；附件 ${saved} 個已存成本機副本${inlined > 0 ? `，其中 ${inlined} 個文字檔已併入內容` : ""}` +
        (failed > 0 ? `，${failed} 個下載失敗（只留原連結）` : "");
  return `已存進知識庫「${topic}」（共 ${body.length} 字${fileNote}）。`;
}

async function runRemember(ctx: CommandContext): Promise<string> {
  const note = sanitizeNote(ctx.getString("note") ?? "");
  const user = memoryUserName(ctx.username);
  await runNodeScript("scripts/save_memory.js", ["--user", user, "--note", note], QUICK_SCRIPT_TIMEOUT_MS);
  return `已記住：${note}`;
}

async function runMood(): Promise<string> {
  return runNodeScript("scripts/mood.js", ["--get"], QUICK_SCRIPT_TIMEOUT_MS);
}

// Anthropic 官方短網址，會轉到目前的 YouTube 直播；只給連結，不轉播音訊
export const CLAUDE_FM_URL = "https://clau.de/radio";

async function runRadio(): Promise<string> {
  return `Claude FM（Anthropic 的 24 小時 lo-fi 直播）：${CLAUDE_FM_URL}`;
}

const GUILD_ONLY_REPLY = "這個指令只能在伺服器裡用。";

async function runJoin(ctx: CommandContext): Promise<string> {
  if (!ctx.voice) throw new UserFacingError(GUILD_ONLY_REPLY);
  return joinUserChannel(ctx.voice);
}

async function runLeave(ctx: CommandContext): Promise<string> {
  if (!ctx.voice) throw new UserFacingError(GUILD_ONLY_REPLY);
  return leaveVoice(ctx.voice.guildId);
}

export const COMMANDS: readonly CommandSpec[] = [
  {
    name: "gamma",
    description: "台指選擇權 gamma 快照（預設最近一個交易日）",
    options: [{ type: STRING_OPTION, name: "date", description: "日期 YYYY-MM-DD", required: false, max_length: 10 }],
    adminOnly: false,
    ephemeral: false,
    run: runGamma,
  },
  {
    name: "warrant",
    description: "個股權證避險壓力與日 K 圖（均線、斐波那契；部位以發行餘額計算的上限）",
    options: [{ type: STRING_OPTION, name: "symbol", description: "台股代號，例如 2330 或 2330.TW", required: true, max_length: 10 }],
    adminOnly: false,
    ephemeral: false,
    run: runWarrant,
  },
  {
    // 寫進專案的共用知識庫，所以限管理員
    name: "note",
    description: "把訊息或文字存進知識庫（依主題分檔，管理員）",
    options: [
      { type: STRING_OPTION, name: "topic", description: "主題，也是檔名，例如 GPU租價", required: true, max_length: 40 },
      { type: STRING_OPTION, name: "messages", description: "訊息連結或 ID，可多個（空白分隔）", required: false, max_length: 1000 },
      { type: STRING_OPTION, name: "content", description: "直接輸入的文字（會放在訊息內容前面）", required: false, max_length: 4000 },
      { type: ATTACHMENT_OPTION, name: "file", description: "直接上傳檔案；.md／.txt 會把文字併入條目", required: false },
    ],
    adminOnly: true,
    ephemeral: false,
    run: runNote,
  },
  {
    name: "remember",
    description: "請 bot 記住一件關於你的事",
    options: [{ type: STRING_OPTION, name: "note", description: "要記住的內容", required: true, max_length: 200 }],
    adminOnly: false,
    ephemeral: true,
    run: runRemember,
  },
  {
    // CLAUDE.md：心情值不告訴一般使用者，所以限管理員、只有自己看得到
    name: "mood",
    description: "查看目前心情值（管理員）",
    options: [],
    adminOnly: true,
    ephemeral: true,
    run: runMood,
  },
  {
    name: "join",
    description: "讓 bot 加入你目前所在的語音頻道",
    options: [],
    adminOnly: false,
    ephemeral: false,
    guildOnly: true,
    run: runJoin,
  },
  {
    name: "leave",
    description: "讓 bot 離開語音頻道",
    options: [],
    adminOnly: false,
    ephemeral: false,
    guildOnly: true,
    run: runLeave,
  },
  {
    name: "radio",
    description: "取得 Claude FM 直播連結",
    options: [],
    adminOnly: false,
    ephemeral: false,
    run: runRadio,
  },
];

export function findCommand(name: string): CommandSpec | undefined {
  return COMMANDS.find((c) => c.name === name);
}

/** 解析 bots/<bot>/commands.json：{"commands": ["gamma", ...]} */
export function parseEnabledCommands(json: string): string[] {
  const data: unknown = JSON.parse(json);
  const list = (data as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(list) || !list.every((n) => typeof n === "string")) {
    throw new Error('commands.json must look like {"commands": ["gamma"]}');
  }
  const unknown = list.filter((n) => !findCommand(n));
  if (unknown.length > 0) throw new Error(`unknown commands in commands.json: ${unknown.join(", ")}`);
  return list;
}

const SNOWFLAKE_ID = /^\d{15,21}$/;

/**
 * commands.json 的 extraUsers：{"note": ["<user_id>", ...]}，讓 adminOnly 指令多開放給名單內的人。
 * 只認 user_id（不認名稱），沒有這個欄位時回傳空的 Map。
 */
export function parseExtraUsers(json: string): Map<string, Set<string>> {
  const data: unknown = JSON.parse(json);
  const raw = (data as { extraUsers?: unknown } | null)?.extraUsers;
  if (raw === undefined) return new Map();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error('extraUsers must look like {"note": ["123456789012345678"]}');
  }
  const out = new Map<string, Set<string>>();
  for (const [name, ids] of Object.entries(raw)) {
    if (!findCommand(name)) throw new Error(`unknown command in extraUsers: ${name}`);
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && SNOWFLAKE_ID.test(id))) {
      throw new Error(`extraUsers.${name} must be a list of Discord user IDs`);
    }
    out.set(name, new Set(ids));
  }
  return out;
}

/** adminOnly 指令：管理員，或該指令 extraUsers 名單內的人 */
export function canUseCommand(
  spec: Pick<CommandSpec, "name" | "adminOnly">,
  userId: string,
  adminId: string,
  extraUsers: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (!spec.adminOnly || userId === adminId) return true;
  return extraUsers.get(spec.name)?.has(userId) ?? false;
}

/** 註冊到 Discord 用的 JSON */
export function toRegistrationBody(names: readonly string[]): object[] {
  return names.map((name) => {
    const c = findCommand(name)!;
    const base = { name: c.name, description: c.description, options: c.options };
    return c.guildOnly ? { ...base, contexts: [GUILD_CONTEXT] } : base;
  });
}
