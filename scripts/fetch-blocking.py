# fetch-blocking.py
# ---------------------------------------------------------------------------
# Checks whether there is a BLOCKING PATTERN near Alaska RIGHT NOW, in the newest
# GFS analysis, and REMEMBERS when each block was first seen, so the dashboard can
# say e.g. "Blocked now: Bering Sea (first seen Nov 26, 3 PM)". Saves a small file,
# data/blocking.json, for the dashboard's upper-air section. (Not a forecast: Paul
# asked, Nov 29, 2026, for what's happening now, tracked from when it started.)
#
# How "first seen" works: every new analysis (every 6 hours), for each region:
#   blocked now, and was blocked in the last saved analysis -> keep the old "since" time
#   blocked now, but wasn't before                          -> "since" = this analysis
#   not blocked now                                          -> clear it, and save when
#                                                               the block was last seen
# So one 6-hour analysis without a block counts as the block ending.
#
# What a "block" is: a big high-pressure ridge (or a high/low pair) that sits in
# place for days and splits or detours the jet stream, so storms go around it
# instead of through it. Near Alaska the classic ones are a ridge over the Bering
# Sea, a "Rex" block (high to the north, low under it) and an "Omega" block
# (shaped like the Greek letter, often over the Yukon or Alaska).
#
# The test: the Tibaldi-Molteni (1990) blocking index.
#   Tibaldi, S. and Molteni, F., 1990: On the operational predictability of
#   blocking. Tellus A, 42, 343-365. https://doi.org/10.3402/tellusa.v42i3.11882
# For every longitude it reads the 500 mb height (Z, in meters) at three
# latitudes and works out two slopes:
#     south slope GHGS = (Z at 60N - Z at 40N) / 20 degrees
#     north slope GHGN = (Z at 80N - Z at 60N) / 20 degrees
# Normally Z drops toward the pole, so GHGS is negative (west winds). That
# longitude counts as BLOCKED when
#     GHGS > 0           (heights RISE going north: the west winds are reversed)
#     GHGN < -10 m/deg   (with strong west winds again north of the block)
# The paper also nudges all three latitudes by -4, 0 and +4 degrees (so 36/56/76,
# 40/60/80 and 44/64/84) and calls it blocked if ANY of the three passes.
#
# Two extra rules that are MY choices, not from the paper (to keep one wiggle in
# the contours from being called a block):
#   - the blocked longitudes must form one unbroken stretch at least 10 degrees wide
#   - the page says "persistent" only when it has lasted 3 days or more
#
# "Right now" = the GFS ANALYSIS: the model's best picture of the current
# atmosphere, built from weather balloons, satellites, aircraft and stations at
# the start of each run (forecast hour 0), every 6 hours.
#
# Where the numbers come from: NOAA's GFS model, free on Amazon's open-data copy
# (NOAA Open Data Dissemination): https://registry.opendata.aws/noaa-gfs-bdp-pds/
# Each GFS file holds hundreds of fields. A small ".idx" file next to it says
# where each field starts in bytes, so this downloads ONLY the 500 mb height
# (about 50 KB) instead of the whole 40 MB file.
#
# Why Python and not JavaScript like the other scripts: GFS files are in GRIB2,
# a packed weather-data format. Python has a well-tested free library for it
# (pygrib, https://github.com/jswhit/pygrib); JavaScript doesn't.
#
# GitHub runs this every 30 minutes with the other copy jobs
# (.github/workflows/observations.yml). GFS only makes a new analysis every 6 hours,
# so most of the time it sees the run is already saved and stops right away.
#
# Run it yourself:   pip install pygrib numpy
#                    python3 scripts/fetch-blocking.py
# ---------------------------------------------------------------------------

import json                                  # read and write the .json file
import os                                    # check whether the old file exists
import sys                                   # exit with an error code if it fails
import urllib.request                        # download files from the web
from datetime import datetime, timedelta, timezone

import numpy as np                           # fast math on whole grids of numbers
import pygrib                                # reads GRIB2 weather files

OUT = "data/blocking.json"
BUCKET = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
MIN_WIDTH = 10                               # blocked stretch must be >= 10 degrees of longitude
DELTAS = (-4, 0, 4)                          # the paper's latitude nudges
GHGN_LIMIT = -10.0                           # meters per degree of latitude

# The part of the world the dashboard reports on, in degrees EAST of Greenwich
# (0-360, the way GFS counts). 150E = Kamchatka, 240 = 120W = western Canada.
# The index only knows longitude, not latitude, so these are north-south strips:
# "Alaska" also covers the Gulf of Alaska under it.
REGIONS = [
    ("Kamchatka / western Bering", 150, 170),     # 150E to 170E
    ("Bering Sea",                 170, 190),     # 170E to 170W
    ("Alaska / Gulf of Alaska",    190, 219),     # 170W to 141W (the AK-Yukon border)
    ("Yukon / western Canada",     219, 240),     # 141W to 120W
]


def get(url, byte_range=None):
    """Download a URL and return its bytes. byte_range=(start, end) asks for only
    that slice of the file (an HTTP "Range" request)."""
    req = urllib.request.Request(url, headers={"User-Agent": "scak-avy-dashboard"})
    if byte_range:
        start, end = byte_range
        req.add_header("Range", f"bytes={start}-{end if end is not None else ''}")
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def run_folder(run):
    """Folder on the bucket for one model run, e.g. gfs.20261130/00/atmos"""
    return f"{BUCKET}/gfs.{run:%Y%m%d}/{run:%H}/atmos"


