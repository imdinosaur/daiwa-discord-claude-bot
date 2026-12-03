/**
 * /warrant 的輸入解析與回覆格式。數字照 scripts/warrant_gamma.ts 的 JSON，不另外推測。
 */
import { UserFacingError } from "./defer.ts";

export interface WarrantReport {
  code: string;
  name: string;
  market: string;
  asOf: string;
  close: number;
  histVol: number;
  advLots: number;
  warrants: { calls: number; puts: number; skipped: number };
  hedge: { lotsPerPct: number; pctOfAdv: number; callLotsPerPct: number; putLotsPerPct: number; deltaLots: number };
  peak: { price: number; lotsPerPct: number };
  topStrikes: { strike: number; cp: "C" | "P"; lotsPerPct: number; count: number }[];
}

const SYMBOL_PATTERN = /^([0-9][0-9A-Z]{3,5})(?:\.(TW|TWO))?$/;

/** "2330"、"2330.TW"、"6510.two" → 股票代號；格式不符時丟出使用者看得懂的錯誤 */
export function parseSymbol(input: string | null): string {
  const m = SYMBOL_PATTERN.exec((input ?? "").trim().toUpperCase());
  if (!m) throw new UserFacingError("請輸入台股代號，例如 2330 或 2330.TW。");
  return m[1];
}

const num = (x: number): string => x.toLocaleString("en-US");
const CP_LABEL = { C: "認購", P: "認售" } as const;

export function formatWarrantReply(r: WarrantReport): string {
  const skipped = r.warrants.skipped > 0 ? `（排除上下限型 ${r.warrants.skipped} 檔）` : "";
  const strikes = r.topStrikes.map((s) => `${CP_LABEL[s.cp]} ${num(s.strike)}（${num(s.lotsPerPct)} 張）`).join("｜");
  return [
    `**權證避險壓力（上限）｜${r.name} ${r.code}（${r.market}）｜${r.asOf}**`,
    `收盤 ${num(r.close)}｜近 60 日歷史波動率 ${Math.round(r.histVol * 100)}%｜近 20 日均量 ${num(r.advLots)} 張`,
    `存續權證：認購 ${num(r.warrants.calls)} 檔、認售 ${num(r.warrants.puts)} 檔${skipped}`,
    `股價每漲跌 1%，券商需追買／賣出約 ${num(r.hedge.lotsPerPct)} 張（日均量的 ${r.hedge.pctOfAdv}%；認購 ${num(r.hedge.callLotsPerPct)}、認售 ${num(r.hedge.putLotsPerPct)}）`,
    `券商避險應持有股票：約 ${num(r.hedge.deltaLots)} 張`,
    `現價 ±20% 內避險量最大的價位：${num(r.peak.price)}（每 1% 約 ${num(r.peak.lotsPerPct)} 張）`,
    `避險量最集中的履約價：${strikes}`,
    "-# 部位以發行餘額計算，包含券商自有庫存、未扣除已履約，為上限值，實際避險量較小。",
    "-# 本報告為權證結構分析，不構成投資建議。",
  ].join("\n");
}

/** 腳本錯誤中，可以直接告訴使用者的訊息 */
export function userFacingScriptError(message: string): string | null {
  const m = /(查無股票代號[^\n]*|[^\n]*沒有存續中的一般型權證)/.exec(message);
  return m ? m[1].trim().replace(/^.*failed: /, "") : null;
}
