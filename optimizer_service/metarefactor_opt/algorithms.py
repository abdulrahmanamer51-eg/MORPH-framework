"""Optimizer implementations.

Library-backed: Optuna (MOTPE, NSGA-II, CMA-ES) and pymoo (NSGA-II, NSGA-III).
Custom (numpy): QIEA, cyclic coordinate descent (CCMO), HQ-CCMO and the hybrid pipelines.

Every function has the signature  fn(problem, ev, rng, seed, params)  and simply keeps
calling `ev(x)` until the evaluation budget is exhausted (ev raises BudgetExhausted).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable

import numpy as np
import optuna
from pymoo.algorithms.moo.nsga2 import NSGA2
from pymoo.algorithms.moo.nsga3 import NSGA3
from pymoo.core.mutation import Mutation
from pymoo.core.problem import Problem
from pymoo.operators.crossover.pntx import TwoPointCrossover
from pymoo.operators.mutation.bitflip import BitflipMutation
from pymoo.operators.sampling.rnd import BinaryRandomSampling
from pymoo.optimize import minimize
from pymoo.util.ref_dirs import get_reference_directions

from .core import BudgetExhausted, Evaluator
from .metrics import non_dominated_mask
from .problem import RefactoringProblem

optuna.logging.set_verbosity(optuna.logging.WARNING)


# ----------------------------------------------------------------------------- helpers

def weight_vectors(k: int) -> np.ndarray:
    if k <= 1:
        return np.array([[0.5, 0.5]])
    a = np.linspace(0.0, 1.0, k)
    return np.clip(np.stack([a, 1.0 - a], axis=1), 1e-3, None)


def tcheby(problem: RefactoringProblem, f: np.ndarray, w: np.ndarray) -> float:
    return float(np.max(w * problem.normalize(f)[0]))


def weighted_sum(problem: RefactoringProblem, f: np.ndarray, w: np.ndarray) -> float:
    return float(np.sum(w * problem.normalize(f)[0]))


def greedy_order(problem: RefactoringProblem) -> np.ndarray:
    """Standalone debt-relief / risk-cost ratio, descending (ignores pairwise interactions)."""
    gain = problem.debt_weight * problem.debt * problem.severity
    cost = problem.risk_weight * problem.risk * (1.0 + 0.1 * problem.complexity) + 1e-9
    return np.argsort(-(gain / cost), kind="stable")


def ring_order(problem: RefactoringProblem, rng: np.random.Generator, use_graph: bool) -> list[int]:
    """Circular sweep order. With the graph, coupled smells are visited consecutively (BFS rings)."""
    n = problem.n
    if not use_graph or not problem.edges:
        return list(rng.permutation(n))
    adj = problem.adjacency
    degree = np.array([len(a) for a in adj])
    seen = np.zeros(n, dtype=bool)
    order: list[int] = []
    for start in np.argsort(-degree, kind="stable"):
        if seen[start]:
            continue
        queue = [int(start)]
        seen[start] = True
        while queue:
            v = queue.pop(0)
            order.append(v)
            for u in sorted(adj[v], key=lambda u: -degree[u]):
                if not seen[u]:
                    seen[u] = True
                    queue.append(u)
    return order


def archive_points(ev: Evaluator) -> np.ndarray:
    X, _ = ev.archive()
    return X


def phase_budget(ev: Evaluator, share: float) -> int:
    return max(1, int(round(ev.budget * share)))


# ----------------------------------------------------------------------------- local search phases

def pareto_local_search(problem: RefactoringProblem, ev: Evaluator, rng: np.random.Generator,
                        use_graph: bool, max_evals: int | None = None, max_coupled: int | None = None) -> None:
    """Archive-based Pareto Local Search (Paquete et al.) with 1-flip (+ coupled 2-flip) neighbourhood."""
    stop_at = ev.n_evals + max_evals if max_evals is not None else ev.budget
    adj = problem.adjacency if use_graph else None
    explored: set[bytes] = set()
    while ev.n_evals < stop_at:
        X, _ = ev.archive()
        if len(X) == 0:
            ev(rng.integers(0, 2, problem.n))
            continue
        pending = [x for x in X if x.tobytes() not in explored]
        if not pending:
            base = X[rng.integers(len(X))].copy()
            flips = rng.choice(problem.n, size=min(problem.n, max(2, problem.n // 10)), replace=False)
            base[flips] ^= 1
            ev(base)
            ev.events["pls_perturbations"] += 1
            continue
        x = pending[rng.integers(len(pending))]
        explored.add(x.tobytes())
        moves: list[tuple[int, ...]] = [(i,) for i in rng.permutation(problem.n)]
        if adj is not None:
            moves += [(i, j) for i in range(problem.n) for j in problem.coupled(i, max_coupled) if i < j]
        for mv in moves:
            if ev.n_evals >= stop_at:
                return
            y = x.copy()
            y[list(mv)] ^= 1
            ev(y)
            if len(mv) == 2:
                ev.events["pls_coupled_moves"] += 1


def cyclic_coordinate_descent(problem: RefactoringProblem, ev: Evaluator, rng: np.random.Generator,
                              weights: np.ndarray, use_graph: bool, max_evals: int | None = None,
                              scalar: Callable = tcheby, starts: np.ndarray | None = None,
                              max_coupled: int | None = None) -> None:
    """Decomposition + cyclic coordinate descent.

    For each weight vector, sweep the decision variables in circular (ring) order, flipping a
    coordinate (and, if graph-aware, the coordinate together with each coupled neighbour) whenever
    the scalarised objective improves. Sweeps repeat until a full cycle brings no improvement.
    """
    stop_at = ev.n_evals + max_evals if max_evals is not None else ev.budget
    adj = problem.adjacency
    order = ring_order(problem, rng, use_graph)
    w_idx = 0
    while ev.n_evals < stop_at:
        w = weights[w_idx % len(weights)]
        w_idx += 1
        if starts is not None and len(starts):
            cand = starts
        else:
            cand = archive_points(ev)
        if len(cand):
            Fc = np.array([problem.evaluate(c) for c in cand])
            x = cand[int(np.argmin([scalar(problem, f, w) for f in Fc]))].copy()
            if w_idx > len(weights):
                k = max(1, problem.n // 8)
                x[rng.choice(problem.n, size=k, replace=False)] ^= 1
        else:
            x = rng.integers(0, 2, problem.n).astype(np.int8)
        if ev.n_evals >= stop_at:
            return
        fx = scalar(problem, ev(x), w)
        improved = True
        while improved:
            improved = False
            for i in order:
                moves = [(i,)] + ([(i, j) for j in problem.coupled(i, max_coupled)] if use_graph else [])
                for mv in moves:
                    if ev.n_evals >= stop_at:
                        return
                    y = x.copy()
                    y[list(mv)] ^= 1
                    fy = scalar(problem, ev(y), w)
                    if fy < fx - 1e-12:
                        x, fx, improved = y, fy, True
                        ev.events["ccd_coupled_moves_accepted" if len(mv) == 2 else "ccd_moves_accepted"] += 1
        ev.events["ccd_local_optima"] += 1


def qiea_phase(problem: RefactoringProblem, ev: Evaluator, rng: np.random.Generator, pop: int,
               max_evals: int | None = None, delta: float = 0.01 * math.pi, p_not: float = 0.05,
               scalar_w: np.ndarray | None = None) -> None:
    """Quantum-inspired EA (Han & Kim, 2002) with archive guidance (multi-objective variant).

    Each individual is a vector of Q-bit angles theta (P[bit=1] = sin^2 theta). Observation samples
    binary solutions; a rotation gate moves theta toward a guide (random non-dominated archive member,
    or the best scalarised solution when scalar_w is given); the H-epsilon gate keeps angles away from
    0 / pi/2; a Q-bit NOT gate (swap of amplitudes) is applied with probability p_not per individual.
    """
    stop_at = ev.n_evals + max_evals if max_evals is not None else ev.budget
    n = problem.n
    eps = 0.02 * math.pi
    theta = np.full((pop, n), math.pi / 4)
    best_scalar = (None, math.inf)
    while ev.n_evals < stop_at:
        P = (rng.random((pop, n)) < np.sin(theta) ** 2).astype(np.int8)
        Fp = []
        for k in range(pop):
            if ev.n_evals >= stop_at:
                return
            f = ev(P[k])
            Fp.append(f)
            if scalar_w is not None:
                s = weighted_sum(problem, f, scalar_w)
                if s < best_scalar[1]:
                    best_scalar = (P[k].copy(), s)
        X_arch, F_arch = ev.archive()
        for k in range(len(Fp)):
            if scalar_w is not None:
                guide = best_scalar[0]
            else:
                if len(X_arch) == 0:
                    continue
                g = rng.integers(len(X_arch))
                if np.all(Fp[k] <= F_arch[g]) and np.any(Fp[k] < F_arch[g]):
                    continue
                guide = X_arch[g]
            diff = guide.astype(int) - P[k].astype(int)
            theta[k] += delta * diff
        theta = np.clip(theta, eps, math.pi / 2 - eps)
        mutate = rng.random(pop) < p_not
        for k in np.flatnonzero(mutate):
            j = rng.integers(n)
            theta[k, j] = math.pi / 2 - theta[k, j]
            ev.events["qbit_not_gate_mutations"] += 1


def random_sampling_phase(problem: RefactoringProblem, ev: Evaluator, rng: np.random.Generator,
                          max_evals: int | None = None) -> None:
    stop_at = ev.n_evals + max_evals if max_evals is not None else ev.budget
    while ev.n_evals < stop_at:
        ev(rng.integers(0, 2, problem.n))


def simulated_annealing_phase(problem: RefactoringProblem, ev: Evaluator, rng: np.random.Generator,
                              use_graph: bool, max_evals: int | None = None, t0: float = 0.05,
                              cooling: float = 0.95, chain_len: int = 20) -> None:
    """Multi-objective SA via random Tchebycheff weights per chain and Metropolis acceptance."""
    stop_at = ev.n_evals + max_evals if max_evals is not None else ev.budget
    adj = problem.adjacency
    while ev.n_evals < stop_at:
        X = archive_points(ev)
        x = X[rng.integers(len(X))].copy() if len(X) else rng.integers(0, 2, problem.n).astype(np.int8)
        a = rng.random()
        w = np.array([max(a, 1e-3), max(1 - a, 1e-3)])
        fx = tcheby(problem, ev(x), w)
        T = t0
        while T > 1e-4 and ev.n_evals < stop_at:
            for _ in range(chain_len):
                if ev.n_evals >= stop_at:
                    return
                y = x.copy()
                i = rng.integers(problem.n)
                y[i] ^= 1
                if use_graph and adj[i] and rng.random() < 0.5:
                    y[adj[i][rng.integers(len(adj[i]))]] ^= 1
                fy = tcheby(problem, ev(y), w)
                d = fy - fx
                if d < 0 or rng.random() < math.exp(-d / T):
                    if d > 0:
                        ev.events["sa_uphill_accepted"] += 1
                    x, fx = y, fy
            T *= cooling


# ----------------------------------------------------------------------------- library adapters

class _PymooAdapter(Problem):
    def __init__(self, problem: RefactoringProblem, ev: Evaluator):
        super().__init__(n_var=problem.n, n_obj=2, xl=0, xu=1, vtype=bool)
        self._p, self._ev = problem, ev

    def _evaluate(self, X, out, *args, **kwargs):
        F = []
        for x in np.asarray(X).astype(np.int8):
            f = self._ev.try_eval(x)
            F.append(f if f is not None else self._p.evaluate(x))
        out["F"] = np.array(F)


class GraphGroupMutation(Mutation):
    """Bit-flip mutation plus a blast-radius group move: with prob `p_group`, a random smell's
    coupled neighbourhood is aligned to the smell's new value (decomposition by coupling graph)."""

    def __init__(self, adjacency: list[list[int]], p_group: float = 0.3, **kwargs):
        super().__init__(**kwargs)
        self.adj = adjacency
        self.p_group = p_group

    def _do(self, problem, X, **kwargs):
        X = np.asarray(X).astype(bool).copy()
        n = X.shape[1]
        flip = np.random.random(X.shape) < 1.0 / n
        X = np.logical_xor(X, flip)
        for row in X:
            if np.random.random() < self.p_group:
                i = np.random.randint(n)
                row[i] = ~row[i]
                for j in self.adj[i]:
                    row[j] = row[i]
        return X


