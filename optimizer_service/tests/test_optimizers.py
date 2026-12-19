import numpy as np
import pytest
from pymoo.indicators.hv import HV
from pymoo.indicators.igd_plus import IGDPlus

from metarefactor_opt.algorithms import ALGORITHMS, ABLATION_VARIANTS, run_algorithm
from metarefactor_opt.benchmark import run_ablation, run_benchmark, run_single
from metarefactor_opt.core import Evaluator
from metarefactor_opt.metrics import REF_POINT, hypervolume_2d, igd_plus, non_dominated_mask
from metarefactor_opt.problem import RefactoringProblem


def make_payload(n=12, seed=0, edges=True):
    rng = np.random.default_rng(seed)
    smells = [
        {"id": f"s{i}", "riskScore": float(rng.uniform(0.1, 0.9)), "debtScore": float(rng.uniform(1, 10)),
         "complexity": float(rng.integers(1, 12)), "severity": ["MINOR", "MAJOR", "CRITICAL"][i % 3],
         "debtMinutes": float(rng.integers(5, 60))}
        for i in range(n)
    ]
    e = [{"source": f"s{i}", "target": f"s{(i + 1) % n}", "weight": 0.6} for i in range(0, n, 2)] if edges else []
    return {"smells": smells, "edges": e, "weights": {"risk": 1.5, "debt": 1.2}}


def test_problem_is_non_separable_with_coupling():
    p = RefactoringProblem.from_payload(make_payload())
    x = np.zeros(p.n, dtype=np.int8)
    i, j, _ = p.edges[0]
    xi, xj, xij = x.copy(), x.copy(), x.copy()
    xi[i] = 1
    xj[j] = 1
    xij[[i, j]] = 1
    d_joint = p.evaluate(xij) - p.evaluate(x)
    d_sum = (p.evaluate(xi) - p.evaluate(x)) + (p.evaluate(xj) - p.evaluate(x))
    assert not np.allclose(d_joint, d_sum)


def test_hypervolume_matches_pymoo():
    rng = np.random.default_rng(3)
    F = rng.random((40, 2))
    F = F[non_dominated_mask(F)]
    assert hypervolume_2d(F) == pytest.approx(HV(ref_point=REF_POINT)(F), rel=1e-9)


def test_igd_plus_matches_pymoo():
    rng = np.random.default_rng(4)
    Z = rng.random((30, 2))
    Z = Z[non_dominated_mask(Z)]
    A = rng.random((15, 2))
    assert igd_plus(A, Z) == pytest.approx(IGDPlus(Z)(A), rel=1e-9)


@pytest.mark.parametrize("key", list(ALGORITHMS))
def test_every_algorithm_respects_budget_and_is_deterministic(key):
    p = RefactoringProblem.from_payload(make_payload())
    budget = 120
    fronts = []
    for _ in range(2):
        ev = Evaluator(p, budget)
        run_algorithm(key, p, ev, seed=7, params={"popSize": 10, "nStartupTrials": 5})
        assert 0 < ev.n_evals <= budget
        _, F = ev.archive()
        fronts.append(np.unique(F, axis=0))
    assert np.allclose(fronts[0], fronts[1])


def test_distinct_algorithms_do_not_share_implementation():
    assert ALGORITHMS["OPTUNA_NSGA2"].fn is not ALGORITHMS["PYMOO_NSGA2"].fn


def test_ablation_variants_change_behaviour():
    p = RefactoringProblem.from_payload(make_payload(n=16))
    archives = {}
    for mid, (_, _, flags) in ABLATION_VARIANTS.items():
        ev = Evaluator(p, 150)
        run_algorithm("HYBRID_QUANTUM_CIRCULAR_MEMETIC", p, ev, seed=11, params={"popSize": 10}, flags=flags)
        assert ev.n_evals == 150
        archives[mid] = np.unique(np.array(ev.X), axis=0).shape[0]
    assert len(set(archives.values())) > 1


