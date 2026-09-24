"""Ghép ranh giới geoBoundaries (2020, tên không dấu) với danh mục đơn vị hành chính
thanglequoc v2.4.0 (tên có dấu) thành resource gọn cho order-service."""
import json, os, sys, unicodedata, re

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'vn-districts.json')
PRECISION = 5  # ~1 m — không làm lệch thêm đáng kể so với bản simplified

adm1 = json.load(open(os.path.join(HERE, 'vnm_ADM1.geojson'), encoding='utf-8'))['features']
adm2 = json.load(open(os.path.join(HERE, 'vnm_ADM2.geojson'), encoding='utf-8'))['features']
catalog = json.load(open(os.path.join(HERE, 'vn_units.json'), encoding='utf-8'))


def norm(text):
    text = unicodedata.normalize('NFD', text.strip().replace('Đ', 'D').replace('đ', 'd'))
    text = ''.join(c for c in text if unicodedata.category(c) != 'Mn').lower()
    text = re.sub(r"['’`]", '', text)  # Cư M'gar / Cu Mgar
    text = re.sub(r'\s+district$', '', text)  # "Mdrak District"
    text = re.sub(r'[–\-]', ' ', text)
    return re.sub(r'\s+', ' ', text).strip()


PREFIXES = ['thanh pho ', 'thi xa ', 'quan ', 'huyen ', 'tinh ']


def strip_type(text):
    t = norm(text)
    for p in PREFIXES:
        if t.startswith(p):
            return t[len(p):]
    return t


def polygons(geom):
    return [geom['coordinates']] if geom['type'] == 'Polygon' else geom['coordinates']


