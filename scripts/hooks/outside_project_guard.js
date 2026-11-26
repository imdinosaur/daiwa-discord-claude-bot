#!/usr/bin/env node
/**
 * bot 要碰專案以外的路徑時，改成「需要許可」。
 *
 * - PreToolUse：專案外路徑若不在有效的限時授權內，回傳 ask；
 *   許可請求會經由 Discord 插件的 permission relay 私訊管理員按 Allow / Deny。
 * - PostToolUse：工具真的執行了，代表已獲准；把該路徑所在資料夾記為一小時授權
 *   （規則見 guard_grants.js）。
 *
 * 只在 bot session 生效（start.ps1 會設定 CLAUDE_BOT_NAME）；
 * 一般開發用的 Claude Code session 不受影響。
 */

import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findOutsideTargets } from "./path_guard.js";
import { addGrants, isGranted, loadGrants, saveGrants } from "./guard_grants.js";

const MAX_LISTED_TARGETS = 5;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = process.env.CLAUDE_PROJECT_DIR || path.join(__dirname, "..", "..");

// 與 Discord 插件相同的規則：附件下載到 <STATE_DIR>/inbox
const STATE_DIR = process.env.DISCORD_STATE_DIR || path.join(os.homedir(), ".claude", "channels", "discord");
const GRANTS_FILE = path.join(STATE_DIR, "guard_grants.json");

const ALLOWED_ROOTS = [
  PROJECT_ROOT,
  path.join(STATE_DIR, "inbox"),
  path.join(os.tmpdir(), "claude"),
];

// 永遠不授權：Claude 設定與各 bot 狀態（含 access.json、授權檔本身）、SSH 金鑰
const PROTECTED_ROOTS = [
  path.join(os.homedir(), ".claude"),
  path.join(os.homedir(), ".ssh"),
  STATE_DIR,
];

// shell 中的 ~、$HOME、%VAR% 等無法解析成實際路徑，不能授權也不能被授權放行
const UNRESOLVED_REF_RE = /^[~$%]/;

function respond(decision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
  );
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

function outsideTargets(input) {
  const cwd = input.cwd || PROJECT_ROOT;
  const targets = findOutsideTargets({
    toolName: input.tool_name,
    toolInput: input.tool_input,
    cwd,
    allowedRoots: ALLOWED_ROOTS,
  });
  return { cwd, targets };
}

function handlePre(input) {
  const { cwd, targets } = outsideTargets(input);
  const ctx = { protectedRoots: PROTECTED_ROOTS, cwd, now: Date.now() };
  const grants = loadGrants(GRANTS_FILE);
  const pending = targets.filter((p) => UNRESOLVED_REF_RE.test(p) || !isGranted(p, grants, ctx));
  if (pending.length === 0) return; // 交回一般權限流程

  const listed = pending.slice(0, MAX_LISTED_TARGETS).join(", ");
  const more = pending.length > MAX_LISTED_TARGETS ? ` 等 ${pending.length} 項` : "";
  respond(
    "ask",
    `[${process.env.CLAUDE_BOT_NAME}] 要存取專案以外的位置：${listed}${more}。` +
      "需要管理員同意（同意後該資料夾一小時內不再詢問，受保護位置除外）。",
  );
}

function handlePost(input) {
  const { cwd, targets } = outsideTargets(input);
  const resolvable = targets.filter((p) => !UNRESOLVED_REF_RE.test(p));
  if (resolvable.length === 0) return;
  const ctx = { protectedRoots: PROTECTED_ROOTS, cwd, now: Date.now() };
  const before = loadGrants(GRANTS_FILE);
  const after = addGrants(before, resolvable, ctx);
  if (JSON.stringify(after) !== JSON.stringify(before)) saveGrants(GRANTS_FILE, after);
}

async function main() {
  if (!process.env.CLAUDE_BOT_NAME) return; // 非 bot session：不介入

  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch (err) {
    // 解析失敗時寧可詢問，也不默默放行
    respond("ask", `專案外存取檢查無法解析工具輸入（${err.message}），需要管理員確認。`);
    return;
  }

  if (input.hook_event_name === "PostToolUse") {
    try {
      handlePost(input);
    } catch {
      // 記錄授權失敗只代表下次會再詢問，不影響安全
    }
    return;
  }
  handlePre(input);
}

main().catch((err) => {
  respond("ask", `專案外存取檢查發生錯誤（${err.message}），需要管理員確認。`);
});
