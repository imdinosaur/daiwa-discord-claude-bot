/** 券商分點買賣超（富邦 DJ「券商進出排行」頁，金額模式，單位千元） */

const URL_BASE = "https://fubon-ebrokerdj.fbs.com.tw/z/zg/zgb/zgb0.djhtm";
const HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
/** 千元 → 億元 */
const THOUSAND_TO_E8 = 1e5;

export interface BranchRow {
  code: string;
  name: string;
  /** 億元 */
  buy: number;
  sell: number;
  net: number;
}

export interface BranchDay {
  /** 頁面標示的資料日期（YYYY-MM-DD）；非交易日時網站會回最近一個交易日 */
  dataDate: string | null;
  rows: BranchRow[];
}

const ROW_RE =
  /<tr>\s*<td class="t4t1"[^>]*>([\s\S]*?)<\/td>\s*<td class="t3n1"[^>]*>([\d,-]+)<\/td>\s*<td class="t3n1"[^>]*>([\d,-]+)<\/td>\s*<td class="t3n1"[^>]*>([\d,-]+)<\/td>/g;
const GEN_LINK_RE = /GenLink2stk\('AS([^']+)','([^']+)'\)/;
const LINK_RE = /Link2Stk\('([^']+)'\);">([^<]*)</;
const DATE_RE = /資料日期：(\d{4})(\d{2})(\d{2})/;

const toE8 = (s: string): number => Number(s.replace(/,/g, "")) / THOUSAND_TO_E8;

function parseStock(cell: string): { code: string; name: string } {
  const gen = GEN_LINK_RE.exec(cell);
  if (gen) return { code: gen[1], name: gen[2].trim() };
  const link = LINK_RE.exec(cell);
  if (link) return { code: link[1], name: link[2].replace(link[1], "").trim() };
  return { code: "?", name: cell.replace(/<[^>]+>/g, "").trim() };
}

/** 解析分點頁：買超、賣超兩張表各前 50 檔（所以淨額合計是近似值） */
export function parseBranchPage(html: string): BranchDay {
  const d = DATE_RE.exec(html);
  const rows = [...html.matchAll(ROW_RE)].map(([, cell, b, s, n]) => ({
    ...parseStock(cell),
    buy: toE8(b),
    sell: toE8(s),
    net: toE8(n),
  }));
  return { dataDate: d ? `${d[1]}-${d[2]}-${d[3]}` : null, rows };
}

export function branchUrl(branch: string, isoDate: string): string {
  if (!/^[0-9A-Za-z]{4}$/.test(branch)) throw new Error(`分點代號格式錯誤：${branch}`);
  const [y, m, dd] = isoDate.split("-").map(Number);
  const d = `${y}-${m}-${dd}`;
  return `${URL_BASE}?a=${branch}&b=${branch}&c=B&e=${d}&f=${d}`;
}

export async function fetchBranchDay(branch: string, isoDate: string): Promise<BranchDay> {
  const res = await fetch(branchUrl(branch, isoDate), { headers: HEADERS });
  if (!res.ok) throw new Error(`分點頁 HTTP ${res.status}（${branch} ${isoDate}）`);
  const html = new TextDecoder("big5").decode(await res.arrayBuffer());
  return parseBranchPage(html);
}
