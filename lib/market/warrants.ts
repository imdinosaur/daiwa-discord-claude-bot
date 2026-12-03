/**
 * 個股權證的發行券商避險壓力（上限估計）。
 *
 * 資料：證交所 OpenAPI t187ap37_L（上市權證基本資料）、櫃買 OpenAPI tpex_warrant（上櫃權證）。
 * 官方沒有「投資人持有張數」，這裡用「發行餘額」（發行＋增額－註銷）當成券商的賣出部位，
 * 券商自有庫存（沒賣出去的）也算進去，所以結果是**上限、會高估**。
 *
 * 假設發行券商對所有權證都是賣方（short gamma）：股價漲 1% 時需要追買的股數＝Σ Γ × 部位股數 × 1% × S。
 */
import { normPdf } from "../gamma/math.ts";

export const RISK_FREE = 0.017;
const DAY_MS = 86_400_000;

export interface Warrant {
  code: string;
  name: string;
  cp: "C" | "P";
  strike: number;
  /** 每 1 單位權證可換的股數 */
  ratio: number;
  /** 發行餘額（單位數，非仟單位） */
  units: number;
  /** 到期日 YYYY-MM-DD（上市用最後交易日，上櫃用到期日） */
  expiry: string;
  source: "TWSE" | "TPEx";
}

export interface ParseResult {
  warrants: Warrant[];
  /** 上限型、下限型、牛熊證等非一般型，暫不計入 */
  skipped: number;
}

/** 民國 "1151202" 或西元 "20261202" → "2026-12-02" */
export function toIsoDate(s: string): string | null {
  const t = s.trim();
  if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  const m = /^(\d{2,3})(\d{2})(\d{2})$/.exec(t);
  return m ? `${+m[1] + 1911}-${m[2]}-${m[3]}` : null;
}

const num = (s: unknown): number => (typeof s === "string" ? Number(s.replace(/,/g, "").trim()) : NaN);

/** 備註裡最後一次「剩餘權證 X 仟單位」；沒有註銷紀錄時回傳 null */
export function remainingFromRemark(remark: string): number | null {
  const all = [...remark.matchAll(/剩餘權證\s*([\d,]+)\s*仟單位/g)];
  if (all.length === 0) return null;
  return num(all[all.length - 1][1]);
}

type Row = Record<string, string>;

/** 證交所上市權證：依標的名稱篩選（這份表只有標的名稱，沒有代號） */
export function parseTwseWarrants(rows: readonly Row[], underlyingName: string, asOf: string): ParseResult {
  let skipped = 0;
  const warrants: Warrant[] = [];
  for (const r of rows) {
    if ((r["標的證券/指數"] ?? "").trim() !== underlyingName) continue;
    const expiry = toIsoDate(r["最後交易日"] ?? "");
    if (!expiry || expiry < asOf) continue;
    if (/上限型|下限型|牛|熊/.test(r["類別"] ?? "")) {
      skipped++;
      continue;
    }
    const issued = num(r["發行單位數量(仟單位)"]);
    const remainK = remainingFromRemark(r["備註"] ?? "") ?? issued;
    const w: Warrant = {
      code: r["權證代號"],
      name: r["權證簡稱"],
      cp: r["權證類型"] === "認售" ? "P" : "C",
      strike: num(r["最新履約價格(元)/履約指數"]),
      ratio: num(r["最新標的履約配發數量(每仟單位權證)"]) / 1000,
      units: remainK * 1000,
      expiry,
      source: "TWSE",
    };
    if ([w.strike, w.ratio, w.units].every((v) => Number.isFinite(v) && v > 0)) warrants.push(w);
  }
  return { warrants, skipped };
}

