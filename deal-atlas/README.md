# VAN / Deal Atlas

A 3D off-market property radar for Metro Vancouver and the Fraser Valley. It is a static site: serve this folder from any web server (GitHub Pages works) and open `index.html`. It needs WebGL 2.

```
python3 -m http.server 8000     # then open http://localhost:8000/deal-atlas/
```

`?pid=032-305-745` opens one parcel.

## What it does

| Tool | Use |
| --- | --- |
| Radar | Lights up lots with a timing, land or capacity signal. The chips at the top show one type at a time. Tap Radar again to rescan. |
| Filter | Price cap, city, property type and site size. Ranked list. "Alert me" saves the search. |
| Owner | Traces public land straight away. Private land links up once you add title results. |
| Capacity | Draws what fits inside a lot after a setback, at any number of floors. |
| Assemble | Joins touching lots and compares building apart with building together, then shows a concept building. |
| Shortlist | Saved lots and scenarios, with status, notes, follow-up dates and CSV export. |

Everything you add (shortlist, title records, notes, alerts) stays in the browser's local storage. Use Menu, Back up my work to keep a copy.

## Where the data comes from

- **Lots, PIDs, ownership type, strata plans:** ParcelMap BC.
- **Values, year built, zoning, permits:** City of Vancouver open data (2026 roll).
- **Zoning, plans, applications, commercial listings:** City of Surrey. Zoning and plan: City of Burnaby.
- **Land use, industrial lands, offices:** Metro Vancouver open data.
- **Transit-area density:** B.C. Reg. 263/2023 and 265/2023.
- **Buildings, heights, roads, addresses, places:** Overture Maps and OpenStreetMap contributors.
- **Typical home values outside Vancouver:** BC Assessment, 2026 roll.

## Limits worth knowing

- Assessed values are real in Vancouver only. Elsewhere the range is modeled. In a blind test against the Vancouver roll, the typical miss was 16% for houses, 23% for apartments, 34% for industrial and 39% for commercial.
- Private owners, mortgages and sale dates are not public in BC. Hold length and loan maturity appear only from title records you add.
- Zoning is included for Vancouver, Surrey and Burnaby. Check every other city directly.
- Floor area comes from building outlines and heights. Envelopes are geometry, not approvals.
- Addresses come from nearby address points where the city publishes none, so a few sit on the lot next door. Confirm with the PID.
- A signal describes the property. It never means an owner wants to sell.

## Alerts

Checked each time the app opens: follow-up dates, loan maturities from your title records, new matches for saved searches, and changes to shortlisted lots after a data refresh. It also downloads the recent Vancouver permit list and Surrey's active applications in full and compares them on the device, so the shortlist is never sent anywhere. Nothing arrives while the app is closed.

## Refreshing the data

Needs Python with `pandas pyarrow shapely pyproj scipy requests pyogrio`. `OV`, `RAW` and `WORK` are scratch folders outside the repo.

```
python tools/overture.py OV [RELEASE]   # buildings, roads, addresses; RELEASE like 2026-12-16.0
python tools/fetch.py RAW               # city, regional and provincial open data
python tools/parcels.py RAW WORK        # cut ParcelMap BC to the region
python tools/stations.py REG263.html REG265.html WORK/stations.json
python tools/places.py OV WORK
python tools/lots.py OV RAW WORK        # join everything to lots, about 4 minutes
python tools/score.py RAW WORK data     # values, signals, ranking
python tools/bake.py OV WORK data       # map tiles and search indexes
```

Saved searches and shortlists compare themselves with the new data the next time the app opens.

## Code

`js/engine.js` streams and draws the city. `js/shaders.js` holds the looks. `js/fx.js` draws the sweep, outlines, arcs, envelopes and concept building. `js/model.js` turns records into reasons and limits. `js/app.js` runs the tools. `js/sheets.js` and `js/alerts.js` cover the slide-over sheets and alerts. Libraries in `js/lib` (three.js, earcut, clipper) and the Montserrat font are vendored, so there is no build step.
