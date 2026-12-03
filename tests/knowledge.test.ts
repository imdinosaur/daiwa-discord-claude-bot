import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { describe, expect, test } from "./helpers/expect.ts";
import { UserFacingError } from "../lib/commands/defer.ts";
import {
  appendEntry,
  attachmentFileName,
  demoteHeadings,
  fetchDownloader,
  isDiscordAttachmentUrl,
  storeAttachments,
  formatEntry,
  listTopics,
  messagesToBody,
  normalizeTopic,
  parseMessageRefs,
  saveEntry,
  todayInTaipei,
  topicFilePath,
} from "../lib/commands/knowledge.ts";
import { findCommand } from "../lib/commands/registry.ts";
import { PROJECT_ROOT } from "../lib/commands/run_script.ts";

const CH = "1484811045179752511";
const MSG = "1578058875528020170";

describe("normalizeTopic", () => {
  test("trims and collapses spaces", () => expect(normalizeTopic("  GPU   租價 ")).toBe("GPU 租價"));
  for (const bad of ["", "   ", "../x", "a/b", "a\\b", "a:b", "a#b", ".hidden", "end.", "CON", "x".repeat(41)]) {
    test(`rejects ${JSON.stringify(bad)}`, () => assert.throws(() => normalizeTopic(bad), UserFacingError));
  }
});

describe("topicFilePath", () => {
  test("stays inside the knowledge folder", () => {
    const dir = path.join(PROJECT_ROOT, "memory", "knowledge");
    expect(topicFilePath("GPU租價", dir)).toBe(path.join(dir, "GPU租價.md"));
  });
});

describe("parseMessageRefs", () => {
  test("accepts a message link", () => {
    expect(parseMessageRefs(`https://discord.com/channels/1484811044126986263/${CH}/${MSG}`, null)).toEqual([
      { channelId: CH, messageId: MSG },
    ]);
  });
  test("uses the current channel for bare IDs, split by spaces or commas", () => {
    expect(parseMessageRefs(`${MSG}, ${MSG}`, CH)).toEqual([
      { channelId: CH, messageId: MSG },
      { channelId: CH, messageId: MSG },
    ]);
  });
  test("needs a channel for bare IDs", () => assert.throws(() => parseMessageRefs(MSG, null), UserFacingError));
  test("rejects other URLs", () => assert.throws(() => parseMessageRefs("https://example.com/1/2/3", CH), UserFacingError));
  test("limits the number of messages", () =>
    assert.throws(() => parseMessageRefs(Array(11).fill(MSG).join(" "), CH), UserFacingError));
});

describe("messagesToBody", () => {
  test("joins messages in order and lists attachments and sources", () => {
    const out = messagesToBody([
      { content: "第一段", author: "bot", url: "u1", attachments: [] },
      { content: "", author: "siegfriedr", url: "u2", attachments: [{ name: "a.png", url: "https://cdn/a.png" }] },
    ]);
    expect(out.body).toBe("第一段\n\n- 附件：[a.png](https://cdn/a.png)");
    expect(out.sources).toEqual(["bot u1", "siegfriedr u2"]);
  });
});

describe("formatEntry / appendEntry", () => {
  const entry = formatEntry({ date: "2026-12-03", savedBy: "siegfriedr", sources: ["bot u1"], body: "  內容\n" });
  test("formats a heading, sources and body", () =>
    expect(entry).toBe("## 2026-12-03｜存入：siegfriedr\n- 來源：bot u1\n\n內容\n"));
  test("starts a new file with the topic title", () => expect(appendEntry(null, "GPU租價", entry)).toBe(`# GPU租價\n\n${entry}`));
  test("appends to an existing file with one blank line", () =>
    expect(appendEntry("# GPU租價\n\n舊的\n\n\n", "GPU租價", entry)).toBe(`# GPU租價\n\n舊的\n\n${entry}`));
});

