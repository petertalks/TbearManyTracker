import os
import json
import time
import requests
import pandas as pd
import numpy as np

BASE_DIR = "/content" if os.path.exists("/content/baseline.json") else "data"
BASELINE_PATH = os.path.join(BASE_DIR, "baseline.json")
LIVE_OUT_PATH = os.path.join(BASE_DIR, "live_data.json")

MODEL = "ecmwf_ifs025"
REL_DAYS = list(range(-20, 46))
HADCET_URL = "https://www.metoffice.gov.uk/hadobs/hadcet/data/meantemp_daily_totals.txt"
OM_URL = "https://api.open-meteo.com/v1/forecast"

session = requests.Session()


def om_get(params, retries=3):
    for attempt in range(1, retries + 1):
        try:
            r = session.get(OM_URL, params=params, timeout=(10, 30))
            r.raise_for_status()
            data = r.json()
            return data if isinstance(data, list) else [data]
        except Exception as e:
            if attempt == retries:
                raise e
            time.sleep(3 * attempt)


def fetch_hadcet(clim_mmdd):
    r = session.get(HADCET_URL, timeout=(10, 30))
    r.raise_for_status()
    rows = []
    for line in r.text.splitlines():
        parts = line.split()
        if len(parts) >= 2:
            rows.append((parts[0], parts[1]))
    cet = pd.DataFrame(rows, columns=["date", "temp"])
    cet["date"] = pd.to_datetime(cet["date"], format="%Y-%m-%d", errors="coerce")
    cet["temp"] = pd.to_numeric(cet["temp"], errors="coerce")
    cet = cet.dropna(subset=["date", "temp"])
    cet = cet[cet["temp"] > -90].copy()
    cet["mmdd"] = cet["date"].dt.strftime("%m-%d")
    cet["anom"] = cet["temp"] - cet["mmdd"].map(clim_mmdd)
    raw_daily = cet.set_index("date")["anom"].resample("1D").mean()
    latest_dt = cet["date"].max().normalize()
    return raw_daily, latest_dt


def fetch_ural_500hpa(clim_doy):
    lats = [55.0, 55.0, 70.0, 70.0]
    lons = [45.0, 75.0, 45.0, 75.0]
    w = np.cos(np.deg2rad(lats))
    w = w / w.sum()
    om = om_get({
        "latitude": ",".join(map(str, lats)),
        "longitude": ",".join(map(str, lons)),
        "hourly": "geopotential_height_500hPa",
        "models": MODEL,
        "past_days": 26,
        "forecast_days": 11,
        "timezone": "UTC",
    })
    times = pd.to_datetime(om[0]["hourly"]["time"])
    mat = np.array([loc["hourly"]["geopotential_height_500hPa"] for loc in om], dtype=float)
    valid = np.all(np.isfinite(mat), axis=0)
    weighted = np.sum(mat[:, valid] * w[:, None], axis=0)
    daily = pd.Series(weighted, index=times[valid]).resample("1D").mean().dropna()
    daily.index = daily.index.normalize()
    clim_vals = daily.index.dayofyear.map(lambda d: clim_doy[str(int(d))])
    return daily - clim_vals.values


def fetch_ehf_100hpa():
    ring_lons = [-180, -135, -90, -45, 0, 45, 90, 135]
    ehf_lats = [50.0, 65.0]
    band_series = []
    for lat in ehf_lats:
        om = om_get({
            "latitude": ",".join([str(lat)] * len(ring_lons)),
            "longitude": ",".join(map(str, ring_lons)),
            "hourly": "wind_speed_100hPa,wind_direction_100hPa,temperature_100hPa",
            "models": MODEL,
            "wind_speed_unit": "ms",
            "past_days": 26,
            "forecast_days": 11,
            "timezone": "UTC",
        })
        times = pd.to_datetime(om[0]["hourly"]["time"])
        spd = np.array([loc["hourly"]["wind_speed_100hPa"] for loc in om], dtype=float)
        wdir = np.array([loc["hourly"]["wind_direction_100hPa"] for loc in om], dtype=float)
        tmp = np.array([loc["hourly"]["temperature_100hPa"] for loc in om], dtype=float)
        valid = (
            (np.sum(np.isfinite(spd), axis=0) >= 6)
            & (np.sum(np.isfinite(wdir), axis=0) >= 6)
            & (np.sum(np.isfinite(tmp), axis=0) >= 6)
        )
        v = -spd[:, valid] * np.cos(np.deg2rad(wdir[:, valid]))
        t = tmp[:, valid]
        vp = v - np.nanmean(v, axis=0, keepdims=True)
        tp = t - np.nanmean(t, axis=0, keepdims=True)
        ehf_h = np.nanmean(vp * tp, axis=0)
        s = pd.Series(ehf_h, index=times[valid]).resample("1D").mean().dropna()
        s.index = s.index.normalize()
        band_series.append(s)
        time.sleep(0.3)
    df = pd.concat(band_series, axis=1).dropna()
    w = np.cos(np.deg2rad(ehf_lats))
    w = w / w.sum()
    return (df * w).sum(axis=1)


