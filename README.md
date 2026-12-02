# Southcentral Alaska Avalanche Dashboard

One web page that pulls together avalanche and weather information for backcountry
skiing in Southcentral Alaska: Hatcher Pass, the Front Range (Chugach State Park),
Turnagain Pass & Girdwood, and Summit Lake. The zone weather section treats Girdwood and
Turnagain Pass as separate zones.

Everything the page shows is built by `index.html`. Most of it is fetched live in your
browser each time the page opens:

- Avalanche danger, problems and bottom line from the
  [Chugach Avalanche Center (CNFAIC)](https://www.cnfaic.org) and the
  [Hatcher Pass Avalanche Center (HPAC)](https://hpavalanche.org), through the avalanche.org public API.
  Each card shows when the forecast was issued and when it expires at the top, in red once
  it has expired. At the bottom of the page, the "Avalanche forecast" cards have the rest of
  each forecast: danger by elevation as a picture (band names typed into `ZONES`), and for each
  avalanche problem an aspect/elevation rose, likelihood and size scales drawn from the
  forecast's numbers, the forecasters' discussion (with any photo), their general discussion,
  and weather.
- Avalanche forecast history (bottom of the page, modeled on
  [CNFAIC's archive page](https://www.cnfaic.org/forecast/turnagain/archives/)): every day of this
  season or last season, one column per zone, with a danger triangle (top = upper elevations) and
  the avalanche problem icons. Tap a day to open that day's forecast. It comes from the copy below.
- Weather synopsis: one AI-written summary (Google Gemini Flash, free tier) of the two NWS texts
  below, built around the mountain weather summary. It comes from the copy below.
- NWS Anchorage Area Forecast Discussion and Avalanche Weather Guidance (mountain forecast
  by elevation band, with 48-hour new snow and water totals)
- Weather terms: a search bar at the bottom of each of those two discussions.
  Type a word (for example "occluded front") to see what it means in plain words, with a link
  to the NWS or American Meteorological Society glossary entry it's based on (111 terms).
  A word that isn't in the list gets a link to search the NWS glossary.
- Weather station readings: a current conditions table, then a week of temperature,
  humidity, wind (sustained speed solid, gusts dashed, on one graph) and wind direction graphs with all of a zone's stations on the same
  charts (like the SNOTEL charts), plus a wind rose per station (past 24 hours or 7 days).
  Pointing at one chart shows the readings at that time on all of the zone's station charts
  (the SNOTEL charts do the same among themselves).
  Drag across a chart to zoom in on that stretch of the week (all of the zone's station charts
  zoom together; the SNOTEL charts zoom together on their own). Once zoomed, drag sideways to
  slide back and forth. "⌂ Home (week)" above the charts, or a double-click, goes back to the
  whole week. On a phone, sideways finger drags zoom and slide, and up/down still scrolls the page.
  Most stations come from NWS. Peak 3 (CNFAIC) and Alyeska's Summit, Max's and Mid stations
  aren't in the NWS feed, so they come from the copy described below. Glen Alps is hidden
  until you tick its box above the Front Range table.
- GOES-West GeoColor and infrared satellite loops (NOAA/NESDIS STAR) and the 300, 500 and
  850 mb upper-air maps (University of Washington). The upper-air maps start on the newest map;
  press Play loop for the last 24 hours, or Back / Forward to step one map (3 hours) at a time. Above them, a blocking check: whether the 500 mb
  flow is blocked anywhere from Kamchatka to western Canada right now (newest GFS analysis)
  and when each block was first seen (copied by the job below), plus a picture guide to blocking patterns.
- Snow forecast maps (below the upper-air maps): NWS Anchorage's day 1 and day 2 snow
  amount maps for the avalanche areas, live from the
  [NWS Anchorage avalanche weather page](https://www.weather.gov/afc/avalancheweather).
  Each map prints its 24-hour period and issue time in Alaska time.
- Surface maps: NOAA's North Pacific analysis and NWS Anchorage's Alaska analyses and
  forecasts, live from NOAA. Each map prints its time in Zulu; the line above it says how
  to convert, e.g. "Alaska time (AKST) = Zulu − 9 hours" (AKDT and 8 hours in summer,
  picked automatically).
- Webcams from CNFAIC and the [Alaska DOT&PF road weather site](https://roadweather.alaska.gov),
  each with a picture loop (CNFAIC: last 6 hours; DOT: last 12 hours, one picture per hour).
  Tap a DOT picture to step through every camera view at that site. Alyeska Resort's
  webcams and Borealis Broadband's Arctic Valley camera show the newest picture; they keep
  no history, so the GitHub job below saves a picture from each about every 30 minutes and
  their Play loop shows the last 24 hours of those.
- SNOTEL snow depth, SWE (snow water equivalent) and temperature charts from USDA NRCS (past 7 days, hourly)
- Avalanche observations: buttons that open CNFAIC's and HPAC's observation pages on the
  past week. (avalanche.org's observations API only serves the centers' own websites, so
  the page can't show them itself. An earlier version with its own map and per-zone cards
  was removed on Nov 29, 2026; it's in the history at commit afc105f.)

## The free GitHub job

Some sources don't let other web pages read their data from a browser: CNFAIC's Peak 3
station and Alyeska's station pages, and the full avalanche forecasts are too many to
download on every visit. A program on a server
can read them, so a free GitHub Actions job
([.github/workflows/observations.yml](.github/workflows/observations.yml)) runs every
30 minutes, runs the scripts in [scripts/](scripts/), and saves what they read in
[data/](data/):

- `data/history.json`: this season's and last season's avalanche forecasts for the four zones
  (date, danger by elevation, problems, link), from avalanche.org's public API
  ([scripts/fetch-history.mjs](scripts/fetch-history.mjs)). The first run downloaded every
  forecast once; later runs only download new or changed ones.
- `data/stations.json`: a week of hourly readings from Peak 3 and Alyeska's Summit, Max's
  and Mid stations. Alyeska's pages only show 24 hours, so their week builds up over the
  first week the job runs.
- `data/blocking.json`: the Tibaldi-Molteni (1990) blocking index
  (https://doi.org/10.3402/tellusa.v42i3.11882) worked out from the 500 mb heights of the newest
  GFS analysis (1-degree grid, from NOAA's free copy on AWS). The file also remembers when
  each block was first seen
  ([scripts/fetch-blocking.py](scripts/fetch-blocking.py), Python with pygrib). GFS makes a
  new analysis every 6 hours, so this file changes about 4 times a day.
- `data/synopsis.json`: one plain-English weather synopsis that combines the NWS mountain
  weather summary (AVG) and forecast discussion (AFD), built around the AVG, written by
  Google's Gemini Flash on its free tier
  ([scripts/fetch-synopsis.mjs](scripts/fetch-synopsis.mjs)). It only asks Gemini when the NWS
  issues a new AVG or AFD, a few times a day. Needs the repository secret `GEMINI_API_KEY`
  (a free key from aistudio.google.com; never add billing). If Flash is busy, the old
  synopsis stays and the next run tries again.
- Webcam pictures (not in `data/`): the newest picture from Alyeska's 7 webcams and the
  Arctic Valley camera, shrunk to 1024 pixels wide, kept for 24 hours
  ([scripts/fetch-webcams.mjs](scripts/fetch-webcams.mjs)). They go on a separate branch,
  `webcam-cache`, that the job replaces with one new commit every run, so the repository
  never holds more than about a day of pictures. Don't edit that branch; the next run
  replaces it.

Apart from the webcam pictures, the job only commits when something changed, as
"github-actions[bot]", straight to `main`.
Run `git pull` before you edit, so your copy has its latest files.

- Run it now: Actions tab > "Copy station data, forecast history and webcam pictures" > Run workflow
- Stop it: Actions tab > that workflow > "..." > Disable workflow
- GitHub can turn off scheduled jobs on a repository with no activity for 60 days. If the
  station readings stop updating, check the Actions tab and turn it back on.

Below the avalanche cards, each card folds up to its title: tap the title to open or fold
it. At first only the mountain weather summary and the avalanche forecast are open. Inside
each zone weather card, each part (webcams, NWS mountain forecast, station table, station
graphs and wind roses, SNOTEL) folds the same way; at first the webcams and the station
table are open. After that, each browser remembers what you opened (and which station
boxes you ticked), even if you reload the page. The page's Refresh button gets fresh data
and puts everything back to that starting setup: cards folded the way they start, station
boxes back to their defaults, graphs back to the full week, fold-out boxes closed.

This page is an unofficial summary. Always read the full forecast from the avalanche
center before you go.
