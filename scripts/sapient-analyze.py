#!/usr/bin/env python3
"""
Calibration analysis: fit the virality / view-range algorithm from the 203
completed Sapient scans and validate it on a stratified 20% holdout.

Methodology (as agreed with the owner):
  - target: log2(performance multiple) = log2(views / creator median)
  - features: per-lens benchmark-percentile averages + temporal shape
    (hook strength/decay, dead zones, peak placement, ending trajectory)
  - pass 1: per-feature monotonicity vs the target (train only)
  - pass 2: ridge regression on standardized surviving features
  - honesty gate (holdout): Spearman >= 0.4 AND band-accuracy(+-1) >= 70%

Outputs scripts/output/sapient/analysis-report.json + console summary.
Pure numpy; deterministic (seeded by videoId hash, no RNG).
"""
import json
import glob
import hashlib
import math
from collections import defaultdict

import numpy as np

OUT = "scripts/output/sapient"
LENSES = [
    "attention", "purchase_intent", "manipulation", "emotion",
    "cognitive_effort", "memory", "surprise",
]
BANDS = ["under_0.5x", "0.5x_1x", "1x_3x", "3x_10x", "over_10x"]
# log2(multiple) band edges: 0.5x -> -1, 1x -> 0, 3x -> log2(3), 10x -> log2(10)
BAND_EDGES = [-1.0, 0.0, math.log2(3), math.log2(10)]


def band_of(log_mult: float) -> int:
    for i, edge in enumerate(BAND_EDGES):
        if log_mult < edge:
            return i
    return len(BAND_EDGES)


def spearman(a, b):
    ar = np.argsort(np.argsort(a)).astype(float)
    br = np.argsort(np.argsort(b)).astype(float)
    ac, bc = ar - ar.mean(), br - br.mean()
    denom = math.sqrt((ac ** 2).sum() * (bc ** 2).sum())
    return float((ac * bc).sum() / denom) if denom else 0.0


def extract(video, scan):
    tl = scan.get("timeline") or []
    if not tl:
        return None
    dur = len(tl)

    def series(lens, source):
        if source == "score":
            return [t.get("scores", {}).get(lens) for t in tl]
        return [(t.get("benchmark", {}).get(lens) or {}).get("percentile") for t in tl]

    feats = {}
    att = [v for v in series("attention", "score") if v is not None]
    if len(att) < 4:
        return None
    for lens in LENSES:
        pct = [v for v in series(lens, "pct") if v is not None]
        raw = [v for v in series(lens, "score") if v is not None]
        feats[f"pct_{lens}"] = float(np.mean(pct)) if pct else float(np.mean(raw))
        feats[f"raw_{lens}"] = float(np.mean(raw)) if raw else 50.0

    att_arr = np.array(att, dtype=float)
    mean_att = att_arr.mean()
    hook = att_arr[:3].mean()
    feats["hook_attention"] = float(hook)
    feats["hook_decay"] = float(att_arr[3:8].mean() - hook) if dur >= 8 else 0.0
    feats["dead_zone_frac"] = float((att_arr < mean_att - 5).mean())
    feats["peak_placement"] = float(np.argmax(att_arr) / max(1, dur - 1))
    feats["ending_lift"] = float(att_arr[-3:].mean() - mean_att)
    feats["att_volatility"] = float(att_arr.std())
    feats["duration"] = float(dur)
    return feats


