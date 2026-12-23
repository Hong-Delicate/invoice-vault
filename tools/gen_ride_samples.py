# -*- coding: utf-8 -*-
"""生成多平台网约车行程单样本，用于验证解析器对多笔行程 / 缺合计 / 异体版的适配。"""
import os
from fpdf import FPDF

FONT = "C:/Windows/Fonts/simhei.ttf"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "_ride_samples")

COLS = ["序号", "车型", "城市", "出发时间", "到达时间", "起点", "终点", "费用类型", "金额（元）"]
WIDTHS = [12, 20, 20, 28, 28, 45, 45, 22, 22]


def new_pdf():
    p = FPDF(orientation="L", unit="mm", format="A4")
    p.add_font("sh", "", FONT)
    p.add_page()
    p.set_text_color(30, 30, 30)
    return p


def t(p, x, y, s, size=9):
    p.set_font("sh", "", size)
    p.text(x, y, s)


def make_ride(path, title, en, apply_line, trip_line, rows, total, brand):
    p = new_pdf()
    t(p, 105, 20, title, 16)
    t(p, 105, 30, en, 13)
    t(p, 18, 44, apply_line, 9)
    t(p, 18, 51, trip_line, 9)

    y = 60
    x = 15
    p.set_font("sh", "", 8)
    for name, w in zip(COLS, WIDTHS):
        p.set_xy(x, y)
        p.cell(w, 7, name, border=1, align="C")
        x += w
    y += 7
    for r in rows:
        x = 15
        for val, w in zip(r, WIDTHS):
            p.set_xy(x, y)
            p.cell(w, 7, str(val), border=1, align="C")
            x += w
        y += 7

    t(p, 18, y + 8, "合计%s元" % total, 10)
    t(p, 18, y + 16, "页码： 1 / 1", 8)
    p.output(path)
    print("生成", os.path.basename(path))


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)

    # 1. 多笔行程，带合计
    make_ride(
        os.path.join(OUT, "滴滴多程.pdf"),
        "滴滴出行- 行程单",
        "DiDi Trip Table",
        "申请日期:2026-11-20 10:00:00 行程起止日期:2026-11-01 09:12:00至2026-11-03 21:40:00",
        "行程人手机号:13900001111 共3个行程，合计86.50元",
        [
            [1, "快车", "北京市", "2026-11-01 09:12", "2026-11-01 09:45", "望京SOHO-T1", "首都机场T3航站楼", "车费", "38.20"],
            [2, "快车", "北京市", "2026-11-02 18:05", "2026-11-02 18:38", "中关村地铁站A口", "五道口购物中心", "车费", "26.80"],
            [3, "专车", "北京市", "2026-11-03 21:10", "2026-11-03 21:40", "国贸三期", "朝阳公园南门", "车费", "21.50"],
        ],
        "86.50", "didi")

    # 2. 没有合计行，只能靠明细求和
    make_ride(
        os.path.join(OUT, "T3无合计.pdf"),
        "T3出行- 行程单",
        "T3 Travel Itinerary",
        "申请时间：2026-10-15 行程时间：2026-10-10 08:00至2026-10-10 08:40",
        "行程人手机号：13900002222 共计2单行程",
        [
            [1, "快车", "南京市", "2026-10-10 08:00", "2026-10-10 08:20", "南京南站", "新街口", "车费", "18.60"],
            [2, "快车", "南京市", "2026-10-10 08:20", "2026-10-10 08:40", "新街口", "鼓楼广场", "车费", "11.40"],
        ],
        "", "t3")

    # 3. 起点终点长文本折行（模拟列内折行）
    make_ride(
        os.path.join(OUT, "曹操长地名.pdf"),
        "曹操出行- 行程单",
        "CAOCAO Itinerary",
        "申请日期:2026-09-08 行程起止日期:2026-09-05 07:30至2026-09-05 08:05",
        "行程人手机号:13900003333 共1个行程，合计33.00元",
        [
            [1, "舒适型", "杭州市", "2026-09-05 07:30", "2026-09-05 08:05",
             "浙江大学紫金港校区东门", "杭州东站西广场地下停车场", "车费", "33.00"],
        ],
        "33.00", "caocao")
