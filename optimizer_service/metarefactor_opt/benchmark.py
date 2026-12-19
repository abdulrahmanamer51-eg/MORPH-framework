"""Experiment drivers: multi-run benchmark, ablation, single optimisation, sensitivity."""
from __future__ import annotations

import math
import time
from collections import defaultdict
from importlib.metadata import version
from typing import Any

import numpy as np

from .algorithms import ABLATION_VARIANTS, ALGORITHMS, HQFlags, run_algorithm
from .core import Evaluator
from .metrics import REF_POINT, hypervolume_2d, igd_plus, knee_index, spacing, unique_front
from .parallel import pool_settings, run_jobs
from .problem import RefactoringProblem
from .stats import a12, a12_magnitude, describe, holm, kruskal, mann_whitney

BASELINE = "GREEDY_BASELINE"
ALPHA = 0.05
DEFAULT_BUDGET = 3000
SEEDING_MODES = ("extremes", "none")


def _versions() -> dict[str, str]:
    out = {}
    for pkg in ("optuna", "pymoo", "numpy", "scipy", "cmaes"):
        try:
            out[pkg] = version(pkg)
        except Exception:
            out[pkg] = "unavailable"
    return out


def _clean(v: Any) -> Any:
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    if isinstance(v, np.generic):
        return _clean(v.item())
    return v


def _single_run(problem: RefactoringProblem, key: str, seed: int, budget: int, params: dict,
                flags: HQFlags | None = None) -> dict:
    ev = Evaluator(problem, budget)
    t0, c0 = time.perf_counter(), time.process_time()
    run_algorithm(key, problem, ev, seed, params, flags=flags)
    runtime_ms = (time.perf_counter() - t0) * 1000.0
    # CPU time is unaffected by OS sleep / standby, which inflates wall-clock time on laptops.
    cpu_ms = (time.process_time() - c0) * 1000.0
    X, F = ev.archive()
    Fn = problem.normalize(F)
    hv = hypervolume_2d(Fn)
    k = knee_index(Fn, problem.risk_weight, problem.debt_weight) if len(F) else 0
    final_hv = hv if hv > 0 else 1e-12
    conv_eval = next((h["evals"] for h in ev.history if h["hv"] >= 0.95 * final_hv), ev.n_evals)
    sample_idx = np.linspace(0, len(ev.X) - 1, min(len(ev.X), 200)).round().astype(int) if ev.X else []
    return {
        "seed": seed,
        "hv": hv,
        "spacing": spacing(Fn),
        "frontSize": int(len(unique_front(Fn))),
        "runtimeMs": runtime_ms,
        "cpuMs": cpu_ms,
        "evaluations": ev.n_evals,
        "events": dict(ev.events),
        "history": ev.history,
        "convergenceEval": conv_eval,
        "_X": X,
        "_F": F,
        "_Fn": Fn,
        "_knee": k,
        "_sampleX": [ev.X[i] for i in sample_idx],
        "_sampleF": [ev.F[i] for i in sample_idx],
    }


