"""
美股 ETF 選擇權未平倉分布圖（買權在右、賣權在左），標出買權牆、賣權牆與現價。

用法：
  node scripts/us_option_walls.ts > output/us_walls.json
  python scripts/us_walls_chart.py output/us_walls.json output/us_walls.png
"""
import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter  # noqa: E402

plt.rcParams["font.sans-serif"] = ["Microsoft JhengHei", "Noto Sans CJK TC", "sans-serif"]
plt.rcParams["axes.unicode_minus"] = False

BG = "#1e1f22"  # Discord 深色背景，與 gamma_chart.py 一致
FG = "#dbdee1"
MUTED = "#8b949e"
GRID = "#3a3c42"
CALL = "#f0883e"
PUT = "#58a6ff"
PRICE = "#dbdee1"
VIEW_RANGE = 0.2  # 圖上只畫現價 ±20%
MIN_SHARE = 0.01  # 未平倉不到最大值 1% 的履約價不畫，避免擠成一團
LABEL_ROOM = 2.6  # x 軸範圍 = 最大未平倉 × 此倍數，留空間給牆的標籤


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def view_range(w):
    """至少 ±20%，牆在更遠處時放寬到能畫進牆"""
    price = w["price"]
    dists = [abs(lv["strike"] / price - 1) for lv in (w.get("callWall"), w.get("putWall")) if lv]
    return max([VIEW_RANGE] + [d + 0.03 for d in dists])


def visible_strikes(w):
    price = w["price"]
    rng = view_range(w)
    rows = [s for s in w["byStrike"] if abs(s["strike"] / price - 1) <= rng]
    peak = max((max(s["callOi"], s["putOi"]) for s in rows), default=0)
    return [s for s in rows if max(s["callOi"], s["putOi"]) >= peak * MIN_SHARE]


def bar_height(strikes):
    gaps = [b - a for a, b in zip(strikes, strikes[1:]) if b > a]
    return (min(gaps) if gaps else 1) * 0.8


def label_wall(ax, level, color, side, price, lim):
    """買權牆標在長條右端；賣權牆貼著左邊界、寫在長條上方，避免壓到 y 軸刻度"""
    if not level:
        return
    k, oi = level["strike"], level["oi"]
    pct = (k / price - 1) * 100
    text = f"{'買權牆' if side == 'call' else '賣權牆'} {k:g}（{oi:,.0f} 口，{pct:+.1f}%）"
    if side == "call":
        xy, offset, ha, va = (oi, k), (8, 0), "left", "center"
    else:
        xy, offset, ha, va = (-lim * 0.98, k), (0, 6), "left", "bottom"
    ax.annotate(text, xy=xy, xytext=offset, textcoords="offset points",
                ha=ha, va=va, color=color, fontsize=10, fontweight="bold")


def draw(ax, w):
    rows = visible_strikes(w)
    strikes = [s["strike"] for s in rows]
    h = bar_height(strikes)
    ax.barh(strikes, [s["callOi"] for s in rows], height=h, color=CALL, label="買權未平倉")
    ax.barh(strikes, [-s["putOi"] for s in rows], height=h, color=PUT, label="賣權未平倉")
    price = w["price"]
    ax.axhline(price, color=PRICE, lw=1.2, ls="--")
    ax.axvline(0, color=GRID, lw=1)
    lim = max((max(s["callOi"], s["putOi"]) for s in rows), default=1) * LABEL_ROOM
    rng = view_range(w)
    ax.set_xlim(-lim, lim)
    ax.set_ylim(price * (1 - rng), price * (1 + rng))
    ax.text(-lim * 0.97, price, f" 現價 {price:g}", color=PRICE, va="bottom", fontsize=10)
    label_wall(ax, w.get("callWall"), CALL, "call", price, lim)
    label_wall(ax, w.get("putWall"), PUT, "put", price, lim)

    pcr = w.get("putCallRatio")
    ax.set_title(
        f"{w['symbol']}｜賣權/買權 {pcr if pcr is not None else '—'}",
        color=FG, fontsize=13, loc="left", pad=10,
    )
    ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{abs(v):,.0f}"))
    ax.set_xlabel("未平倉口數（左：賣權／右：買權）", color=MUTED)
    ax.set_ylabel("履約價", color=MUTED)
    ax.set_facecolor(BG)
    ax.tick_params(colors=FG)
    for s in ax.spines.values():
        s.set_color(GRID)
    ax.grid(axis="x", color=GRID, lw=0.6)
    ax.legend(loc="lower right", facecolor=BG, edgecolor=GRID, labelcolor=FG, fontsize=9)


def main(src, out):
    data = load(src)
    results = data["results"]
    if not results:
        raise SystemExit("沒有可畫的資料")
    fig, axes = plt.subplots(1, len(results), figsize=(7.5 * len(results), 8), squeeze=False)
    fig.patch.set_facecolor(BG)
    for ax, w in zip(axes[0], results):
        draw(ax, w)
    fig.suptitle(
        f"美股 ETF 選擇權未平倉分布｜{data['date']} 至 {data['to']} 到期（不含當天到期）",
        color=FG, fontsize=14, x=0.01, ha="left",
    )
    fig.text(0.01, 0.01, "資料：Nasdaq option chain（OPRA 延遲報價），未平倉為前一交易日收盤數字。只看未平倉，未計 gamma。",
             color=MUTED, fontsize=9)
    fig.tight_layout(rect=(0, 0.03, 1, 0.95))
    fig.savefig(out, dpi=110, facecolor=BG)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