def test_benchmark_and_ablation_end_to_end():
    payload = make_payload(n=10) | {"runs": 3, "budget": 60, "params": {"popSize": 10, "nStartupTrials": 5},
                                    "algorithms": ["PYMOO_NSGA2", "QUANTUM_QIEA", "GREEDY_BASELINE",
                                                   "HYBRID_QUANTUM_CIRCULAR_MEMETIC"]}
    res = run_benchmark(payload)
    assert [e["rank"] for e in res["entries"]] == [1, 2, 3, 4]
    medians = [e["hv"]["median"] for e in res["entries"]]
    assert medians == sorted(medians, reverse=True)
    assert res["recommendation"]["recommendedAlgorithm"] == res["entries"][0]["algorithm"]
    assert all(len(e["perRun"]) == 3 for e in res["entries"])
    non_baseline = [e for e in res["entries"] if e["algorithm"] != "GREEDY_BASELINE"]
    assert all("pVsBaselineHolm" in e["stats"] for e in non_baseline)
    abl = run_ablation(payload)
    assert [m["algorithm"] for m in abl["models"]] == list(ABLATION_VARIANTS)
    single = run_single(payload | {"algorithm": "OPTUNA_MOTPE"})
    assert single["entry"]["knee"] is not None


# ----------------------------------------------------------------------------- fairness: seeding + tuning
from metarefactor_opt.tuning import CONFIGS_PER_ALGORITHM, TUNING_SEED_OFFSET, TUNING_SPACE, run_tuning  # noqa: E402


@pytest.mark.parametrize("key", list(ALGORITHMS))
def test_fair_seeding_gives_every_algorithm_both_extremes_within_budget(key):
    problem = RefactoringProblem.from_payload(make_payload(n=14))
    ev = Evaluator(problem, 60)
    run_algorithm(key, problem, ev, 3, {"popSize": 10, "seedExtremes": True})
    seen = {x.tobytes() for x in ev.X}
    assert np.zeros(problem.n, np.int8).tobytes() in seen, key
    assert np.ones(problem.n, np.int8).tobytes() in seen, key
    assert ev.n_evals <= 60


def test_tuning_protocol_is_equal_and_uses_disjoint_seeds():
    assert all(len(v) == CONFIGS_PER_ALGORITHM for k, v in TUNING_SPACE.items() if k != "GREEDY_BASELINE")
    payload = make_payload(n=10) | {"budget": 40, "seed": 1, "runs": 2, "tuneRuns": 2,
                                    "algorithms": ["PYMOO_NSGA2", "QUANTUM_QIEA"], "params": {"workers": 1}}
    t = run_tuning(payload)
    assert min(t["seeds"]) >= 1 + TUNING_SEED_OFFSET  # never overlaps benchmark seeds 1..runs
    for k in ("PYMOO_NSGA2", "QUANTUM_QIEA"):
        rows = [r for r in t["table"] if r["algorithm"] == k]
        assert len(rows) == CONFIGS_PER_ALGORITHM and sum(r["chosen"] for r in rows) == 1
        assert t["tunedParams"][k] == next(r["config"] for r in rows if r["chosen"])


def test_benchmark_applies_tuned_params_and_records_seeding():
    payload = make_payload(n=10) | {"budget": 40, "runs": 2, "tune": True, "tuneRuns": 2, "includeAblation": True,
                                    "algorithms": ["HYBRID_QUANTUM_CIRCULAR_MEMETIC", "GREEDY_BASELINE"],
                                    "params": {"workers": 1}}
    r = run_benchmark(payload)
    tuned = r["experiment"]["tuning"]["tunedParams"]
    assert {e["algorithm"]: e["params"] for e in r["entries"]} == tuned
    assert r["ablation"]["experiment"]["hqParams"] == tuned["HYBRID_QUANTUM_CIRCULAR_MEMETIC"]
    assert r["experiment"]["seeding"].startswith("extremes")
    assert run_benchmark(payload | {"tune": False, "seeding": "none", "includeAblation": False})[
        "experiment"]["seeding"].startswith("none")


def test_explicit_algorithm_params_are_applied_without_tuning():
    payload = make_payload(n=10) | {"budget": 40, "runs": 2, "algorithms": ["PYMOO_NSGA2"], "params": {"workers": 1},
                                    "algorithmParams": {"PYMOO_NSGA2": {"popSize": 12}}}
    r = run_benchmark(payload)
    assert r["entries"][0]["params"] == {"popSize": 12} and r["experiment"]["tuning"] is None
