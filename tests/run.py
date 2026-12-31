"""Run every test_* function in parallel: python tests/run.py [name filter]"""
import importlib
import pathlib
import sys
import time
import traceback
from concurrent.futures import ProcessPoolExecutor, as_completed

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def run(module, name):
    start = time.time()
    try:
        note = getattr(importlib.import_module(module), name)()
        return True, note or "", time.time() - start
    except Exception:
        return False, traceback.format_exc(limit=-3), time.time() - start


if __name__ == "__main__":
    want = sys.argv[1] if len(sys.argv) > 1 else ""
    jobs = [(p.stem, n) for p in sorted(HERE.glob("test_*.py")) for n in dir(importlib.import_module(p.stem))
            if n.startswith("test_") and want in f"{p.stem}.{n}"]
    failed = 0
    with ProcessPoolExecutor(8) as pool:
        futures = {pool.submit(run, *job): job for job in jobs}
        for future in as_completed(futures):
            good, note, seconds = future.result()
            failed += not good
            print(f"{'ok  ' if good else 'FAIL'} {seconds:5.1f}s {'.'.join(futures[future])}  {note}", flush=True)
    print(f"{len(jobs) - failed} of {len(jobs)} passed")
    sys.exit(failed > 0 or not jobs)
