// fetch-stations.mjs
// ---------------------------------------------------------------------------
// Copies the last 7 days of hourly readings from weather stations that are NOT
// in the NWS feed into data/stations.json, so the dashboard can graph them:
//   Peak 3          from CNFAIC's station page   https://www.cnfaic.org/wx/wx_site.php?site=peak3
//   Alyeska Summit, Top of Max's and Alyeska Mid
//                   from Alyeska's station pages  https://wxstns.net/wxstns/aknet/ALYESKA.html
//
// Why this exists: neither website lets other web pages read its data from a
// browser (the same CORS rule as the avalanche observations). A program on a
// server isn't a browser, so it can. GitHub runs this every 30 minutes (see
// .github/workflows/observations.yml) and the dashboard reads the copy.
//
// The Alyeska pages only show the last 24 hours, so each run ADDS the new hours
// to the copy already saved and drops anything older than 7 days. The week of
// history builds up over the first week the job runs.
//
// If one station can't be read, its old readings are kept and the rest still
// update. Run it yourself with Node.js 18 or newer:   node scripts/fetch-stations.mjs
// ---------------------------------------------------------------------------

import { readFile, writeFile, mkdir } from "node:fs/promises";

const OUT = "data/stations.json";
const DAYS = 7;
const HOUR = 60 * 60 * 1000;                       // one hour in milliseconds
const WXSTNS = "https://wxstns.net/wxstns/aknet/";

// The stations to copy. "key" is the name the dashboard asks for (its "copy" setting).
// For an Alyeska page, "columns" lists what each number after the date and time
// is, left to right, as the page's own column headings say (null = a column we
// don't use, like battery volts or precipitation).
const STATIONS = [
  { key: "peak3", name: "Peak 3", from: "cnfaic", site: "peak3" },
  { key: "alyeska_summit", name: "Alyeska Summit", from: "wxstns", page: "ALYSUM.html",
    columns: ["temp", "wind", "dir", "gust", "rh", null, null] },        // Air Temp, Wind Spd/Dir/Gust, Rel Hum, BATT, Solar
  { key: "alyeska_max", name: "Top of Max's", from: "wxstns", page: "MAX'S_MTN.html",
    columns: ["temp", "wind", "dir", "gust", null, "rh"] },              // Air Temp, Wind Spd/Dir/Gust, BATT, Rel Hum
  { key: "alyeska_mid", name: "Alyeska Mid", from: "wxstns", page: "ALY_MID_HR.html",
    columns: ["temp", null, null, null, null, null, "rh"] },             // Air Temp, H2o 1HR, H2o Since, New Snow, Depth, BATT, Rel Hum
];

// Sensible limits. A value outside them is a sensor error, so it's left blank (null).
// Like a range check in a CRBasic program.
const LIMITS = { temp: [-60, 90], wind: [0, 200], gust: [0, 250], dir: [0, 360], rh: [0, 100] };
function clean(name, v) {
  const x = typeof v === "string" ? Number(v) : v;
  if (typeof x !== "number" || !Number.isFinite(x)) return null;
  const [lo, hi] = LIMITS[name];
  return x >= lo && x <= hi ? x : null;
}

// Alaska clock time -> the real moment, in milliseconds. The pages give local
// time; Alaska is 9 hours behind UTC in winter and 8 in summer. Try both and
// keep the one that reads back as the same Alaska clock time. Date.UTC() also
// handles the pages' "24:00" (midnight at the end of a day).
const akFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/Anchorage", hourCycle: "h23",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
function akWall(ms) {
  const p = Object.fromEntries(akFormat.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}
function akToUtc(y, mo, d, h, mi) {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  for (const off of [9, 8]) if (akWall(wall + off * HOUR) === wall) return wall + off * HOUR;
  return wall + 9 * HOUR;                          // the one hour that doesn't exist each spring
}

async function getText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.text();
}

