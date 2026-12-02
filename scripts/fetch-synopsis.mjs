// fetch-synopsis.mjs
// ---------------------------------------------------------------------------
// Writes ONE plain-English weather synopsis that combines two NWS Anchorage
// products, and saves it to data/synopsis.json for the dashboard:
//   AVG = Avalanche Weather Guidance (the "Mountain weather summary" on the page)
//   AFD = Area Forecast Discussion (Southcentral short term + long term parts)
//
// How: it sends both texts to Google's Gemini API (free tier) and asks for a
// short summary. Free tier = no charge; if the daily free limit runs out the
// request just fails and the old synopsis stays. Nothing is ever billed unless
// billing is added to the Google account (don't).
//
// To save free requests it only asks Gemini when the AVG or AFD is NEW (their
// "issued" times differ from the ones saved last time). NWS issues each a few
// times a day, so that's only a few requests a day.
//
// The key: Gemini needs an API key (like a password). It lives in a GitHub
// Actions secret named GEMINI_API_KEY, which GitHub passes to this script as an
// "environment variable" (process.env.GEMINI_API_KEY). It never goes in a file
// in this public repository. With no key, the script stops without doing anything.
//
// Run it yourself (Node.js 18 or newer):
//   GEMINI_API_KEY=... node scripts/fetch-synopsis.mjs            -> data/synopsis.json
//   GEMINI_API_KEY=... node scripts/fetch-synopsis.mjs out.json   -> another file (for testing)
//
// Output, data/synopsis.json:
//   { made, model, avgIssued, afdIssued, text }   text = paragraphs separated by blank lines
// ---------------------------------------------------------------------------

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

// process.argv = the words typed after "node"; [2] is the first one after the script name
const OUT = process.argv[2] || "data/synopsis.json";
const KEY = process.env.GEMINI_API_KEY;
// Which Gemini model(s), in order. Paul chose Flash only (Dec 1, 2026): it writes
// tighter synopses than Flash-Lite. The free-tier Flash models are often busy, so
// this tries each name in the list; if all are busy, the old synopsis stays and the
// job tries again on its next run (about every 30-60 min). "gemini-flash-latest" is
// Google's name for its newest Flash, there in case the preview model is retired.
// Set GEMINI_MODEL (comma-separated) to try other models.
const MODELS = (process.env.GEMINI_MODEL || "gemini-3-flash-preview,gemini-flash-latest").split(",");
// How many times to try each model when it's busy. 1 keeps the 30-minute job short;
// the next run tries again anyway.
const TRIES = Number(process.env.GEMINI_TRIES || 1);
const NWS_HEADERS = { "User-Agent": "scak-avy-dashboard", "Accept": "application/geo+json" };

// --- NWS: get the newest AVG or AFD from the Anchorage office (same as the page does) ---
async function getNwsProduct(type) {
  const list = await fetch(`https://api.weather.gov/products/types/${type}/locations/AFC`,
                           { headers: NWS_HEADERS }).then(r => r.json());
  const newest = list["@graph"][0];                     // first in the list = newest
  return await fetch(newest["@id"], { headers: NWS_HEADERS }).then(r => r.json());
}

// AVG: the text after ".DISCUSSION..." up to the first zone table ("...Turnagain Pass...").
// Same rule as the page's Mountain weather summary.
function avgDiscussion(txt) {
  const start = txt.indexOf(".DISCUSSION...");
  if (start < 0) return "";
  const disc = txt.slice(start + ".DISCUSSION...".length);
  const end = disc.search(/\n\.\.\.[A-Z]/);           // next line that starts with "..."
  return (end >= 0 ? disc.slice(0, end) : disc).trim();
}

// AFD: keep the Southcentral short-term section and the long-term section, the
// same two parts the page shows. Sections start with ".TITLE..." and end with "&&".
function afdParts(txt) {
  const keep = [];
  for (const chunk of txt.split("&&")) {
    const m = chunk.match(/^\.([A-Z][\s\S]*?)\.\.\.\s*$/m);   // the ".TITLE..." line
    if (!m) continue;
    const title = m[1].replace(/\s+/g, " ").trim();
    if (/SOUTHCENTRAL/i.test(title) || /LONG TERM/i.test(title)) {
      keep.push(title + ":\n" + chunk.slice(chunk.indexOf(m[0]) + m[0].length).trim());
    }
  }
  return keep.join("\n\n");
}