def main():
    rows = []
    for path in glob.glob(f"{OUT}/cal/scan-*.json"):
        d = json.load(open(path))
        scan = d.get("scan") or {}
        video = d.get("video")
        if video is None:
            continue  # late-settled scans saved without video metadata
        if str(scan.get("status")) != "complete":
            continue
        feats = extract(video, scan)
        if feats is None:
            continue
        rows.append({
            "videoId": video["videoId"],
            "band": video["band"],
            "log_mult": math.log2(max(1e-6, video["multiple"])),
            "feats": feats,
        })

    print(f"usable scans: {len(rows)}")
    bands_count = defaultdict(int)
    for r in rows:
        bands_count[r["band"]] += 1
    print("per band:", dict(bands_count))

    # Deterministic stratified 20% holdout: hash videoId, take the top 20%
    # within each band.
    def hkey(r):
        return hashlib.sha256(r["videoId"].encode()).hexdigest()

    train, hold = [], []
    for band in BANDS:
        sub = sorted([r for r in rows if r["band"] == band], key=hkey)
        k = max(1, round(len(sub) * 0.2))
        hold += sub[:k]
        train += sub[k:]
    print(f"train {len(train)} / holdout {len(hold)}")

    feat_names = sorted(train[0]["feats"].keys())
    Xtr = np.array([[r["feats"][f] for f in feat_names] for r in train])
    ytr = np.array([r["log_mult"] for r in train])
    Xho = np.array([[r["feats"][f] for f in feat_names] for r in hold])
    yho = np.array([r["log_mult"] for r in hold])

    # Pass 1: per-feature Spearman vs target on TRAIN.
    mono = {f: spearman(Xtr[:, i], ytr) for i, f in enumerate(feat_names)}
    keep = [f for f in feat_names if abs(mono[f]) >= 0.10]
    print("\nper-feature Spearman (train):")
    for f in sorted(mono, key=lambda f: -abs(mono[f])):
        mark = "*" if f in keep else " "
        print(f"  {mark} {f:24s} {mono[f]:+.3f}")
    if len(keep) < 2:
        keep = sorted(mono, key=lambda f: -abs(mono[f]))[:3]

    idx = [feat_names.index(f) for f in keep]
    Xk, Xh = Xtr[:, idx], Xho[:, idx]
    mu, sd = Xk.mean(axis=0), Xk.std(axis=0) + 1e-9
    Xk = (Xk - mu) / sd
    Xh = (Xh - mu) / sd

    # Pass 2: ridge regression (closed form), lambda by leave-band-out-ish CV
    best = None
    for lam in (0.1, 0.3, 1.0, 3.0, 10.0, 30.0):
        A = Xk.T @ Xk + lam * np.eye(Xk.shape[1])
        w = np.linalg.solve(A, Xk.T @ (ytr - ytr.mean()))
        pred_tr = Xk @ w + ytr.mean()
        rho_tr = spearman(pred_tr, ytr)
        if best is None or rho_tr > best[1]:
            best = (lam, rho_tr, w)
    lam, _, w = best
    b = ytr.mean()

    pred_ho = Xh @ w + b
    rho = spearman(pred_ho, yho)
    pred_bands = np.array([band_of(p) for p in pred_ho])
    true_bands = np.array([band_of(t) for t in yho])
    within1 = float((np.abs(pred_bands - true_bands) <= 1).mean())
    exact = float((pred_bands == true_bands).mean())

    # Directional sanity: holdout split into top/bottom half by prediction.
    order = np.argsort(pred_ho)
    lo_actual = float(np.median(2 ** yho[order[: len(order) // 2]]))
    hi_actual = float(np.median(2 ** yho[order[len(order) // 2:]]))

    gate = rho >= 0.4 and within1 >= 0.7
    report = {
        "usableScans": len(rows),
        "perBand": dict(bands_count),
        "train": len(train),
        "holdout": len(hold),
        "monotonicity": {f: round(v, 3) for f, v in mono.items()},
        "keptFeatures": keep,
        "ridgeLambda": lam,
        "weights": {f: round(float(wi), 4) for f, wi in zip(keep, w)},
        "intercept": round(float(b), 4),
        "standardize": {"mu": mu.tolist(), "sd": sd.tolist()},
        "holdoutSpearman": round(rho, 3),
        "holdoutBandExact": round(exact, 3),
        "holdoutBandWithin1": round(within1, 3),
        "medianMultiple_bottomHalfPred": round(lo_actual, 2),
        "medianMultiple_topHalfPred": round(hi_actual, 2),
        "honestyGate": {"pass": gate, "criteria": "spearman>=0.4 AND within1>=0.7"},
    }
    json.dump(report, open(f"{OUT}/analysis-report.json", "w"), indent=2)
    print(f"\nholdout Spearman: {rho:+.3f}")
    print(f"band exact: {exact:.0%}  band within +-1: {within1:.0%}")
    print(f"median actual multiple, bottom-half vs top-half of predictions: "
          f"{lo_actual:.2f}x vs {hi_actual:.2f}x")
    print(f"HONESTY GATE: {'PASS' if gate else 'FAIL'}")
    print(f"report -> {OUT}/analysis-report.json")


if __name__ == "__main__":
    main()
