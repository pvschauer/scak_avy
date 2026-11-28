// fetch-observations.mjs
// ---------------------------------------------------------------------------
// Copies the last 7 days of avalanche observations for the dashboard's zones
// from the avalanche.org observations API into data/observations.json.
//
// Why this exists: avalanche.org only lets the avalanche centers' own websites
// read observations from inside a web browser (a browser rule called CORS).
// A program running on a server isn't a browser, so it can read them. GitHub
// runs this script every 30 minutes (see .github/workflows/observations.yml),
// and the dashboard then reads the copy saved in this repository.
//
// It only keeps what the dashboard shows, so the file stays small.
// Run it yourself with Node.js 18 or newer:   node scripts/fetch-observations.mjs
// (Like a CRBasic program, it runs top to bottom; "async"/"await" just means
//  "wait here for the internet to answer".)
// ---------------------------------------------------------------------------

import { readFile, writeFile, mkdir } from "node:fs/promises";

const API = "https://api.avalanche.org/obs/v1/public";
const OUT = "data/observations.json";
const DAYS = 7;

// The forecast zones the dashboard shows, by avalanche center.
// These are the same zone numbers the avalanche cards at the top of the page use.
const ZONES = [
  { center: "HPAC",   zoneId: "2152", label: "Hatcher Pass" },
  { center: "CNFAIC", zoneId: "2818", label: "Front Range (Chugach State Park)" },
  { center: "CNFAIC", zoneId: "2815", label: "Turnagain Pass & Girdwood" },
  { center: "CNFAIC", zoneId: "2816", label: "Summit Lake" },
];
const CENTERS = [...new Set(ZONES.map(z => z.center))];   // ["HPAC", "CNFAIC"], no repeats

// Today's date in Alaska as "YYYY-MM-DD", and the date (DAYS - 1) days before it.
// "en-CA" happens to write dates as YYYY-MM-DD, which is what the API wants.
function akDate(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Anchorage" }).format(new Date(ms));
}
const today = akDate(Date.now());
const firstDay = akDate(Date.now() - (DAYS - 1) * 24 * 60 * 60 * 1000);

