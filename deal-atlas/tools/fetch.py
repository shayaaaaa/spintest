"""Download the public property layers the atlas is scored from.

Usage: python fetch.py RAW_DIR
Sources: Province of BC (ParcelMap BC, ALR), City of Vancouver, City of Surrey, City of Burnaby,
Metro Vancouver. Every layer is published as open data by its owner.
"""
import sys, os, json, time, datetime, concurrent.futures as cf
import requests

RAW = sys.argv[1]
S = requests.Session(); S.mount('https://', requests.adapters.HTTPAdapter(pool_maxsize=16, max_retries=4))
SUR = 'https://gisservices.surrey.ca/arcgis/rest/services'
BBY = 'https://gis.burnaby.ca/arcgis/rest/services/OpenData/OpenData1/MapServer'
MV = 'https://services6.arcgis.com/56eqCzQ5SZhBaDST/ArcGIS/rest/services'
VAN = 'https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets'
ARC = {
    'surrey_zoning': (f'{SUR}/OpenData/MapServer/239', 'ZONING,ZONING_TEXT'),
    'surrey_ocp': (f'{SUR}/OpenData/MapServer/237', 'LAND_USE,LABEL'),
    'surrey_apps': (f'{SUR}/OpenData/MapServer/167', 'PROJECT_NO,DESCRIPTION,STATUS,WEBLINK'),
    'surrey_spaces': (f'{SUR}/SiteSelector/MapServer/1', 'listing_id,listing_url,list_date,closing_date,tx_type,description,location_street_address,availability'),
    'surrey_city': (f'{SUR}/SiteSelector/MapServer/28', 'NAME'),
    'burnaby_zoning': (f'{BBY}/8', 'ZONECODE,CD_ZONE,OVERLAY_ZONE'),
    'burnaby_ocp': (f'{BBY}/11', '*'),
    'mv_landuse': (f'{MV}/Landuse_2016___Code_Description_No_Outlines/FeatureServer/1', 'LU_Code,Description'),
    'mv_industrial': (f'{MV}/MV_Industrial_Land_Inventory__ILI____2025/FeatureServer/0', 'Address,Jurisdiction,Ind_AreaName,Developed_Status,Land_Use_Category,Land_Use_Classification,Ownership,Tenure,SiteSize_Acres,Municipal_Policy_Status,Zoned_Industrial'),
    'mv_office': (f'{MV}/MV_Office_Building_Inventory___2022/FeatureServer/0', 'OfficeArea,BuildingName,YearBuilt,Address,City'),
    'mv_reserves': (f'{MV}/First_Nations_Reserves/FeatureServer/6', 'ENGLISH_NAME'),
    'mv_ucb': (f'{MV}/Urban_Containment_Boundary__UCB_/FeatureServer', None),
    'mv_centres': (f'{MV}/Urban_Centre__UC/FeatureServer/0', 'Name,UCtype,Municipality'),
}

WHERE = {'surrey_apps': "STATUS NOT IN ('Concluded','Cancelled')"}


def arc(name):
    dst = f'{RAW}/{name}.json'
    if os.path.exists(dst): return name, 'kept'
    url, fields = ARC[name]
    if fields is None:
        url += '/' + str(S.get(url, params={'f': 'json'}, timeout=60).json()['layers'][0]['id']); fields = '*'
    if name in WHERE: return by_id(name, url, fields, dst)
    out, off, size = [], 0, 1000
    while True:
        for t in range(4):
            j = S.get(url + '/query', params=dict(where=WHERE.get(name, '1=1'), outFields=fields, outSR=26910, f='json', resultOffset=off, resultRecordCount=size, geometryPrecision=2), timeout=180).json()
            if 'error' not in j: break
            time.sleep(2 + t * 3)
        if 'error' in j: return name, str(j['error'])
        fs = j.get('features', []); out += fs; off += len(fs)
        if not fs or not (j.get('exceededTransferLimit') or len(fs) == size): break
    json.dump(out, open(dst, 'w')); return name, len(out)