def newest_complete_run():
    """GFS runs at 00, 06, 12 and 18 UTC; its analysis file (hour 0) is posted about
    3.5 hours later. Starting from now and going back 6 hours at a time, find the
    newest run whose analysis is already posted."""
    now = datetime.now(timezone.utc)
    t = now.replace(minute=0, second=0, microsecond=0, hour=now.hour - now.hour % 6)
    for _ in range(8):                         # look back up to 2 days
        try:
            get(f"{run_folder(t)}/gfs.t{t:%H}z.pgrb2.1p00.f000.idx")
            return t
        except Exception:
            t -= timedelta(hours=6)
    raise RuntimeError("Couldn't find a GFS analysis in the last 2 days")


def height_500(run, fhr):
    """Download just the 500 mb height grid for forecast hour fhr. Returns a
    numpy array shaped (181 latitudes, 360 longitudes), meters. Row 0 = 90N,
    row 180 = 90S; column 0 = 0 deg, column 359 = 359E (1-degree grid)."""
    base = f"{run_folder(run)}/gfs.t{run:%H}z.pgrb2.1p00.f{fhr:03d}"
    # The .idx file is plain text, one line per field, like
    #   349:21675394:d=2026113000:HGT:500 mb:24 hour fcst:
    # = field number : starting byte : date : variable : level : time
    lines = get(base + ".idx").decode().splitlines()
    for i, line in enumerate(lines):
        if ":HGT:500 mb:" in line:
            start = int(line.split(":")[1])
            # It ends 1 byte before the next field starts (or at the end of the file)
            end = int(lines[i + 1].split(":")[1]) - 1 if i + 1 < len(lines) else None
            break
    else:                                      # "else" on a for loop = it never hit "break"
        raise RuntimeError("No 500 mb height in " + base)
    grib_bytes = get(base, (start, end))
    msg = pygrib.fromstring(grib_bytes)        # decode that one packed field
    lats = msg.latlons()[0][:, 0]
    z = msg.values
    if lats[0] < lats[-1]:                     # make sure north is row 0
        z = z[::-1]
    return np.asarray(z, dtype=float)


def blocked_longitudes(z):
    """The Tibaldi-Molteni test at every longitude. Returns a True/False array of
    360 values (one per degree east)."""
    row = lambda lat: 90 - lat                 # 1-degree grid: latitude 60N is row 30
    blocked = np.zeros(z.shape[1], dtype=bool)
    for d in DELTAS:
        zn, z0, zs = z[row(80 + d)], z[row(60 + d)], z[row(40 + d)]   # whole rows at once
        ghgs = (z0 - zs) / 20.0
        ghgn = (zn - z0) / 20.0
        blocked |= (ghgs > 0) & (ghgn < GHGN_LIMIT)    # "|=" = blocked if ANY nudge passes
    return blocked


def wide_enough(blocked):
    """Keep only blocked stretches at least MIN_WIDTH degrees wide. The globe wraps
    around (359E is next to 0E), so the stretch can cross the date line's opposite."""
    n = len(blocked)
    keep = np.zeros(n, dtype=bool)
    if blocked.all():
        return blocked.copy()
    start = int(np.argmin(blocked))            # begin the walk at an unblocked spot
    i = 0
    while i < n:
        j = (start + i) % n
        if blocked[j]:
            k = i
            while k < n and blocked[(start + k) % n]:
                k += 1                         # walk to the end of this blocked stretch
            if k - i >= MIN_WIDTH:
                for m in range(i, k):
                    keep[(start + m) % n] = True
            i = k
        else:
            i += 1
    return keep


def main():
    run = newest_complete_run()
    run_iso = run.strftime("%Y-%m-%dT%H:%MZ")

    # Read what was saved last time (the "memory" of when blocks started).
    old = {}
    if os.path.exists(OUT):
        try:
            with open(OUT) as f:
                old = json.load(f)
        except Exception:
            old = {}                           # a broken old file just starts fresh
    if old.get("run") == run_iso:
        print("GFS analysis", run_iso, "already checked.")
        return
    old_regions = {r["name"]: r for r in old.get("regions", [])}

    z = height_500(run, 0)                     # hour 0 = the analysis (right now)
    kept = wide_enough(blocked_longitudes(z))

    regions = []
    for name, w, e in REGIONS:
        before = old_regions.get(name, {})
        # Blocked if at least 5 of the region's longitudes are inside a wide-enough stretch
        blocked = bool(kept[w:e].sum() >= 5)
        if blocked:
            # Still going? keep its start time. New? it starts with this analysis.
            since = before.get("since") or run_iso
            last_seen = run_iso
        else:
            since = None
            last_seen = before.get("last_seen")   # when it was last blocked (or None)
        regions.append({"name": name, "west": w, "east": e, "blocked": blocked,
                        "since": since, "last_seen": last_seen})
        print(f"{name}: " + (f"BLOCKED, first seen {since}" if blocked else "not blocked"))

    out = {
        "run": run_iso,                        # the analysis time checked
        "made": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "method": "Tibaldi-Molteni (1990) index on the GFS 1-degree 500 mb analysis (hour 0); "
                  f"blocked stretch >= {MIN_WIDTH} deg longitude",
        # One character per degree east, 0 to 359: "1" = blocked (in a wide-enough
        # stretch), "0" = not. Short to store, easy for the page to draw.
        "blocked": "".join("1" if b else "0" for b in kept),
        "regions": regions,
    }
    os.makedirs("data", exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, indent=1)
    print("Saved", OUT)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:                     # say what went wrong; the old file is kept
        print("Blocking check failed:", e)
        sys.exit(1)
