#!/usr/bin/env python3
"""Summarize mode-B wave metrics.json rows. Copy next to experiment protocol/."""
from __future__ import annotations

import json
import sys
from pathlib import Path

EXP = Path(__file__).resolve().parents[1]


def main() -> int:
    wave = sys.argv[1] if len(sys.argv) > 1 else "wave1"
    jobs = EXP / "logs" / f"{wave}.jobs"
    if not jobs.exists():
        print(f"missing {jobs}", file=sys.stderr)
        return 1
    rows = []
    for line in jobs.read_text().splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        slug = parts[1]
        mpath = EXP / "runs" / f"{wave}-{slug}" / "metrics.json"
        row = {"name": slug, "ok": 0}
        if mpath.exists():
            m = json.loads(mpath.read_text())["metrics"]
            row.update(m)
            row["ok"] = int(m.get("quant_ok", 0))
        else:
            row["error"] = "no_metrics"
        rows.append(row)
    out = EXP / "results" / f"{wave}-summary.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rows, indent=2) + "\n")
    print(json.dumps(rows, indent=2))
    print(f"WROTE {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