// The instructions Gemini gets. Kept strict so it sticks to what the NWS wrote.
function buildPrompt(avgText, afdText) {
  // Paul's wording, Dec 1, 2026
  return `You write a short weather synopsis for Southcentral Alaska.

Combine the two National Weather Service texts below into ONE synopsis.
The MOUNTAIN WEATHER SUMMARY is the main source: build the
synopsis around it, and use the AREA FORECAST DISCUSSION only to add detail it lacks
and the outlook for later days.
Rules:
- Use ONLY facts stated in the texts. Never add numbers, places or timing that aren't there.
- Keep the forecasters' numbers and units exactly (snow amounts, snow levels, winds, temperatures).
- Say when things happen (day names, today/tonight), and where, when the texts say.
- If the two texts disagree, say so briefly.
- Plain English. Leave out forecaster jargon unless it matters; if it does, explain it in a few words.
- Do not give avalanche danger ratings or safety advice.
- Format: 2 or 3 short paragraphs of plain prose, in time order. NO bullet points, NO headings,
  NO bold. About 200 words, never more than 250.

MOUNTAIN WEATHER SUMMARY (NWS Avalanche Weather Guidance discussion):
${avgText}

AREA FORECAST DISCUSSION (Southcentral and long-term sections):
${afdText}`;
}

// --- Gemini: send the prompt, get text back ---
// API reference: https://ai.google.dev/api/generate-content
// Busy models sometimes answer 503 ("high demand") or 429 (too many requests) or
// just hang. So each model gets up to TRIES tries, waiting 30 s, 60 s, ... between them.
async function askGemini(prompt) {
  let lastError;
  for (const model of MODELS) {             // try each model in the list, in order
    try {
      return await askModel(model.trim(), prompt);
    } catch (e) {
      console.log(`${model}: ${e.message}`);
      lastError = e;
    }
  }
  throw lastError;
}

async function askModel(model, prompt) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await askGeminiOnce(model, prompt);
    } catch (e) {
      const busy = e.retry || e.name === "TypeError" || e.name === "TimeoutError";  // TypeError = network failure
      if (!busy || attempt >= TRIES) throw e;
      console.log(`Try ${attempt} failed (${e.message}). Waiting ${30 * attempt} s, then trying again.`);
      await new Promise(done => setTimeout(done, 30000 * attempt));   // a pause, like Delay() in CRBasic
    }
  }
}

async function askGeminiOnce(model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },  // key goes in a header, not the URL
    signal: AbortSignal.timeout(90000),         // give up on one try after 90 seconds
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2 },   // low = stick close to the text, less "creative"
    }),
  });
  const body = await res.json();
  if (!res.ok) {
    const err = new Error(`Gemini answered ${res.status}: ${body?.error?.message || "no details"}`);
    err.retry = [429, 500, 503, 504].includes(res.status);   // worth trying again later
    throw err;
  }
  // The answer is in candidates[0].content.parts[].text ("?." = don't crash if a piece is missing)
  const text = (body.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("").trim();
  if (!text) throw new Error("Gemini sent back no text (finishReason: " + body.candidates?.[0]?.finishReason + ")");
  return { text, model: body.modelVersion || model };
}

// --- Main ---
if (!KEY) {
  console.log("::warning::No GEMINI_API_KEY secret, so no synopsis was made.");
  process.exit(0);
}

const [avg, afd] = await Promise.all([getNwsProduct("AVG"), getNwsProduct("AFD")]);

// What's saved from last time (none the first time -> {})
let old = {};
try { old = JSON.parse(await readFile(OUT, "utf8")); } catch { /* first run */ }

if (old.avgIssued === avg.issuanceTime && old.afdIssued === afd.issuanceTime) {
  console.log("AVG and AFD unchanged since the last synopsis. Nothing to do.");
  process.exit(0);
}

const avgText = avgDiscussion(avg.productText);
const afdText = afdParts(afd.productText);
if (!avgText || !afdText) throw new Error("Couldn't find the AVG discussion or the AFD sections.");

const t0 = Date.now();                // to time how long Gemini takes
const { text, model } = await askGemini(buildPrompt(avgText, afdText));
console.log(`Gemini took ${Math.round((Date.now() - t0) / 1000)} seconds.`);

const out = {
  made: new Date().toISOString(),       // when this synopsis was written (UTC)
  model,                                // which Gemini model wrote it
  avgIssued: avg.issuanceTime,          // which AVG and AFD it was made from
  afdIssued: afd.issuanceTime,
  text,
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(out, null, 1) + "\n");
console.log(`Saved ${OUT} (${model}, ${text.split(/\s+/).length} words):\n\n${text}`);