describe("saveEntry", () => {
  const dir = path.join(PROJECT_ROOT, "output", `test-knowledge-${process.pid}`);
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("creates the file, then appends", () => {
    const e = { date: "2026-12-03", savedBy: "siegfriedr", sources: [], body: "A" };
    const file = saveEntry("GPU租價", e, dir);
    saveEntry("GPU租價", { ...e, body: "B" }, dir);
    const text = fs.readFileSync(file, "utf8");
    assert.match(text, /^# GPU租價\n/);
    assert.ok(text.indexOf("A") < text.indexOf("B"));
    expect(listTopics(dir)).toEqual(["GPU租價"]);
  });
  test("rejects empty content", () =>
    assert.throws(() => saveEntry("x", { date: "d", savedBy: "s", sources: [], body: "  " }, dir), UserFacingError));
});

describe("todayInTaipei", () => {
  test("uses Taipei time", () => expect(todayInTaipei(new Date("2026-12-03T17:00:00Z"))).toBe("2026-12-04"));
});

describe("/note", () => {
  const note = findCommand("note")!;
  test("is admin only", () => expect(note.adminOnly).toBe(true));
  test("needs messages or content", async () => {
    const ctx = { username: "siegfriedr", getString: (n: string) => (n === "topic" ? "GPU租價" : null), voice: null };
    await assert.rejects(note.run(ctx), UserFacingError);
  });
});

describe("attachments", () => {
  const dir = path.join(PROJECT_ROOT, "output", `test-knowledge-att-${process.pid}`);
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const CDN = "https://cdn.discordapp.com/attachments/1/2";
  const files: Record<string, string> = {
    [`${CDN}/notes.md`]: "﻿# 標題\n\n內文",
    [`${CDN}/map.html`]: "<html>熱度</html>",
  };
  const fake = async (url: string): Promise<Buffer> => {
    if (!(url in files)) throw new UserFacingError("附件下載失敗（HTTP 404）。");
    return Buffer.from(files[url]!, "utf8");
  };

  test("accepts only https Discord CDN urls", () => {
    expect(isDiscordAttachmentUrl(`${CDN}/a.md?ex=1`)).toBe(true);
    expect(isDiscordAttachmentUrl("https://media.discordapp.net/attachments/1/2/a.png")).toBe(true);
    expect(isDiscordAttachmentUrl("http://cdn.discordapp.com/attachments/1/2/a.md")).toBe(false);
    expect(isDiscordAttachmentUrl("https://evil.example/a.md")).toBe(false);
    expect(isDiscordAttachmentUrl("not a url")).toBe(false);
  });
  test("fetchDownloader refuses other hosts before fetching", () =>
    assert.rejects(fetchDownloader("https://evil.example/x"), UserFacingError));

  test("file names are safe and numbered", () => {
    expect(attachmentFileName("2026-12-03", 1, "../a b?.MD")).toBe("2026-12-03_1_a_b_.md");
    expect(attachmentFileName("2026-12-03", 2, "....")).toBe("2026-12-03_2_file");
  });

  test("demotes markdown headings by three levels", () =>
    expect(demoteHeadings("# A\n## B\n#tag\n###### F")).toBe("#### A\n##### B\n#tag\n###### F"));

  test("downloads, inlines md, keeps html as a file, records failures", async () => {
    const msgs = [
      {
        content: "看這個",
        author: "smalljack987",
        url: "u1",
        attachments: [
          { name: "notes.md", url: `${CDN}/notes.md` },
          { name: "map.html", url: `${CDN}/map.html` },
          { name: "gone.md", url: `${CDN}/gone.md` },
        ],
      },
    ];
    const stored = await storeAttachments(msgs, "2026-12-03", fake, dir);
    const [md, html, gone] = stored[0]!.attachments;
    expect(md!.url).toBe("files/2026-12-03_1_notes.md");
    expect(md!.text).toBe("# 標題\n\n內文");
    expect(html!.text).toBe(undefined);
    expect(fs.readFileSync(path.join(dir, "files", "2026-12-03_2_map.html"), "utf8")).toBe("<html>熱度</html>");
    expect(gone!.url).toBe(`${CDN}/gone.md`);
    expect(gone!.error).toBe("附件下載失敗（HTTP 404）。");
    expect(msgs[0]!.attachments[0]!.url).toBe(`${CDN}/notes.md`); // 不改動傳入的物件

    const body = messagesToBody(stored).body;
    assert.match(body, /- 附件：\[notes\.md\]\(files\/2026-12-03_1_notes\.md\)/);
    assert.match(body, /gone\.md.*（未存檔：附件下載失敗（HTTP 404）。）/);
    assert.match(body, /### 附件內容：notes\.md\n\n#### 標題\n\n內文/);
  });
});
