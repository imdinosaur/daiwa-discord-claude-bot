"""
個股日 K ＋ 斐波那契回撤 ＋ 權證避險集中區圖（樣式沿用 gamma_chart.py）。

用法：
  node scripts/warrant_gamma.ts 2330 > w.json
  python scripts/warrant_chart.py w.json out.png
"""
import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import Rectangle  # noqa: E402

from gamma_chart import BG, CALL, CONFLUENCE_TOL, FG, FIB, GRID, PUT, SIGMA, draw_candles, draw_hline, draw_moving_averages  # noqa: E402

ZONE_LABEL = {"call": ("認購避險集中", CALL), "put": ("認售避險集中", PUT)}


def fmt(v):
    return f"{v:,.0f}" if abs(v) >= 1000 else f"{v:,.2f}".rstrip("0").rstrip(".")


LABEL_GAP = 0.035  # 右側標籤的最小間距（佔 y 軸範圍的比例）


def hline(ax, labels, price, color, label, style="-", width=1.2):
    """畫水平線，標籤先收集起來，等座標軸定好後再一起排開，避免相近的價位疊字"""
    ax.axhline(price, color=color, linestyle=style, linewidth=width, alpha=0.9)
    labels.append((price, f" {label} {fmt(price)}", color))


def place_labels(ax, x_end, labels):
    lo, hi = ax.get_ylim()
    gap = (hi - lo) * LABEL_GAP
    placed = []
    for price, text, color in sorted(p for p in labels if lo <= p[0] <= hi):
        y = price if not placed or price - placed[-1] >= gap else placed[-1] + gap
        placed.append(y)
        ax.text(x_end, y, text, color=color, va="center", fontsize=9)


def main(data_path, out_path):
    with open(data_path, encoding="utf-8") as f:
        d = json.load(f)
    bars = d["bars"]
    n = len(bars)
    fig, ax = plt.subplots(figsize=(12, 6.5), dpi=130)
    fig.patch.set_facecolor(BG)
    ax.set_facecolor(BG)

    draw_candles(ax, bars)
    draw_moving_averages(ax, bars)
    x_end = n + 2.5
    labels = []

    fib = d.get("fib")
    if fib:
        for lv in fib["levels"]:
            hline(ax, labels, lv["price"], FIB, f"Fib {lv['ratio'] * 100:.1f}%", style="--", width=1)

    zones = [(ZONE_LABEL[k][0], z["price"], ZONE_LABEL[k][1]) for k, z in d["zones"].items() if z]
    for name, price, color in zones:
        hline(ax, labels, price, color, name, width=1.6)

    one = d["oneDay"]
    ax.add_patch(Rectangle((n - 0.5, one["lower"]), 2.5, one["upper"] - one["lower"], color=SIGMA, alpha=0.25))

    if fib:
        for lv in fib["levels"]:
            for _, price, _ in zones:
                if abs(lv["price"] - price) <= price * CONFLUENCE_TOL:
                    ax.axhspan(min(lv["price"], price), max(lv["price"], price), color=FIB, alpha=0.25)

    prices = [b["high"] for b in bars] + [b["low"] for b in bars] + [one["lower"], one["upper"]]
    lo, hi = min(prices), max(prices)
    # 集中區離現價太遠時不撐大座標軸，免得 K 線被壓扁
    prices += [p for _, p, _ in zones if lo * 0.85 <= p <= hi * 1.15]
    pad = (max(prices) - min(prices)) * 0.06
    ax.set_ylim(min(prices) - pad, max(prices) + pad * 2.5)
    ax.set_xlim(-1, n + 2)
    place_labels(ax, x_end, labels)

    if fib:
        sw = fib["swing"]
        idx = {b["date"]: i for i, b in enumerate(bars)}
        ax.annotate(f"高 {fmt(sw['high'])}\n{sw['highDate']}", xy=(idx[sw["highDate"]], sw["high"]),
                    xytext=(0, 12), textcoords="offset points", ha="center", color=FG, fontsize=8)
        ax.annotate(f"低 {fmt(sw['low'])}\n{sw['lowDate']}", xy=(idx[sw["lowDate"]], sw["low"]),
                    xytext=(-14, -4), textcoords="offset points", ha="right", va="top", color=FG, fontsize=8)

    step = max(n // 8, 1)
    ax.set_xticks(range(0, n, step))
    ax.set_xticklabels([bars[i]["date"][5:] for i in range(0, n, step)], color=FG, fontsize=9)
    ax.tick_params(axis="y", colors=FG, labelsize=9)
    ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: fmt(v)))
    ax.grid(color=GRID, linewidth=0.6)
    for spine in ax.spines.values():
        spine.set_color(GRID)

    h = d["hedge"]
    off = [f"{name} {fmt(p)}（圖外）" for name, p, _ in zones if not (ax.get_ylim()[0] <= p <= ax.get_ylim()[1])]
    notes = [
        f"次日 ±1σ（灰色區塊，歷史波動率）：{fmt(one['lower'])} ～ {fmt(one['upper'])}",
        f"每漲跌 1% 券商避險約 {h['lotsPerPct']:,} 張（日均量 {h['pctOfAdv']}%，上限值）",
        "券商為權證賣方＝負 gamma：沒有 flip，集中區是加速區、不是支撐壓力",
    ] + off
    ax.text(0.01, 0.03, "\n".join(notes), transform=ax.transAxes, color=FG, fontsize=9, va="bottom",
            bbox={"facecolor": BG, "edgecolor": GRID, "boxstyle": "round,pad=0.4"})

    trend = ""
    if fib:
        trend = "｜近 60 日下跌波段（回撤＝反彈壓力）" if fib["swing"]["direction"] == "down" else "｜近 60 日上漲波段（回撤＝回檔支撐）"
    ax.set_title(f"{d['name']} {d['code']} {d['asOf']}{trend}", color=FG, fontsize=12, loc="left")
    fig.text(0.01, 0.01, "權證部位以發行餘額計算（上限、會高估）。不構成投資建議。", color=SIGMA, fontsize=8)
    fig.tight_layout(rect=(0, 0.02, 0.88, 1))
    fig.savefig(out_path, facecolor=BG)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("用法：python scripts/warrant_chart.py w.json out.png")
    main(*sys.argv[1:])
