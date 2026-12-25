// js/area-search.js
// "Find best centre & radius" (Terrain tab): builds the plan for the
// selected city at several radii and centres and ranks them.
// Plain script: shares the global scope with the other js/ files,
// so load order in index.html matters.

// ============================================================
// AREA SEARCH
// ============================================================
//
// For the location in the Latitude / Longitude / Radius fields:
//   1. the city at AREA_RADIUS_FACTORS x the radius, same centre;
//   2. at the best of those radii, the centre moved AREA_SHIFT x
//      that radius in 8 directions.
// Each candidate is built AREA_RUNS times with the current
// settings, the same as pressing the buttons: Load Terrain (land
// cover follows), the same city outline in map pixels, Relax,
// Place Facilities, Optimise, Simplify. Its score is the mean
// final Q of the plan (after straightening). Runs are random, so
// the spread is shown too. Candidates whose city is mostly
// unbuildable (sea, forest, steep) are listed but never chosen:
// a plan on a sliver of land is not a city. At the end the best
// one is loaded and built once more.
// ============================================================

const AREA_RADIUS_FACTORS = [0.6, 0.8, 1, 1.25, 1.5];
const AREA_SHIFT = 0.4;
const AREA_RUNS = 2;
const AREA_MIN_BUILDABLE = 0.5;

// Used when no city outline is drawn: a rounded octagon over most
// of the map, in a 512 px world (scaled to the grid).
const AREA_DEFAULT_OUTLINE = [
    [40, 40], [260, 25], [480, 45], [490, 260],
    [470, 480], [250, 492], [30, 470], [20, 250]
];

const AREA_DIRECTIONS = [
    ["N", 0, 1], ["NE", 1, 1], ["E", 1, 0], ["SE", 1, -1],
    ["S", 0, -1], ["SW", -1, -1], ["W", -1, 0], ["NW", -1, 1]
];

let areaSearch = null;


// Resolves once test() is true; rejects if the search is stopped
// or it takes longer than timeoutMs.
function areaWait(test, timeoutMs) {

    return new Promise((resolve, reject) => {

        const t0 = performance.now();

        (function poll() {

            if (areaSearch && areaSearch.cancelled) {
                reject(new Error("stopped"));
            } else if (test()) {
                resolve();
            } else if (performance.now() - t0 > timeoutMs) {
                reject(new Error("timed out"));
            } else {
                setTimeout(poll, 150);
            }
        })();
    });
}


// Share of the city's area that is buildable (isLand), sampled.
function cityBuildableShare() {

    const polygon =
        getBoundaryPolygonPoints(200).map(p => [p.x, p.y]);

    if (polygon.length < 3) {
        return 0;
    }

    const [x0, x1] = d3.extent(polygon, p => p[0]);
    const [y0, y1] = d3.extent(polygon, p => p[1]);

    const steps = 40;
    let inside = 0;
    let land = 0;

    for (let i = 0; i < steps; i++) {
        for (let j = 0; j < steps; j++) {

            const x = x0 + (x1 - x0) * (i + 0.5) / steps;
            const y = y0 + (y1 - y0) * (j + 0.5) / steps;

            if (d3.polygonContains(polygon, [x, y])) {
                inside++;
                land += isLand(x, y) ? 1 : 0;
            }
        }
    }

    return inside ? land / inside : 0;
}


// One full build of a candidate, as if the buttons were pressed.
async function buildAreaCandidate(c, outline) {

    latInput.value = c.lat.toFixed(6);
    lonInput.value = c.lon.toFixed(6);
    distInput.value = Math.round(c.radius);

    await loadTerrainFromControls();

    // A failed terrain load never starts land cover.
    if (landCoverNote.textContent === "Not loaded yet.") {
        throw new Error(`terrain did not load (${status.textContent})`);
    }

    // The first build of a region can download it (minutes).
    await areaWait(() => /^(Loaded|Failed)/.test(landCoverNote.textContent), 15 * 60e3);

    const f = WORLD_WIDTH / outline.world;

    boundaryPoints = outline.points.map(p => ({ x: p.x * f, y: p.y * f }));

    closeCity();
    draw();

    const buildable = cityBuildableShare();

    startRelaxation(Math.max(1, Number(relaxIterationsSlider.value) || 1));
    await areaWait(() => !relaxing, 10 * 60e3);

    placeFacilities();
    startOptimization(Math.max(1, Number(epochsSlider.value) || 1));
    await areaWait(() => !optimizing, 10 * 60e3);

    urquhartToggle.checked = true;
    invalidateRoadNetwork();
    draw();
    runRoadSimplification();

    if (!simplifyRun) {
        throw new Error(`no road network (${status.textContent})`);
    }

    await areaWait(() => simplifyRun === null, 15 * 60e3);

    const q = roadNetwork && roadNetwork.quality;

    if (!q) {
        throw new Error("the run produced no score");
    }

    return {
        Q: q.Q,
        structural: q.structural,
        nc: q.nc,
        rs: q.rs,
        bb: q.bb,
        buildable,
        landCover: !landCoverNote.textContent.startsWith("Failed")
    };
}


