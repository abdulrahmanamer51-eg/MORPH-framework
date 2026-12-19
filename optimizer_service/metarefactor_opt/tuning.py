"""Equal-effort parameter tuning.

Protocol (identical for every optimizer, so no algorithm receives more tuning effort than another):
  * exactly CONFIGS_PER_ALGORITHM candidate configurations per optimizer (the greedy baseline has no
    parameters and therefore a single configuration);
  * each configuration is run `tuneRuns` times with the benchmark budget;
  * tuning seeds are disjoint from the benchmark seeds (offset TUNING_SEED_OFFSET), so the reported
    benchmark runs never reuse a run that was used to choose the parameters;
  * the configuration with the highest median hypervolume is selected (ties -> the earlier, default config).
The first configuration of every space is the algorithm's default.
"""
from __future__ import annotations

import math

import numpy as np

from .algorithms import ALGORITHMS
from .parallel import pool_settings, run_jobs
from .problem import RefactoringProblem
from .stats import describe

CONFIGS_PER_ALGORITHM = 4
TUNING_SEED_OFFSET = 10_000
PI = math.pi

TUNING_SPACE: dict[str, list[dict]] = {
    "HYBRID_QUANTUM_CIRCULAR_MEMETIC": [
        {"rotationDelta": 0.01 * PI, "exploreShare": 0.4, "maxCoupledMoves": None},
        {"rotationDelta": 0.05 * PI, "exploreShare": 0.4, "maxCoupledMoves": 2},
        {"rotationDelta": 0.01 * PI, "exploreShare": 0.2, "maxCoupledMoves": 2},
        {"rotationDelta": 0.05 * PI, "exploreShare": 0.6, "maxCoupledMoves": 0},
    ],
    "QUANTUM_QIEA": [
        {"popSize": 20, "rotationDelta": 0.01 * PI},
        {"popSize": 20, "rotationDelta": 0.05 * PI},
        {"popSize": 10, "rotationDelta": 0.025 * PI},
        {"popSize": 40, "rotationDelta": 0.025 * PI},
    ],
    "CIRCULAR_CYCLIC_COORDINATE": [
        {"nWeights": 11, "maxCoupledMoves": None}, {"nWeights": 11, "maxCoupledMoves": 2},
        {"nWeights": 21, "maxCoupledMoves": 2}, {"nWeights": 41, "maxCoupledMoves": 0},
    ],
    "HYBRID_NSGA2_LOCAL_SEARCH": [
        {"popSize": 40, "nsgaShare": 0.7}, {"popSize": 20, "nsgaShare": 0.7},
        {"popSize": 80, "nsgaShare": 0.7}, {"popSize": 40, "nsgaShare": 0.7, "maxCoupledMoves": 2},
    ],
    "HYBRID_MOTPE_NSGA3": [
        {"popSize": 40, "motpeShare": 0.3}, {"popSize": 20, "motpeShare": 0.3},
        {"popSize": 80, "motpeShare": 0.3}, {"popSize": 40, "motpeShare": 0.1},
    ],
    "HYBRID_GA_GREEDY": [
        {"popSize": 40, "groupMutationProb": 0.3}, {"popSize": 20, "groupMutationProb": 0.3},
        {"popSize": 80, "groupMutationProb": 0.3}, {"popSize": 40, "groupMutationProb": 0.1},
    ],
    "HYBRID_CMAES_SIMULATED_ANNEALING": [
        {"cmaShare": 0.5, "saT0": 0.05}, {"cmaShare": 0.2, "saT0": 0.05},
        {"cmaShare": 0.5, "saT0": 0.01}, {"cmaShare": 0.2, "saT0": 0.2},
    ],
    "OPTUNA_MOTPE": [
        {"nStartupTrials": 10, "multivariate": True}, {"nStartupTrials": 30, "multivariate": True},
        {"nStartupTrials": 10, "multivariate": False}, {"nStartupTrials": 50, "multivariate": False},
    ],
    "OPTUNA_NSGA2": [{"popSize": 40}, {"popSize": 20}, {"popSize": 80}, {"popSize": 160}],
    "OPTUNA_CMAES": [
        {"nWeights": 5, "sigma0": None}, {"nWeights": 3, "sigma0": None},
        {"nWeights": 5, "sigma0": 0.2}, {"nWeights": 9, "sigma0": None},
    ],
    "PYMOO_NSGA2": [{"popSize": 40}, {"popSize": 20}, {"popSize": 80}, {"popSize": 160}],
    "GREEDY_BASELINE": [{}],
}

assert all(len(v) == CONFIGS_PER_ALGORITHM for k, v in TUNING_SPACE.items() if k != "GREEDY_BASELINE")
assert set(TUNING_SPACE) == set(ALGORITHMS)


def _tune_job(args):
    from .benchmark import _single_run  # local import: avoids a cycle at module import time

    problem, key, cfg_idx, seed, budget, params = args
    return key, cfg_idx, _single_run(problem, key, seed, budget, params)["hv"]


def run_tuning(payload: dict) -> dict:
    from .benchmark import _clean, _settings

    problem = RefactoringProblem.from_payload(payload)
    _, budget, seed0, params = _settings(payload, problem)
    tune_runs = int(payload.get("tuneRuns", 3))
    keys = payload.get("algorithms") or list(ALGORITHMS)
    seeds = [seed0 + TUNING_SEED_OFFSET + i for i in range(tune_runs)]
    workers, ckpt, run_params = pool_settings(params)
    jobs = [(problem, k, ci, s, budget, run_params | cfg)
            for k in keys for ci, cfg in enumerate(TUNING_SPACE[k]) for s in seeds]
    results = run_jobs(_tune_job, jobs, workers, ckpt)
    hv: dict[tuple[str, int], list[float]] = {}
    for k, ci, h in results:
        hv.setdefault((k, ci), []).append(h)
    table, tuned = [], {}
    for k in keys:
        meds = [describe(hv[(k, ci)])["median"] for ci in range(len(TUNING_SPACE[k]))]
        best = int(np.argmax(meds))  # argmax returns the first maximum -> default config wins ties
        tuned[k] = TUNING_SPACE[k][best]
        for ci, cfg in enumerate(TUNING_SPACE[k]):
            table.append({"algorithm": k, "configIndex": ci, "config": cfg, "isDefault": ci == 0,
                          "hv": describe(hv[(k, ci)]), "chosen": ci == best})
    return _clean({
        "protocol": (f"{CONFIGS_PER_ALGORITHM} configurations per optimizer (greedy: 1), {tune_runs} runs each, "
                     f"budget {budget}, tuning seeds {seeds[0]}-{seeds[-1]} (disjoint from benchmark seeds), "
                     "selection by highest median HV, ties -> default configuration."),
        "configsPerAlgorithm": CONFIGS_PER_ALGORITHM,
        "tuneRuns": tune_runs,
        "seeds": seeds,
        "tunedParams": tuned,
        "table": table,
    })
