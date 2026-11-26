import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GRANT_TTL_MS, addGrants, isGranted, isProtected, scopeFor } from "./guard_grants.js";

const HOME = "C:\\Users\\SiegfriedR";
const PROJECT = "F:\\Users\\SiegfriedR\\Documents\\github\\claude-bot";
const STATE = `${HOME}\\.claude\\channels\\discord-claude-ojousama`;
const PROTECTED = [`${HOME}\\.claude`, `${HOME}\\.ssh`, STATE];
const NOW = 1_800_000_000_000;
const ctx = { protectedRoots: PROTECTED, cwd: PROJECT, now: NOW };

test("scope of an approved file is its folder", () => {
  assert.equal(scopeFor(`${HOME}\\Downloads\\data.csv`, ctx), "c:\\users\\siegfriedr\\downloads");
});

test("scope of an approved folder is the folder itself", () => {
  assert.equal(scopeFor(`${HOME}\\Downloads\\reports`, ctx), "c:\\users\\siegfriedr\\downloads\\reports");
});

test("refuses scopes that are too broad", () => {
  assert.equal(scopeFor("C:\\Windows\\win.ini", ctx), null); // C:\Windows 只有 1 層
  assert.equal(scopeFor(`${HOME}\\notes.txt`, ctx), null); // 家目錄本身
  assert.equal(scopeFor("D:\\a.txt", ctx), null);
});

test("refuses scopes that contain a protected folder", () => {
  assert.equal(scopeFor("C:\\Users\\SiegfriedR\\x", { ...ctx, protectedRoots: [...PROTECTED, `${HOME}\\x\\.secret`] }), null);
});

test("protected locations are never granted", () => {
  assert.equal(isProtected(`${STATE}\\access.json`, ctx), true);
  assert.equal(isProtected(`${STATE}\\guard_grants.json`, ctx), true);
  assert.equal(isProtected(`${HOME}\\.claude\\settings.json`, ctx), true);
  assert.equal(isProtected(`${HOME}\\.ssh\\id_rsa`, ctx), true);
  assert.equal(isProtected(`${HOME}\\Downloads\\.env.local`, ctx), true);
  assert.equal(scopeFor(`${HOME}\\.claude\\channels\\other\\x.json`, ctx), null);
});

test("an approved folder is granted for one hour", () => {
  const grants = addGrants([], [`${HOME}\\Downloads\\a.csv`], ctx);
  assert.equal(isGranted(`${HOME}\\Downloads\\b.csv`, grants, ctx), true);
  assert.equal(isGranted(`${HOME}\\Downloads\\sub\\c.csv`, grants, ctx), true);
  assert.equal(isGranted(`${HOME}\\Documents\\b.csv`, grants, ctx), false);
  assert.equal(isGranted(`${HOME}\\Downloads-old\\b.csv`, grants, ctx), false);
  assert.equal(isGranted(`${HOME}\\Downloads\\b.csv`, grants, { ...ctx, now: NOW + GRANT_TTL_MS }), false);
});

test("a grant never lets protected files through", () => {
  const grants = [{ scope: "c:\\users\\siegfriedr\\downloads", expiresAt: NOW + 1000 }];
  assert.equal(isGranted(`${HOME}\\Downloads\\.env`, grants, ctx), false);
});

test("using a granted folder does not extend the expiry", () => {
  const first = addGrants([], [`${HOME}\\Downloads\\a.csv`], ctx);
  const later = { ...ctx, now: NOW + 30 * 60 * 1000 };
  const again = addGrants(first, [`${HOME}\\Downloads\\b.csv`], later);
  assert.deepEqual(again, first);
});

test("expired grants are dropped and the original array is untouched", () => {
  const old = [{ scope: "c:\\users\\siegfriedr\\music", expiresAt: NOW - 1 }];
  const next = addGrants(old, [`${HOME}\\Downloads\\a.csv`], ctx);
  assert.equal(next.length, 1);
  assert.equal(next[0].scope, "c:\\users\\siegfriedr\\downloads");
  assert.equal(old.length, 1);
});

// ---- hook 端到端：PostToolUse 記錄授權 → PreToolUse 放行 ----

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "outside_project_guard.js");

function runHook(event, toolInput, stateDir, toolName = "Read") {
  const res = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: event, tool_name: toolName, tool_input: toolInput, cwd: PROJECT }),
    env: { ...process.env, CLAUDE_BOT_NAME: "test-bot", DISCORD_STATE_DIR: stateDir, CLAUDE_PROJECT_DIR: PROJECT },
    encoding: "utf-8",
  });
  return res.stdout ? JSON.parse(res.stdout).hookSpecificOutput.permissionDecision : null;
}

test("hook asks first, then allows the same folder after an approved run", () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-state-"));
  try {
    const target = { file_path: "D:\\work\\shared\\data\\a.csv" };
    assert.equal(runHook("PreToolUse", target, stateDir), "ask");
    runHook("PostToolUse", target, stateDir);
    assert.ok(fs.existsSync(path.join(stateDir, "guard_grants.json")));
    assert.equal(runHook("PreToolUse", { file_path: "D:\\work\\shared\\data\\b.csv" }, stateDir), null);
    assert.equal(runHook("PreToolUse", { file_path: "D:\\work\\other\\b.csv" }, stateDir), "ask");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("hook keeps asking for unresolved shell references even with grants", () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-state-"));
  try {
    runHook("PostToolUse", { command: "cat ~/x.txt" }, stateDir, "Bash");
    assert.equal(fs.existsSync(path.join(stateDir, "guard_grants.json")), false);
    assert.equal(runHook("PreToolUse", { command: "cat ~/x.txt" }, stateDir, "Bash"), "ask");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
