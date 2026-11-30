// fetch-maps.mjs
// ---------------------------------------------------------------------------
// Saves a copy of the dashboard's surface maps, each with the time it's for, so
// the page can show "Analysis: Sun, Nov 29, 3:00 PM" above each map.
//
// Why a copy: NOAA keeps these maps at fixed addresses (the newest map replaces
// the old one under the same name), and its servers don't let other web pages
// read when a map was made. A program on a server can read that ("Last-Modified"),
// so the free GitHub job runs this script about once an hour, and the page shows
// the copy and its time, which always match.
//
// The maps (checked against the times printed on them, Nov 30, 2026):
//   opc     North Pacific surface analysis (NOAA Ocean Prediction Center), every
//           6 hours (00, 06, 12, 18 UTC), posted about 2.5 hours after its time.
//   PYCA00, PYCA01, PYCA02, PYCA03  NWS Anchorage's Alaska analyses for 00, 06, 12
//           and 18 UTC (the tabs on https://www.weather.gov/afc/surface). Each file
//           holds the newest map for its hour, posted 2.5 to 4 hours after it.
//   PPBE00  24-hour forecast from the 00 UTC run (posted about 6:30 UTC)
//   PWBI99  48-hour forecast from the 12 UTC run (posted about 18:00 UTC)
//   PWBM99  96-hour forecast from the 12 UTC run (posted about 15:30 UTC)
//   The forecasts seem to be made once a day, from those runs.
//
// Where they go: the same "webcam-cache" branch as the webcam pictures (see
// fetch-webcams.mjs), which the job replaces every run, so they never pile up.
//   node scripts/fetch-maps.mjs <folder>
// In that folder:
//   maps/index.json                 each map's file name and time
//   maps/<name>_<YYYYMMDDHH>Z.gif   the maps. The time in the name means the page
//                                   never shows one map with another map's time.
//
// Each map is asked for once per run, and only downloaded if NOAA has a newer one
// ("If-Modified-Since": the server answers "304, not changed" otherwise).
// Needs only Node.js 18 or newer (no extra libraries).
// ---------------------------------------------------------------------------

import { readFile, writeFile, mkdir, readdir, rm, access } from "node:fs/promises";

const DIR = (process.argv[2] || "webcam-cache") + "/maps";
const HOUR = 60 * 60 * 1000;                       // one hour in milliseconds
const FAX = "https://tgftp.nws.noaa.gov/fax/";

// kind "every6h"  = an analysis made every 6 hours (its time: the 6-hour mark before it was posted)
// kind "analysis" = an analysis always for the same UTC hour ("hour")
// kind "forecast" = a forecast "lead" hours ahead, from the model run at "runHour" UTC
const MAPS = [
  { key: "opc",    url: "https://ocean.weather.gov/shtml/P_full_00hrsfc.gif", kind: "every6h" },
  { key: "PYCA00", url: FAX + "PYCA00.gif", kind: "analysis", hour: 0 },
  { key: "PYCA01", url: FAX + "PYCA01.gif", kind: "analysis", hour: 6 },
  { key: "PYCA02", url: FAX + "PYCA02.gif", kind: "analysis", hour: 12 },
  { key: "PYCA03", url: FAX + "PYCA03.gif", kind: "analysis", hour: 18 },
  { key: "PPBE00", url: FAX + "PPBE00.gif", kind: "forecast", runHour: 0,  lead: 24 },
  { key: "PWBI99", url: FAX + "PWBI99.gif", kind: "forecast", runHour: 12, lead: 48 },
  { key: "PWBM99", url: FAX + "PWBM99.gif", kind: "forecast", runHour: 12, lead: 96 },
];

// The newest time at or before "ms" whose UTC hour is "hour".
// E.g. hour 6 and Nov 30 02:30 UTC -> Nov 29 06:00 UTC.
function latestAtHour(ms, hour) {
  const d = new Date(ms);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour);
  if (t > ms) t -= 24 * HOUR;                      // not yet today, so it's yesterday's
  return t;
}

// The time a map is for, worked out from when NOAA posted it ("made", in ms).
// "- HOUR" = no map is posted within an hour of its own time, so this keeps a map
// posted right after a 6-hour mark from being given that newer mark.
function validTime(map, made) {
  if (map.kind === "every6h") return Math.floor((made - HOUR) / (6 * HOUR)) * 6 * HOUR;
  if (map.kind === "analysis") return latestAtHour(made, map.hour);
  return latestAtHour(made - HOUR, map.runHour) + map.lead * HOUR;   // forecast: run time + lead
}

// "2026-11-30T00:00:00.000Z" -> "2026113000Z" (safe in a file name)
const stamp = ms => new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 10) + "Z";
const exists = path => access(path).then(() => true, () => false);

async function main() {
  await mkdir(DIR, { recursive: true });
  let old = {};
  try { old = JSON.parse(await readFile(`${DIR}/index.json`, "utf8")).maps || {}; } catch { /* first run */ }

  const maps = {};
  let saved = 0;
  for (const map of MAPS) {
    const prev = old[map.key];
    const havePrev = prev && prev.file && await exists(`${DIR}/${prev.file}`);
    try {
      const headers = havePrev ? { "If-Modified-Since": new Date(prev.made).toUTCString() } : {};
      const r = await fetch(map.url, { headers, signal: AbortSignal.timeout(30000) });
      if (r.status === 304 && havePrev) {          // not changed since last time
        maps[map.key] = prev;
        console.log(`${map.key}: no new map`);
        continue;
      }
      if (!r.ok) throw new Error("answered " + r.status);
      const made = Date.parse(r.headers.get("last-modified") || "");
      if (!made) throw new Error("no Last-Modified time");
      const body = Buffer.from(await r.arrayBuffer());
      if (body.toString("latin1", 0, 4) !== "GIF8") throw new Error("not a GIF picture");   // every GIF starts with "GIF8"
      const valid = validTime(map, made);
      const file = `${map.key}_${stamp(valid)}.gif`;
      await writeFile(`${DIR}/${file}`, body);
      maps[map.key] = { file, valid: new Date(valid).toISOString(), made: new Date(made).toISOString(),
                        ...(map.lead ? { lead: map.lead } : {}) };
      saved++;
      console.log(`${map.key}: saved ${file} (${Math.round(body.length / 1024)} KB, posted ${new Date(made).toISOString()})`);
    } catch (err) {
      console.warn(`${map.key}: couldn't get the map (${err.message})`);
      if (havePrev) maps[map.key] = prev;          // keep showing the last one we had
    }
  }

  // Delete map files that are no longer listed
  const keep = new Set(Object.values(maps).map(m => m.file));
  for (const name of await readdir(DIR)) {
    if (name.endsWith(".gif") && !keep.has(name)) await rm(`${DIR}/${name}`);
  }
  await writeFile(`${DIR}/index.json`, JSON.stringify({ updated: new Date().toISOString(), maps }) + "\n");
  console.log(`Surface maps: ${saved} new, ${keep.size} kept.`);
}

main().catch(err => { console.error(err); process.exitCode = 1; });
