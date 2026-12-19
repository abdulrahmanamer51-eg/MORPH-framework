"""Refactoring-selection problem with interacting (non-separable) objectives.

Decision vector x in {0,1}^n: x_i = 1 means "apply the fix for smell i".

Objectives (both minimised):
  f_risk(x) = w_r * [ sum_i x_i r_i (1 + 0.1 c_i)  +  sum_{(i,j) in E} k_ij x_i x_j (r_i + r_j) ]
      -> modifying coupled code in the same change set compounds regression risk.
  f_debt(x) = w_d * max(0, sum_i (1 - x_i) d_i s_i  -  gamma * sum_{(i,j) in E} k_ij x_i x_j min(d_i, d_j))
      -> fixing coupled smells together yields a synergy (shared extraction / decoupling).

The pairwise terms make the problem a quadratic pseudo-boolean program, so a debt/risk
ratio greedy ordering is no longer exact; this is what justifies population-based search.
Effort (sum of remediation minutes of applied fixes) is reported but not optimised.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np

SEVERITY_FACTOR = {"INFO": 0.8, "MINOR": 0.9, "MAJOR": 1.0, "CRITICAL": 1.5, "BLOCKER": 1.8}
SYNERGY_GAMMA = 0.25


@dataclass
class RefactoringProblem:
    smell_ids: list[str]
    risk: np.ndarray
    debt: np.ndarray
    complexity: np.ndarray
    severity: np.ndarray
    effort_minutes: np.ndarray
    edges: list[tuple[int, int, float]]
    risk_weight: float = 1.5
    debt_weight: float = 1.2
    _pair_i: np.ndarray = field(init=False, repr=False)
    _pair_j: np.ndarray = field(init=False, repr=False)
    _pair_k: np.ndarray = field(init=False, repr=False)

    def __post_init__(self) -> None:
        if self.edges:
            arr = np.array(self.edges, dtype=float)
            self._pair_i = arr[:, 0].astype(int)
            self._pair_j = arr[:, 1].astype(int)
            self._pair_k = arr[:, 2]
        else:
            self._pair_i = np.zeros(0, dtype=int)
            self._pair_j = np.zeros(0, dtype=int)
            self._pair_k = np.zeros(0)
        self.risk_bound = float(self.evaluate(np.ones(self.n))[0]) or 1.0
        self.debt_bound = float(self.evaluate(np.zeros(self.n))[1]) or 1.0

    @property
    def n(self) -> int:
        return len(self.smell_ids)

    def coupled(self, i: int, limit: int | None = None) -> list[int]:
        """Coupled neighbours of smell i, strongest coupling first (optionally only the top `limit`)."""
        if not hasattr(self, "_strong_adj"):
            adj: list[list[tuple[float, int]]] = [[] for _ in range(self.n)]
            for a, b, k in self.edges:
                adj[a].append((k, b))
                adj[b].append((k, a))
            self._strong_adj = [[j for _, j in sorted(lst, key=lambda t: -t[0])] for lst in adj]
        nb = self._strong_adj[i]
        return nb if limit is None else nb[:max(0, int(limit))]

    @property
    def adjacency(self) -> list[list[int]]:
        adj: list[list[int]] = [[] for _ in range(self.n)]
        for i, j, _ in self.edges:
            adj[i].append(j)
            adj[j].append(i)
        return adj

    def evaluate(self, x: np.ndarray) -> np.ndarray:
        x = np.asarray(x, dtype=float)
        base_risk = np.sum(x * self.risk * (1.0 + 0.1 * self.complexity))
        base_debt = np.sum((1.0 - x) * self.debt * self.severity)
        if self._pair_i.size:
            both = x[self._pair_i] * x[self._pair_j]
            pair_risk = np.sum(self._pair_k * both * (self.risk[self._pair_i] + self.risk[self._pair_j]))
            synergy = SYNERGY_GAMMA * np.sum(
                self._pair_k * both * np.minimum(self.debt[self._pair_i], self.debt[self._pair_j])
            )
        else:
            pair_risk = 0.0
            synergy = 0.0
        f_risk = self.risk_weight * (base_risk + pair_risk)
        f_debt = self.debt_weight * max(0.0, base_debt - synergy)
        return np.array([f_risk, f_debt])

    def effort(self, x: np.ndarray) -> float:
        return float(np.sum(np.asarray(x, dtype=float) * self.effort_minutes) / 10.0)

    def normalize(self, F: np.ndarray) -> np.ndarray:
        """Problem-fixed normalisation into [0,1]^2 (identical for every algorithm and run)."""
        F = np.atleast_2d(np.asarray(F, dtype=float))
        return F / np.array([self.risk_bound, self.debt_bound])

    @classmethod
    def from_payload(cls, payload: dict[str, Any]) -> "RefactoringProblem":
        smells = payload["smells"]
        if not smells:
            raise ValueError("Problem requires at least one smell")
        ids = [str(s["id"]) for s in smells]
        index = {sid: k for k, sid in enumerate(ids)}

        def num(s: dict, key: str, default: float) -> float:
            v = s.get(key)
            return float(v) if isinstance(v, (int, float)) else default

        risk = np.array([num(s, "riskScore", 0.35) for s in smells])
        debt = np.array([num(s, "debtScore", 4.0) for s in smells])
        cplx = np.array([num(s, "complexity", 1.0) for s in smells])
        sev = np.array([SEVERITY_FACTOR.get(str(s.get("severity", "MAJOR")).upper(), 1.0) for s in smells])
        effort = np.array([num(s, "debtMinutes", 15.0) for s in smells])

        edges: list[tuple[int, int, float]] = []
        seen: set[tuple[int, int]] = set()
        for e in payload.get("edges", []) or []:
            a, b, w = e.get("source"), e.get("target"), float(e.get("weight", 0.5))
            if a not in index or b not in index or a == b:
                continue
            i, j = sorted((index[a], index[b]))
            if (i, j) in seen:
                continue
            seen.add((i, j))
            edges.append((i, j, w))
        weights = payload.get("weights", {}) or {}
        return cls(
            smell_ids=ids,
            risk=risk,
            debt=debt,
            complexity=cplx,
            severity=sev,
            effort_minutes=effort,
            edges=edges,
            risk_weight=float(weights.get("risk", 1.5)),
            debt_weight=float(weights.get("debt", 1.2)),
        )