def _summarise(problem: RefactoringProblem, key: str, name: str, runs: list[dict], ref_front: np.ndarray,
               meta: dict) -> dict:
    for r in runs:
        r["igdPlus"] = igd_plus(r["_Fn"], ref_front)
    hvs = [r["hv"] for r in runs]
    rep_i = int(np.argsort(hvs)[len(hvs) // 2])
    rep = runs[rep_i]
    X, F, k = rep["_X"], rep["_F"], rep["_knee"]
    front = [
        {"decisions": X[i].astype(int).tolist(), "risk": float(F[i, 0]), "debt": float(F[i, 1]),
         "effort": problem.effort(X[i]), "riskNorm": float(rep["_Fn"][i, 0]), "debtNorm": float(rep["_Fn"][i, 1])}
        for i in np.argsort(F[:, 0])
    ]
    knee = None
    if len(F):
        knee = {"decisions": X[k].astype(int).tolist(), "risk": float(F[k, 0]), "debt": float(F[k, 1]),
                "effort": problem.effort(X[k])}
    pareto_keys = {x.tobytes() for x in X}
    trials = [
        {"trialNumber": i + 1, "decisions": x.astype(int).tolist(), "riskScore": float(f[0]), "debtScore": float(f[1]),
         "effortScore": problem.effort(x), "isParetoOptimal": x.tobytes() in pareto_keys}
        for i, (x, f) in enumerate(zip(rep["_sampleX"], rep["_sampleF"]))
    ]
    checkpoints = sorted({h["evals"] for r in runs for h in r["history"]})
    convergence = []
    for c in checkpoints:
        vals = [next((h["hv"] for h in r["history"] if h["evals"] == c), None) for r in runs]
        vals = [v for v in vals if v is not None]
        d = describe(vals)
        convergence.append({"evals": c, "hvMedian": d["median"], "hvQ1": d["q1"], "hvQ3": d["q3"]})
    event_keys = sorted({e for r in runs for e in r["events"]})
    events = {e: float(np.median([r["events"].get(e, 0) for r in runs])) for e in event_keys}
    tdr = (problem.debt_bound - knee["debt"]) / problem.debt_bound * 100.0 if knee else 0.0
    return {
        "algorithm": key,
        "algorithmName": name,
        **meta,
        "hv": describe(hvs),
        "igdPlus": describe([r["igdPlus"] for r in runs]),
        "spacing": describe([r["spacing"] for r in runs]),
        "runtimeMs": describe([r["runtimeMs"] for r in runs]),
        "cpuMs": describe([r["cpuMs"] for r in runs]),
        "frontSize": describe([r["frontSize"] for r in runs]),
        "evaluations": describe([r["evaluations"] for r in runs]),
        "convergenceEval": describe([r["convergenceEval"] for r in runs]),
        "perRun": [{k2: r[k2] for k2 in ("seed", "hv", "igdPlus", "spacing", "frontSize", "runtimeMs", "cpuMs", "evaluations",
                                          "convergenceEval")} for r in runs],
        "representativeSeed": rep["seed"],
        "front": front,
        "knee": knee,
        "kneeTdrReductionPct": tdr,
        "sampledTrials": trials,
        "convergence": convergence,
        "events": events,
    }


def _pairwise(entries: list[dict], target_key: str, label: str) -> None:
    by = {e["algorithm"]: e for e in entries}
    if target_key not in by:
        return
    t_hv = [r["hv"] for r in by[target_key]["perRun"]]
    raw = {}
    for e in entries:
        if e["algorithm"] == target_key:
            continue
        hv = [r["hv"] for r in e["perRun"]]
        raw[e["algorithm"]] = mann_whitney(hv, t_hv)
        e.setdefault("stats", {})[f"a12Vs{label}"] = a12(hv, t_hv)
        e["stats"][f"a12Vs{label}Magnitude"] = a12_magnitude(e["stats"][f"a12Vs{label}"])
        e["stats"][f"pVs{label}"] = raw[e["algorithm"]]
    adj = holm(raw)
    for e in entries:
        if e["algorithm"] in adj:
            e["stats"][f"pVs{label}Holm"] = adj[e["algorithm"]]
    by[target_key].setdefault("stats", {})


def _cmp_sentence(entries_by: dict, a: str, b: str) -> str | None:
    if a not in entries_by or b not in entries_by:
        return None
    ea, eb = entries_by[a], entries_by[b]
    ha, hb = [r["hv"] for r in ea["perRun"]], [r["hv"] for r in eb["perRun"]]
    p, eff = mann_whitney(ha, hb), a12(ha, hb)
    verdict = "significantly higher" if p < ALPHA and eff > 0.5 else "significantly lower" if p < ALPHA else \
        "not significantly different"
    return (f"{ea['algorithmName']} median HV {ea['hv']['median']:.4f} vs {eb['algorithmName']} "
            f"{eb['hv']['median']:.4f}: {verdict} (Mann-Whitney p = {p:.4g}, A12 = {eff:.3f}, {a12_magnitude(eff)}).")


def _recommendation(entries: list[dict], kruskal_p: float, runs: int, budget: int) -> dict:
    by = {e["algorithm"]: e for e in entries}
    best, second = entries[0], entries[1] if len(entries) > 1 else None
    reasoning = (f"{best['algorithmName']} has the highest median hypervolume ({best['hv']['median']:.4f}, "
                 f"IQR [{best['hv']['q1']:.4f}, {best['hv']['q3']:.4f}]) across {runs} independent runs "
                 f"with an identical budget of {budget} evaluations per run.")
    if second is not None:
        s = second.get("stats", {})
        p = s.get("pVsBestHolm")
        eff = s.get("a12VsBest")
        if p is not None and eff is not None and not math.isnan(p):
            sig = "statistically significant" if p < ALPHA else "NOT statistically significant"
            reasoning += (f" The gap to the runner-up {second['algorithmName']} (median HV {second['hv']['median']:.4f}) is "
                          f"{sig} (Holm-adjusted Mann-Whitney p = {p:.4g}, A12 of runner-up vs best = {eff:.3f}).")
    sentences = lambda pairs: " ".join(filter(None, (_cmp_sentence(by, a, b) for a, b in pairs))) or \
        "Required algorithms were not part of this benchmark."
    better_than_baseline = [e["algorithmName"] for e in entries
                            if e.get("stats", {}).get("pVsBaselineHolm") is not None
                            and e["stats"]["pVsBaselineHolm"] < ALPHA and e["stats"].get("a12VsBaseline", 0.5) > 0.5]
    verdict = (f"Kruskal-Wallis across all algorithms: p = {kruskal_p:.4g}. "
               f"{len(better_than_baseline)} algorithm(s) have significantly higher HV than the greedy baseline "
               f"after Holm correction (alpha = {ALPHA}): {', '.join(better_than_baseline) or 'none'}.")
    return {
        "recommendedAlgorithm": best["algorithm"],
        "reasoning": reasoning,
        "hybridizationAdvantage": sentences([("HYBRID_QUANTUM_CIRCULAR_MEMETIC", "QUANTUM_QIEA"),
                                             ("HYBRID_QUANTUM_CIRCULAR_MEMETIC", "CIRCULAR_CYCLIC_COORDINATE"),
                                             ("HYBRID_NSGA2_LOCAL_SEARCH", "PYMOO_NSGA2"),
                                             ("HYBRID_MOTPE_NSGA3", "OPTUNA_MOTPE")]),
        "circularOptimizerRole": sentences([("CIRCULAR_CYCLIC_COORDINATE", BASELINE),
                                            ("CIRCULAR_CYCLIC_COORDINATE", "PYMOO_NSGA2")]),
        "quantumAdvantage": sentences([("QUANTUM_QIEA", "PYMOO_NSGA2"), ("QUANTUM_QIEA", "OPTUNA_NSGA2")]),
        "statisticalVerdict": verdict,
    }


def _settings(payload: dict, problem: RefactoringProblem) -> tuple[int, int, int, dict]:
    runs = int(payload.get("runs", 10))
    budget = int(payload.get("budget", DEFAULT_BUDGET))
    seed0 = int(payload.get("seed", 1))
    params = dict(payload.get("params", {}) or {})
    seeding = payload.get("seeding", "extremes")
    if seeding not in SEEDING_MODES:
        raise ValueError(f"seeding must be one of {SEEDING_MODES}")
    params["seedExtremes"] = seeding == "extremes"
    if runs < 1 or budget < 10:
        raise ValueError("runs must be >= 1 and budget >= 10")
    return runs, budget, seed0, params


SEEDING_NOTE = {
    True: "extremes: every optimizer receives the 'fix nothing' and 'fix everything' plans at start "
          "(population member / enqueued trial / archive seed), evaluated within its budget",
    False: "none: optimizers start from their own default initialisation (greedy-seeded GA keeps its greedy seeds)",
}


def _experiment_meta(problem: RefactoringProblem, runs: int, budget: int, seed0: int, params: dict) -> dict:
    return {
        "engine": "python",
        "libraries": _versions(),
        "runs": runs,
        "budget": budget,
        "seeds": list(range(seed0, seed0 + runs)),
        "params": params,
        "seeding": SEEDING_NOTE[bool(params.get("seedExtremes"))],
        "nSmells": problem.n,
        "nCouplingEdges": len(problem.edges),
        "riskWeight": problem.risk_weight,
        "debtWeight": problem.debt_weight,
        "normalization": {"riskBound": problem.risk_bound, "debtBound": problem.debt_bound},
        "referencePoint": REF_POINT.tolist(),
        "statisticalTests": "Mann-Whitney U (two-sided, independent runs) + Vargha-Delaney A12, Holm-Bonferroni; "
                            "Kruskal-Wallis omnibus",
    }


def _job(args):
    problem, key, seed, budget, params, flags = args
    return _single_run(problem, key, seed, budget, params, flags=flags)


def _execute(problem, configs: list[tuple], runs, budget, seed0, params):
    """configs: (label, name, meta, flags, key[, per-config params])."""
    workers, ckpt, run_params = pool_settings(params)
    jobs = [(c[0], (problem, c[4], s, budget, run_params | (c[5] if len(c) > 5 else {}), c[3]))
            for c in configs for s in range(seed0, seed0 + runs)]
    results = run_jobs(_job, [j for _, j in jobs], workers, ckpt)
    raw: dict[str, list[dict]] = defaultdict(list)
    for (label, _), res in zip(jobs, results):
        raw[label].append(res)
    all_fronts = [r["_Fn"] for rs in raw.values() for r in rs if len(r["_Fn"])]
    ref_front = unique_front(np.vstack(all_fronts)) if all_fronts else np.zeros((0, 2))
    entries = [_summarise(problem, c[0], c[1], raw[c[0]], ref_front, c[2]) for c in configs]
    return entries, ref_front


def run_benchmark(payload: dict) -> dict:
    problem = RefactoringProblem.from_payload(payload)
    runs, budget, seed0, params = _settings(payload, problem)
    keys = payload.get("algorithms") or list(ALGORITHMS)
    unknown = [k for k in keys if k not in ALGORITHMS]
    if unknown:
        raise ValueError(f"Unknown algorithms: {unknown}")
    tuning = None
    # Explicit per-algorithm parameters (e.g. re-using a previous tuning result for reproducibility).
    tuned: dict[str, dict] = {k: dict(v) for k, v in (payload.get("algorithmParams") or {}).items()}
    if payload.get("tune"):
        from .tuning import run_tuning
        tuning = run_tuning(payload | {"algorithms": keys})
        tuned = tuning["tunedParams"]
    configs = [(k, ALGORITHMS[k].name, {"category": ALGORITHMS[k].category,
                                        "implementation": ALGORITHMS[k].implementation,
                                        "description": ALGORITHMS[k].description,
                                        "params": tuned.get(k, {})}, None, k, tuned.get(k, {})) for k in keys]
    entries, ref_front = _execute(problem, configs, runs, budget, seed0, params)
    entries.sort(key=lambda e: (-e["hv"]["median"], e["igdPlus"]["median"] if e["igdPlus"]["median"] is not None else 1e9))
    for rank, e in enumerate(entries, start=1):
        e["rank"] = rank
    _pairwise(entries, BASELINE, "Baseline")
    _pairwise(entries, entries[0]["algorithm"], "Best")
    kp = kruskal({e["algorithm"]: [r["hv"] for r in e["perRun"]] for e in entries})
    result = {
        "experiment": _experiment_meta(problem, runs, budget, seed0, params) | {"kruskalWallisP": kp, "tuning": tuning},
        "smellIds": problem.smell_ids,
        "referenceFront": ref_front.tolist(),
        "entries": entries,
        "recommendation": _recommendation(entries, kp, runs, budget),
    }
    if payload.get("includeAblation"):
        result["ablation"] = run_ablation(payload | {"_hqParams": tuned.get("HYBRID_QUANTUM_CIRCULAR_MEMETIC", {})})
    return _clean(result)


def run_ablation(payload: dict) -> dict:
    problem = RefactoringProblem.from_payload(payload)
    runs, budget, seed0, params = _settings(payload, problem)
    hq_params = dict(payload.get("_hqParams") or {})
    if payload.get("tune") and not hq_params:
        from .tuning import run_tuning
        hq_params = run_tuning(payload | {"algorithms": ["HYBRID_QUANTUM_CIRCULAR_MEMETIC"]})["tunedParams"][
            "HYBRID_QUANTUM_CIRCULAR_MEMETIC"]
    # Every variant uses the same (full-model) parameters, budget and seeds; only one component differs.
    configs = [(mid, f"{mid}: {name}", {"description": desc, "flags": flags.__dict__, "params": hq_params}, flags,
                "HYBRID_QUANTUM_CIRCULAR_MEMETIC", hq_params) for mid, (name, desc, flags) in ABLATION_VARIANTS.items()]
    entries, _ = _execute(problem, configs, runs, budget, seed0, params)
    _pairwise(entries, "M0", "Full")
    m0 = entries[0]
    for e in entries:
        e["deltaHvPct"] = (e["hv"]["median"] - m0["hv"]["median"]) / m0["hv"]["median"] * 100.0 if m0["hv"]["median"] else None
        s = e.get("stats", {})
        p, eff = s.get("pVsFullHolm"), s.get("a12VsFull")
        if e["algorithm"] == "M0":
            e["verdict"] = "Reference configuration"
        elif p is None:
            e["verdict"] = "Not testable (insufficient runs)"
        elif p < ALPHA:
            e["verdict"] = ("Removing this component significantly LOWERS HV" if eff < 0.5
                            else "Removing this component significantly RAISES HV")
        else:
            e["verdict"] = "No significant HV difference vs M0 (component contribution not demonstrated)"
    return _clean({"experiment": _experiment_meta(problem, runs, budget, seed0, params) | {"hqParams": hq_params},
                   "models": entries})


def run_single(payload: dict) -> dict:
    payload = dict(payload)
    payload["runs"] = 1
    problem = RefactoringProblem.from_payload(payload)
    _, budget, seed0, params = _settings(payload, problem)
    key = payload.get("algorithm", "HYBRID_QUANTUM_CIRCULAR_MEMETIC")
    if key not in ALGORITHMS:
        raise ValueError(f"Unknown algorithm {key}")
    meta = {"category": ALGORITHMS[key].category, "implementation": ALGORITHMS[key].implementation,
            "description": ALGORITHMS[key].description}
    entries, _ = _execute(problem, [(key, ALGORITHMS[key].name, meta, None, key)], 1, budget, seed0, params)
    return _clean({"experiment": _experiment_meta(problem, 1, budget, seed0, params), "smellIds": problem.smell_ids,
                   "entry": entries[0]})


def run_sensitivity(payload: dict) -> dict:
    problem = RefactoringProblem.from_payload(payload)
    runs, budget, seed0, params = _settings(payload, problem)
    key = payload.get("algorithm", "HYBRID_QUANTUM_CIRCULAR_MEMETIC")
    grid: dict[str, list] = payload.get("grid") or {"popSize": [10, 20, 40, 80]}
    rows = []
    for pname, values in grid.items():
        for v in values:
            p = params | {pname: v}
            hv = [_single_run(problem, key, s, budget, p)["hv"] for s in range(seed0, seed0 + runs)]
            rows.append({"parameter": pname, "value": v, "hv": describe(hv)})
    return _clean({"experiment": _experiment_meta(problem, runs, budget, seed0, params), "algorithm": key,
                   "rows": rows})
