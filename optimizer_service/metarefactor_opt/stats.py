"""Non-parametric statistics recommended for stochastic SBSE comparisons (Arcuri & Briand, 2011)."""
from __future__ import annotations

import math
from typing import Sequence

import numpy as np
from scipy import stats


def describe(values: Sequence[float]) -> dict[str, float]:
    a = np.asarray([v for v in values if v is not None and not math.isnan(v)], dtype=float)
    if a.size == 0:
        return {k: float("nan") for k in ("median", "mean", "std", "q1", "q3", "min", "max")} | {"n": 0}
    return {
        "median": float(np.median(a)),
        "mean": float(a.mean()),
        "std": float(a.std(ddof=1)) if a.size > 1 else 0.0,
        "q1": float(np.percentile(a, 25)),
        "q3": float(np.percentile(a, 75)),
        "min": float(a.min()),
        "max": float(a.max()),
        "n": int(a.size),
    }


def a12(x: Sequence[float], y: Sequence[float]) -> float:
    """Vargha-Delaney A12: probability that a value from x is larger than one from y (ties count 0.5)."""
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    if x.size == 0 or y.size == 0:
        return float("nan")
    gt = (x[:, None] > y[None, :]).sum()
    eq = (x[:, None] == y[None, :]).sum()
    return float((gt + 0.5 * eq) / (x.size * y.size))


def a12_magnitude(v: float) -> str:
    d = abs(v - 0.5)
    if math.isnan(d):
        return "n/a"
    return "negligible" if d < 0.06 else "small" if d < 0.14 else "medium" if d < 0.21 else "large"


def mann_whitney(x: Sequence[float], y: Sequence[float]) -> float:
    """Two-sided Wilcoxon rank-sum / Mann-Whitney U p-value for independent runs."""
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    if x.size < 2 or y.size < 2:
        return float("nan")
    if np.all(x == x[0]) and np.all(y == y[0]) and x[0] == y[0]:
        return 1.0
    return float(stats.mannwhitneyu(x, y, alternative="two-sided").pvalue)


def holm(pvalues: dict[str, float]) -> dict[str, float]:
    """Holm-Bonferroni step-down adjustment (family-wise error control)."""
    items = [(k, p) for k, p in pvalues.items() if p is not None and not math.isnan(p)]
    items.sort(key=lambda kv: kv[1])
    m = len(items)
    adjusted: dict[str, float] = {k: float("nan") for k in pvalues}
    running = 0.0
    for rank, (k, p) in enumerate(items):
        running = max(running, min(1.0, (m - rank) * p))
        adjusted[k] = running
    return adjusted


def kruskal(groups: dict[str, Sequence[float]]) -> float:
    samples = [np.asarray(v, dtype=float) for v in groups.values() if len(v) > 1]
    if len(samples) < 2:
        return float("nan")
    flat = np.concatenate(samples)
    if np.all(flat == flat[0]):
        return 1.0
    return float(stats.kruskal(*samples).pvalue)