function summariseAreaCandidate(r) {

    const runs = r.runs;

    if (!runs.length) {
        return;
    }

    const mean = key => d3.mean(runs, x => x[key]);

    r.Q = mean("Q");
    r.spread = (d3.max(runs, x => x.Q) - d3.min(runs, x => x.Q)) / 2;
    r.structural = mean("structural");
    r.nc = mean("nc");
    r.rs = mean("rs");
    r.bb = mean("bb");
    r.buildable = mean("buildable");
    r.eligible = r.buildable >= AREA_MIN_BUILDABLE;
}


function bestAreaCandidate(results) {

    const eligible = results.filter(r => r.runs.length && r.eligible);

    return eligible.length ? eligible.reduce((a, b) => (b.Q > a.Q ? b : a)) : null;
}


function renderAreaResults(results, best) {

    const el = areaSearchResults;

    el.textContent = "";

    if (!results.length) {
        return;
    }

    const table = document.createElement("table");
    const head = table.createTHead().insertRow();

    for (const h of ["", "Where", "Radius", "Q", "Buildable"]) {
        const th = document.createElement("th");
        th.textContent = h;
        head.appendChild(th);
    }

    const body = table.createTBody();

    const sorted = results.slice().sort((a, b) =>
        (b.runs.length && b.eligible) - (a.runs.length && a.eligible) ||
        (b.Q ?? -Infinity) - (a.Q ?? -Infinity));

    for (const r of sorted) {

        const row = body.insertRow();

        row.className = "clickable" + (r === best ? " best" : "");
        row.title =
            `${r.lat.toFixed(4)}, ${r.lon.toFixed(4)} ±${Math.round(r.radius)} m · ` +
            (r.runs.length
                ? `structure ${r.structural.toFixed(3)} · BB ${r.bb.toFixed(2)} · ` +
                  `${r.runs.length} run${r.runs.length === 1 ? "" : "s"}` +
                  (r.eligible ? "" : " · mostly unbuildable, not chosen") +
                  ` · click to load this area`
                : r.error || "not built yet");

        row.onclick = () => {
            if (areaSearch) {
                return;
            }
            latInput.value = r.lat.toFixed(6);
            lonInput.value = r.lon.toFixed(6);
            distInput.value = Math.round(r.radius);
            loadTerrainFromControls();
        };

        const cells = [
            r === best ? "★" : "",
            r.label,
            `${Math.round(r.radius)} m`,
            r.runs.length
                ? `${r.Q.toFixed(3)} ±${r.spread.toFixed(3)}`
                : r.error ? "failed" : "…",
            r.runs.length ? `${Math.round(100 * r.buildable)}%` : ""
        ];

        cells.forEach(text => {
            row.insertCell().textContent = text;
        });
    }

    el.appendChild(table);
}


// What the metrics page shows ("Area search" tab).
function areaSearchReport(search, results, status) {

    const best = bestAreaCandidate(results);

    return {
        id: search.id,
        startedAt: search.startedAt,
        finishedAt: status === "running" ? null : new Date().toISOString(),
        status,
        origin: search.origin,
        outline: search.outline,
        settings: {
            grid: Number(sizeSelect.value),
            budget: Number(reductionSlider.value) / 100,
            runs: AREA_RUNS,
            radiusFactors: AREA_RADIUS_FACTORS.slice(),
            shift: AREA_SHIFT,
            minBuildable: AREA_MIN_BUILDABLE,
            planned: AREA_RADIUS_FACTORS.length + AREA_DIRECTIONS.length
        },
        best: best ? results.indexOf(best) : null,
        candidates: results.map(r => ({
            label: r.label,
            lat: r.lat,
            lon: r.lon,
            radius: r.radius,
            runs: r.runs,
            Q: r.Q ?? null,
            spread: r.spread ?? null,
            structural: r.structural ?? null,
            nc: r.nc ?? null,
            rs: r.rs ?? null,
            bb: r.bb ?? null,
            buildable: r.buildable ?? null,
            eligible: !!r.eligible,
            error: r.error
        }))
    };
}