def init_solutions(params: dict) -> np.ndarray | None:
    """Fair-seeding solutions injected into every optimizer (None when seeding is off)."""
    X = params.get("_init")
    return None if X is None or len(X) == 0 else np.asarray(X, dtype=np.int8)


def evaluate_init(ev: Evaluator, params: dict) -> None:
    """Archive-based methods: evaluate the seeding solutions first (counted against the budget)."""
    X = init_solutions(params)
    if X is not None:
        for x in X:
            if ev.try_eval(x) is None:
                return
        ev.events["seed_solutions_evaluated"] += len(X)


def seeded_population(params: dict, pop: int, n: int, rng: np.random.Generator, extra: np.ndarray | None = None):
    """Initial population = algorithm-specific seeds + fair-seeding solutions, padded randomly.
    Returns a pymoo sampling object (or an array of individuals)."""
    parts = [a for a in (init_solutions(params), extra) if a is not None and len(a)]
    if not parts:
        return BinaryRandomSampling()
    return _pad_population(np.vstack(parts), pop, n, rng)


def enqueue_init(study: optuna.Study, params: dict, n: int, continuous: bool = False) -> None:
    X = init_solutions(params)
    if X is None:
        return
    for x in X:
        study.enqueue_trial({f"x{i}": (float(x[i]) if continuous else int(x[i])) for i in range(n)})


