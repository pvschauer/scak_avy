# Southcentral Alaska Avalanche Dashboard

One web page that pulls together avalanche and weather information for backcountry
skiing in four Southcentral Alaska zones: Hatcher Pass, the Front Range (Chugach State
Park), Turnagain Pass & Girdwood, and Summit Lake.

Everything is in `index.html`. It fetches live data in your browser each time it opens:

- Avalanche danger, problems and bottom line from the
  [Chugach Avalanche Center (CNFAIC)](https://www.cnfaic.org) and the
  [Hatcher Pass Avalanche Center (HPAC)](https://hpavalanche.org), through the avalanche.org public API
- NWS Anchorage Area Forecast Discussion and Avalanche Weather Guidance
- GOES-West infrared satellite (NOAA/NESDIS STAR) and upper-air maps (University of Washington)
- Webcams from CNFAIC and Alaska DOT&PF 511
- SNOTEL snow depth, SWE and temperature from USDA NRCS (past 7 days, hourly)

This page is an unofficial summary. Always read the full forecast from the avalanche
center before you go.
