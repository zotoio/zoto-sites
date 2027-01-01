#!/usr/bin/env python3
"""Print which stack services need in-container deploy for a zoto-sites commit range."""
from __future__ import annotations

import json
import subprocess
import sys
import os
from pathlib import Path

MANIFEST = Path(__file__).resolve().parent / "deploy-service-manifest"


def repo_root() -> Path:
    return Path(os.environ.get("DEPLOY_ROOT", Path(__file__).resolve().parent.parent))


def git_diff_names(old: str, new: str) -> list[str]:
    r = subprocess.run(
        ["git", "-C", str(repo_root()), "diff", "--name-only", old, new],
        capture_output=True,
        text=True,
        check=False,
    )
    if r.returncode not in (0, 1):
        raise SystemExit(r.returncode)
    return [ln for ln in r.stdout.splitlines() if ln]


def main():
    if len(sys.argv) != 3:
        print("usage: deploy-plan.py <old-sha> <new-sha>", file=sys.stderr)
        sys.exit(2)
    old, new = sys.argv[1:3]
    with open(MANIFEST, encoding="utf-8") as f:
        manifest = json.load(f)
    changed = git_diff_names(old, new)
    services = set()
    blocked = []
    for path in changed:
        if path.startswith("Dockerfile") or path == "docker-compose.yml" or path.startswith("compose/"):
            if "projects/" in path and path.endswith(".yml"):
                for name, svc in manifest["services"].items():
                    for w in svc.get("zoto_watch", []):
                        if path.startswith(w) or path == w.rstrip("/"):
                            blocked.append(f"{name}:{path} (compose change needs manual rebuild)")
            continue
        if path in ("Dockerfile",) or path.startswith("backends/") and "Dockerfile" in path:
            blocked.append(path)
        for name, svc in manifest["services"].items():
            for w in svc.get("zoto_watch", []):
                if path == w.rstrip("/") or path.startswith(w):
                    services.add(name)
    for b in blocked:
        print(f"BLOCKED\t{b}", file=sys.stderr)
    for s in sorted(services):
        print(s)
    if blocked:
        sys.exit(10)


if __name__ == "__main__":
    main()