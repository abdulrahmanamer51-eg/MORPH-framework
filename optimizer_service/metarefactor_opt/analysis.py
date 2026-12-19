"""Analysis of measured pipeline outcomes: risk-model calibration and experiment statistics.

calibrate          : does the predicted risk of a fix predict whether it actually broke the build/tests?
                     Spearman, ROC AUC, Brier score, reliability bins (ECE) of the predicted risk, plus an
                     L2-regularised logistic model on the risk features, evaluated by stratified k-fold CV.
experiment_stats   : per condition (method vs baselines) descriptive statistics of each run-level metric and a
                     comparison against a reference condition (Wilcoxon signed-rank on paired runs, otherwise
                     Mann-Whitney U), Vargha-Delaney A12, Holm correction across conditions per metric.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Sequence

import numpy as np
from scipy import stats

from .stats import a12, describe, holm, mann_whitney

MIN_CLASS = 5  # fewer positives or negatives than this: no model, no CV (reported, not fitted)


def _auc(score: np.ndarray, y: np.ndarray) -> float | None:
    pos, neg = score[y == 1], score[y == 0]
    if pos.size == 0 or neg.size == 0:
        return None
    return float(stats.mannwhitneyu(pos, neg, alternative="two-sided").statistic / (pos.size * neg.size))


def _reliability(p: np.ndarray, y: np.ndarray, bins: int = 5) -> tuple[list[dict[str, float]], float]:
    edges = np.linspace(0.0, 1.0, bins + 1)
    rows, ece = [], 0.0
    for k in range(bins):
        m = (p >= edges[k]) & ((p < edges[k + 1]) if k < bins - 1 else (p <= edges[k + 1]))
        if not m.any():
            continue
        mp, obs = float(p[m].mean()), float(y[m].mean())
        rows.append({"low": float(edges[k]), "high": float(edges[k + 1]), "n": int(m.sum()), "meanPredicted": mp, "observedRate": obs})
        ece += m.sum() / p.size * abs(mp - obs)
    return rows, float(ece)


def _fit_logistic(X: np.ndarray, y: np.ndarray, l2: float = 1.0, iters: int = 50) -> tuple[np.ndarray, float]:
    """Newton-Raphson (IRLS) for L2-regularised logistic regression; intercept not penalised."""
    n, d = X.shape
    A = np.hstack([np.ones((n, 1)), X])
    w = np.zeros(d + 1)
    reg = np.eye(d + 1) * l2
    reg[0, 0] = 0.0
    for _ in range(iters):
        p = 1.0 / (1.0 + np.exp(-(A @ w)))
        g = A.T @ (p - y) + reg @ w
        H = (A * (p * (1 - p))[:, None]).T @ A + reg
        step = np.linalg.solve(H + 1e-9 * np.eye(d + 1), g)
        w -= step
        if np.max(np.abs(step)) < 1e-8:
            break
    return w[1:], float(w[0])


def _standardise(X: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    mu = X.mean(axis=0)
    sd = X.std(axis=0)
    sd[sd == 0] = 1.0
    return (X - mu) / sd, mu, sd


def _stratified_folds(y: np.ndarray, k: int, seed: int) -> list[np.ndarray]:
    rng = np.random.default_rng(seed)
    folds: list[list[int]] = [[] for _ in range(k)]
    for cls in (0, 1):
        idx = np.flatnonzero(y == cls)
        rng.shuffle(idx)
        for j, i in enumerate(idx):
            folds[j % k].append(int(i))
    return [np.array(sorted(f)) for f in folds if f]


def _target_report(records: list[dict], names: list[str], target: str, folds: int, seed: int, l2: float) -> dict[str, Any]:
    y = np.array([1.0 if (r["broke"] if target == "broke" else not r["removed"]) else 0.0 for r in records])
    pred = np.array([float(r["predictedRisk"]) for r in records])
    X = np.array([[float(r["features"].get(f, 0.0)) for f in names] for r in records], dtype=float)
    n, npos = int(y.size), int(y.sum())
    out: dict[str, Any] = {"target": target, "n": n, "positives": npos, "positiveRate": (npos / n) if n else None}
    # Predicted risk as given to the optimizer
    rho = stats.spearmanr(pred, y) if n > 2 and 0 < npos < n and np.ptp(pred) > 0 else None
    rel, ece = _reliability(pred, y) if n else ([], None)
    out["predictedRisk"] = {
        "spearmanRho": float(rho.statistic) if rho is not None else None,
        "spearmanP": float(rho.pvalue) if rho is not None else None,
        "auc": _auc(pred, y),
        "brier": float(np.mean((pred - y) ** 2)) if n else None,
        "reliability": rel,
        "ece": ece,
    }
    if npos < MIN_CLASS or n - npos < MIN_CLASS:
        out["model"] = None
        out["modelReason"] = f"needs at least {MIN_CLASS} positive and {MIN_CLASS} negative outcomes (have {npos} / {n - npos})"
        return out
    k = max(2, min(folds, npos, n - npos))
    oof = np.zeros(n)
    for test in _stratified_folds(y, k, seed):
        train = np.setdiff1d(np.arange(n), test)
        Xs, mu, sd = _standardise(X[train])
        coef, b = _fit_logistic(Xs, y[train], l2)
        oof[test] = 1.0 / (1.0 + np.exp(-(((X[test] - mu) / sd) @ coef + b)))
    Xs, mu, sd = _standardise(X)
    coef, b = _fit_logistic(Xs, y, l2)
    out["model"] = {
        "target": target,
        "features": names,
        "mean": mu.tolist(),
        "std": sd.tolist(),
        "coef": coef.tolist(),
        "intercept": b,
        "nSamples": n,
        "nPositive": npos,
        "l2": l2,
        "cvFolds": k,
        "cvAuc": _auc(oof, y),
        "cvBrier": float(np.mean((oof - y) ** 2)),
        "oddsRatioPerSd": {f: float(math.exp(c)) for f, c in zip(names, coef)},
        "fittedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }
    return out


def run_calibration(payload: dict[str, Any]) -> dict[str, Any]:
    records = list(payload.get("records") or [])
    if payload.get("excludeSharedBlame", True):
        dropped = [r for r in records if r.get("sharedBlame")]
        records = [r for r in records if not r.get("sharedBlame")]
    else:
        dropped = []
    names = list(payload.get("features") or sorted({k for r in records for k in (r.get("features") or {})}))
    folds, seed, l2 = int(payload.get("folds", 5)), int(payload.get("seed", 1)), float(payload.get("l2", 1.0))
    targets = {t: _target_report(records, names, t, folds, seed, l2) for t in ("broke", "failed")}
    want = payload.get("modelTarget", "broke")
    return {
        "records": len(records),
        "droppedSharedBlame": len(dropped),
        "features": names,
        "targets": targets,
        "model": targets.get(want, {}).get("model"),
        "modelTarget": want,
    }


def run_experiment_stats(payload: dict[str, Any]) -> dict[str, Any]:
    cells = list(payload.get("cells") or [])
    metrics = list(payload.get("metrics") or [])
    reference = payload.get("reference")
    conditions = list(dict.fromkeys(c["condition"] for c in cells))
    rows = []
    for metric in metrics:
        per_cond = {
            cond: {(c.get("subject"), c.get("seed")): c["values"].get(metric) for c in cells if c["condition"] == cond}
            for cond in conditions
        }
        clean = {cond: {k: float(v) for k, v in vals.items() if isinstance(v, (int, float)) and not math.isnan(v)} for cond, vals in per_cond.items()}
        ref = clean.get(reference, {})
        pvals, tests = {}, {}
        for cond in conditions:
            if cond == reference:
                continue
            shared = sorted(set(ref) & set(clean[cond]), key=str)
            x = [clean[cond][k] for k in shared]
            r = [ref[k] for k in shared]
            if len(shared) >= 5 and any(a != b for a, b in zip(x, r)):
                pvals[cond] = float(stats.wilcoxon(x, r).pvalue)
                tests[cond] = f"Wilcoxon signed-rank, {len(shared)} paired runs"
            else:
                pvals[cond] = mann_whitney(list(clean[cond].values()), list(ref.values()))
                tests[cond] = "Mann-Whitney U (unpaired)" if len(clean[cond]) >= 2 and len(ref) >= 2 else "too few runs"
        adj = holm(pvals)
        for cond in conditions:
            vals = list(clean[cond].values())
            rows.append({
                "metric": metric,
                "condition": cond,
                "stats": describe(vals),
                "isReference": cond == reference,
                "pVsReference": pvals.get(cond),
                "pHolm": adj.get(cond),
                "a12VsReference": a12(vals, list(ref.values())) if cond != reference and vals and ref else None,
                "test": tests.get(cond),
            })
    return {"reference": reference, "conditions": conditions, "metrics": metrics, "rows": _clean_nan(rows)}


def _clean_nan(obj: Any) -> Any:
    if isinstance(obj, float) and math.isnan(obj):
        return None
    if isinstance(obj, dict):
        return {k: _clean_nan(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean_nan(v) for v in obj]
    return obj


def run_readability(payload: dict[str, Any]) -> dict[str, Any]:
    """Un-blinded human ratings: mean original vs refactored, paired difference, Wilcoxon over pairs."""
    ratings: Sequence[dict] = payload.get("ratings") or []
    orig = [float(r["original"]) for r in ratings]
    ref = [float(r["refactored"]) for r in ratings]
    diff = [b - a for a, b in zip(orig, ref)]
    p = float(stats.wilcoxon(ref, orig).pvalue) if len(diff) >= 5 and any(d != 0 for d in diff) else None
    return _clean_nan({
        "n": len(ratings),
        "raters": len({r.get("rater") for r in ratings}),
        "original": describe(orig),
        "refactored": describe(ref),
        "difference": describe(diff),
        "preferRefactored": sum(1 for r in ratings if r.get("preferred") == "refactored"),
        "preferOriginal": sum(1 for r in ratings if r.get("preferred") == "original"),
        "wilcoxonP": p,
    })