def _pad_population(X0: np.ndarray, pop: int, n: int, rng: np.random.Generator) -> np.ndarray:
    X0 = np.unique(np.asarray(X0, dtype=bool).reshape(-1, n), axis=0)[:pop]
    if len(X0) < pop:
        X0 = np.vstack([X0, rng.integers(0, 2, (pop - len(X0), n)).astype(bool)])
    return X0


def run_pymoo(problem, ev, seed, algorithm, n_eval) -> None:
    if n_eval <= 0:
        return
    minimize(_PymooAdapter(problem, ev), algorithm, termination=("n_eval", n_eval), seed=seed, verbose=False)


def nsga2_algorithm(pop: int, sampling=None, mutation=None) -> NSGA2:
    return NSGA2(
        pop_size=pop,
        sampling=sampling if sampling is not None else BinaryRandomSampling(),
        crossover=TwoPointCrossover(),
        mutation=mutation if mutation is not None else BitflipMutation(),
        eliminate_duplicates=True,
    )


def _optuna_binary(problem: RefactoringProblem, ev: Evaluator):
    def objective(trial: optuna.Trial):
        x = np.array([trial.suggest_int(f"x{i}", 0, 1) for i in range(problem.n)], dtype=np.int8)
        f = ev(x)
        return float(f[0]), float(f[1])
    return objective


