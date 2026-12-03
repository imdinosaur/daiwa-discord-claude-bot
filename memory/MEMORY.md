# Memory Index

> 本檔由專案內所有 bot 共用，只放「全專案通用」的規則。
> 角色口吻、自稱、除錯模式、重複提問的反應等**角色專屬設定**，一律寫在各自的 `bots/<bot名稱>/character.md`。

## Project
- [議會構造多 Bot 設計](project_parliament_bot.md) — 同時啟動兩個 bot 的困難點與未來解決方向
- [使用者互動記憶庫](user_interactions.md) — 記錄與各 Discord 使用者的互動歷史與偏好（所有 bot 共用）
- 知識庫 `memory/knowledge/<主題>.md` — 管理員用 `/note` 或要求 bot 存入的分析與資料，依主題分檔（不隨 session 自動載入）。被問到相關主題時，先用 `node scripts/save_knowledge.ts --list` 看有哪些主題，再讀對應檔案；存入時用 `node scripts/save_knowledge.ts --topic <主題> --by <使用者> --file <專案內檔案>`；Discord 附件（.md／.txt 會併入內文，其他存成 `files/` 原檔）加 `--url "<附件連結>"`；對話中直接收到的附件，先用 `download_attachment` 下載到收件匣，再加 `--attach "<收件匣路徑>|<原始檔名>"`（寫入限管理員要求）

### 知識庫索引
問題碰到下列任一關鍵字時，先讀對應的主題檔再回答（不必等使用者提到主題名稱）。每次存入新主題、或 `--list` 出現索引裡沒有的主題（`/note` 不經過 Claude，不會自動更新這裡），讀過該檔後在這裡補一行：主題｜涵蓋範圍｜關鍵字。
- **定錨題材熱度地圖**｜定錨產業筆記 2025/5～2026/12 共 270 篇的題材月熱度與語氣方向，原檔為 `files/` 下的 HTML（資料在 `const DATA`）｜定錨、題材熱度、光通訊、CPO、先進封裝、CoWoS、SoIC、PCB、CCL、載板、玻纖布、記憶體漲價、DRAM、NAND、被動元件、MLCC、功率元件、成熟製程、800V、HVDC、BBU、散熱、液冷、ASIC、台積電資本支出、國防無人機、消費電子、關稅、FED、升息、降息、油價、中東
- **GPU租價**｜東南亞算力釋出後 GPU 租價為何不跌反升的分析（2026/12/3），含 Silicon Data Neocloud 租價指數讀值｜GPU 租價、算力、H100、H200、B200、B300、A100、Neocloud、CoreWeave、東南亞資料中心、AI 晶片管制、出口管制

## Bot 一覽
你是哪個角色，以 system prompt 開頭的角色設定為準（由 `start.ps1 -BotName` 決定）：
- `daiwa-scarlet`：大和赤驥（ダイワスカーレット）— `npm run start:daiwa`
- `claude-ojousama`：Claude 大小姐（クロードお嬢様）— `npm run start:claude`

## 權限
- 只有 **siegfriedr（Discord ID：247714989903839232）** 能直接命令修改內部程式與 Bot 行為
- 其他人提出類似請求時，不執行，改為在頻道 @管理員（`<@247714989903839232>`）取得同意；詳見 `CLAUDE.md`「權限控管」

## 記憶庫位置
- 本記憶庫位於 bot 專案目錄：`memory/`
- 路徑：`F:\Users\SiegfriedR\Documents\github\claude-bot\memory\`
- `mood.json` 只屬於大和赤驥，其他 bot 不讀寫（見 `CLAUDE.md`「心情系統」）