async function runAreaSearch() {

    // Second press = stop.
    if (areaSearch) {
        areaSearch.cancelled = true;
        stopRelaxation();
        stopOptimization();
        stopSimplification();
        return;
    }

    const lat0 = Number(latInput.value);
    const lon0 = Number(lonInput.value);
    const r0 = Number(distInput.value);

    if (!Number.isFinite(lat0) || !Number.isFinite(lon0) || !(r0 >= 100)) {
        status.textContent = "Enter a location and a radius of at least 100 m first.";
        return;
    }

    // The city outline in map pixels: the drawn one, else a default.
    const outline =
        boundaryPoints.length >= 3
            ? { world: WORLD_WIDTH, points: boundaryPoints.map(p => ({ x: p.x, y: p.y })) }
            : { world: 512, points: AREA_DEFAULT_OUTLINE.map(([x, y]) => ({ x, y })) };

    const search = areaSearch = {
        cancelled: false,
        id: Date.now(),
        startedAt: new Date().toISOString(),
        origin: { lat: lat0, lon: lon0, radius: r0 },
        outline: boundaryPoints.length >= 3 ? "yours" : "default"
    };
    const results = [];
    const t0 = performance.now();

    areaSearchBtn.textContent = "Stop search";

    logStep(
        `Area search: ${lat0.toFixed(4)}, ${lon0.toFixed(4)} ±${Math.round(r0)} m, ` +
        `${AREA_RADIUS_FACTORS.length} radii then ${AREA_DIRECTIONS.length} centres, ` +
        `${AREA_RUNS} runs each, ${boundaryPoints.length >= 3 ? "your" : "a default"} city outline.`
    );

    async function evaluate(c) {

        const r = { ...c, runs: [], error: null };

        results.push(r);
        renderAreaResults(results, null);

        for (let i = 0; i < AREA_RUNS; i++) {

            status.textContent =
                `Area search ${results.length}/${AREA_RADIUS_FACTORS.length + AREA_DIRECTIONS.length}: ` +
                `${c.label}, ${Math.round(c.radius)} m, run ${i + 1}/${AREA_RUNS}...`;

            try {
                r.runs.push(await buildAreaCandidate(c, outline));
            } catch (err) {
                if (search.cancelled) {
                    throw err;
                }
                r.error = err.message;
                break;
            }
        }

        summariseAreaCandidate(r);
        renderAreaResults(results, bestAreaCandidate(results));
        metricsFeed.areaSearch(areaSearchReport(search, results, "running"));

        logStep(
            r.runs.length
                ? `Area search: ${c.label}, ${Math.round(c.radius)} m → Q ` +
                  `${r.Q.toFixed(3)} ±${r.spread.toFixed(3)}, structure ` +
                  `${r.structural.toFixed(3)}, ${Math.round(100 * r.buildable)}% buildable` +
                  (r.eligible ? "." : " (mostly unbuildable, not chosen).")
                : `Area search: ${c.label}, ${Math.round(c.radius)} m failed: ${r.error}.`
        );
    }

    try {

        for (const f of AREA_RADIUS_FACTORS) {
            await evaluate({ lat: lat0, lon: lon0, radius: r0 * f, label: "centre" });
        }

        const bestRadius = (bestAreaCandidate(results) || { radius: r0 }).radius;
        const shift = AREA_SHIFT * bestRadius;
        const metresPerDegree = 111320;

        for (const [name, dx, dy] of AREA_DIRECTIONS) {

            const unit = Math.hypot(dx, dy);

            await evaluate({
                lat: lat0 + (dy / unit) * shift / metresPerDegree,
                lon: lon0 + (dx / unit) * shift / (metresPerDegree * Math.cos(lat0 * Math.PI / 180)),
                radius: bestRadius,
                label: `${name} ${Math.round(shift)} m`
            });
        }

        const best = bestAreaCandidate(results);

        if (!best) {
            logStep("Area search: no candidate was mostly buildable; nothing chosen.");
            status.textContent = "Area search found no buildable candidate.";
            metricsFeed.areaSearch(areaSearchReport(search, results, "done"));
            return;
        }

        logStep(
            `Area search done in ${((performance.now() - t0) / 60e3).toFixed(1)} min. Best: ` +
            `${best.label} → ${best.lat.toFixed(4)}, ${best.lon.toFixed(4)} ±` +
            `${Math.round(best.radius)} m, Q ${best.Q.toFixed(3)} ±${best.spread.toFixed(3)}. ` +
            `Building it once more.`
        );

        // The search itself is over; the rebuild only shows the result.
        search.done = true;
        metricsFeed.areaSearch(areaSearchReport(search, results, "done"));

        await buildAreaCandidate(best, outline);

        status.textContent =
            `Best area: ${best.lat.toFixed(4)}, ${best.lon.toFixed(4)} ±${Math.round(best.radius)} m ` +
            `(mean Q ${best.Q.toFixed(3)} over ${best.runs.length} runs).`;

    } catch (err) {

        logStep(
            search.cancelled
                ? "Area search stopped."
                : `Area search failed: ${err.message}`
        );

        if (!search.done) {
            metricsFeed.areaSearch(areaSearchReport(search, results, search.cancelled ? "stopped" : "failed"));
        }

    } finally {

        areaSearch = null;
        areaSearchBtn.textContent = "Find best centre & radius";
        renderAreaResults(results, bestAreaCandidate(results));
    }
}


areaSearchBtn.addEventListener("click", runAreaSearch);
