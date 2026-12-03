/**
 * 個股權證的發行券商避險壓力（上限估計），輸出 JSON 到 stdout。
 * 用法：node scripts/warrant_gamma.ts 2330
 *
 * 部位用「發行餘額」，包含券商自有庫存，結果會高估（見 lib/market/warrants.ts）。
 */
import path from "node:path";
import {
  hedgeDeltaShares,
  hedgeProfile,
  hedgeSharesPerPct,
  historicalVol,
  parseTpexWarrants,
  parseTwseWarrants,
  strikeLoads,
  toIsoDate,
  type Warrant,
} from "../lib/market/warrants.ts";
import { fetchOhlc, getHistory } from "../lib/market/yahoo_history.ts";
import { FIB_RATIOS, findSwing } from "../lib/fib.ts";
import { shiftDate, taipeiToday } from "../lib/format.ts";

const TWSE_WARRANTS = "https://openapi.twse.com.tw/v1/opendata/t187ap37_L";
const TPEX_WARRANTS = "https://www.tpex.org.tw/openapi/v1/tpex_warrant";
const TWSE_QUOTES = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
const TPEX_QUOTES = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes";
const CACHE_DIR = path.join(import.meta.dirname, "..", "output", "cache");
const VOL_DAYS = 60;
const ADV_DAYS = 20;
const CHART_DAYS = 60;

type Row = Record<string, string>;

async function getJson(url: string): Promise<Row[]> {
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} 回應 HTTP ${res.status}`);
  const json: unknown = await res.json();
  if (!Array.isArray(json)) throw new Error(`${new URL(url).host} 回傳格式不是陣列`);
  return json as Row[];
}

interface Underlying {
  code: string;
  name: string;
  market: "上市" | "上櫃";
}

async function resolveUnderlying(code: string): Promise<Underlying> {
  const [twse, tpex] = await Promise.all([getJson(TWSE_QUOTES), getJson(TPEX_QUOTES)]);
  const t = twse.find((r) => r.Code === code);
  if (t) return { code, name: t.Name.trim(), market: "上市" };
  const o = tpex.find((r) => r.SecuritiesCompanyCode === code);
  if (o) return { code, name: o.CompanyName.trim(), market: "上櫃" };
  throw new Error(`查無股票代號 ${code}（只支援上市、上櫃普通股）`);
}

const round = (x: number, d = 0): number => Math.round(x * 10 ** d) / 10 ** d;
const lots = (shares: number): number => round(shares / 1000);

async function main(): Promise<void> {
  const code = process.argv[2];
  if (!code || !/^[0-9A-Z]{4,6}$/.test(code)) throw new Error("用法：node scripts/warrant_gamma.ts <股票代號>");

  const und = await resolveUnderlying(code);
  const [twseRows, tpexRows] = await Promise.all([getJson(TWSE_WARRANTS), getJson(TPEX_WARRANTS)]);
  const asOf = toIsoDate(twseRows[0]?.["出表日期"] ?? "") ?? taipeiToday();

  const a = parseTwseWarrants(twseRows, und.name, asOf);
  const b = parseTpexWarrants(tpexRows, und.code, asOf);
  const ws: Warrant[] = [...a.warrants, ...b.warrants];
  if (ws.length === 0) throw new Error(`${und.name}（${code}）沒有存續中的一般型權證`);

  const hist = await getHistory(code, shiftDate(asOf, -150), asOf, CACHE_DIR);
  const pts = hist.points.filter((p) => p.date <= asOf);
  const bars = (await fetchOhlc(hist.symbol, shiftDate(asOf, -120), asOf)).filter((b) => b.date <= asOf).slice(-CHART_DAYS);
  // 權證履約價已隨除權息調整，所以用未還原的收盤價；抓不到才退回還原收盤價
  const S = bars.at(-1)?.close ?? pts.at(-1)?.close ?? NaN;
  const sigma = historicalVol(pts.slice(-(VOL_DAYS + 1)).map((p) => p.close));
  if (!Number.isFinite(S) || !Number.isFinite(sigma)) throw new Error("股價或歷史波動率資料不足");
  const advShares = pts.slice(-ADV_DAYS).reduce((s, p) => s + p.volume, 0) / Math.min(ADV_DAYS, pts.length);

  const perPct = hedgeSharesPerPct(ws, S, sigma, asOf);
  const calls = ws.filter((w) => w.cp === "C");
  const puts = ws.filter((w) => w.cp === "P");
  const profile = hedgeProfile(ws, S, sigma, asOf);
  const peak = profile.reduce((m, p) => (p.sharesPerPct > m.sharesPerPct ? p : m));
  const loads = strikeLoads(ws, S, sigma, asOf, Number.POSITIVE_INFINITY);
  const zone = (cp: "C" | "P") => {
    const z = loads.find((l) => l.cp === cp);
    return z ? { price: round(z.strike, 2), lotsPerPct: lots(z.sharesPerPct) } : null;
  };
  const swing = findSwing(bars, CHART_DAYS);
  const fib = swing && {
    swing,
    levels: FIB_RATIOS.map((ratio) => {
      const range = swing.high - swing.low;
      return { ratio, price: round(swing.direction === "up" ? swing.high - range * ratio : swing.low + range * ratio, 2) };
    }),
  };
  const oneDayMove = S * sigma * Math.sqrt(1 / 252);

  console.log(
    JSON.stringify(
      {
        code,
        name: und.name,
        market: und.market,
        asOf,
        priceDate: pts.at(-1)?.date,
        close: round(S, 2),
        histVol: round(sigma, 3),
        advLots: lots(advShares),
        warrants: { calls: calls.length, puts: puts.length, skipped: a.skipped + b.skipped },
        upperBound: true,
        note: "部位用發行餘額（含券商自有庫存、未扣除已履約），避險壓力為上限，實際較小；波動率用近 60 日歷史波動率。",
        hedge: {
          /** 股價每漲（跌）1%，券商需追買（賣）的張數 */
          lotsPerPct: lots(perPct),
          pctOfAdv: round((perPct / advShares) * 100, 1),
          callLotsPerPct: lots(hedgeSharesPerPct(calls, S, sigma, asOf)),
          putLotsPerPct: lots(hedgeSharesPerPct(puts, S, sigma, asOf)),
          /** 券商避險應持有的股票張數（認購為正、認售為負） */
          deltaLots: lots(hedgeDeltaShares(ws, S, sigma, asOf)),
        },
        peak: { price: round(peak.price, 2), lotsPerPct: lots(peak.sharesPerPct) },
        /** 認購／認售各自避險量最大的履約價區（券商為負 gamma，這裡是加速區，不是支撐壓力） */
        zones: { call: zone("C"), put: zone("P") },
        /** 假設券商全部是賣方，gamma 處處為負，沒有翻轉價位 */
        flip: null,
        oneDay: { lower: round(S - oneDayMove, 2), upper: round(S + oneDayMove, 2) },
        fib,
        bars,
        topStrikes: loads.slice(0, 5).map((s) => ({
          strike: round(s.strike, 2),
          cp: s.cp,
          lotsPerPct: lots(s.sharesPerPct),
          count: s.count,
        })),
        profile: profile.map((p) => ({ price: round(p.price, 2), lotsPerPct: lots(p.sharesPerPct) })),
      },
      null,
      2,
    ),
  );
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
