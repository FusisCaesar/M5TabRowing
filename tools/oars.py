"""Oar sensors for the stroke viewer: what the sticks on the oars saw, seat by seat.

Reads S####_*oars.csv (one row per oar stroke, written by the Tab5 as the sticks report them) together with
the session's info.csv and strokes.csv, and returns, per seat, the catch and finish angle, the arc, the drive
and how far its catch and finish lie from a reference seat. Mirrors src/oars.cpp: the stroke seat (the highest
number that rowed) is the reference, and two catches belong together when they are less than MATCH_S apart.

The recording is not taken at its word. Before the boat is rowing the sticks are carried and waved about, and a
stick that has not yet been zeroed reports angles that make no sense; those strokes are left out and counted.
"""
import bisect
import math

import export

MATCH_S = 0.6            # catches this close are the same stroke (the device uses the same)
ARC_RANGE = (45.0, 130.0)  # degrees; outside it the stick was being handled, not rowed
ANGLE_MAX = 120.0        # an angle beyond this means the stick was not zeroed
DRIVE_RANGE = (0.2, 4.0)  # seconds
BOAT_MARGIN_S = 5.0      # oar strokes this far outside the boat's strokes are not rowing
GAP_COVER_S = 3.0        # a boat stroke has oar data when a catch lies this close
GAP_MIN_STROKES = 4      # this many boat strokes in a row without oar data is a gap
GAP_MIN_S = 12.0         # ... and it has to last this long

KEYS = ("catch_t_s", "finish_t_s", "catch_deg", "finish_deg", "arc_deg", "drive_s", "recovery_s", "rssi", "battery_pct")


def prefix_of(imu_path):
    return imu_path[: -len("imu.csv")]


def _f(row, key):
    """A number from a row, None when the field is empty or not a number."""
    try:
        v = float(row.get(key))
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _r(v, digits=1):
    return None if v is None else round(v, digits)


def _mean(values):
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def _sd(values):
    values = [v for v in values if v is not None]
    if len(values) < 3:
        return None
    m = sum(values) / len(values)
    return math.sqrt(sum((v - m) ** 2 for v in values) / (len(values) - 1))


def _median(values):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    mid = len(values) // 2
    return values[mid] if len(values) % 2 else 0.5 * (values[mid - 1] + values[mid])


def _read(prefix):
    """(strokes per seat, start_t_s). Each stroke is a dict with times in seconds since the session began."""
    info = {r.get("key"): r.get("value") for r in export.read_csv(prefix + "info.csv")}
    try:
        start = float(info.get("start_t_s"))
    except (TypeError, ValueError):
        return {}, None
    seats = {}
    for row in export.read_csv(prefix + "oars.csv"):
        try:
            seat = int(row.get("seat"))
        except (TypeError, ValueError):
            continue
        v = {k: _f(row, k) for k in KEYS}
        if v["catch_t_s"] is None or v["finish_t_s"] is None:
            continue
        seats.setdefault(seat, {"stick": row.get("stick") or "", "rows": []})["rows"].append({
            "t": v["catch_t_s"] - start,
            "f": v["finish_t_s"] - start,
            "catch": v["catch_deg"],
            "finish": v["finish_deg"],
            "arc": v["arc_deg"],
            "drive": v["drive_s"],
            "rec": v["recovery_s"],
            "rssi": v["rssi"],
            "bat": v["battery_pct"],
        })
    for s in seats.values():
        s["rows"].sort(key=lambda r: r["t"])
    return seats, start


def _boat_strokes(prefix):
    """When the tablet found strokes of the boat (elapsed seconds); empty when it did not log any."""
    out = []
    for row in export.read_csv(prefix + "strokes.csv"):
        t = _f(row, "elapsed_s")
        if t is not None:
            out.append(t)
    return sorted(out)


def _session_s(prefix):
    rows = export.read_csv(prefix + "seconds.csv")
    return _f(rows[-1], "elapsed_s") if rows else None


def _valid(r, boat):
    if r["t"] < 0 or r["arc"] is None or r["catch"] is None or r["finish"] is None:
        return False
    if not ARC_RANGE[0] <= r["arc"] <= ARC_RANGE[1]:
        return False
    if abs(r["catch"]) > ANGLE_MAX or abs(r["finish"]) > ANGLE_MAX:
        return False
    if r["drive"] is None or not DRIVE_RANGE[0] <= r["drive"] <= DRIVE_RANGE[1]:
        return False
    if boat and not boat[0] - BOAT_MARGIN_S <= r["t"] <= boat[-1] + BOAT_MARGIN_S:
        return False
    return True


def _nearest(times, t):
    i = bisect.bisect_left(times, t)
    best = None
    for j in (i - 1, i):
        if 0 <= j < len(times) and (best is None or abs(times[j] - t) < abs(times[best] - t)):
            best = j
    return best


def _gaps(boat, rows):
    """Stretches where the boat rowed but no stick reported: [[from_s, to_s], ...]."""
    if not boat or not rows:
        return []
    times = sorted(r["t"] for r in rows)
    out, run = [], []
    for b in boat + [None]:
        covered = False
        if b is not None:
            j = _nearest(times, b)
            covered = j is not None and abs(times[j] - b) <= GAP_COVER_S
        if b is not None and not covered:
            run.append(b)
            continue
        if len(run) >= GAP_MIN_STROKES and run[-1] - run[0] >= GAP_MIN_S:
            out.append([round(run[0], 1), round(run[-1], 1)])
        run = []
    return out