def point_in_ring(x, y, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def point_in_polys(x, y, polys):
    for poly in polys:
        if point_in_ring(x, y, poly[0]) and not any(point_in_ring(x, y, h) for h in poly[1:]):
            return True
    return False


def bbox(polys):
    xs = [c[0] for p in polys for r in p for c in r]
    ys = [c[1] for p in polys for r in p for c in r]
    return [min(xs), min(ys), max(xs), max(ys)]


# --- Tỉnh: tên geoBoundaries -> tên đầy đủ trong danh mục ---
province_by_norm = {strip_type(p['FullName']): p for p in catalog}
PROVINCE_ALIASES = {'ho chi minh': 'ho chi minh', 'con dao': 'ba ria vung tau', 'thua thien hue': 'hue'}
provinces = []
for f in adm1:
    key = norm(f['properties']['shapeName'])
    key = PROVINCE_ALIASES.get(key, key)
    if key not in province_by_norm:
        sys.exit(f'Không khớp tỉnh: {f["properties"]["shapeName"]!r}')
    polys = polygons(f['geometry'])
    provinces.append((province_by_norm[key], polys, bbox(polys)))

# Quận 2, Quận 9, Thủ Đức đã nhập thành TP Thủ Đức (01/2021) — danh mục v2.4.0 chỉ còn tên mới.
DISTRICT_ALIASES = {
    ('ho chi minh', 'quan 2'): 'thu duc',
    ('ho chi minh', 'quan 9'): 'thu duc',
}

# Đơn vị trong ranh giới 2020 đã sáp nhập/đổi tên trước v2.4.0 (03/2025): tên gốc -> (đơn vị kế thừa, tỉnh).
MANUAL = {
    'Cat Tien': ('Huyện Đạ Tẻh', 'Tỉnh Lâm Đồng'),
    'Da Huoai': ('Huyện Đạ Tẻh', 'Tỉnh Lâm Đồng'),
    'Cua Lo': ('Thành phố Vinh', 'Tỉnh Nghệ An'),
    'Dat Do': ('Huyện Long Đất', 'Tỉnh Bà Rịa - Vũng Tàu'),
    'Long Dien': ('Huyện Long Đất', 'Tỉnh Bà Rịa - Vũng Tàu'),
    'Tan Thanh': ('Thành phố Phú Mỹ', 'Tỉnh Bà Rịa - Vũng Tàu'),
    'Dong Son': ('Thành phố Thanh Hóa', 'Tỉnh Thanh Hóa'),
    'Tinh Gia': ('Thị xã Nghi Sơn', 'Tỉnh Thanh Hóa'),
    'Hoanh Bo': ('Thành phố Hạ Long', 'Tỉnh Quảng Ninh'),
    'Hue': ('Quận Thuận Hóa / Quận Phú Xuân', 'Thành phố Huế'),
    'Nam Dong': ('Huyện Phú Lộc', 'Thành phố Huế'),
    'Loc Ha': ('Huyện Thạch Hà', 'Tỉnh Hà Tĩnh'),
    'My Loc': ('Thành phố Nam Định', 'Tỉnh Nam Định'),
    'Ninh Bình': ('Thành phố Hoa Lư', 'Tỉnh Ninh Bình'),
    'Nong Son': ('Huyện Quế Sơn', 'Tỉnh Quảng Nam'),
    'Phu Quy': ('Huyện Phú Quí', 'Tỉnh Bình Thuận'),
    'Phuc Hoa': ('Huyện Quảng Hòa', 'Tỉnh Cao Bằng'),
    'Quang Uyen': ('Huyện Quảng Hòa', 'Tỉnh Cao Bằng'),
    'Thong Nong': ('Huyện Hà Quảng', 'Tỉnh Cao Bằng'),
    'Tra Linh': ('Huyện Trùng Khánh', 'Tỉnh Cao Bằng'),
    'Tay Tra': ('Huyện Trà Bồng', 'Tỉnh Quảng Ngãi'),
    'Yen Dung': ('Thành phố Bắc Giang', 'Tỉnh Bắc Giang'),
    'Quang Yen': ('Thị xã Quảng Yên', 'Tỉnh Quảng Ninh'),  # ranh ADM1 xếp nhầm sang Hải Phòng

    'Ky Son': ('Thành phố Hòa Bình', 'Tỉnh Hoà Bình'),
    # Ranh giới 2020 chỉ có MỘT vùng cho cả huyện lẫn thị xã cùng tên — không tách được, ghi nhãn gộp.
    'Ky Anh': ('Huyện / Thị xã Kỳ Anh', 'Tỉnh Hà Tĩnh'),
    'Long My': ('Huyện / Thị xã Long Mỹ', 'Tỉnh Hậu Giang'),
    'Duyen Hai': ('Huyện / Thị xã Duyên Hải', 'Tỉnh Trà Vinh'),
}
FORCE_MANUAL = {'Quang Yen'}
COMBINED_LABELS = {v for v in MANUAL.values() if ' / ' in v[0]}
catalog_full = {(d['FullName'], p['FullName']) for p in catalog for d in p['District']}
for target in MANUAL.values():
    assert target in catalog_full or target in COMBINED_LABELS, f'Đích MANUAL không có trong danh mục: {target}'

UNMATCHED_PROV = {}

out, unmatched = [], []
adm2_names = []
CURRENT = ['']


def out_entry(polys, box, d_name, p_name):
    rings = [[[round(c[0], PRECISION), round(c[1], PRECISION)] for c in p[0]] for p in polys]
    holes = [[[[round(c[0], PRECISION), round(c[1], PRECISION)] for c in h] for h in p[1:]] for p in polys]
    out.append({
        'd': d_name,
        'p': p_name,
        'b': [round(v, PRECISION) for v in box],
        # Mỗi phần tử: [vòng ngoài, lỗ 1, lỗ 2, ...]
        'g': [[ring] + hs for ring, hs in zip(rings, holes)],
    })
    adm2_names.append(CURRENT[0])


for f in adm2:
    polys = polygons(f['geometry'])
    box = bbox(polys)
    # Tỉnh = tỉnh chứa nhiều điểm mẫu BÊN TRONG vùng quận nhất. Không dùng đỉnh:
    # đỉnh của quận giáp ranh nằm đúng trên đường ranh tỉnh, mà ranh ADM1/ADM2
    # bản simplified không trùng khít nên một nửa số đỉnh rơi sang tỉnh bên cạnh.
    samples = []
    for n in (12, 30, 80):
        for i in range(n):
            for k in range(n):
                x = box[0] + (box[2] - box[0]) * (i + 0.5) / n
                y = box[1] + (box[3] - box[1]) * (k + 0.5) / n
                if point_in_polys(x, y, polys):
                    samples.append((x, y))
        if len(samples) >= 20:
            break
    if not samples:
        samples = [tuple(c) for p in polys for c in p[0]]
    province_score = {}
    for prov, ppolys, pbox in provinces:
        if box[2] < pbox[0] or box[0] > pbox[2] or box[3] < pbox[1] or box[1] > pbox[3]:
            continue
        count = sum(1 for x, y in samples if point_in_polys(x, y, ppolys))
        if count:
            province_score[prov['Code']] = count
    raw = f['properties']['shapeName']
    CURRENT[0] = raw
    key = raw.strip()
    manual = MANUAL.get(key)
    manual_code = next((p['Code'] for p in catalog if manual and p['FullName'] == manual[1]), None)
    # Chỉ áp bảng tay khi vùng thật sự nằm ở tỉnh đích: "Tan Thanh" có cả ở BR-VT (nay Phú Mỹ) lẫn Long An (Tân Thạnh).
    if manual and (key in FORCE_MANUAL or not province_score or province_score.get(manual_code) or max(province_score.values()) < 3):
        out_entry(polys, box, manual[0], manual[1])
        continue
    dkey = norm(raw)
    for p in catalog:
        alias = DISTRICT_ALIASES.get((strip_type(p['FullName']), dkey))
        if alias and province_score.get(p['Code']):
            dkey = alias
    # Khớp theo TÊN trên toàn quốc; hình học chỉ dùng để phân xử tên trùng giữa các tỉnh.
    # Ưu tiên khớp nguyên tên (Quan Hóa, Tịnh Biên có chữ "Quan"/"Tinh" là một phần tên);
    # chỉ khi không được mới bỏ tiền tố loại đơn vị của tên gốc ("Quan 1", "Thi xa Cao Lanh").
    candidates = [(p, d) for p in catalog for d in p['District']
                  if strip_type(d['FullName']) == dkey or norm(d['FullName']) == dkey]
    if not candidates:
        candidates = [(p, d) for p in catalog for d in p['District']
                      if strip_type(d['FullName']) == strip_type(dkey)]
    if dkey.startswith('thi xa '):
        typed = [(p, d) for p, d in candidates if norm(d['FullName']).startswith(('thi xa', 'thanh pho'))]
        candidates = typed or candidates
    if len(candidates) > 1:
        scored = sorted(candidates, key=lambda pd: province_score.get(pd[0]['Code'], 0), reverse=True)
        top = province_score.get(scored[0][0]['Code'], 0)
        same_province = [pd for pd in scored if pd[0]['Code'] == scored[0][0]['Code']]
        if top > 0 and len(same_province) == 1:
            candidates = scored[:1]
        elif top > 0 and len(same_province) > 1:
            # Cùng tỉnh có "Huyện X" và "Thành phố/Thị xã X" (vd Cao Lãnh): chọn huyện trừ khi tên gốc ghi thị xã.
            candidates = [pd for pd in same_province if norm(pd[1]['FullName']).startswith('huyen')] or same_province[:1]
    if len(candidates) == 1 and province_score and not province_score.get(candidates[0][0]['Code']):
        # Tên duy nhất toàn quốc nhưng nằm ở tỉnh không chứa vùng này — gần như chắc là tên cũ trùng tên đơn vị nơi khác.
        candidates = []
    if len(candidates) != 1:
        unmatched.append((raw, ', '.join(sorted({p['FullName'] for p, _ in candidates})) or 'không có trong danh mục'))
        best_code = max(province_score, key=province_score.get) if province_score else None
        UNMATCHED_PROV[raw] = next((p['FullName'] for p in catalog if p['Code'] == best_code), None)
        continue
    out_entry(polys, box, candidates[0][1]['FullName'], candidates[0][0]['FullName'])

json.dump({
    'source': 'geoBoundaries VNM ADM2 (2020, CC BY 3.0 IGO, OCHA ROAP / Government of Viet Nam) '
              '+ names from thanglequoc/vietnamese-provinces-database v2.4.0 (MIT)',
    'districts': out,
}, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
import collections
dups = collections.defaultdict(list)
for i, e in enumerate(out):
    dups[(e['p'], e['d'])].append(adm2_names[i])
catalog_names = {(p['FullName'], d['FullName']) for p in catalog for d in p['District']}
manual_targets = set(MANUAL.values())
for k, v in dups.items():
    if len(v) > 1 and (k[1], k[0]) not in manual_targets and k[0] != 'Thành phố Hồ Chí Minh':
        print('TRÙNG:', k, v)
combined_parts = {
    ('Tỉnh Hà Tĩnh', 'Huyện Kỳ Anh'), ('Tỉnh Hà Tĩnh', 'Thị xã Kỳ Anh'),
    ('Tỉnh Hậu Giang', 'Huyện Long Mỹ'), ('Tỉnh Hậu Giang', 'Thị xã Long Mỹ'),
    ('Tỉnh Trà Vinh', 'Huyện Duyên Hải'), ('Tỉnh Trà Vinh', 'Thị xã Duyên Hải'),
    ('Thành phố Huế', 'Quận Thuận Hóa'), ('Thành phố Huế', 'Quận Phú Xuân'),
}
missing = catalog_names - set(dups) - combined_parts
print('Đơn vị danh mục không có vùng:', sorted(missing))
bad = [k for k in dups if k not in catalog_names and (k[1], k[0]) not in COMBINED_LABELS]
print('Tên không có trong danh mục:', bad)
print(f'wrote {len(out)} districts -> {OUT} ({os.path.getsize(OUT)} bytes)')
print(f'unmatched {len(unmatched)}:')
for raw, prov in unmatched:
    print('  ', raw, '|', prov, '| tỉnh:', UNMATCHED_PROV.get(raw))
used = {(e['p'], e['d']) for e in out}
for raw, _ in unmatched:
    pname = UNMATCHED_PROV.get(raw)
    prov = next((p for p in catalog if p['FullName'] == pname), None)
    if prov:
        print('   chưa ai nhận ở', pname, ':', [d['FullName'] for d in prov['District'] if (pname, d['FullName']) not in used])
