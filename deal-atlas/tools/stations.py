"""Read the gazetted transit stations from B.C. Reg. 263/2023 and 265/2023 (saved HTML).
Usage: python stations.py REG263.html REG265.html OUT.json"""
import sys, re, html, json
from geo import TF, E0, N0
out, exempt = [], []
for path, van in ((sys.argv[1], False), (sys.argv[2], True)):
    s = re.sub(r'</(td|th)>', ' | ', open(path, encoding='utf8', errors='replace').read()); s = re.sub(r'</(tr|p|div)>', '\n', s)
    s = html.unescape(re.sub(r'<[^>]+>', '', s)); s = re.sub(r'[ \t\r\xa0]+', ' ', s)
    for m in re.finditer(r'(?:^|\n|\| )\s*\d+ \|\s*([^|\n]+?)\s*\|\s*(-1\d\d\.\d+)\s*\|\s*(4\d\.\d+|5\d\.\d+)\s*\|\s*([a-zA-Z ]+?)\s*\|', s):
        x, y = TF.transform(float(m[2]), float(m[3])); x -= E0; y -= N0
        if not (-500 < x < 153500 and -500 < y < 53500): continue
        name = m[1].replace(' — ', ' – '); wce = 'West Coast' in m[4]
        out.append(dict(name=name, x=round(x, 1), y=round(y, 1), rail='rail' in m[4] and not wce, kind=m[4].strip(), van=van))
    exempt += [int(p.replace('-', '')) for p in re.findall(r'PID (\d{3}-\d{3}-\d{3})', s)]
json.dump(dict(stations=out, exempt=exempt), open(sys.argv[3], 'w'), ensure_ascii=False)
print(len(out), 'stations', len(exempt), 'exempt lots'); print([(s['name'], s['kind']) for s in out if not s['rail']])
