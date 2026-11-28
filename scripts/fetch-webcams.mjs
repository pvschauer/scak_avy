// fetch-webcams.mjs
// ---------------------------------------------------------------------------
// Saves the newest picture from the webcams that keep no history of their own
// (Alyeska Resort's cameras and Borealis Broadband's Arctic Valley camera) each
// time the GitHub job runs (about every 30 minutes), and keeps the last 24 hours.
// The dashboard plays those pictures as its own "Play loop" for each camera.
//
// Where the pictures go: a separate branch of this repository, "webcam-cache".
// The job replaces that branch with ONE new commit every run (no history), so
// the repository only ever holds about 24 hours of pictures instead of growing
// by ~30 MB a day. The workflow file does the git part; this script only
// updates the folder it's given:
//   node scripts/fetch-webcams.mjs <folder>
// In that folder:
//   index.json            the list of saved pictures for each camera, oldest first
//   cams/<key>/<time>.jpg the pictures, made smaller (1024 pixels wide) to save space
//
// Each camera is asked for one picture per run, the same as one person opening
// its page. A picture that hasn't changed since the last run isn't saved again.
//
// Needs the "sharp" image library (the workflow installs it):
//   npm install --no-save sharp
// ---------------------------------------------------------------------------

import { readFile, writeFile, mkdir, rm, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import sharp from "sharp";

const DIR = process.argv[2] || "webcam-cache";
const KEEP_MS = 24 * 60 * 60 * 1000;             // 24 hours, in milliseconds
const WIDTH = 1024;                               // saved picture width, in pixels

// The cameras. "key" is the name the dashboard asks for (its "cache" setting in
// WX_ZONES in index.html), so keep the two lists matching.
const CAMS = [
  { key: "arctic_valley", url: "https://staticcams.borealisbroadband.net/ArcticValleyCam/MEGA" },
  { key: "aly_topgbx",    url: "https://www.alyeskaresort.com/webcamsfolder/TopGBX.jpg" },
  { key: "aly_max",       url: "https://www.alyeskaresort.com/webcamsfolder/Chair4_4.jpg" },
  { key: "aly_tramupper", url: "https://www.alyeskaresort.com/webcamsfolder/TramUpper.jpg" },
  { key: "aly_northface", url: "https://www.alyeskaresort.com/webcamsfolder/NorthFace.jpg" },
  { key: "aly_denali",    url: "https://www.alyeskaresort.com/webcamsfolder/Mombo.jpg" },
  { key: "aly_base",      url: "https://www.alyeskaresort.com/webcamsfolder/Base6.jpg" },
  { key: "aly_turnagain", url: "https://www.alyeskaresort.com/webcamsfolder/Turnagain.jpg" },
];

// "2026-11-28T17:30:05.123Z" -> "20261128T1730Z" (safe in a file name)
const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 13) + "Z";

async function main() {
  const now = Date.now();
  let index = { cams: {} };
  try { index = JSON.parse(await readFile(`${DIR}/index.json`, "utf8")); } catch { /* first run */ }
  if (!index.cams) index.cams = {};

  let saved = 0;
  for (const cam of CAMS) {
    const frames = (index.cams[cam.key] || []).filter(f => now - Date.parse(f.time) <= KEEP_MS);
    try {
      // "?t=" asks for a fresh copy, not one a cache kept. 20 seconds at most.
      const r = await fetch(`${cam.url}?t=${now}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("answered " + r.status);
      const original = Buffer.from(await r.arrayBuffer());
      // A picture starts with a few fixed bytes (JPEG: FF D8, PNG: 89 50). If this answer
      // doesn't, the site sent something else, such as an error or "are you a robot?" page.
      // Say what it was, so the run's log shows why, and skip this camera this run.
      const isPicture = (original[0] === 0xff && original[1] === 0xd8) || (original[0] === 0x89 && original[1] === 0x50);
      if (!isPicture) {
        const text = original.toString("utf8", 0, 2000);
        const title = (text.match(/<title[^>]*>([^<]*)/i) || [])[1] || text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 120);
        throw new Error(`sent ${r.headers.get("content-type") || "something"}, not a picture: "${title.trim()}"`);
      }
      // A fingerprint of the picture. Same fingerprint as last time = camera hasn't updated.
      const hash = createHash("sha1").update(original).digest("hex").slice(0, 16);
      const last = frames[frames.length - 1];
      if (last && last.hash === hash) {
        console.log(`${cam.key}: no new picture`);
      } else {
        // The picture's own time, if the server says (Last-Modified), else now.
        // A Last-Modified more than a day old or in the future isn't trusted.
        const lm = Date.parse(r.headers.get("last-modified") || "");
        const time = lm && lm <= now + 60000 && now - lm < KEEP_MS ? lm : now;
        const small = await sharp(original)
          .resize({ width: WIDTH, withoutEnlargement: true })
          .jpeg({ quality: 72, mozjpeg: true })
          .toBuffer();
        const file = `cams/${cam.key}/${stamp(time)}.jpg`;
        await mkdir(`${DIR}/cams/${cam.key}`, { recursive: true });
        await writeFile(`${DIR}/${file}`, small);
        if (!frames.some(f => f.file === file)) frames.push({ file, time: new Date(time).toISOString(), hash });
        saved++;
        console.log(`${cam.key}: saved ${file} (${Math.round(original.length / 1024)} KB -> ${Math.round(small.length / 1024)} KB)`);
      }
    } catch (err) {
      console.warn(`${cam.key}: couldn't get a picture (${err.message})`);
    }
    frames.sort((a, b) => a.time.localeCompare(b.time));    // oldest first
    index.cams[cam.key] = frames;
  }

  // Delete pictures that are no longer in the list (older than 24 hours)
  const keep = new Set(Object.values(index.cams).flat().map(f => f.file));
  for (const cam of CAMS) {
    let files = [];
    try { files = await readdir(`${DIR}/cams/${cam.key}`); } catch { continue; }
    for (const name of files) {
      if (!keep.has(`cams/${cam.key}/${name}`)) await rm(`${DIR}/cams/${cam.key}/${name}`);
    }
  }

  index.updated = new Date(now).toISOString();
  await writeFile(`${DIR}/index.json`, JSON.stringify(index) + "\n");
  console.log(`Webcams: ${saved} new pictures; ${keep.size} kept.`);
}

main().catch(err => { console.error(err); process.exitCode = 1; });
