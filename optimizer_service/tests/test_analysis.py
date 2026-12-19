import numpy as np

from metarefactor_opt.analysis import run_calibration, run_experiment_stats, run_readability

FEATS = ["analyzerRisk", "complexityNorm"]


def _records(n=200, seed=0, informative=True):
    rng = np.random.default_rng(seed)
    out = []
    for _ in range(n):
        risk = float(rng.uniform(0.05, 0.95))
        cx = float(rng.uniform(0, 1))
        p_break = risk if informative else 0.3
        broke = bool(rng.uniform() < p_break)
        out.append({
            "features": {"analyzerRisk": risk, "complexityNorm": cx},
            "predictedRisk": risk,
            "broke": broke,
            "removed": (not broke) and bool(rng.uniform() < 0.6),
            "sharedBlame": False,
        })
    return out


def test_calibration_detects_informative_risk():
    res = run_calibration({"records": _records(), "features": FEATS, "folds": 5, "seed": 1})
    broke = res["targets"]["broke"]
    assert broke["predictedRisk"]["auc"] > 0.7
    assert broke["predictedRisk"]["spearmanRho"] > 0.3
    model = res["model"]
    assert model is not None and model["target"] == "broke"
    assert model["cvAuc"] > 0.65
    assert model["coef"][0] > 0  # higher analyzer risk -> more breaks
    assert len(model["mean"]) == len(FEATS) == len(model["std"])


def test_calibration_uninformative_risk_has_auc_near_half():
    res = run_calibration({"records": _records(400, seed=3, informative=False), "features": FEATS})
    assert abs(res["targets"]["broke"]["predictedRisk"]["auc"] - 0.5) < 0.1


def test_calibration_refuses_model_with_too_few_positives():
    recs = _records(30, seed=2)
    for r in recs:
        r["broke"] = False
    recs[0]["broke"] = True
    res = run_calibration({"records": recs, "features": FEATS})
    assert res["model"] is None
    assert "at least" in res["targets"]["broke"]["modelReason"]


def test_shared_blame_excluded_by_default():
    recs = _records(50)
    recs[0]["sharedBlame"] = True
    res = run_calibration({"records": recs, "features": FEATS})
    assert res["droppedSharedBlame"] == 1 and res["records"] == 49


def test_experiment_stats_paired_and_holm():
    cells = []
    for seed in range(1, 9):
        cells.append({"condition": "optimizer", "subject": "Lang-1f", "seed": seed, "values": {"removed": 10 + seed}})
        cells.append({"condition": "random", "subject": "Lang-1f", "seed": seed, "values": {"removed": seed}})
        cells.append({"condition": "all", "subject": "Lang-1f", "seed": seed, "values": {"removed": None}})
    res = run_experiment_stats({"cells": cells, "metrics": ["removed"], "reference": "optimizer"})
    rows = {r["condition"]: r for r in res["rows"]}
    assert rows["optimizer"]["isReference"]
    assert rows["random"]["test"].startswith("Wilcoxon")
    assert rows["random"]["pHolm"] is not None and rows["random"]["pHolm"] < 0.05
    assert rows["random"]["a12VsReference"] == 0.0
    assert rows["all"]["stats"]["n"] == 0


def test_readability_summary():
    ratings = [{"rater": "a", "original": 2, "refactored": 4, "preferred": "refactored"} for _ in range(6)]
    res = run_readability({"ratings": ratings})
    assert res["n"] == 6 and res["raters"] == 1
    assert res["difference"]["median"] == 2
    assert res["preferRefactored"] == 6
