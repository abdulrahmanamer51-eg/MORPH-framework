"""Multi-objective quality indicators (minimisation, 2 objectives, normalised space)."""
from __future__ import annotations

import numpy as np

REF_POINT = np.array([1.1, 1.1])


def non_dominated_mask(F: np.ndarray) -> np.ndarray:
    F = np.atleast_2d(np.asarray(F, dtype=float))
    n = len(F)
    mask = np.ones(n, dtype=bool)
    for i in range(n):
        if not mask[i]:
            continue
        dominated_by = np.all(F <= F[i], axis=1) & np.any(F < F[i], axis=1)
        if dominated_by.any():
            mask[i] = False
    return mask


def unique_front(F: np.ndarray) -> np.ndarray:
    F = np.atleast_2d(np.asarray(F, dtype=float))
    if len(F) == 0:
        return F
    F = F[non_dominated_mask(F)]
    return np.unique(F, axis=0)


def hypervolume_2d(F_norm: np.ndarray, ref: np.ndarray = REF_POINT) -> float:
    """Exact 2-D hypervolume dominated by F_norm and bounded by `ref` (minimisation)."""
    F = unique_front(F_norm)
    F = F[np.all(F < ref, axis=1)] if len(F) else F
    if len(F) == 0:
        return 0.0
    F = F[np.argsort(F[:, 0])]
    hv, prev_y = 0.0, ref[1]
    for x, y in F:
        hv += (ref[0] - x) * (prev_y - y)
        prev_y = y
    return float(hv)


def igd_plus(F_norm: np.ndarray, reference_front: np.ndarray) -> float:
    """IGD+ (Ishibuchi et al., 2015): mean over reference points of the dominance-aware distance."""
    A = np.atleast_2d(np.asarray(F_norm, dtype=float))
    Z = np.atleast_2d(np.asarray(reference_front, dtype=float))
    if len(A) == 0 or len(Z) == 0:
        return float("nan")
    diff = np.maximum(A[None, :, :] - Z[:, None, :], 0.0)
    d = np.sqrt(np.sum(diff ** 2, axis=2)).min(axis=1)
    return float(d.mean())


def spacing(F_norm: np.ndarray) -> float:
    """Schott's spacing metric (L1 nearest-neighbour distance std); 0 for fronts with < 2 points."""
    F = unique_front(F_norm)
    if len(F) < 2:
        return 0.0
    dist = np.abs(F[:, None, :] - F[None, :, :]).sum(axis=2)
    np.fill_diagonal(dist, np.inf)
    d = dist.min(axis=1)
    return float(np.sqrt(np.sum((d - d.mean()) ** 2) / (len(d) - 1)))


def knee_index(F_norm: np.ndarray, risk_w: float, debt_w: float) -> int:
    """Weighted Euclidean distance to the ideal point after min-max scaling of the front."""
    F = np.atleast_2d(F_norm)
    lo, hi = F.min(axis=0), F.max(axis=0)
    span = np.where(hi - lo > 0, hi - lo, 1.0)
    S = (F - lo) / span
    d = np.sqrt((S[:, 0] * risk_w) ** 2 + (S[:, 1] * debt_w) ** 2)
    return int(np.argmin(d))