def by_id(name, url, fields, dst):
    """Fetch in small batches; a batch that fails is halved until only the unreadable record is left out."""
    ids = S.get(url + '/query', params=dict(where=WHERE[name], returnIdsOnly='true', f='json'), timeout=60).json()['objectIds']
    def get(k):
        j = S.post(url + '/query', data=dict(objectIds=','.join(map(str, k)), outFields=fields, outSR=26910, f='json', geometryPrecision=2), timeout=90).json()
        if 'error' not in j: return j.get('features', [])
        return [] if len(k) == 1 else get(k[:len(k) // 2]) + get(k[len(k) // 2:])
    with cf.ThreadPoolExecutor(6) as ex: out = [f for r in ex.map(get, [ids[a:a + 100] for a in range(0, len(ids), 100)]) for f in r]
    json.dump(out, open(dst, 'w')); return name, f'{len(out)} of {len(ids)}'


def file(name, url, params=None):
    dst = f'{RAW}/{name}'
    if os.path.exists(dst): return name, 'kept'
    with S.get(url, params=params, stream=True, timeout=600) as r:
        r.raise_for_status()
        with open(dst + '.part', 'wb') as f:
            for b in r.iter_content(1 << 20): f.write(b)
    os.rename(dst + '.part', dst); return name, f'{os.path.getsize(dst)/1e6:.1f} MB'


def main():
    os.makedirs(RAW, exist_ok=True); csv = {'delimiter': ','}
    year = datetime.date.today().year; r = None
    for y in (year, year - 1):        # the newest assessment roll that has been published
        r = S.get(f'{VAN}/property-tax-report/records', params={'limit': 1, 'where': f'report_year="{y}"'}, timeout=60).json()
        if r.get('total_count', 0) > 1000: year = y; break
    json.dump({'vancouver_roll': year, 'fetched': datetime.date.today().isoformat()}, open(f'{RAW}/fetched.json', 'w'))
    since = (datetime.date.today() - datetime.timedelta(days=900)).isoformat()
    jobs = [(file, 'pmbc.zip', 'https://pub.data.gov.bc.ca/datasets/4cf233c2-f020-4f7a-9b87-1923252fbc24/pmbc_parcel_fabric_poly_svw.zip'),
            (file, 'van_tax.csv', f'{VAN}/property-tax-report/exports/csv', {**csv, 'where': f'report_year="{year}"', 'select': 'pid,legal_type,land_coordinate,zoning_district,zoning_classification,from_civic_number,to_civic_number,street_name,current_land_value,current_improvement_value,tax_assessment_year,previous_land_value,previous_improvement_value,year_built,big_improvement_year'}),
            (file, 'van_city.csv', f'{VAN}/city-owned-properties/exports/csv', csv), (file, 'van_permits.csv', f'{VAN}/issued-building-permits/exports/csv', {**csv, 'where': f'issuedate>="{since}"'}),
            (file, 'van_nmh.csv', f'{VAN}/non-market-housing/exports/csv', csv),
            (file, 'alr.json', 'https://openmaps.gov.bc.ca/geo/pub/wfs', dict(service='WFS', version='2.0.0', request='GetFeature', typeNames='pub:WHSE_LEGAL_ADMIN_BOUNDARIES.OATS_ALR_POLYS', outputFormat='json', srsName='EPSG:26910', cql_filter="BBOX(GEOMETRY,1200000,440000,1370000,500000)"))]
    with cf.ThreadPoolExecutor(8) as ex:
        fs = {ex.submit(arc, n): n for n in ARC}; fs |= {ex.submit(j[0], *j[1:]): j[1] for j in jobs}
        for f in cf.as_completed(fs):
            try: print(*f.result(), flush=True)
            except Exception as e: print(fs[f], 'FAILED', e, flush=True)


main()
