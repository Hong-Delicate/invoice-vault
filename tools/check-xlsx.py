"""校验生成的 xlsx：zip 结构 + 各 XML 可解析 + 打印工作表内容。

用法： python tools/check-xlsx.py 文件路径
"""
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'

path = sys.argv[1]
z = zipfile.ZipFile(path)
bad = z.testzip()
print('zip 完整性:', 'OK' if bad is None else f'损坏 {bad}')
print('条目:', z.namelist())

for name in z.namelist():
    if name.endswith('.xml') or name.endswith('.rels'):
        try:
            ET.fromstring(z.read(name))
        except Exception as e:
            print(f'XML 解析失败 {name}: {e}')
            sys.exit(1)
print('XML 全部可解析: OK')

root = ET.fromstring(z.read('xl/worksheets/sheet1.xml'))
rows = root.find(f'{NS}sheetData').findall(f'{NS}row')
print('总行数:', len(rows))
print('autoFilter:', (root.find(f'{NS}autoFilter') or {}).get('ref') if root.find(f'{NS}autoFilter') is not None else '无')
print('dimension:', root.find(f'{NS}dimension').get('ref'))

for r in rows[:4] + rows[-2:]:
    cells = []
    for c in r.findall(f'{NS}c'):
        t = c.get('t')
        v = c.find(f'{NS}v')
        s = c.find(f'{NS}is')
        if t == 'inlineStr' and s is not None:
            txt = ''.join(x.text or '' for x in s.iter(f'{NS}t'))
        elif v is not None:
            txt = v.text
        else:
            txt = ''
        cells.append(f"{c.get('r')}={txt}")
    print(f"行 {r.get('r')}: " + ' | '.join(cells[:10]))