async function getJson(url) {
  const r = await fetch(url, { headers: { "Accept": "application/json" } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

// Every observation for one center in the date range. The API answers in pages
// of up to 100, so keep asking for the next page until there isn't one.
async function getCenterObs(center) {
  const all = [];
  for (let page = 1; page <= 10; page++) {         // 10 pages = 1,000 obs, far more than a week has
    const url = `${API}/observation/list/?start_date[gte]=${firstDay}&start_date[lte]=${today}` +
                `&page=${page}&page_size=100&sort_by=start_date&sort_order=desc&center_id=${center}`;
    const json = await getJson(url);
    all.push(...(json.results || []));
    if (!json.next_url) break;
  }
  return all;
}

// The outline of each zone, for the map. Coordinates are rounded to 4 decimal
// places (about 10 m), which is plenty for an outline and makes the file smaller.
// Outlines are GeoJSON (a standard way to write map shapes). Most are one shape
// with "coordinates"; Hatcher Pass is a "GeometryCollection", a bundle of shapes
// listed under "geometries", so roundGeom handles both.
async function getZoneOutlines(center) {
  const zones = await getJson(`${API}/obs_zone/combined_zones/?center_id=${center}`);
  const round = c => (typeof c[0] === "number" ? c.map(n => Math.round(n * 1e4) / 1e4) : c.map(round));
  const roundGeom = g => (g.geometries
    ? { type: g.type, geometries: g.geometries.map(roundGeom) }
    : { type: g.type, coordinates: round(g.coordinates) });
  return zones
    .filter(z => z.geom && ZONES.some(w => w.zoneId === String(z.zone_id)))
    .map(z => ({ zoneId: String(z.zone_id), name: z.name, geom: roundGeom(z.geom) }));
}

// Keep only text (never null), so the page doesn't have to check.
const text = v => (typeof v === "string" ? v.trim() : "");

// Turn one observation from the API into the smaller form the dashboard uses.
function trim(o) {
  const inst = o.instability || {};
  const adv = o.advanced_fields || {};
  return {
    id: o.id,
    center: String(o.zone_center_id || o.center_id || "").toUpperCase(),
    zoneId: String(o.zone_id),
    date: o.start_date,                            // the day of the observation, "YYYY-MM-DD"
    submitted: o.created_at,
    observerType: text(o.observer_type),           // "public", "observer", "forecaster", ...
    name: o.show_name ? text(o.name) : "",
    organization: text(o.organization),
    activity: Array.isArray(o.activity) ? o.activity : [],
    location: text(o.location_name),
    point: o.location_point && typeof o.location_point.lat === "number"
      ? { lat: o.location_point.lat, lng: o.location_point.lng } : null,
    summary: text(o.observation_summary),          // may contain simple HTML (<p>, <br>)
    route: text(o.route),
    flags: {
      avalanchesObserved: !!inst.avalanches_observed,
      avalanchesTriggered: !!inst.avalanches_triggered,
      avalanchesCaught: !!inst.avalanches_caught,
      cracking: !!inst.cracking,
      crackingDescription: text(inst.cracking_description),
      collapsing: !!inst.collapsing,
      collapsingDescription: text(inst.collapsing_description),
    },
    instabilitySummary: text(o.instability_summary),
    avalancheSummary: text(o.avalanches_summary),
    weatherSummary: text(adv.weather_summary),
    snowpackSummary: text(adv.snowpack_summary),
    bottomLine: text(adv.bottom_line),
    avalanches: (o.avalanches || []).map(a => ({
      location: text(a.location_name),
      date: a.date || a.obs_date || "",
      aspect: text(a.aspect),
      elevation: typeof a.elevation === "number" ? a.elevation : null,
      size: text(a.d_size),                        // destructive size, e.g. "2" = D2
      trigger: text(a.trigger),                    // e.g. "N" = natural
      number: typeof a.number === "number" ? a.number : null,
    })),
    photos: (o.media || [])
      .filter(m => m.type === "image" && m.url && m.url.thumbnail)
      .map(m => ({ thumb: m.url.thumbnail, large: m.url.large || m.url.original, caption: text(m.caption) })),
  };
}

// ---- Main program ----
const observations = [];
const outlines = [];
for (const center of CENTERS) {
  const obs = await getCenterObs(center);
  for (const o of obs) {
    if (o.status && o.status !== "published") continue;              // skip anything not published
    if (!ZONES.some(z => z.zoneId === String(o.zone_id))) continue;  // a zone the dashboard doesn't show
    observations.push(trim(o));
  }
  outlines.push(...await getZoneOutlines(center));
}
// Newest first: by observation date, then by when it was submitted
observations.sort((a, b) => (b.date + b.submitted).localeCompare(a.date + a.submitted));

const data = {
  source: "https://api.avalanche.org/obs/v1/public (CNFAIC and HPAC observations)",
  from: firstDay,
  to: today,
  zones: ZONES.map(z => ({ ...z, outline: (outlines.find(o => o.zoneId === z.zoneId) || {}).geom || null })),
  observations,
};

// Only save when something changed, so the repository only gets a new commit
// when there's a new or edited observation (or a day drops off the end).
let old = null;
try { old = JSON.parse(await readFile(OUT, "utf8")); } catch { /* no file yet */ }
const same = old && JSON.stringify({ ...old, updated: null }) === JSON.stringify({ ...data, updated: null });
if (same) {
  console.log(`No change: ${observations.length} observations from ${firstDay} to ${today}.`);
} else {
  data.updated = new Date().toISOString();         // when this copy was made
  await mkdir("data", { recursive: true });
  await writeFile(OUT, JSON.stringify(data, null, 1) + "\n");
  console.log(`Saved ${observations.length} observations from ${firstDay} to ${today} to ${OUT}.`);
}
