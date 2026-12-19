"""Multi-objective refactoring-selection optimizers (real Optuna / pymoo + custom metaheuristics)."""
import os

# Parallelism comes from one process per run (parallel.py). Multi-threaded OpenBLAS in every worker reserves
# ~0.7 GB of buffers per process (one per core) and oversubscribes the CPU; with 11 workers this exhausts the
# Windows commit limit ("Unable to allocate ... MiB"). Must be set before numpy is imported.
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_var, "1")
