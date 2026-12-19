"""JSON-over-stdio entry point used by server.ts.

Usage:  python -m metarefactor_opt.cli <benchmark|ablation|optimize|sensitivity|tune|calibrate|experiment-stats|readability|health> < payload.json
        python -m metarefactor_opt.cli benchmark --in payload.json --out results.json   (offline thesis runs)
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback

from .analysis import run_calibration, run_experiment_stats, run_readability
from .benchmark import _versions, run_ablation, run_benchmark, run_sensitivity, run_single
from .tuning import run_tuning

COMMANDS = {
    "benchmark": run_benchmark,
    "ablation": run_ablation,
    "optimize": run_single,
    "sensitivity": run_sensitivity,
    "tune": run_tuning,
    "calibrate": run_calibration,
    "experiment-stats": run_experiment_stats,
    "readability": run_readability,
}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=[*COMMANDS, "health"])
    ap.add_argument("--in", dest="inp")
    ap.add_argument("--out", dest="out")
    args = ap.parse_args(argv)
    try:
        if args.command == "health":
            result = {"ok": True, "libraries": _versions()}
        else:
            raw = open(args.inp, encoding="utf-8").read() if args.inp else sys.stdin.read()
            result = COMMANDS[args.command](json.loads(raw))
        text = json.dumps(result)
        if args.out:
            with open(args.out, "w", encoding="utf-8") as fh:
                fh.write(text)
        else:
            sys.stdout.write(text)
        return 0
    except Exception as exc:
        sys.stdout.write(json.dumps({"error": str(exc), "trace": traceback.format_exc()}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