def run_optuna_mo(problem, ev, sampler, n_trials, params: dict | None = None) -> optuna.Study:
    study = optuna.create_study(directions=["minimize", "minimize"], sampler=sampler)
    enqueue_init(study, params or {}, problem.n)
    if n_trials > 0:
        study.optimize(_optuna_binary(problem, ev), n_trials=n_trials, catch=())
    return study


def run_optuna_cmaes_decomposed(problem, ev, seed, n_trials, k_weights: int = 5, sigma0: float | None = None,
                                params: dict | None = None, separable: bool = True) -> None:
    """Optuna's CmaEsSampler is single-objective; we decompose with Tchebycheff weights and run
    one CMA-ES study per weight (continuous relaxation thresholded at 0.5). All evaluations feed
    the shared non-dominated archive.

    `separable` (default) uses sep-CMA-ES (diagonal covariance, O(n) per sample). Full CMA-ES samples
    with an n x n matrix and resamples until all n values lie in [0, 1]; at n = 676 smells no
    3000-evaluation run finished within 38 h on 16 cores (measured on commons-lang Lang-1f)."""
    W = weight_vectors(k_weights)
    per = max(1, n_trials // len(W))
    for idx, w in enumerate(W):
        trials = per if idx < len(W) - 1 else n_trials - per * (len(W) - 1)
        if trials <= 0 or ev.remaining <= 0:
            continue

        def objective(trial: optuna.Trial, w=w):
            z = np.array([trial.suggest_float(f"x{i}", 0.0, 1.0) for i in range(problem.n)])
            f = ev((z >= 0.5).astype(np.int8))
            return tcheby(problem, f, w)

        sampler = optuna.samplers.CmaEsSampler(seed=seed + idx, n_startup_trials=1, sigma0=sigma0,
                                               warn_independent_sampling=False, use_separable_cma=separable)
        study = optuna.create_study(direction="minimize", sampler=sampler)
        if idx == 0:
            enqueue_init(study, params or {}, problem.n, continuous=True)
        study.optimize(objective, n_trials=min(trials, ev.remaining), catch=())


# ----------------------------------------------------------------------------- algorithms

def alg_greedy(problem, ev, rng, seed, params):
    """Deterministic baseline: fix the k best smells by standalone debt/risk ratio, k = 0..n."""
    order = greedy_order(problem)
    ks = np.arange(problem.n + 1)
    if len(ks) > ev.budget:
        ks = np.unique(np.linspace(0, problem.n, ev.budget).round().astype(int))
    for k in ks:
        x = np.zeros(problem.n, dtype=np.int8)
        x[order[:k]] = 1
        ev(x)


def alg_optuna_motpe(problem, ev, rng, seed, params):
    sampler = optuna.samplers.TPESampler(
        seed=seed, n_startup_trials=int(params.get("nStartupTrials", 10)),
        multivariate=bool(params.get("multivariate", True)),
    )
    run_optuna_mo(problem, ev, sampler, ev.remaining, params)


def alg_optuna_nsga2(problem, ev, rng, seed, params):
    sampler = optuna.samplers.NSGAIISampler(population_size=int(params.get("popSize", 40)), seed=seed)
    run_optuna_mo(problem, ev, sampler, ev.remaining, params)


def alg_optuna_cmaes(problem, ev, rng, seed, params):
    run_optuna_cmaes_decomposed(problem, ev, seed, ev.remaining, k_weights=int(params.get("nWeights", 5)),
                                sigma0=params.get("sigma0"), params=params,
                                separable=bool(params.get("separableCma", True)))


def alg_pymoo_nsga2(problem, ev, rng, seed, params):
    pop = int(params.get("popSize", 40))
    run_pymoo(problem, ev, seed, nsga2_algorithm(pop, sampling=seeded_population(params, pop, problem.n, rng)), ev.remaining)


def alg_qiea(problem, ev, rng, seed, params):
    evaluate_init(ev, params)
    qiea_phase(problem, ev, rng, pop=int(params.get("popSize", 20)),
               delta=float(params.get("rotationDelta", 0.01 * math.pi)),
               p_not=float(params.get("notGateProb", 0.05)))


def alg_ccmo(problem, ev, rng, seed, params):
    evaluate_init(ev, params)
    cyclic_coordinate_descent(problem, ev, rng, weight_vectors(int(params.get("nWeights", 11))), use_graph=True,
                              max_coupled=params.get("maxCoupledMoves"))


@dataclass(frozen=True)
class HQFlags:
    quantum: bool = True
    circular: bool = True
    memetic: bool = True
    graph: bool = True
    multi_objective: bool = True


def alg_hq_ccmo(problem, ev, rng, seed, params, flags: HQFlags | None = None):
    """Hybrid: QIEA global exploration -> cyclic coordinate descent -> Pareto local search.

    Ablation switches (flags) disable one component at a time; the evaluation budget of a disabled
    phase is redistributed proportionally to the remaining phases, so every variant uses the same
    total budget. Without `quantum`, exploration is uniform random sampling.
    Without `multi_objective`, all phases optimise a single weighted sum (w = 0.5, 0.5).
    """
    flags = flags or HQFlags()
    evaluate_init(ev, params)
    explore = float(params.get("exploreShare", 0.4))
    rest = (1.0 - explore) / 2
    shares = {"explore": explore, "circular": rest if flags.circular else 0.0, "memetic": rest if flags.memetic else 0.0}
    total = sum(shares.values())
    shares = {k: v / total for k, v in shares.items()}
    pop = int(params.get("popSize", 20))
    scalar_w = None if flags.multi_objective else np.array([0.5, 0.5])
    mc = params.get("maxCoupledMoves")
    weights = weight_vectors(int(params.get("nWeights", 11))) if flags.multi_objective else np.array([[0.5, 0.5]])

    explore_n = phase_budget(ev, shares["explore"])
    if flags.quantum:
        qiea_phase(problem, ev, rng, pop=pop, max_evals=explore_n, scalar_w=scalar_w,
                   delta=float(params.get("rotationDelta", 0.01 * math.pi)))
    else:
        random_sampling_phase(problem, ev, rng, max_evals=explore_n)

    phases = [p for p in ("circular", "memetic") if shares[p] > 0]
    for idx, phase in enumerate(phases):
        last = idx == len(phases) - 1
        n_phase = None if last else phase_budget(ev, shares[phase])
        if phase == "circular":
            cyclic_coordinate_descent(problem, ev, rng, weights, use_graph=flags.graph, max_evals=n_phase,
                                      scalar=tcheby if flags.multi_objective else weighted_sum, max_coupled=mc)
        elif flags.multi_objective:
            pareto_local_search(problem, ev, rng, use_graph=flags.graph, max_evals=n_phase, max_coupled=mc)
        else:
            cyclic_coordinate_descent(problem, ev, rng, weights, use_graph=flags.graph, max_evals=n_phase,
                                      scalar=weighted_sum, max_coupled=mc)
    if not phases:
        if flags.quantum:
            qiea_phase(problem, ev, rng, pop=pop, scalar_w=scalar_w)
        else:
            random_sampling_phase(problem, ev, rng)


def alg_hybrid_nsga2_ls(problem, ev, rng, seed, params):
    pop = int(params.get("popSize", 40))
    run_pymoo(problem, ev, seed, nsga2_algorithm(pop, sampling=seeded_population(params, pop, problem.n, rng)),
              phase_budget(ev, float(params.get("nsgaShare", 0.7))))
    pareto_local_search(problem, ev, rng, use_graph=True, max_coupled=params.get("maxCoupledMoves"))


def alg_hybrid_motpe_nsga3(problem, ev, rng, seed, params):
    pop = int(params.get("popSize", 40))
    sampler = optuna.samplers.TPESampler(seed=seed, n_startup_trials=int(params.get("nStartupTrials", 10)),
                                         multivariate=True)
    run_optuna_mo(problem, ev, sampler, min(ev.remaining, phase_budget(ev, float(params.get("motpeShare", 0.3)))), params)
    X = np.array(ev.X) if ev.X else np.zeros((0, problem.n))
    if len(X):
        F = np.array(ev.F)
        nd = non_dominated_mask(F)
        order = np.concatenate([np.flatnonzero(nd), np.flatnonzero(~nd)[np.argsort(F[~nd].sum(axis=1))]])
        X = X[order]
    X0 = _pad_population(X, pop, problem.n, rng)
    ref_dirs = get_reference_directions("das-dennis", 2, n_partitions=max(1, pop - 1))
    algo = NSGA3(ref_dirs=ref_dirs, pop_size=pop, sampling=X0, crossover=TwoPointCrossover(),
                 mutation=BitflipMutation(), eliminate_duplicates=True)
    run_pymoo(problem, ev, seed, algo, ev.remaining)


def alg_hybrid_ga_greedy(problem, ev, rng, seed, params):
    pop = int(params.get("popSize", 40))
    order = greedy_order(problem)
    ks = np.unique(np.linspace(0, problem.n, min(pop, problem.n + 1)).round().astype(int))
    seeds = np.zeros((len(ks), problem.n), dtype=bool)
    for r, k in enumerate(ks):
        seeds[r, order[:k]] = True
    X0 = _pad_population(seeds, pop, problem.n, rng)
    algo = nsga2_algorithm(pop, sampling=X0, mutation=GraphGroupMutation(problem.adjacency,
                                                                       p_group=float(params.get("groupMutationProb", 0.3))))
    run_pymoo(problem, ev, seed, algo, ev.remaining)


def alg_hybrid_cmaes_sa(problem, ev, rng, seed, params):
    run_optuna_cmaes_decomposed(problem, ev, seed, phase_budget(ev, float(params.get("cmaShare", 0.5))), k_weights=3,
                                params=params, separable=bool(params.get("separableCma", True)))
    simulated_annealing_phase(problem, ev, rng, use_graph=True, t0=float(params.get("saT0", 0.05)))


@dataclass(frozen=True)
class AlgorithmSpec:
    key: str
    name: str
    category: str
    implementation: str
    description: str
    fn: Callable


ALGORITHMS: dict[str, AlgorithmSpec] = {s.key: s for s in [
    AlgorithmSpec("HYBRID_QUANTUM_CIRCULAR_MEMETIC", "Hybrid Quantum-Inspired Circular Memetic (HQ-CCMO)",
                  "Hybrid Metaheuristic", "custom numpy",
                  "QIEA exploration (40%) -> graph-ordered cyclic coordinate descent (30%) -> Pareto local search (30%)",
                  alg_hq_ccmo),
    AlgorithmSpec("QUANTUM_QIEA", "Quantum-Inspired Evolutionary Algorithm (QIEA)", "Quantum Metaheuristic",
                  "custom numpy", "Han & Kim (2002) Q-bit EA, archive-guided rotation gate, H-epsilon and NOT gates",
                  alg_qiea),
    AlgorithmSpec("CIRCULAR_CYCLIC_COORDINATE", "Circular Permutation & Cyclic Coordinate (CCMO)",
                  "Circular & Orbit Optimizer", "custom numpy",
                  "Tchebycheff decomposition with cyclic coordinate descent over a coupling-graph ring order",
                  alg_ccmo),
    AlgorithmSpec("HYBRID_NSGA2_LOCAL_SEARCH", "Hybrid Memetic NSGA-II + Local Search", "Hybrid Metaheuristic",
                  "pymoo NSGA2 + custom PLS", "pymoo NSGA-II (70% budget) followed by Pareto local search (30%)",
                  alg_hybrid_nsga2_ls),
    AlgorithmSpec("HYBRID_MOTPE_NSGA3", "Hybrid Optuna MOTPE + NSGA-III Reference Directions",
                  "Hybrid Metaheuristic", "optuna TPESampler + pymoo NSGA3",
                  "Optuna MOTPE (30%) seeds the initial population of pymoo NSGA-III with Das-Dennis directions (70%)",
                  alg_hybrid_motpe_nsga3),
    AlgorithmSpec("HYBRID_GA_GREEDY", "Hybrid GA + Graph Blast-Radius Decomposition", "Hybrid Metaheuristic",
                  "pymoo NSGA2 + custom operators",
                  "Greedy-ratio seeded NSGA-II with coupling-graph group mutation",
                  alg_hybrid_ga_greedy),
    AlgorithmSpec("HYBRID_CMAES_SIMULATED_ANNEALING", "Hybrid CMA-ES + Metropolis Simulated Annealing",
                  "Hybrid Metaheuristic", "optuna CmaEsSampler (separable) + custom SA",
                  "Tchebycheff-decomposed Optuna sep-CMA-ES (50%) then archive-seeded multi-objective SA (50%)",
                  alg_hybrid_cmaes_sa),
    AlgorithmSpec("OPTUNA_MOTPE", "Optuna Multi-Objective TPE (MOTPE)", "Bayesian / TPE",
                  "optuna TPESampler", "optuna.samplers.TPESampler(multivariate=True), two minimised objectives",
                  alg_optuna_motpe),
    AlgorithmSpec("OPTUNA_NSGA2", "Optuna NSGA-II Sampler", "Genetic / Evolutionary", "optuna NSGAIISampler",
                  "optuna.samplers.NSGAIISampler (crowding-distance NSGA-II)", alg_optuna_nsga2),
    AlgorithmSpec("OPTUNA_CMAES", "Optuna CMA-ES (Tchebycheff decomposition)", "Bayesian / TPE",
                  "optuna CmaEsSampler (separable)",
                  "optuna.samplers.CmaEsSampler(use_separable_cma=True) per weight vector (single-objective sampler, decomposed)",
                  alg_optuna_cmaes),
    AlgorithmSpec("PYMOO_NSGA2", "PyMoo Classic NSGA-II", "Genetic / Evolutionary", "pymoo NSGA2",
                  "pymoo.algorithms.moo.nsga2.NSGA2, binary sampling, two-point crossover, bit-flip mutation",
                  alg_pymoo_nsga2),
    AlgorithmSpec("GREEDY_BASELINE", "Greedy Heuristic Baseline", "Baseline Heuristic", "custom numpy",
                  "Deterministic prefixes of the standalone debt/risk ratio ordering (ignores interactions)",
                  alg_greedy),
]}

ABLATION_VARIANTS: dict[str, tuple[str, str, HQFlags]] = {
    "M0": ("Full HQ-CCMO", "All components enabled", HQFlags()),
    "M1": ("w/o Quantum exploration", "QIEA phase replaced by uniform random sampling", HQFlags(quantum=False)),
    "M2": ("w/o Circular coordinate descent", "CCD phase removed (budget redistributed)", HQFlags(circular=False)),
    "M3": ("w/o Memetic Pareto local search", "PLS phase removed (budget redistributed)", HQFlags(memetic=False)),
    "M4": ("w/o Graph blast-radius guidance", "Random sweep order, no coupled-pair moves", HQFlags(graph=False)),
    "M5": ("w/o Multi-objective search", "All phases optimise a single weighted sum", HQFlags(multi_objective=False)),
}


def run_algorithm(key: str, problem: RefactoringProblem, ev: Evaluator, seed: int, params: dict,
                  flags: HQFlags | None = None) -> None:
    rng = np.random.default_rng(seed)
    np.random.seed(seed % (2 ** 32))
    if params.get("seedExtremes"):
        # Fair seeding: the two extreme plans ("fix nothing", "fix everything") are given to every optimizer.
        params = {**params, "_init": np.array([np.zeros(problem.n, np.int8), np.ones(problem.n, np.int8)])}
    try:
        if flags is not None:
            alg_hq_ccmo(problem, ev, rng, seed, params, flags=flags)
        else:
            ALGORITHMS[key].fn(problem, ev, rng, seed, params)
    except BudgetExhausted:
        pass
