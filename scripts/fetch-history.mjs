// fetch-history.mjs
// ---------------------------------------------------------------------------
// Copies the avalanche forecast history for the dashboard's four zones into
// data/history.json: for every day of this season and last season, the danger
// rating at each elevation and the avalanche problems. The dashboard's
// "Avalanche history" section (modeled on https://www.cnfaic.org/forecast/turnagain/archives/)
// draws it as icons.
//
// Where it comes from: avalanche.org's public API, the same one the dashboard
// already reads the current forecasts from.
//   List of a center's products, between two dates (has the danger ratings):
//     https://api.avalanche.org/v2/public/products?avalanche_center_id=CNFAIC&date_start=2026-09-01&date_end=2026-11-28
//   One product in full (has the avalanche problems):
//     https://api.avalanche.org/v2/public/product/<id>
//
// Why a copy: the problems are only in each day's full product, so a season
// takes about 500 downloads. That's too many for every page load, so this job
// downloads each product ONCE and keeps it. Each run after the first only
// asks for the last few days' list and downloads what's new or changed.
// Like a CRBasic table that only appends new records.
//
// GitHub runs this every 30 minutes with the station copy (see
// .github/workflows/observations.yml). Run it yourself with Node.js 18 or newer:
//   node scripts/fetch-history.mjs
// ---------------------------------------------------------------------------

import { readFile, writeFile, mkdir } from "node:fs/promises";

const OUT = "data/history.json";
const API = "https://api.avalanche.org/v2/public";
const DAY = 24 * 60 * 60 * 1000;                   // one day in milliseconds

// The dashboard's avalanche zones, by avalanche.org center and zone number
// (the same codes as ZONES in index.html).
const ZONE_IDS = { HPAC: [2152], CNFAIC: [2818, 2815, 2816] };

// Seasons start September 1 (as on CNFAIC's archive page). We keep last season
// too, so the history has something to show early in a new season.
const SEASONS_KEPT = 2;
// Each run re-reads the list from a few days before the newest product it has, to
// catch new products and corrections (a changed "updated_at" time means download again).
const RECHECK_DAYS = 4;
// A short pause between downloads, to go easy on avalanche.org's server.
const PAUSE_MS = 150;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ymd = ms => new Date(ms).toISOString().slice(0, 10);   // -> "2026-11-28"

async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

// The first day of the oldest season we keep, e.g. 2025-09-01 during the 2026-27 season.
function firstSeasonStart(now) {
  const d = new Date(now);
  const startYear = d.getUTCMonth() >= 8 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;   // month 8 = September
  return `${startYear - (SEASONS_KEPT - 1)}-09-01`;
}

// Alaska date of a time, e.g. "2026-11-20" for 6:26 PM on Nov 20 in Alaska.
const akDate = iso => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Anchorage" }).format(new Date(iso));

// The link to one product on the center's own website, e.g.
//   https://www.cnfaic.org/forecast/#/forecast/chugach-state-park/185785
// built from the zone's page address https://www.cnfaic.org/forecast/#/chugach-state-park/
function productUrl(zone, id) {
  if (!zone || typeof zone.url !== "string" || !zone.zone_id) return null;
  const base = zone.url.split("#")[0];             // "https://www.cnfaic.org/forecast/"
  return `${base}#/forecast/${zone.zone_id}/${id}`;
}

async function main() {
  const now = Date.now();
  const seasonStart = firstSeasonStart(now);

  // What we saved last time (or nothing, the first time). The file keeps a list;
  // here we put it in a lookup table by product number ("id").
  let saved = { products: [] };
  try { saved = JSON.parse(await readFile(OUT, "utf8")); } catch { /* first run */ }
  const beforeText = JSON.stringify({ seasonStart: saved.seasonStart, products: saved.products || [] });
  const products = Object.fromEntries((saved.products || []).map(p => [p.id, p]));

  // Drop products older than the seasons we keep
  for (const [id, p] of Object.entries(products)) if (p.date < seasonStart) delete products[id];

  let added = 0, failed = 0;
  for (const [center, zoneIds] of Object.entries(ZONE_IDS)) {
    // Ask for the whole kept period the first time. After that, start a few days
    // before the newest product we already have (so a few days without runs leave no gap).
    const newest = Object.values(products).filter(p => p.center === center)
      .reduce((max, p) => (p.published > max ? p.published : max), "");
    const from = newest ? ymd(Math.max(Date.parse(seasonStart), Date.parse(newest) - RECHECK_DAYS * DAY)) : seasonStart;
    const items = await getJson(`${API}/products?avalanche_center_id=${center}` +
                                `&date_start=${from}&date_end=${ymd(now + DAY)}`);

    for (const item of items) {
      // Only forecasts and summaries (skip the separate weather products)
      if (item.product_type !== "forecast" && item.product_type !== "summary") continue;
      if (item.status && item.status !== "published") continue;
      const zones = (item.forecast_zone || []).filter(z => zoneIds.includes(z.id));
      if (zones.length === 0) continue;            // not one of the dashboard's zones
      const old = products[item.id];
      if (old && old.updated === item.updated_at) continue;   // already have this version

      // Download the full product for its avalanche problems
      let full;
      try {
        full = await getJson(`${API}/product/${item.id}`);
        await sleep(PAUSE_MS);
      } catch (err) {
        console.warn(`Couldn't read product ${item.id}: ${err.message}`);
        failed++;
        continue;
      }
      const today = (full.danger || item.danger || []).find(d => d.valid_day === "current");
      const level = n => (Number(n) >= 1 && Number(n) <= 5 ? Math.round(Number(n)) : 0);   // 0 = no rating
      products[item.id] = {
        id: item.id,
        center,
        type: item.product_type,
        published: item.published_time,
        updated: item.updated_at,
        date: akDate(item.published_time),
        // Danger [upper, middle, lower]; 0 = no rating
        danger: today ? [level(today.upper), level(today.middle), level(today.lower)] : [0, 0, 0],
        // Problems in order (primary first): name and icon address
        problems: (full.forecast_avalanche_problems || [])
          .slice()
          .sort((a, b) => (a.rank || 99) - (b.rank || 99))
          .map(p => ({ name: p.name || "", icon: typeof p.icon === "string" ? p.icon : "" })),
        // Which of the dashboard's zones it covers, each with its link
        zones: Object.fromEntries(zones.map(z => [z.id, productUrl(z, item.id)])),
      };
      added++;
    }
  }

  // Save as a list, newest first
  const list = Object.values(products).sort((a, b) => b.published.localeCompare(a.published));
  await mkdir("data", { recursive: true });
  const body = { seasonStart, products: list };
  // Write only when something changed, so the job doesn't save a new commit every run
  if (JSON.stringify(body) !== beforeText) {
    await writeFile(OUT, JSON.stringify({ updated: new Date(now).toISOString(), ...body }) + "\n");
  }
  console.log(`History: ${list.length} products kept, ${added} downloaded, ${failed} failed.`);
  if (failed && !added) process.exitCode = 1;     // shows as a warning on the run in the Actions tab
}

main().catch(err => { console.error(err); process.exitCode = 1; });