def build(imu_path, ref=None):
    """The oar figures of one session, or {"has_oars": False} when it has no oars file."""
    prefix = prefix_of(imu_path)
    seats, start = _read(prefix)
    if not seats or start is None:
        return {"has_oars": False}
    boat = _boat_strokes(prefix)
    session_s = _session_s(prefix)

    good = {}
    for seat, s in seats.items():
        good[seat] = [r for r in s["rows"] if _valid(r, boat)]

    rowing = [k for k in sorted(good) if len(good[k]) >= 5]
    if ref not in good or len(good[ref]) < 5:
        ref = rowing[-1] if rowing else None

    # How far each seat's catch and finish lie from the reference seat's, stroke by stroke.
    ref_times = [r["t"] for r in good[ref]] if ref is not None else []
    for seat, rows in good.items():
        for r in rows:
            r["dc"] = r["df"] = None
            if ref is None or seat == ref:
                continue
            j = _nearest(ref_times, r["t"])
            if j is not None and abs(ref_times[j] - r["t"]) < MATCH_S:
                q = good[ref][j]
                r["dc"] = (r["t"] - q["t"]) * 1000.0
                r["df"] = (r["f"] - q["f"]) * 1000.0
                r["_q"] = j

    # The spread of the crew at each stroke of the reference seat: the latest minus the earliest.
    spread = {"t": [], "catch": [], "finish": []}
    if ref is not None:
        near = {}
        for seat, rows in good.items():
            if seat == ref:
                continue
            for r in rows:
                if r["dc"] is not None:
                    near.setdefault(r["_q"], []).append(r)
        for j, others in sorted(near.items()):
            q = good[ref][j]
            cs = [q["t"]] + [r["t"] for r in others]
            fs = [q["f"]] + [r["f"] for r in others]
            spread["t"].append(_r(q["t"], 1))
            spread["catch"].append(_r((max(cs) - min(cs)) * 1000.0, 0))
            spread["finish"].append(_r((max(fs) - min(fs)) * 1000.0, 0))

    out_seats = []
    for seat in sorted(seats):
        rows, all_rows = good[seat], seats[seat]["rows"]
        bats = [r["bat"] for r in all_rows if r["bat"] is not None]
        out_seats.append({
            "seat": seat,
            "stick": seats[seat]["stick"],
            "ref": seat == ref,
            "rows": len(all_rows),
            "ok": len(rows),
            "rssi": _r(_median([r["rssi"] for r in all_rows]), 0),
            "battery": [int(bats[0]), int(bats[-1])] if bats else None,
            "avg": {
                "arc": _r(_mean([r["arc"] for r in rows])),
                "catch": _r(_mean([r["catch"] for r in rows])),
                "finish": _r(_mean([r["finish"] for r in rows])),
                "drive": _r(_mean([r["drive"] for r in rows]), 2),
                "recovery": _r(_mean([r["rec"] for r in rows]), 2),
                "arc_sd": _r(_sd([r["arc"] for r in rows])),
                "catch_off": _r(_median([r["dc"] for r in rows]), 0),
                "finish_off": _r(_median([r["df"] for r in rows]), 0),
                "catch_off_sd": _r(_sd([r["dc"] for r in rows]), 0),
                "finish_off_sd": _r(_sd([r["df"] for r in rows]), 0),
            },
            "t": [_r(r["t"], 2) for r in rows],
            "catch": [_r(r["catch"]) for r in rows],
            "finish": [_r(r["finish"]) for r in rows],
            "arc": [_r(r["arc"]) for r in rows],
            "drive": [_r(r["drive"], 2) for r in rows],
            "catch_off": [_r(r["dc"], 0) for r in rows],
            "finish_off": [_r(r["df"], 0) for r in rows],
        })

    all_good = [r for rows in good.values() for r in rows]
    every = [r for s in seats.values() for r in s["rows"]]
    oars_end = max(r["t"] for r in every)
    boat_end = boat[-1] if boat else None
    covered = 0
    if boat and every:
        times = sorted(r["t"] for r in every)
        for b in boat:
            j = _nearest(times, b)
            if j is not None and abs(times[j] - b) <= GAP_COVER_S:
                covered += 1
    return {
        "has_oars": True,
        "ref": ref,
        "seats": out_seats,
        "spread": spread,
        "spread_avg": {
            "catch": _r(_mean(spread["catch"]), 0),
            "finish": _r(_mean(spread["finish"]), 0),
            "n": len(spread["t"]),
        },
        "gaps": _gaps(boat, every),
        "coverage": _r(covered / len(boat), 3) if boat else None,
        "rejected": sum(len(s["rows"]) for s in seats.values()) - len(all_good),
        "strokes": len(every),
        "boat_strokes": len(boat),
        "oars_end_s": _r(oars_end, 1),
        "boat_end_s": _r(boat_end, 1),
        "session_s": _r(session_s, 1),
    }