/** 櫃買上櫃權證：依標的代號篩選 */
export function parseTpexWarrants(rows: readonly Row[], underlyingCode: string, asOf: string): ParseResult {
  let skipped = 0;
  const warrants: Warrant[] = [];
  for (const r of rows) {
    if ((r["UnderlyingCode"] ?? "").trim() !== underlyingCode) continue;
    const expiry = toIsoDate(r["ExpirationDate"] ?? "");
    if (!expiry || expiry < asOf) continue;
    if ((r["WithCeiling-floorStyleOrNot"] ?? "").trim() || (r["CallableBullOrBearStyle"] ?? "").trim()) {
      skipped++;
      continue;
    }
    const k = (s: string) => num(r[s]);
    const w: Warrant = {
      code: r["Code"],
      name: r["Name"],
      cp: r["Call /Put"] === "P" ? "P" : "C",
      strike: k("LatestStrikePrice"),
      ratio: k("LatestExercise Ratio"),
      units: (k("OriginalIssuedUnits") + k("AccumulatedFollow-OnIssuedUnits") - k("AccumulatedCancellationUnits")) * 1000,
      expiry,
      source: "TPEx",
    };
    if ([w.strike, w.ratio, w.units].every((v) => Number.isFinite(v) && v > 0)) warrants.push(w);
  }
  return { warrants, skipped };
}

/** 年化歷史波動率（日對數報酬，√252） */
export function historicalVol(closes: readonly number[]): number {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 2) return NaN;
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * 252);
}

export function yearsBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS / 365;
}

/** Black-Scholes（現貨、不含股利）：每 1 股的 gamma 與 delta */
export function bsGreeks(S: number, K: number, T: number, sigma: number, cp: "C" | "P"): { gamma: number; delta: number } {
  const tt = Math.max(T, 1 / 365); // 到期當天仍以 1 天計，避免除以 0
  const sq = sigma * Math.sqrt(tt);
  const d1 = (Math.log(S / K) + (RISK_FREE + 0.5 * sigma * sigma) * tt) / sq;
  const nd1 = 0.5 * (1 + erf(d1 / Math.SQRT2));
  return { gamma: normPdf(d1) / (S * sq), delta: cp === "C" ? nd1 : nd1 - 1 };
}

function erf(x: number): number {
  // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

/** 股價在 S 時，券商（全部 short）每漲 1% 需要追買的股數 */
export function hedgeSharesPerPct(ws: readonly Warrant[], S: number, sigma: number, asOf: string): number {
  return ws.reduce((sum, w) => {
    const { gamma } = bsGreeks(S, w.strike, yearsBetween(asOf, w.expiry), sigma, w.cp);
    return sum + gamma * w.units * w.ratio * S * 0.01;
  }, 0);
}

/** 券商避險應持有的股數（認購為正、認售為負；以發行餘額計，為上限） */
export function hedgeDeltaShares(ws: readonly Warrant[], S: number, sigma: number, asOf: string): number {
  return ws.reduce((sum, w) => {
    const { delta } = bsGreeks(S, w.strike, yearsBetween(asOf, w.expiry), sigma, w.cp);
    return sum + delta * w.units * w.ratio;
  }, 0);
}

export interface StrikeLoad {
  strike: number;
  cp: "C" | "P";
  /** 該履約價區間在現價的避險量（股／1%） */
  sharesPerPct: number;
  count: number;
}

/** 依履約價分組（以現價的 1% 為一格），列出現價附近避險量最大的幾組 */
export function strikeLoads(ws: readonly Warrant[], S: number, sigma: number, asOf: string, top = 5): StrikeLoad[] {
  const step = Math.max(S * 0.01, 0.01);
  const map = new Map<string, StrikeLoad>();
  for (const w of ws) {
    const bucket = Math.round(w.strike / step) * step;
    const key = `${w.cp}:${bucket}`;
    const g = hedgeSharesPerPct([w], S, sigma, asOf);
    const cur = map.get(key) ?? { strike: bucket, cp: w.cp, sharesPerPct: 0, count: 0 };
    map.set(key, { ...cur, sharesPerPct: cur.sharesPerPct + g, count: cur.count + 1 });
  }
  return [...map.values()].sort((a, b) => b.sharesPerPct - a.sharesPerPct).slice(0, top);
}

/** 股價在現價 ±range 內，每 1% 一點的避險量曲線 */
export function hedgeProfile(ws: readonly Warrant[], S: number, sigma: number, asOf: string, range = 0.2): { price: number; sharesPerPct: number }[] {
  const out: { price: number; sharesPerPct: number }[] = [];
  const steps = Math.round(range * 100);
  for (let i = -steps; i <= steps; i++) {
    const p = S * (1 + i / 100);
    out.push({ price: p, sharesPerPct: hedgeSharesPerPct(ws, p, sigma, asOf) });
  }
  return out;
}
