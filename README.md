# Southcentral Alaska Avalanche Dashboard

One web page that pulls together avalanche and weather information for backcountry
skiing in Southcentral Alaska: Hatcher Pass, the Front Range (Chugach State Park),
Turnagain Pass & Girdwood, and Summit Lake. The zone weather section treats Girdwood and
Turnagain Pass as separate zones.

Everything is in `index.html`. It fetches live data in your browser each time it opens:

- Avalanche danger, problems and bottom line from the
  [Chugach Avalanche Center (CNFAIC)](https://www.cnfaic.org) and the
  [Hatcher Pass Avalanche Center (HPAC)](https://hpavalanche.org), through the avalanche.org public API
- NWS Anchorage Area Forecast Discussion and Avalanche Weather Guidance (mountain forecast
  by elevation band, with 48-hour new snow and water totals)
- NWS weather station observations: a current conditions table, then a week of temperature,
  humidity, wind speed, gust and wind direction graphs with all of a zone's stations on the same
  charts (like the SNOTEL charts), plus a wind rose per station (past 24 hours or 7 days)
- GOES-West GeoColor and infrared satellite loops (NOAA/NESDIS STAR) and the 300, 500 and
  850 mb upper-air maps (University of Washington). The upper-air maps start on the newest map;
  press Play loop for the last 24 hours.
- Webcams from CNFAIC and the [Alaska DOT&PF road weather site](https://roadweather.alaska.gov),
  each with a picture loop (CNFAIC: last 6 hours; DOT: last 12 hours, one picture per hour).
  Tap a DOT picture to step through every camera view at that site.
- SNOTEL snow depth, SWE (snow water equivalent) and temperature charts from USDA NRCS (past 7 days, hourly)

This page is an unofficial summary. Always read the full forecast from the avalanche
center before you go.