def fetch_u10_60n():
    ring_lons = [-180, -135, -90, -45, 0, 45, 90, 135]
    om = om_get({
        "latitude": ",".join(["60.0"] * len(ring_lons)),
        "longitude": ",".join(map(str, ring_lons)),
        "hourly": "wind_speed_10hPa,wind_direction_10hPa",
        "models": MODEL,
        "wind_speed_unit": "ms",
        "past_days": 24,
        "forecast_days": 11,
        "timezone": "UTC",
    })
    times = pd.to_datetime(om[0]["hourly"]["time"])
    spd = np.array([loc["hourly"]["wind_speed_10hPa"] for loc in om], dtype=float)
    wdir = np.array([loc["hourly"]["wind_direction_10hPa"] for loc in om], dtype=float)
    valid = (np.sum(np.isfinite(spd), axis=0) >= 6) & (np.sum(np.isfinite(wdir), axis=0) >= 6)
    u = -spd[:, valid] * np.sin(np.deg2rad(wdir[:, valid]))
    daily = pd.Series(np.nanmean(u, axis=0), index=times[valid]).resample("1D").mean().dropna()
    daily.index = daily.index.normalize()
    return daily


def fetch_uk_2m_proxy(clim_mmdd):
    lats = [53.85, 52.15, 51.81]
    lons = [-2.47, -2.04, -0.36]
    om = om_get({
        "latitude": ",".join(map(str, lats)),
        "longitude": ",".join(map(str, lons)),
        "hourly": "temperature_2m",
        "models": MODEL,
        "past_days": 10,
        "forecast_days": 11,
        "timezone": "UTC",
    })
    times = pd.to_datetime(om[0]["hourly"]["time"])
    mat = np.array([loc["hourly"]["temperature_2m"] for loc in om], dtype=float)
    valid = np.all(np.isfinite(mat), axis=0)
    daily = pd.Series(np.mean(mat[:, valid], axis=0), index=times[valid]).resample("1D").mean().dropna()
    daily.index = daily.index.normalize()
    mmdd = daily.index.strftime("%m-%d")
    return daily - mmdd.map(clim_mmdd).values


def split_causal(raw_series, anchor_dt, window, min_periods, ndigits=2):
    rolled = raw_series.rolling(window=window, center=False, min_periods=min_periods).mean() if window > 1 else raw_series
    rel_idx = (rolled.index - anchor_dt).days
    s = pd.Series(rolled.values, index=rel_idx).groupby(level=0).mean()
    obs = s.loc[(s.index >= -20) & (s.index <= 0)].reindex(REL_DAYS)
    fcst = s.loc[(s.index >= 0) & (s.index <= 10)].reindex(REL_DAYS)
    clean = lambda ser: [None if pd.isna(v) else round(float(v), ndigits) for v in ser]
    return clean(obs), clean(fcst)


