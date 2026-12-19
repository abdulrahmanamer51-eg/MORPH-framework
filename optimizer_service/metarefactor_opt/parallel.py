"""Crash-tolerant parallel job execution with optional on-disk checkpoints.

A worker that dies abruptly (out-of-memory, native crash) breaks a ProcessPoolExecutor and would discard every
finished result. Here the pool is rebuilt and only unfinished jobs are resubmitted. A job that was in flight
during MAX_ATTEMPTS pool failures is re-run alone in a fresh process; if it still fails, a RuntimeError names it.
No result is ever substituted: a job either produces its real output or the experiment stops.

With `checkpoint_dir`, each finished job is pickled under a hash of its arguments, so an interrupted experiment
resumes without recomputing (and therefore without changing) completed runs.
"""
from __future__ import annotations

import hashlib
import os
import pickle
import sys
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path
from typing import Any, Callable

import numpy as np

from .problem import RefactoringProblem

MAX_ATTEMPTS = 2
RUNTIME_KEYS = ("workers", "checkpointDir")  # execution settings: never passed to optimizers or hashed


def pool_settings(params: dict) -> tuple[int, str | None, dict]:
    workers = int(params.get("workers", max(1, (os.cpu_count() or 2) - 1)))
    return workers, params.get("checkpointDir"), {k: v for k, v in params.items() if k not in RUNTIME_KEYS}


def _fingerprint(v: Any) -> Any:
    if isinstance(v, RefactoringProblem):
        h = hashlib.sha256()
        for a in (v.risk, v.debt, v.complexity, v.severity, v.effort_minutes):
            h.update(np.ascontiguousarray(a).tobytes())
        h.update(repr((v.smell_ids, v.edges, v.risk_weight, v.debt_weight)).encode())
        return ("problem", h.hexdigest())
    if isinstance(v, (list, tuple)):
        return tuple(_fingerprint(x) for x in v)
    if isinstance(v, dict):
        return tuple(sorted((k, _fingerprint(x)) for k, x in v.items()))
    if hasattr(v, "__dict__"):
        return (type(v).__name__, _fingerprint(vars(v)))
    return v


def job_key(fn: Callable, args: Any) -> str:
    return hashlib.sha256(repr((fn.__module__, fn.__qualname__, _fingerprint(args))).encode()).hexdigest()[:32]


def _describe(args: Any) -> str:
    return repr(tuple(a for a in args if not isinstance(a, RefactoringProblem)))


def run_jobs(fn: Callable, jobs: list, workers: int, checkpoint_dir: str | None = None) -> list:
    results: list = [None] * len(jobs)
    done = [False] * len(jobs)
    ckpt = Path(checkpoint_dir) if checkpoint_dir else None
    keys = [job_key(fn, j) for j in jobs] if ckpt else []
    if ckpt:
        ckpt.mkdir(parents=True, exist_ok=True)
        for i, k in enumerate(keys):
            f = ckpt / f"{k}.pkl"
            if f.exists():
                results[i], done[i] = pickle.loads(f.read_bytes()), True

    def finish(i: int, res: Any) -> None:
        results[i], done[i] = res, True
        if ckpt:
            tmp = ckpt / f"{keys[i]}.tmp"
            tmp.write_bytes(pickle.dumps(res))
            tmp.replace(ckpt / f"{keys[i]}.pkl")
        print(f"[progress] {sum(done)}/{len(jobs)} runs done ({_describe(jobs[i])[:120]})", file=sys.stderr, flush=True)

    pending = [i for i in range(len(jobs)) if not done[i]]
    if len(pending) < len(jobs):
        print(f"[progress] resumed {len(jobs) - len(pending)}/{len(jobs)} runs from checkpoints in {ckpt}", file=sys.stderr, flush=True)
    if workers <= 1 or len(pending) <= 1:
        for i in pending:
            finish(i, fn(jobs[i]))
        return results

    attempts = [0] * len(jobs)
    isolated: list[int] = []
    while pending:
        crashed: set[int] = set()
        with ProcessPoolExecutor(max_workers=min(workers, len(pending))) as pool:
            futs = {pool.submit(fn, jobs[i]): i for i in pending}
            while futs:
                ready, _ = wait(futs, return_when=FIRST_COMPLETED)
                for fut in ready:
                    i = futs.pop(fut)
                    try:
                        finish(i, fut.result())
                    except BrokenProcessPool:
                        crashed.add(i)
                if crashed:
                    crashed.update(futs.values())  # everything unfinished is lost with the pool
                    break
        if crashed:
            print(f"[parallel] worker died; resubmitting {len(crashed)} unfinished job(s)", file=sys.stderr, flush=True)
            for i in crashed:
                attempts[i] += 1
            isolated += [i for i in crashed if attempts[i] >= MAX_ATTEMPTS and i not in isolated]
        pending = [i for i in range(len(jobs)) if not done[i] and i not in isolated]
    for i in isolated:  # run suspects alone so a single crashing job cannot take healthy ones down
        try:
            with ProcessPoolExecutor(max_workers=1) as pool:
                finish(i, pool.submit(fn, jobs[i]).result())
        except BrokenProcessPool as exc:
            raise RuntimeError(f"Job crashed its worker process {MAX_ATTEMPTS + 1} times: {_describe(jobs[i])}") from exc
    return results
