# AI City Planner

Plan a city on any real place on Earth, right in the browser. Pick a location, draw a boundary, and the planner lays out blocks, services, roads and buildings on the real terrain. It steers around rivers, lakes, forests and steep ground, then scores the plan and sets it beside the area's real roads.

Final Year Project-1, 4th year B.Tech, VIT Chennai, by **Jay Krishna**, **Pratyaksh Arya** and **Harjyot Singh**.

![The planner with a finished plan of Vellore: main roads in white, local roads in orange, buildings in grey, services in colour, the Palar river and the eastern hills left unbuilt](docs/screenshots/app.png)

<sub>Vellore, Tamil Nadu (12.9165, 79.1325, 3 km radius). The Palar river runs along the top, the fort's moat sits in the middle and the hills are on the right. Pink roads are bridges over water; one of them crosses the river.</sub>

## Contents

- [How it works](#how-it-works)
- [Metrics dashboard](#metrics-dashboard)
- [How it compares](#how-it-compares)
- [Running it](#running-it)
- [Project layout](#project-layout)
- [Data sources and attribution](#data-sources-and-attribution)

## How it works

### 1. Terrain and land cover

The planner fetches real elevation for the chosen area (AWS Terrain Tiles), computes slope with a Sobel filter, and loads land cover from OpenStreetMap, ESA WorldCover or Esri Sentinel-2. Water, riverbanks, forest, wetland, bare ground and slopes over 15° are marked unbuildable. Hover the map to see what each spot is.

<table>
<tr>
<td width="56%"><img src="docs/screenshots/terrain-landcover.png" alt="Land cover overlay over Vellore with a legend: water and the riverbank buffer in blue, steep hills in brown and green, unbuildable blocks hatched"></td>
<td width="44%"><img src="docs/screenshots/terrain-slope.png" alt="Sobel slope map of the same area: the hills on the right show as bright edges, the flat town is dark"></td>
</tr>
<tr>
<td><sub>Land cover. Hatched cells are blocks that are mostly unbuildable.</sub></td>
<td><sub>Sobel slope map. Bright means steep.</sub></td>
</tr>
</table>

### 2. City blocks

You click a boundary on the map (a smooth Catmull-Rom curve). Poisson-disc sampling scatters evenly spaced block centres inside it. A density-driven relaxation (weighted Lloyd / centroidal Voronoi with a kernel density estimate) then pulls blocks towards the centre, towards a few denser sub-centres on flat ground (the dashed circles), and away from slopes. Each block is a Voronoi cell.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/blocks-poisson.png" alt="Evenly spaced Poisson-disc points and their Voronoi cells inside the city boundary"></td>
<td width="50%"><img src="docs/screenshots/blocks-relaxed.png" alt="The same city after relaxation: smaller blocks near the centre and inside two dashed density hotspots"></td>
</tr>
<tr>
<td><sub>Poisson-disc start: every block about the same size.</sub></td>
<td><sub>After relaxation: denser in the middle and in two hotspots.</sub></td>
</tr>
</table>

### 3. Services

Three layers of services, taken from the OpenStreetMap feature list: emergency (red), amenities (yellow) and shops (purple). Each gets its own Voronoi service areas. An optimiser moves them to balance how many blocks each one serves and how far people travel. Emergency services and amenities stay in dense neighbourhoods, and nothing is placed on unbuildable ground.

<p align="center"><img src="docs/screenshots/facilities.png" width="62%" alt="Service areas of the three facility layers drawn as coloured Voronoi diagrams over the city"></p>

### 4. Roads

The candidate road network is an **Urquhart graph** built on the corners of the block cells, so every block is wrapped in streets. Roads over water or unbuildable ground are dropped, except a few kept as bridges.

The planner then removes roads one at a time until a road-length budget is met (25% by default). Every candidate removal is scored by how it changes a quality function:

```
Q = wNC · NC + wRS · RS + wBB · BB − λ · cost
```

- **NC (nodal connections):** junction spacing, mean degree, intersection angles, dead ends, side diversity
- **RS (road segments):** Shimbel distance and circuity between sampled points, loopiness (alpha), tortuosity
- **BB (barrier blocks):** block size, intersections per block, block compactness

A road is removed with probability `1 / (1 + e^(−k·ΔQ))`, so helpful removals are likely and harmful ones rare. Hard rules always apply: Tarjan's algorithm finds bridges, which are never cut, and no building or service loses its road. Several attempts run, and the best one wins. If quality drops sharply near the end of an attempt, it is rolled back to before the drop. ΔQ is updated incrementally: only the roads, faces and Dijkstra shortest-path trees touched by a removal are recomputed.

Finally, **main roads** are picked by simulating trips between every pair of buildable blocks. The busiest corridors become main roads, which are straightened. Buildings are then fitted into each block, some merged across two to four plots.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/roads-candidate.png" alt="Dense candidate road network in orange covering every block, with facility spurs"></td>
<td width="50%"><img src="docs/screenshots/roads-plan.png" alt="Final plan: fewer roads, white main roads, grey buildings and coloured service buildings"></td>
</tr>
<tr>
<td><sub>Candidate network (Urquhart graph).</sub></td>
<td><sub>Final plan after simplification, main roads and buildings.</sub></td>
</tr>
</table>

The full write-up of road deletion is in [docs/road-deletion.md](docs/road-deletion.md).

### 5. Against the real roads

The "Real roads (OpenStreetMap)" layer draws the area's actual streets (blue) over the plan. The metrics page scores both networks with the same quality function.

<p align="center"><img src="docs/screenshots/real-roads-overlay.png" width="62%" alt="Real OpenStreetMap roads in blue drawn over the generated plan"></p>

## Metrics dashboard

"Show metrics window" on the Roads tab opens a live dashboard. It streams every removal as it happens and keeps the last run after a reload.

![Headline scores and the quality of each road group over one simplification attempt](docs/screenshots/metrics-run.png)

All twelve metrics are plotted over the run, each as a 0–1 score with its raw value:

![Twelve small charts, one per metric, over the course of the attempt](docs/screenshots/metrics-multiples.png)

The **Real roads vs plan** tab scores the area's OpenStreetMap roads and the plan side by side and states which one leads on each metric:

![Verdict card, headline tiles and grouped score bars for real roads versus the plan](docs/screenshots/metrics-compare.png)

**Area search** (Terrain tab, "Find best centre & radius") builds the whole plan at five radii, then at eight centres shifted around the best one, two runs each. It lists which area scores best, and the results appear in the dashboard's Area search tab.

## How it compares

We ran the full pipeline headless in Tambaram and Coimbatore (3 km radius, default settings) and measured the plans against three baselines. The figures are means over several runs.

**Against random pruning** (the same hard rules and road budget, but each road picked at random, 4 paired runs per city):

| | Tambaram: plan / random | Coimbatore: plan / random |
|---|---|---|
| Structure score (0–1) | **0.68** / 0.32 | **0.72** / 0.36 |
| Dead ends | **15** / 93 | **17** / 127 |
| Circuity (trip ÷ straight line) | **1.32** / 2.45 | **1.32** / 2.21 |

**Against a street grid** of the same length, cut to the same boundary (3 runs per city): a plain grid ignores terrain, so 17.6% (Tambaram) and 5.6% (Coimbatore) of it lands on water, forest or steep ground, against about 0.3% for the plan. With those roads removed, structure is close (0.666 plan vs 0.658 grid in Tambaram; 0.725 vs 0.750 in Coimbatore, where the trimmed grid also had about 10% less road: 118 km vs 132 km), but trips on the grid stretch to 1.72× and 1.42× the straight-line distance, against 1.32× and 1.30× for the plan.

**Against the real roads** of the same area (OpenStreetMap, 3 runs per city):

| | Tambaram: real / plan | Coimbatore: real / plan |
|---|---|---|
| Structure score (0–1) | 0.585 / **0.677** | 0.659 / **0.718** |
| Share of junctions that are dead ends | 26% / **9%** | 22% / **7%** |
| Block compactness | 0.52 / **0.66** | 0.54 / **0.65** |

The real roads still win on right-angle crossings, loops (alpha) and tortuosity. These scores use our own metrics, so they show how well each network meets the plan's goals, not which city is better to live in.

Existing tools like Esri CityEngine, ArcGIS Urban and Autodesk Forma are paid, and they focus on 3D modelling, zoning or site design. Open-source procedural generators draw cities on a blank canvas without scoring them. This planner is free, works on any real place, and shows its working.

## Running it

It is plain JavaScript and D3 with no build step. It needs an internet connection for D3 (jsDelivr) and the elevation tiles.

### Quick start (static)

```bash
git clone https://github.com/slyunicorn/city-planner-genetic.git
cd city-planner-genetic
python3 -m http.server 8000
```

Open http://localhost:8000. Land cover then comes from ESA WorldCover, Esri or the Overpass API, whichever your network allows. You can also load a downloaded WorldCover `.tif` with "Load from file".

### Full setup (offline OpenStreetMap land cover and real roads)

The real roads layer, the real-roads comparison and the most reliable land cover come from a small Python server (`tools/serve.py`). It builds them from Geofabrik OpenStreetMap extracts.

```bash
python3 -m venv tools/.venv                      # Python 3.11
tools/.venv/bin/pip install -r tools/requirements.txt
tools/.venv/bin/python tools/serve.py            # http://localhost:8000
```

The first request in a region downloads its Geofabrik extract (hundreds of MB) and prepares it once. Later areas take a few seconds. To prepare a whole country ahead of time, run:

```bash
tools/.venv/bin/python tools/serve.py --prefetch india
```

### Using the app

1. **Terrain:** search for a city or type a latitude, longitude and radius, then press **Load Terrain**. Land cover loads by itself.
2. **Blocks:** click points on the map to outline the city, press **Close City Boundary**, then **Relax Points**.
3. **Facilities:** press **Place Facilities**, then **Optimize City Plan**.
4. **Roads:** turn on the *Building Network* layer and press **Simplify Network**. Open **Show metrics window** to watch the run.

### Deploying to a VM

`deploy/gcp.sh` (Google Cloud) and `deploy/aws.sh` (AWS EC2) create a VM, upload the code, and run the server as a service. You reach it through an SSH tunnel:

```bash
deploy/gcp.sh up        # create the VM, install, start the server
deploy/gcp.sh tunnel    # then open http://localhost:8000
```

Run either script without arguments to list its other commands (sync, data, prefetch, stop, delete and more).

## Project layout

```
index.html, style.css     the planner
metrics.html              the metrics dashboard
js/                       plain scripts that share one global scope (load order in index.html matters)
  terrain-*.js, sobel.js, landcover.js         elevation, slope, land cover
  poisson.js, city-*.js, relaxation.js         boundary, blocks, relaxation
  facilities.js, metric.js                     service placement and optimisation
  urquhart.js, roads-*.js                      road network, quality model, simplification, main roads
  buildings.js                                 building footprints
  real-roads.js, area-search.js                real-roads comparison, best-area search
  metrics-feed.js, metrics-page.js             live metrics stream and dashboard
tools/                    Python land cover and roads server (OpenStreetMap)
deploy/                   Google Cloud and AWS deployment scripts
docs/road-deletion.md     how road simplification works
```

**Tech:** JavaScript, D3 v7 (d3-delaunay, d3-polygon), HTML canvas and SVG, geotiff.js; Python with pyosmium, OSMnx, rasterio and Shapely for the map data.

## Data sources and attribution

- Elevation: AWS Terrain Tiles (Mapzen), terrarium format
- Land cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium; Esri Sentinel-2 Land Cover; OpenStreetMap
- Roads and the offline land cover: © OpenStreetMap contributors, available under the [Open Database License](https://www.openstreetmap.org/copyright), via [Geofabrik](https://download.geofabrik.de/) extracts
- Place search: OpenStreetMap Nominatim (please respect its [usage policy](https://operations.osmfoundation.org/policies/nominatim/))