def main():
    with open(BASELINE_PATH, "r") as f:
        baseline = json.load(f)

    clim_doy = baseline["climatology"]["ural_500hpa_doy"]
    clim_mmdd = baseline["climatology"]["hadcet_mmdd"]
    now_utc = pd.Timestamp.now(tz="UTC")
    today_dt = now_utc.tz_localize(None).normalize()

    ural_raw = fetch_ural_500hpa(clim_doy)
    time.sleep(0.3)
    ehf_raw = fetch_ehf_100hpa()
    time.sleep(0.3)
    u10_raw = fetch_u10_60n()
    time.sleep(0.3)
    cet_raw, hadcet_latest = fetch_hadcet(clim_mmdd)
    time.sleep(0.3)
    uk_proxy_raw = fetch_uk_2m_proxy(clim_mmdd)

    ural_obs, ural_fcst = split_causal(ural_raw, today_dt, window=5, min_periods=3, ndigits=1)
    ehf_obs, ehf_fcst = split_causal(ehf_raw, today_dt, window=5, min_periods=3, ndigits=2)
    u10_obs, u10_fcst = split_causal(u10_raw, today_dt, window=1, min_periods=1, ndigits=2)

    cet_obs_rolled = cet_raw.rolling(window=7, center=False, min_periods=4).mean()
    cet_obs_rel = pd.Series(cet_obs_rolled.values, index=(cet_obs_rolled.index - today_dt).days).groupby(level=0).mean()
    cet_latest_rel = int((hadcet_latest - today_dt).days)
    cet_obs_s = cet_obs_rel.loc[(cet_obs_rel.index >= -20) & (cet_obs_rel.index <= cet_latest_rel)].reindex(REL_DAYS)

    proxy_after = uk_proxy_raw.loc[uk_proxy_raw.index > hadcet_latest]
    stitched_cet = pd.concat([cet_raw.loc[:hadcet_latest], proxy_after]).sort_index()
    stitched_cet_7d = stitched_cet.rolling(window=7, center=False, min_periods=4).mean()
    cet_fcst_rel = pd.Series(stitched_cet_7d.values, index=(stitched_cet_7d.index - today_dt).days).groupby(level=0).mean()
    cet_fcst_s = cet_fcst_rel.loc[(cet_fcst_rel.index >= cet_latest_rel) & (cet_fcst_rel.index <= 10)].reindex(REL_DAYS)

    clean = lambda ser, nd=2: [None if pd.isna(v) else round(float(v), nd) for v in ser]
    cet_obs, cet_fcst = clean(cet_obs_s, 2), clean(cet_fcst_s, 2)

    checks = {
        "ural_obs": sum(v is not None for v in ural_obs),
        "ural_fcst": sum(v is not None for v in ural_fcst),
        "ehf_obs": sum(v is not None for v in ehf_obs),
        "ehf_fcst": sum(v is not None for v in ehf_fcst),
        "u10_obs": sum(v is not None for v in u10_obs),
        "u10_fcst": sum(v is not None for v in u10_fcst),
        "cet_obs": sum(v is not None for v in cet_obs),
    }
    if any(checks[k] < 15 for k in ("ural_obs", "ehf_obs", "u10_obs", "cet_obs")):
        raise RuntimeError(f"Aborted: incomplete observed data ({checks})")
    if any(checks[k] < 5 for k in ("ural_fcst", "ehf_fcst", "u10_fcst")):
        raise RuntimeError(f"Aborted: incomplete forecast data ({checks})")

    fcst_end_dt = min(ural_raw.index.max(), ehf_raw.index.max(), u10_raw.index.max())
    day0_idx = REL_DAYS.index(0)
    fcst_vals = lambda arr: [v for v in arr[day0_idx:] if v is not None]
    season_start = today_dt.year if today_dt.month >= 9 else today_dt.year - 1
    season_label = f"{season_start}/{str(season_start + 1)[-2:]}"

    payload = {
        "meta": {
            "schema_version": 1,
            "model": "ECMWF IFS 0.25° (Open-Meteo ecmwf_ifs025)",
            "season_label": season_label,
            "anchor_date": today_dt.strftime("%Y-%m-%d"),
            "forecast_end_date": fcst_end_dt.strftime("%Y-%m-%d"),
            "hadcet_latest_date": hadcet_latest.strftime("%Y-%m-%d"),
            "generated_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "rolling_mode": "causal_trailing",
        },
        "rel_days": REL_DAYS,
        "summary": {
            "ural_today": ural_obs[day0_idx],
            "ural_fcst_max": max(fcst_vals(ural_fcst)),
            "ehf_today": ehf_obs[day0_idx],
            "ehf_fcst_max": max(fcst_vals(ehf_fcst)),
            "u10_today": u10_obs[day0_idx],
            "u10_fcst_min": min(fcst_vals(u10_fcst)),
            "cet_latest": cet_obs[REL_DAYS.index(cet_latest_rel)] if cet_latest_rel in REL_DAYS else None,
            "cet_fcst_min": min(fcst_vals(cet_fcst)) if fcst_vals(cet_fcst) else None,
        },
        "series": {
            "ural": {"obs": ural_obs, "fcst": ural_fcst},
            "ehf":  {"obs": ehf_obs,  "fcst": ehf_fcst},
            "u10":  {"obs": u10_obs,  "fcst": u10_fcst},
            "cet":  {"obs": cet_obs,  "fcst": cet_fcst},
        },
    }

    with open(LIVE_OUT_PATH, "w") as f:
        json.dump(payload, f, separators=(",", ":"))
    print(f"Saved {LIVE_OUT_PATH} ({os.path.getsize(LIVE_OUT_PATH)/1024:.1f} KB)")


if __name__ == "__main__":
    main()