// An Alyeska page: a text table, newest hour first, like
//   11/27/2026 21:00    26     8    90    17   100 12.60  0.00
async function readWxstns(st) {
  const html = await getText(WXSTNS + encodeURIComponent(st.page));
  const text = html.replace(/<[^>]*>/g, "");     // drop any web formatting tags
  const rows = [];
  for (const line of text.split(/\r?\n/)) {       // the pages end lines with "\r\n" (Windows style)
    const m = line.match(/^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s+(.+)$/);
    if (!m) continue;                              // not a row of readings
    const vals = m[6].trim().split(/\s+/);
    if (vals.length !== st.columns.length) continue;   // a blank cell would shift the columns: skip the row
    const t = akToUtc(+m[3], +m[1], +m[2], +m[4], +m[5]);
    const r = { t: new Date(t).toISOString(), temp: null, wind: null, gust: null, dir: null, rh: null };
    st.columns.forEach((name, i) => { if (name) r[name] = clean(name, vals[i]); });
    rows.push(r);
  }
  if (rows.length === 0) throw new Error(`no readings found on ${st.page}`);
  return rows;
}

// CNFAIC's station data (the same file its station page draws from). It holds about
// a month of hourly readings in lists, one list per measurement, oldest first. The
// last few are blank ("end_null" of them); the last real one is at "ts_end_utc".
async function readCnfaic(st) {
  const j = JSON.parse(await getText(`https://www.cnfaic.org/wx/jsonsp.php?siteid=${st.site}&mobile=false`));
  const ts = j.ts;
  const endIdx = j.num_hours - 1 - (j.end_null || 0);
  const endT = Date.parse(j.ts_end_utc.replace(" ", "T") + ":00Z");
  if (!ts || !Number.isFinite(endT) || endIdx < 0) throw new Error("CNFAIC's file looks different than expected");
  // Check our clock against CNFAIC's own "latest" reading
  if (j.latest && j.latest.airtemp !== null && Number(j.latest.airtemp) !== ts.at_data[endIdx]) {
    console.warn(`Warning: ${st.name}'s newest temperature doesn't line up; times may be off.`);
  }
  const rows = [];
  for (let i = Math.max(0, endIdx - DAYS * 24); i <= endIdx; i++) {
    rows.push({
      t: new Date(endT - (endIdx - i) * HOUR).toISOString(),
      temp: clean("temp", ts.at_data[i]), wind: clean("wind", ts.ws_data[i]), gust: clean("gust", ts.gust_data[i]),
      dir: clean("dir", ts.wdir_num[i]), rh: clean("rh", ts.rh_data[i]),
    });
  }
  return rows;
}

// ---- Main program ----
let old = null;
try { old = JSON.parse(await readFile(OUT, "utf8")); } catch { /* no file yet */ }
const since = Date.now() - DAYS * 24 * HOUR;
const stations = {};
let failures = 0;
for (const st of STATIONS) {
  const before = (old && old.stations && old.stations[st.key] && old.stations[st.key].readings) || [];
  let fresh = [];
  try {
    fresh = st.from === "cnfaic" ? await readCnfaic(st) : await readWxstns(st);
  } catch (e) {
    failures++;
    console.warn(`Couldn't read ${st.name}: ${e.message}. Keeping its old readings.`);
  }
  // Merge old and new by time (a Map holds one reading per time; new ones replace old),
  // drop anything older than 7 days, and sort oldest first.
  const byTime = new Map(before.map(r => [r.t, r]));
  fresh.forEach(r => byTime.set(r.t, r));
  const readings = [...byTime.values()].filter(r => Date.parse(r.t) >= since).sort((a, b) => a.t.localeCompare(b.t));
  stations[st.key] = {
    name: st.name,
    source: st.from === "cnfaic" ? `https://www.cnfaic.org/wx/wx_site.php?site=${st.site}` : WXSTNS + st.page,
    readings,
  };
  console.log(`${st.name}: ${fresh.length} readings read, ${readings.length} kept.`);
}

const data = { source: "CNFAIC and Alyeska Resort weather stations (see scripts/fetch-stations.mjs)", stations };
const same = old && JSON.stringify({ ...old, updated: null }) === JSON.stringify({ ...data, updated: null });
if (same) {
  console.log("No change.");
} else {
  data.updated = new Date().toISOString();
  await mkdir("data", { recursive: true });
  await writeFile(OUT, JSON.stringify(data) + "\n");    // one line: about 4 stations x 168 hours
  console.log(`Saved ${OUT}.`);
}
// Report a problem to GitHub (a red X on the run) only if EVERY station failed
if (failures === STATIONS.length) process.exitCode = 1;
