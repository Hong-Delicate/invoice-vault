# -*- coding: utf-8 -*-
"""生成版式贴近真实的电子发票 / 航空行程单样本，用于验证解析器。"""
import os
from fpdf import FPDF

FONT = "C:/Windows/Fonts/simhei.ttf"
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "发票库")


def new_pdf():
    p = FPDF(orientation="P", unit="mm", format="A4")
    p.add_font("sh", "", FONT)
    p.add_page()
    p.set_text_color(30, 30, 30)
    return p


def t(p, x, y, s, size=9):
    p.set_font("sh", "", size)
    p.text(x, y, s)


def money(v):
    return "{:,.2f}".format(v)


def make_invoice(path, kind, number, code, date, buyer, buyer_no,
                 seller, seller_no, items, note=""):
    p = new_pdf()
    title = "电子发票（增值税专用发票）" if kind == "special" else "电子发票（普通发票）"
    p.set_font("sh", "", 15)
    p.text(55, 20, title)

    if code:
        t(p, 130, 32, "发票代码：" + code)
    t(p, 130, 38, "发票号码：" + number)
    t(p, 130, 44, "开票日期：" + date)

    t(p, 15, 32, "购")
    t(p, 15, 38, "买")
    t(p, 15, 44, "方")
    t(p, 15, 50, "信")
    t(p, 15, 56, "息")
    t(p, 22, 38, "名称：" + buyer)
    t(p, 22, 44, "统一社会信用代码/纳税人识别号：" + buyer_no)

    t(p, 15, 62, "销")
    t(p, 15, 68, "售")
    t(p, 15, 74, "方")
    t(p, 15, 80, "信")
    t(p, 15, 86, "息")
    t(p, 22, 68, "名称：" + seller)
    t(p, 22, 74, "统一社会信用代码/纳税人识别号：" + seller_no)

    hdr = 96
    t(p, 15, hdr, "项目名称")
    t(p, 58, hdr, "规格型号")
    t(p, 92, hdr, "单位")
    t(p, 103, hdr, "数量")
    t(p, 117, hdr, "单价")
    t(p, 136, hdr, "金额")
    t(p, 158, hdr, "税率/征收率")
    t(p, 180, hdr, "税额")
    p.line(14, hdr + 1.5, 196, hdr + 1.5)

    y = hdr + 9
    tot_amount = 0.0
    tot_tax = 0.0
    for it in items:
        t(p, 15, y, it["name"])
        t(p, 58, y, it.get("spec", ""))
        t(p, 92, y, it.get("unit", ""))
        t(p, 103, y, "{:g}".format(it["qty"]))
        t(p, 117, y, money(it["price"]))
        t(p, 136, y, money(it["amount"]))
        t(p, 158, y, "{}%".format(it["rate"]))
        t(p, 180, y, money(it["tax"]))
        tot_amount += it["amount"]
        tot_tax += it["tax"]
        y += 7

    y += 4
    p.line(14, y - 4, 196, y - 4)
    t(p, 15, y, "合    计")
    t(p, 136, y, "¥" + money(tot_amount))
    t(p, 180, y, "¥" + money(tot_tax))

    y += 9
    total = tot_amount + tot_tax
    t(p, 15, y, "价税合计（大写）")
    t(p, 55, y, "（小写）¥" + money(total))

    t(p, 15, y + 12, "备    注：" + (note or "　"))
    t(p, 15, y + 22, "开票人：李静")
    t(p, 150, y + 22, "销售方（章）")

    os.makedirs(os.path.dirname(path), exist_ok=True)
    p.output(path)
    print("wrote", path)


def make_itinerary(path, ticket_no, name, flight, dep, arr, date, fare, fund, fuel):
    p = new_pdf()
    p.set_font("sh", "", 15)
    p.text(55, 18, "航空运输电子客票行程单")
    t(p, 20, 32, "电子客票号码：" + ticket_no)
    t(p, 20, 39, "旅客姓名：" + name + "　　身份证号：310101199001011234")
    t(p, 20, 46, "签转：　　OK　行程单打印日期：" + date)
    t(p, 20, 56, "航班号：" + flight)
    t(p, 20, 63, "自：" + dep + "　　至：" + arr)
    t(p, 20, 70, "日期：" + date + "　　时间：08:35　　客舱：Y")
    t(p, 20, 80, "票价：" + money(fare) + "　　民航发展基金：" + money(fund) + "　　燃油附加费：" + money(fuel))
    t(p, 20, 88, "保险费：0.00　　合计：" + money(fare + fund + fuel))
    t(p, 20, 100, "承运人：东方航空　　销售单位代号：SHA123")
    t(p, 20, 108, "填开单位：上海航空服务有限公司")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    p.output(path)
    print("wrote", path)


