/**
 * Slash command 處理程式，由 start.ps1 和 Claude session 一起啟動。
 *
 * 和 Discord 插件共用同一個 bot token，各自開一條 Gateway 連線：
 * - 插件負責聊天訊息和權限請求的 Allow/Deny 按鈕
 * - 這裡只處理 slash command（chat input），其他 interaction 一律不碰
 * 不要在 Developer Portal 設定 Interactions Endpoint URL，否則所有 interaction 都會改走 HTTP，插件的按鈕會失效。
 *
 * 環境變數：DISCORD_BOT_TOKEN、CLAUDE_BOT_NAME、DISCORD_ADMIN_USER_ID，
 * 選填 DISCORD_GUILD_ID（設定後註冊為伺服器指令，立即生效；未設定則註冊為全域指令）。
 */
import fs from "node:fs";
import path from "node:path";
import { Client, Events, GatewayIntentBits, MessageFlags, REST, Routes } from "discord.js";
import type { ChatInputCommandInteraction, Client as DiscordClient, VoiceState } from "discord.js";
import { getVoiceConnection } from "@discordjs/voice";
import { runDeferred, UserFacingError } from "../lib/commands/defer.ts";
import type { FetchedMessage, MessageRef } from "../lib/commands/knowledge.ts";
import { canUseCommand, findCommand, parseEnabledCommands, parseExtraUsers, toRegistrationBody } from "../lib/commands/registry.ts";
import { PROJECT_ROOT } from "../lib/commands/run_script.ts";
import { AutoLeaveScheduler } from "../lib/commands/voice.ts";
import type { GuildVoiceContext } from "../lib/commands/voice.ts";

const ADMIN_ONLY_REPLY = "這個指令只有管理員能用。";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function loadCommandConfig(botName: string): { names: string[]; extraUsers: Map<string, Set<string>> } {
  const file = path.join(PROJECT_ROOT, "bots", botName, "commands.json");
  if (!fs.existsSync(file)) throw new Error(`${file} not found`);
  const json = fs.readFileSync(file, "utf8");
  return { names: parseEnabledCommands(json), extraUsers: parseExtraUsers(json) };
}

async function registerCommands(token: string, applicationId: string, names: readonly string[]): Promise<void> {
  const guildId = process.env.DISCORD_GUILD_ID;
  const rest = new REST().setToken(token);
  const route = guildId
    ? Routes.applicationGuildCommands(applicationId, guildId)
    : Routes.applicationCommands(applicationId);
  await rest.put(route, { body: toRegistrationBody(names) });
  console.info(`registered ${guildId ? `guild ${guildId}` : "global"} commands: ${names.join(", ")}`);

  // 改用伺服器指令後，舊的全域指令會讓清單裡每個指令出現兩次，所以一併清掉。
  // 這個 App 的全域指令只有這支程式在管（插件不註冊指令），清空不會誤刪別人的。
  if (guildId) {
    await rest.put(Routes.applicationCommands(applicationId), { body: [] });
    console.info("cleared global commands (guild mode)");
  }
}

function voiceContext(interaction: ChatInputCommandInteraction): GuildVoiceContext | null {
  if (!interaction.inCachedGuild()) return null;
  const channel = interaction.member.voice.channel;
  return {
    guildId: interaction.guildId,
    adapterCreator: interaction.guild.voiceAdapterCreator,
    userChannel: channel && { id: channel.id, name: channel.name, joinable: channel.joinable },
  };
}

/** /note 用：讀取同一個伺服器裡、bot 看得到的訊息 */
async function fetchMessageFor(interaction: ChatInputCommandInteraction, ref: MessageRef): Promise<FetchedMessage> {
  const channel = await interaction.client.channels.fetch(ref.channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) throw new UserFacingError("找不到這個頻道，或 bot 沒有權限讀取。");
  const channelGuild = "guildId" in channel ? channel.guildId : null;
  if (channelGuild !== interaction.guildId) throw new UserFacingError("只能存同一個伺服器（或同一個私訊）裡的訊息。");
  const message = await channel.messages.fetch(ref.messageId).catch(() => null);
  if (!message) throw new UserFacingError(`找不到訊息 ${ref.messageId}。`);
  const attachments = [...message.attachments.values()].map((a) => ({ name: a.name, url: a.url }));
  if (message.content.trim() === "" && attachments.length === 0) {
    throw new UserFacingError(`訊息 ${ref.messageId} 讀不到內容（可能是嵌入卡片，或 bot 缺少 Message Content 權限）。`);
  }
  return { content: message.content, author: message.author.username, url: message.url, attachments };
}

/** bot 所在的語音頻道裡還有幾個真人；不在語音頻道時回傳 null */
function humansWithBot(client: DiscordClient, guildId: string): number | null {
  const connection = getVoiceConnection(guildId);
  const channelId = connection?.joinConfig.channelId;
  if (!channelId) return null;
  const channel = client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
  if (!channel?.isVoiceBased()) return null;
  return channel.members.filter((m) => !m.user.bot).size;
}

function onVoiceStateUpdate(client: DiscordClient, autoLeave: AutoLeaveScheduler, state: VoiceState): void {
  const humans = humansWithBot(client, state.guild.id);
  if (humans === null) {
    autoLeave.cancel(state.guild.id);
    return;
  }
  autoLeave.update(state.guild.id, humans);
}

async function handleCommand(
  interaction: ChatInputCommandInteraction,
  enabled: ReadonlySet<string>,
  adminId: string,
  extraUsers: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<void> {
  const spec = findCommand(interaction.commandName);
  if (!spec || !enabled.has(spec.name)) return;

  if (!canUseCommand(spec, interaction.user.id, adminId, extraUsers)) {
    await interaction.reply({ content: ADMIN_ONLY_REPLY, flags: MessageFlags.Ephemeral });
    return;
  }

  await runDeferred(
    {
      deferReply: (options) => interaction.deferReply(options),
      editReply: (reply) => interaction.editReply(reply),
    },
    () =>
      spec.run({
        username: interaction.user.username,
        getString: (n) => interaction.options.getString(n),
        voice: voiceContext(interaction),
        channelId: interaction.channelId,
        fetchMessage: (ref) => fetchMessageFor(interaction, ref),
        getAttachment: (n) => {
          const a = interaction.options.getAttachment(n);
          return a ? { name: a.name, url: a.url } : null;
        },
      }),
    { ephemeral: spec.ephemeral },
  );
}

async function main(): Promise<void> {
  const token = requireEnv("DISCORD_BOT_TOKEN");
  const botName = requireEnv("CLAUDE_BOT_NAME");
  const adminId = requireEnv("DISCORD_ADMIN_USER_ID");
  const { names, extraUsers } = loadCommandConfig(botName);
  const enabled = new Set(names);

  // Interaction 不受 intent 限制；GuildVoiceStates 用來知道誰在哪個語音頻道（非特權 intent）
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  const autoLeave = new AutoLeaveScheduler((guildId) => getVoiceConnection(guildId)?.destroy());

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    // 有人離開或加入都可能改變 bot 所在頻道的人數
    onVoiceStateUpdate(client, autoLeave, newState.channelId ? newState : oldState);
  });

  client.once(Events.ClientReady, async (ready) => {
    console.info(`[${botName}] commands online as ${ready.user.tag}`);
    try {
      await registerCommands(token, ready.application.id, names);
    } catch (error) {
      console.error("command registration failed:", error);
    }
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    handleCommand(interaction, enabled, adminId, extraUsers).catch((error: unknown) => {
      console.error(`/${interaction.commandName} failed:`, error);
    });
  });

  await client.login(token);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
