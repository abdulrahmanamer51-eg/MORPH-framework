"""Budgeted evaluator with a non-dominated archive and convergence logging."""
from __future__ import annotations

from collections import Counter

import numpy as np

from .metrics import hypervolume_2d, non_dominated_mask
from .problem import RefactoringProblem


class BudgetExhausted(Exception):
    pass


class Evaluator:
    """Counts every objective evaluation; algorithms may not exceed `budget`.

    Every algorithm in a benchmark gets the same budget, so comparisons are fair.
    HV of the archive (problem-fixed normalisation, reference point 1.1) is logged at
    regular checkpoints to give real convergence curves.
    """

    def __init__(self, problem: RefactoringProblem, budget: int, checkpoints: int = 20):
        self.problem = problem
        self.budget = int(budget)
        self.n_evals = 0
        self.X: list[np.ndarray] = []
        self.F: list[np.ndarray] = []
        self._cache: dict[bytes, np.ndarray] = {}
        self.events: Counter[str] = Counter()
        step = max(1, self.budget // checkpoints)
        self._checkpoints = set(range(step, self.budget + 1, step)) | {self.budget}
        self.history: list[dict[str, float]] = []
        # Incrementally maintained archive (unique decision vectors, not strictly dominated).
        self._arch_keys: list[bytes] = []
        self._arch_X: list[np.ndarray] = []
        self._arch_F: list[np.ndarray] = []

    @property
    def remaining(self) -> int:
        return self.budget - self.n_evals

    def __call__(self, x: np.ndarray) -> np.ndarray:
        if self.n_evals >= self.budget:
            raise BudgetExhausted()
        x = np.asarray(x, dtype=np.int8).copy()
        key = x.tobytes()
        f = self._cache.get(key)
        if f is None:
            f = self.problem.evaluate(x)
            self._cache[key] = f
            self._update_archive(key, x, f)
        self.n_evals += 1
        self.X.append(x)
        self.F.append(f)
        if self.n_evals in self._checkpoints:
            self.history.append({"evals": self.n_evals, "hv": self.archive_hv()})
        return f

    def try_eval(self, x: np.ndarray) -> np.ndarray | None:
        try:
            return self(x)
        except BudgetExhausted:
            return None

    def _update_archive(self, key: bytes, x: np.ndarray, f: np.ndarray) -> None:
        if self._arch_F:
            A = np.array(self._arch_F)
            if np.any(np.all(A <= f, axis=1) & np.any(A < f, axis=1)):
                return
            keep = ~(np.all(f <= A, axis=1) & np.any(f < A, axis=1))
            if not keep.all():
                idx = np.flatnonzero(keep)
                self._arch_keys = [self._arch_keys[i] for i in idx]
                self._arch_X = [self._arch_X[i] for i in idx]
                self._arch_F = [self._arch_F[i] for i in idx]
        self._arch_keys.append(key)
        self._arch_X.append(x)
        self._arch_F.append(f)

    def archive(self) -> tuple[np.ndarray, np.ndarray]:
        """Unique non-dominated solutions found so far, in order of first discovery."""
        if not self._arch_F:
            return np.zeros((0, self.problem.n), dtype=np.int8), np.zeros((0, 2))
        return np.array(self._arch_X), np.array(self._arch_F)

    def archive_hv(self) -> float:
        _, F = self.archive()
        return hypervolume_2d(self.problem.normalize(F)) if len(F) else 0.0