def build():
    base = os.path.normpath(ROOT)

    make_invoice(
        os.path.join(base, "装修-老房改造", "2024-03", "F2403150001.pdf"),
        "normal", "24312000000123456789", "",
        "2024年03月15日", "张伟", "310101199001011234",
        "上海建材家居有限公司", "91310115MA1K35X11A",
        [{"name": "通体大理石瓷砖", "spec": "800*800mm", "unit": "片", "qty": 90,
          "price": 44.44, "amount": 3999.60, "rate": 13, "tax": 519.95}],
        "家装材料第一批",
    )

    make_invoice(
        os.path.join(base, "装修-老房改造", "2024-04", "F2404020007.pdf"),
        "normal", "24312000000123456877", "",
        "2024年04月02日", "张伟", "310101199001011234",
        "上海匠心装饰工程有限公司", "91310115MA1K36Y22B",
        [{"name": "水电改造施工服务", "spec": "", "unit": "项", "qty": 1,
          "price": 3000.00, "amount": 3000.00, "rate": 6, "tax": 180.00}],
        "含辅材",
    )

    make_invoice(
        os.path.join(base, "差旅-华东", "2024-05", "F2405200012.pdf"),
        "normal", "24312000000123457901", "",
        "2024年05月12日", "张伟", "310101199001011234",
        "上海静安亚朵酒店有限公司", "91310106MA1K77Z33C",
        [{"name": "住宿服务", "spec": "标准间", "unit": "间夜", "qty": 2,
          "price": 547.17, "amount": 1094.34, "rate": 6, "tax": 65.66}],
        "出差杭州",
    )

    make_itinerary(
        os.path.join(base, "差旅-华东", "2024-05", "行程单_MU5101.pdf"),
        "781-2345678901", "张伟", "MU5101", "上海虹桥", "杭州萧山",
        "2024-05-11", 780.00, 50.00, 120.00,
    )

    make_invoice(
        os.path.join(base, "办公设备", "2024-06", "F2406030021.pdf"),
        "special", "24312000000123458812", "031002400111",
        "2024年06月03日", "张伟", "310101199001011234",
        "京东世纪贸易有限公司", "91110302700075076F",
        [{"name": "27英寸4K显示器", "spec": "U2723QE", "unit": "台", "qty": 1,
          "price": 2123.01, "amount": 2123.01, "rate": 13, "tax": 275.99},
         {"name": "机械键盘", "spec": "87键", "unit": "个", "qty": 1,
          "price": 317.70, "amount": 317.70, "rate": 13, "tax": 41.30}],
        "办公升级",
    )

    make_invoice(
        os.path.join(base, "办公设备", "2024-06", "F2406030022.pdf"),
        "normal", "24312000000123458834", "",
        "2024年06月03日", "张伟", "310101199001011234",
        "得力办公用品旗舰店", "91330206721763001K",
        [{"name": "A4复印纸", "spec": "70g", "unit": "箱", "qty": 2,
          "price": 128.32, "amount": 256.64, "rate": 13, "tax": 33.36}],
        "",
    )

    make_invoice(
        os.path.join(base, "未分类", "F2407010003.pdf"),
        "normal", "24312000000123459903", "",
        "2024年07月01日", "张伟", "310101199001011234",
        "阿里云计算有限公司", "91330108745830607D",
        [{"name": "云服务器ECS包年", "spec": "2核4G", "unit": "台", "qty": 1,
          "price": 1120.75, "amount": 1120.75, "rate": 6, "tax": 67.25}],
        "个人项目托管",
    )

    make_invoice(
        os.path.join(base, "装修-老房改造", "2024-07", "F2407100088.pdf"),
        "normal", "24312000000123460112", "",
        "2024年07月10日", "张伟", "310101199001011234",
        "上海建材家居有限公司", "91310115MA1K35X11A",
        [{"name": "瓷砖退货冲红", "spec": "800*800mm", "unit": "片", "qty": -10,
          "price": 44.44, "amount": -444.40, "rate": 13, "tax": -57.77}],
        "红字发票 对应原票 24312000000123456789",
    )


if __name__ == "__main__":
    build()
