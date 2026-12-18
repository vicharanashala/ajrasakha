import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
STATE = os.getenv("NIGHTLY_STATE", "Punjab")
BATCH = os.getenv("NIGHTLY_BATCH", "20")
WORKERS = os.getenv("NIGHTLY_WORKERS", "3")
START_HOUR = int(os.getenv("NIGHTLY_START_HOUR", "0"))
END_HOUR = int(os.getenv("NIGHTLY_END_HOUR", "6"))
ALERT_WEBHOOK = os.getenv("ALERT_WEBHOOK", "").strip()
WAIT_SECONDS = 600


def log(text):
    print(f"[{datetime.now(IST):%d %b %H:%M} IST] {text}", flush=True)


def alert(text):
    log(f"ALERT: {text}")
    if not ALERT_WEBHOOK:
        return
    body = json.dumps({"text": f"GDB Cleaning: {text}"}).encode()
    request = urllib.request.Request(ALERT_WEBHOOK, body, {"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(request, timeout=20).close()
    except Exception as exc:
        log(f"alert could not be sent: {type(exc).__name__}")


def job(*args):
    result = subprocess.run(
        [sys.executable, "gdb_cleaning_db.py", *args],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        cwd=os.path.dirname(os.path.abspath(__file__)),
    )
    print(result.stdout, flush=True)
    return result.returncode, result.stdout


def one_batch():
    code, _ = job("seed", "--state", STATE, "--limit", BATCH)
    if code:
        return "failed", "could not read new answers. Check the Mongo URL and the container log."
    code, output = job("run", "--state", STATE, "--limit", BATCH, "--workers", WORKERS)
    if "No pending" in output:
        return "empty", ""
    if "STOPPED" in output:
        return "failed", "MiniMax is not working (key, quota or connection). No flags are being added."
    if code:
        return "failed", "the run failed. Check the container log."
    return "done", ""


def working_hours():
    return START_HOUR <= datetime.now(IST).hour < END_HOUR


def main():
    if sys.argv[1:] == ["now"]:
        outcome, problem = one_batch()
        log(f"{outcome} {problem}".strip())
        sys.exit(1 if outcome == "failed" else 0)
    log(f"started, works every day from {START_HOUR}:00 to {END_HOUR}:00 IST")
    broken = False
    while True:
        if not working_hours():
            time.sleep(60)
            continue
        outcome, problem = one_batch()
        if outcome == "failed" and not broken:
            broken = True
            alert(problem)
        elif outcome == "done" and broken:
            broken = False
            alert("working again.")
        if outcome != "done":
            time.sleep(WAIT_SECONDS)


if __name__ == "__main__":
    main()
