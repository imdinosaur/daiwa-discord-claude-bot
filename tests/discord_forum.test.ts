import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "./helpers/expect.ts";
import { buildBody, findDateThread, MAX_CONTENT, threadName, validateContent } from "../lib/discord_forum.ts";

const FORUM = "1574622148067069962";

describe("threadName", () => {
  test("日期開頭、附星期", () => {
    expect(threadName("2026-11-24")).toBe("2026-11-24（二）日報");
    expect(threadName("2026-11-29")).toBe("2026-11-29（日）日報");
  });
});

describe("findDateThread", () => {
  const threads = [
    { id: "1", name: "2026-11-23（一）日報", parent_id: FORUM },
    { id: "2", name: "2026-11-24（二）日報", parent_id: "999" },
    { id: "3", name: "2026-11-24 手動建的", parent_id: FORUM, thread_metadata: { archived: true } },
  ];

  test("只比對日期開頭，且必須屬於該論壇", () => {
    expect(findDateThread(threads, FORUM, "2026-11-24")?.id).toBe("3");
    expect(findDateThread(threads, FORUM, "2026-11-23")?.id).toBe("1");
  });

  test("沒有就回 null", () => {
    expect(findDateThread(threads, FORUM, "2026-11-25")).toBeNull();
  });
});

describe("validateContent", () => {
  test("去掉前後空白", () => {
    expect(validateContent("  hi\n")).toBe("hi");
  });

  test("空白或超長拒絕", () => {
    assert.throws(() => validateContent("  \n"));
    assert.throws(() => validateContent("字".repeat(MAX_CONTENT + 1)));
    expect(validateContent("字".repeat(MAX_CONTENT))).toHaveLength(MAX_CONTENT);
  });
});

describe("buildBody", () => {
  test("沒有附件時回 JSON 物件", () => {
    expect(buildBody({ content: "x" }, [])).toEqual({ content: "x" });
  });

  test("有附件時組成 multipart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forum-"));
    const f = path.join(dir, "a.png");
    fs.writeFileSync(f, "png");
    const body = buildBody({ content: "x" }, [f]);
    assert.ok(body instanceof FormData);
    expect(body.get("payload_json")).toBe('{"content":"x"}');
    expect((body.get("files[0]") as File).name).toBe("a.png");
    fs.rmSync(dir, { recursive: true });
  });

  test("附件超過 10 個拒絕", () => {
    assert.throws(() => buildBody({}, Array(11).fill("x")));
  });
});
