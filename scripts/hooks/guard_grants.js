/**
 * 專案外存取的「限時授權」（純函式 + 檔案存取，供 guard hook 與測試使用）
 *
 * 管理員按下 Allow 後，該次操作才會真的執行，PostToolUse 便以此為「已核准」的訊號，
 * 把核准路徑所在的資料夾記為授權範圍，一小時內同範圍的存取不再詢問。
 *
 * 安全原則：
 * - 授權檔放在 bot 的 channel 狀態目錄（不在允許範圍內），bot 無法自行偽造。
 * - 受保護目錄（~/.claude、~/.ssh、channel 狀態目錄）與 .env 類檔案永遠不授權。
 * - 範圍太大（磁碟根目錄、使用者家目錄這一層）或包含受保護目錄的資料夾不授權。
 * - 授權不會因再次使用而延長；到期後一律重新詢問。
 */

import fs from "node:fs";
import path from "node:path";
import { normalizePath } from "./path_guard.js";

export const GRANT_TTL_MS = 60 * 60 * 1000;

// 授權範圍至少要到磁碟根目錄下第 3 層，例如 C:\Users\Name\Downloads
const MIN_SCOPE_DEPTH = 3;

const PROTECTED_NAME_RE = /^(\.env(\..*)?|access\.json|guard_grants\.json|id_[a-z0-9]+|.*\.pem|.*\.key)$/i;
const FILE_EXT_RE = /\.[a-z0-9]{1,8}$/i;

const within = (target, root) => target === root || target.startsWith(root + "\\");

/** 磁碟根目錄之下的層數（C:\a\b → 2） */
function depthOf(normalized) {
  return normalized.split("\\").filter(Boolean).length - 1;
}

/** 路徑是否受保護（永遠不授權、也不被既有授權放行） */
export function isProtected(p, { protectedRoots, cwd }) {
  const target = normalizePath(p, cwd);
  if (PROTECTED_NAME_RE.test(path.win32.basename(target))) return true;
  return protectedRoots.some((root) => within(target, normalizePath(root, cwd)));
}

/**
 * 由一個獲准的路徑推出授權範圍（資料夾）；不適合授權時回傳 null。
 * 最後一段像檔名（有副檔名）就取上一層資料夾。
 */
export function scopeFor(p, { protectedRoots, cwd }) {
  if (isProtected(p, { protectedRoots, cwd })) return null;
  const target = normalizePath(p, cwd);
  const scope = FILE_EXT_RE.test(path.win32.basename(target)) ? path.win32.dirname(target) : target;
  if (depthOf(scope) < MIN_SCOPE_DEPTH) return null;
  const roots = protectedRoots.map((r) => normalizePath(r, cwd));
  if (roots.some((root) => within(root, scope))) return null; // 範圍包住受保護目錄
  return scope;
}

/** 只留下未過期的授權 */
export function activeGrants(grants, now) {
  return (grants ?? []).filter((g) => typeof g?.scope === "string" && Number(g.expiresAt) > now);
}

/** 路徑是否被某個有效授權涵蓋（受保護路徑一律否） */
export function isGranted(p, grants, { protectedRoots, cwd, now }) {
  if (isProtected(p, { protectedRoots, cwd })) return false;
  const target = normalizePath(p, cwd);
  return activeGrants(grants, now).some((g) => within(target, g.scope));
}

/**
 * 為獲准的路徑新增授權，回傳新的授權陣列（不修改原陣列）。
 * 已被有效授權涵蓋的路徑不會延長期限。
 */
export function addGrants(grants, paths, { protectedRoots, cwd, now }) {
  const current = activeGrants(grants, now);
  const added = [];
  for (const p of paths) {
    if (isGranted(p, [...current, ...added], { protectedRoots, cwd, now })) continue;
    const scope = scopeFor(p, { protectedRoots, cwd });
    if (scope) added.push({ scope, grantedAt: now, expiresAt: now + GRANT_TTL_MS });
  }
  return [...current, ...added];
}

/** 讀取授權檔；不存在或格式錯誤都視為沒有授權 */
export function loadGrants(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf-8"));
    return Array.isArray(data?.grants) ? data.grants : [];
  } catch {
    return [];
  }
}

export function saveGrants(file, grants) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ grants }, null, 2), "utf-8");
  fs.renameSync(tmp, file);
}
