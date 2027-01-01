#!/usr/bin/env python3
"""
Deploy runtime file changes into an existing running container.
Never builds images or recreates containers.

Usage (on the droplet):
  deploy-in-container.py [--dry-run] <service> <commit>
  deploy-in-container.py --rollback <service> <backup-id>

Environment:
  DEPLOY_ROOT — zoto-sites checkout (default: parent of scripts/)
  DEPLOY_SUDO — empty or \"sudo -n\"
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path


def eprint(*a):
    print(*a, file=sys.stderr)


ROOT = Path(__file__).resolve().parent.parent
MANIFEST = Path(__file__).resolve().parent / "deploy-service-manifest"


def load_manifest():
    with open(MANIFEST, encoding="utf-8") as f:
        return json.load(f)


def sudo_prefix():
    s = os.environ.get("DEPLOY_SUDO", "")
    return s.split() if s else []


def run(cmd, *, input: bytes | None = None, check=True, cwd=None):
    r = subprocess.run(
        cmd,
        input=input,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
    )
    if check and r.returncode:
        raise RuntimeError(
            "command failed: "
            + " ".join(shlex.quote(c) for c in cmd[:6])
            + "\n"
            + r.stdout.decode(errors="replace")
            + r.stderr.decode(errors="replace")
        )
    return r


def out(r):
    return r.stdout.decode(errors="replace").strip()


def deploy_root():
    return Path(os.environ.get("DEPLOY_ROOT", ROOT))


def git(repo: Path, *args, binary=False):
    r = run(["git", "-C", str(repo), *args])
    return r.stdout if binary else r.stdout.decode().strip()


def overlaps(a: str, b: str) -> bool:
    a, b = a.rstrip("/") or "/", b.rstrip("/") or "/"
    return a == b or a == "/" or b == "/" or a.startswith(b + "/") or b.startswith(a + "/")


def service_cfg(name: str):
    m = load_manifest()
    svc = m["services"].get(name)
    if not svc:
        raise RuntimeError(f"unknown service {name}")
    return svc, m


def repo_for_service(name: str, svc) -> Path:
    root = deploy_root()
    ext = svc.get("external_repo")
    if ext:
        return root / ext["host_path"]
    return root


def resolve_commit(repo: Path, rev: str) -> str:
    if not re.fullmatch(r"[0-9a-fA-F]{7,40}", rev):
        raise RuntimeError("commit must be a hexadecimal SHA")
    r = run(["git", "-C", str(repo), "rev-parse", "--verify", f"{rev}^{{commit}}"], check=False)
    if r.returncode:
        env = {**os.environ, "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o ConnectTimeout=15"}
        subprocess.run(
            ["git", "-C", str(repo), "fetch", "--quiet", "--depth", "50", "origin", rev],
            env=env,
            check=False,
        )
        subprocess.run(
            ["git", "-C", str(repo), "fetch", "--quiet", "--depth", "50", "origin", "main"],
            env=env,
            check=False,
        )
        r = run(["git", "-C", str(repo), "rev-parse", "--verify", f"{rev}^{{commit}}"], check=False)
        if r.returncode:
            raise RuntimeError(f"unknown commit {rev} in {repo}")
    return out(r)


def dep_kind(path: str) -> str | None:
    base = path.rsplit("/", 1)[-1]
    if base == "package.json":
        return "package"
    if base in (
        "pnpm-lock.yaml",
        "package-lock.json",
        "yarn.lock",
        "uv.lock",
        "poetry.lock",
        "Pipfile",
        "Pipfile.lock",
        "pyproject.toml",
        "setup.py",
        "setup.cfg",
        ".dockerignore",
        "docker-compose.yml",
    ) or re.fullmatch(r"requirements.*\.txt", base) or base.startswith("Dockerfile") or base.endswith(
        ".dockerfile"
    ):
        return "dependency"
    return None


def blob(repo: Path, rev: str, path: str) -> bytes | None:
    r = run(["git", "-C", str(repo), "show", f"{rev}:{path}"], check=False)
    return r.stdout if r.returncode == 0 else None


def package_dep_changed(repo: Path, old: str, new: str, path: str) -> bool:
    a, b = blob(repo, old, path), blob(repo, new, path)
    if a is None or b is None:
        return True
    try:
        aj, bj = json.loads(a), json.loads(b)
    except json.JSONDecodeError:
        return True
    keys = [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
        "pnpm",
        "engines",
        "packageManager",
        "overrides",
        "resolutions",
        "scripts",
    ]
    return any(aj.get(k) != bj.get(k) for k in keys)


def is_runtime(path: str) -> bool:
    if path.startswith(("docs/", "tests/", "test/", ".github/")) or "/tests/" in path:
        return False
    if path.endswith(".md") and not path.startswith(("www/", "site/public/")):
        return False
    if path.startswith("scripts/capture-site-screenshots"):
        return False
    return True


def zoto_path_to_container(service: str, git_path: str) -> str | None:
    if service == "botz":
        if git_path.startswith("backends/botz.ai/"):
            return git_path[len("backends/botz.ai/") :]
        if git_path in (
            "scripts/backfill-editorials.mjs",
            "scripts/backfill-image-variants.mjs",
            "scripts/lib/backfillHttp.mjs",
        ):
            return git_path
    elif service == "today":
        if git_path.startswith("backends/today.zoto.io/"):
            return git_path[len("backends/today.zoto.io/") :]
    elif service == "discord":
        if git_path.startswith("backends/discord/"):
            return git_path[len("backends/discord/") :]
    elif service == "auth":
        if git_path.startswith("backends/auth/"):
            return git_path[len("backends/auth/") :]
        if git_path.startswith("docs/screenshots/auth/"):
            return "public/" + git_path[len("docs/screenshots/auth/") :]
    elif service in ("studio", "analysis"):
        return git_path
    elif service == "nginx":
        if git_path.startswith("www/"):
            sub = git_path[len("www/") :]
            if sub.startswith("botz.ai/cache/") or sub == "botz.ai/cache":
                raise RuntimeError(
                    "stop: cannot deploy into bind-mounted botz.ai/cache; "
                    "manual image rebuild needs Andrew's approval"
                )
            return "/usr/share/nginx/html/" + sub
        if git_path.startswith("projects/botz.ai/"):
            return "/usr/share/nginx/html/projects/botz.ai/" + git_path[len("projects/botz.ai/") :]
        if git_path.startswith("nginx-conf/"):
            return "/etc/nginx/conf.d/sites/" + git_path[len("nginx-conf/") :]
        if git_path == "docker/nginx/nginx.conf":
            return "/etc/nginx/nginx.conf"
        if git_path == "docker/nginx/default.conf":
            return "/etc/nginx/conf.d/sites/default.conf"
        if git_path in ("sites/",) or git_path.startswith("sites/"):
            return None  # triggers regen only
        if git_path.startswith("scripts/") and "generate-nginx" in git_path:
            return None
        if git_path.startswith("scripts/lib/"):
            return None
    return None


def docker_cmd(args):
    return sudo_prefix() + ["docker"] + args


def docker_exec(container: str, script: str):
    body = script if script.endswith("\n") else script + "\n"
    return run(docker_cmd(["exec", "-i", container, "sh", "-s"]), input=body.encode())


def inspect_container(container: str):
    r = run(docker_cmd(["inspect", container]))
    return json.loads(r.stdout.decode())[0]


def container_running(container: str) -> bool:
    r = run(docker_cmd(["inspect", "-f", "{{.State.Running}}", container]), check=False)
    return r.returncode == 0 and out(r) == "true"


def container_mount_destinations(container: str) -> set[str]:
    info = inspect_container(container)
    dests = {m["Destination"] for m in info.get("Mounts", [])}
    dests.update((info["HostConfig"].get("Tmpfs") or {}).keys())
    return dests


def assert_paths_not_mounted(container: str, abs_paths: list[str]):
    """Reject only when a concrete deploy target lies on a bind mount or volume."""
    mounts = sorted(container_mount_destinations(container))
    for raw in abs_paths:
        path = raw if raw.startswith("/") else "/" + raw.lstrip("/")
        for m in mounts:
            if m == "/":
                continue
            if overlaps(path, m):
                raise RuntimeError(
                    f"stop: deploy target {path} overlaps mounted path {m}; "
                    "manual image rebuild needs Andrew's approval"
                )


def check_mounts(container: str, app_dir: str):
    info = inspect_container(container)
    if not info["State"]["Running"]:
        raise RuntimeError(f"{container} is not running")
    mounts = sorted(container_mount_destinations(container))
    print("mounts:", ", ".join(mounts) or "none")
    return info


def verify_no_symlinks(container: str, app_dir: str, files: list[str]):
    q = shlex.quote
    cmds = ["set -e"]
    for f in files:
        cur = app_dir
        cmds.append(f"test ! -L {q(cur)}")
        for part in f.split("/"):
            if not part:
                continue
            cur = cur.rstrip("/") + "/" + part
            cmds.append(f"test ! -L {q(cur)}")
    cmds = list(dict.fromkeys(cmds))
    docker_exec(container, "\n".join(cmds) + "\n")


def http_health(host: str, path: str, *, resolve_local: bool = True) -> int:
    url = f"https://{host}{path}"
    if resolve_local:
        # curl from host using resolve
        r = run(
            [
                "curl",
                "-sk",
                "-o",
                "/dev/null",
                "-w",
                "%{http_code}",
                "--max-time",
                "15",
                "--resolve",
                f"{host}:443:127.0.0.1",
                url,
            ],
            check=False,
        )
        try:
            return int(out(r))
        except ValueError:
            return 0
    try:
        req = urllib.request.Request(url, method="GET", headers={"User-Agent": "deploy-in-container/1"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:
        return 0


def wait_health(svc, timeout_sec=180):
    cfg, _ = service_cfg(svc)
    if cfg.get("health_docker_running"):
        for _ in range(timeout_sec // 2):
            if container_running(cfg["container"]):
                return True
            time.sleep(2)
        return False
    host = cfg.get("health_host", "")
    path = cfg.get("health_path", "/health")
    for _ in range(timeout_sec // 2):
        if http_health(host, path) == 200:
            return True
        time.sleep(2)
    return False


def restart_service(container: str, *, nginx_reload: bool = False):
    if nginx_reload:
        run(docker_cmd(["exec", container, "nginx", "-t"]))
        run(docker_cmd(["exec", container, "nginx", "-s", "reload"]))
        print(f"reloaded nginx in {container}")
    else:
        run(docker_cmd(["restart", "-t", "30", container]))
        print(f"restarted existing container {container}")


def collect_runtime_files(service: str, repo: Path, old: str, new: str) -> tuple[list[tuple[str, str]], list[str], list[str]]:
    """Returns (deploy_pairs: (container_relpath, git_path)), added, skipped_git_paths."""
    raw = git(repo, "diff", "--no-renames", "--name-status", "-z", old, new, binary=True).decode().split("\0")
    changes: list[tuple[str, str]] = []
    i = 0
    while i < len(raw) and raw[i]:
        changes.append((raw[i], raw[i + 1]))
        i += 2

    dep_changes: list[str] = []
    for st, f in changes:
        kind = dep_kind(f)
        if kind == "dependency":
            dep_changes.append(f)
        elif kind == "package":
            if package_dep_changed(repo, old, new, f):
                dep_changes.append(f)
    if dep_changes:
        raise RuntimeError(
            "stop: dependency, Dockerfile, or image changes need manual rebuild with Andrew's approval: "
            + ", ".join(dep_changes)
        )

    pairs: list[tuple[str, str]] = []
    added: list[str] = []
    skipped: list[str] = []
    needs_nginx_regen = False

    for st, f in changes:
        if service == "nginx" and (
            f.startswith("sites/")
            or f.startswith("scripts/generate-nginx")
            or (f.startswith("scripts/lib/") and "nginx" in f)
            or f.startswith("projects/botz.ai/")
        ):
            needs_nginx_regen = True
        if not is_runtime(f):
            skipped.append(f)
            continue
        dest = zoto_path_to_container(service, f)
        if dest is None and service == "nginx":
            if f.startswith(("sites/", "scripts/", "projects/")):
                skipped.append(f)
                continue
        if dest is None:
            skipped.append(f)
            continue
        if f.startswith("/") or ".." in f.split("/") or f == "node_modules" or f.startswith("node_modules/"):
            raise RuntimeError(f"stop: unsafe path {f}")
        if f.rsplit("/", 1)[-1] == ".env" or f == "COMMIT_SHA":
            raise RuntimeError(f"stop: reserved path {f}")
        if st not in ("A", "M"):
            raise RuntimeError(f"stop: unsupported change {st} {f}; deletions need a manual plan")
        tree = git(repo, "ls-tree", new, "--", f)
        if not tree.startswith(("100644 ", "100755 ")):
            raise RuntimeError(f"stop: not a regular file {f}")
        rel = dest
        if rel.startswith("/"):
            rel = rel.lstrip("/")
        pairs.append((rel, f))
        if st == "A":
            added.append(rel)

    if service == "nginx" and needs_nginx_regen:
        zroot = deploy_root()
        run(["node", str(zroot / "scripts/generate-nginx.js")], cwd=str(zroot))
        for name in (zroot / "nginx-conf").glob("*.conf"):
            rel_dest = f"/etc/nginx/conf.d/sites/{name.name}"
            pairs.append((rel_dest.lstrip("/"), f"nginx-conf/{name.name}"))
        # dedupe by dest
        seen = {}
        for dest, gp in pairs:
            seen[dest] = gp
        pairs = list(seen.items())

    return pairs, added, skipped


def external_target_sha(service: str, svc) -> str | None:
    """If external main is ahead of host checkout COMMIT_SHA, return that sha."""
    ext = svc.get("external_repo")
    if not ext:
        return None
    root = deploy_root()
    host_path = root / ext["host_path"]
    next_path = Path(str(host_path) + ".next")
    if next_path.is_dir() and (next_path / "COMMIT_SHA").is_file():
        return (next_path / "COMMIT_SHA").read_text().strip()
    remote = os.environ.get(
        "STUDIO_REPO" if service == "studio" else "ANALYSIS_REPO",
        ext["default_remote"],
    )
    env = {**os.environ, "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o ConnectTimeout=15"}
    r = subprocess.run(
        ["timeout", "60", "git", "ls-remote", remote, f"refs/heads/{ext['branch']}"],
        capture_output=True,
        text=True,
        env=env,
    )
    if r.returncode or not r.stdout.strip():
        return None
    remote_sha = r.stdout.split()[0]
    cur = "unknown"
    if host_path.is_dir() and (host_path / "COMMIT_SHA").is_file():
        cur = (host_path / "COMMIT_SHA").read_text().strip()
    container = svc["container"]
    if container_running(container):
        try:
            app = svc["app_dir"]
            r2 = run(
                docker_cmd(["exec", container, "cat", f"{app}/COMMIT_SHA"]),
                check=False,
            )
            if r2.returncode == 0:
                cur = out(r2)
        except Exception:
            pass
    if remote_sha == cur or not re.fullmatch(r"[0-9a-f]{40}", remote_sha):
        return None
    return remote_sha


def commit_marker_path(service: str, app_dir: str) -> str:
    if service == "nginx":
        return "/etc/nginx/COMMIT_SHA"
    return f"{app_dir.rstrip('/')}/COMMIT_SHA"


def read_commit_marker(service: str, container: str, app_dir: str) -> str:
    path = commit_marker_path(service, app_dir)
    r = run(docker_cmd(["exec", container, "cat", path]), check=False)
    if r.returncode:
        fallback = os.environ.get("DEPLOY_OLD_SHA", "")
        if re.fullmatch(r"[0-9a-f]{40}", fallback):
            return fallback
        raise RuntimeError(f"cannot read COMMIT_SHA at {path} in {container}")
    sha = out(r)
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise RuntimeError(f"invalid COMMIT_SHA in container: {sha!r}")
    return sha


def deploy_one(service: str, new_sha: str, *, dry_run: bool = False):
    svc, _ = service_cfg(service)
    containers = [svc["container"]] + list(svc.get("also_deploy_containers") or [])
    primary = svc["container"]
    if not container_running(primary):
        print(f"skip: no running container {primary} for {service}")
        return

    repo = repo_for_service(service, svc)
    app = svc["app_dir"].rstrip("/")
    new_sha = resolve_commit(repo, new_sha)

    info = check_mounts(primary, app)
    old = read_commit_marker(service, primary, app)
    old = resolve_commit(repo, old)
    if old == new_sha:
        print(f"{service}: already at {new_sha[:12]}")
        return

    pairs, added, skipped = collect_runtime_files(service, repo, old, new_sha)
    if not pairs:
        print(f"{service}: no runtime files to copy ({len(skipped)} skipped)")
        return

    rel_files = [p for p, _ in pairs]
    print(f"{service}: {old[:12]} -> {new_sha[:12]}")
    print(f"runtime files: {len(pairs)}; skipped: {len(skipped)}")
    for dest, gp in pairs:
        print(f"  {gp} -> {dest}")

    marker_abs = commit_marker_path(service, app)
    marker_rel = marker_abs.lstrip("/")
    deploy_abs = []
    for dest_rel, _gp in pairs:
        if service == "nginx":
            deploy_abs.append("/" + dest_rel.lstrip("/"))
        else:
            deploy_abs.append(f"{app.rstrip('/')}/{dest_rel}")
    deploy_abs.append(marker_abs)
    assert_paths_not_mounted(primary, deploy_abs)
    verify_no_symlinks(primary, app, rel_files + [marker_rel])

    if dry_run:
        print("dry run: nothing changed")
        return

    stamp = time.strftime("%Y%m%d%H%M%S", time.gmtime())
    bid = f"incnt-{service}-{stamp}-{old[:7]}"
    base_host = f"/tmp/{bid}"
    tmp = Path(tempfile.mkdtemp(prefix="deploy-in-container-"))
    archive = tmp / "files.tar"
    hashes = {}

    with tarfile.open(archive, "w") as t:
        for dest_rel, git_path in pairs:
            data = git(repo, "show", f"{new_sha}:{git_path}", binary=True)
            ti = tarfile.TarInfo(dest_rel)
            ti.size = len(data)
            mode_s = git(repo, "ls-tree", new_sha, "--", git_path)
            ti.mode = 0o755 if mode_s.startswith("100755") else 0o644
            ti.mtime = int(time.time())
            t.addfile(ti, io.BytesIO(data))
            hashes[dest_rel] = hashlib.sha256(data).hexdigest()
        if service == "nginx":
            marker_name = marker_abs.lstrip("/")
        else:
            marker_name = "COMMIT_SHA"
        data = (new_sha + "\n").encode()
        ti = tarfile.TarInfo(marker_name)
        ti.size = len(data)
        ti.mode = 0o644
        ti.mtime = int(time.time())
        t.addfile(ti, io.BytesIO(data))
        hashes[marker_name] = hashlib.sha256(data).hexdigest()

    (tmp / "added").write_text("".join(f + "\n" for f in added))
    (tmp / "sha256").write_text("".join(f"{h}  {f}\n" for f, h in hashes.items()))

    q = shlex.quote
    c = primary
    base_ctr = f"/tmp/{bid}"

    if service == "nginx":
        backup_script = (
            f"set -C; tar -czf {q(base_ctr + '.tgz')} "
            f"--exclude=/usr/share/nginx/html/botz.ai/cache "
            f"/etc/nginx /usr/share/nginx/html "
            f"&& tar -tzf {q(base_ctr + '.tgz')} >/dev/null"
        )
    else:
        backup_script = (
            f"set -C; cd {q(app)} && tar --exclude=./node_modules -czf {q(base_ctr + '.tgz')} . "
            f"&& tar -tzf {q(base_ctr + '.tgz')} >/dev/null"
        )
    run(docker_cmd(["exec", c, "sh", "-c", backup_script]))
    run(docker_cmd(["cp", f"{c}:{base_ctr}.tgz", f"{base_host}.tgz"]))
    print(f"backup: {base_ctr}.tgz (also {base_host}.tgz on host)")

    for suffix, name in [(".files.tar", "files.tar"), (".added", "added"), (".sha256", "sha256")]:
        run(["cp", str(tmp / name), f"{base_host}{suffix}"])
        run(docker_cmd(["cp", f"{base_host}{suffix}", f"{c}:{base_ctr}{suffix}"]))

    try:
        stage = f"{base_host}.stage"
        run(["mkdir", "-p", stage])
        run(["tar", "-xf", str(archive), "-C", stage, "--no-same-owner"])
        if service == "nginx":
            marker_src = Path(stage) / marker_name
            all_names = {p for p, _ in pairs} | {marker_name}
            for dest_rel in all_names:
                src = Path(stage) / dest_rel
                if not src.is_file():
                    continue
                abs_dest = "/" + dest_rel.lstrip("/")
                parent = abs_dest.rsplit("/", 1)[0]
                run(docker_cmd(["exec", c, "mkdir", "-p", parent]))
                run(docker_cmd(["cp", str(src), f"{c}:{abs_dest}"]))
        else:
            run(docker_cmd(["cp", f"{stage}/.", f"{c}:{app}/"]))
        run(
            docker_cmd(
                [
                    "exec",
                    c,
                    "sh",
                    "-c",
                    f"sha256sum -c {q(base_ctr + '.sha256')} >/dev/null",
                ],
            )
        )
        print("copied files; checksums match")

        nginx_reload = bool(svc.get("reload_nginx"))
        for ctr in containers:
            if ctr != primary:
                run(docker_cmd(["cp", f"{stage}/.", f"{ctr}:{app}/"]))
            restart_service(ctr, nginx_reload=nginx_reload and ctr == primary)

        if not wait_health(service):
            raise RuntimeError("health check failed")

        after = inspect_container(primary)
        if after["Id"] != info["Id"] or after["Image"] != info["Image"]:
            raise RuntimeError("container or image changed unexpectedly — was it recreated?")

        sha_now = read_commit_marker(service, primary, app)
        if sha_now != new_sha:
            raise RuntimeError(f"COMMIT_SHA mismatch after deploy: {sha_now}")

        print(f"deployment verified; backup id: {bid}")
    except Exception as exc:
        eprint("deployment failed:", exc)
        eprint("rolling back...")
        rollback(service, bid)
        raise


def rollback(service: str, bid: str):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", bid):
        raise RuntimeError("invalid backup id")
    svc, _ = service_cfg(service)
    container = svc["container"]
    app = svc["app_dir"].rstrip("/")
    base = f"/tmp/{bid}"
    check_mounts(container, app)
    q = shlex.quote
    r = run(
        docker_cmd(
            [
                "exec",
                container,
                "sh",
                "-c",
                f"test -f {q(base + '.tgz')} && test -f {q(base + '.added')}",
            ]
        ),
        check=False,
    )
    if r.returncode:
        raise RuntimeError("backup artifacts missing for rollback")
    added_r = run(docker_cmd(["exec", container, "cat", f"{base}.added"]), check=False)
    added = [x for x in out(added_r).splitlines() if x] if added_r.returncode == 0 else []
    marker_rel = commit_marker_path(service, app).lstrip("/")
    verify_no_symlinks(container, app, added + [marker_rel])
    remove_added = []
    for f in added:
        if service == "nginx":
            p = "/" + f.lstrip("/")
        else:
            p = f"{app}/{f}"
        remove_added.append(f"rm -rf {q(p)}")
    if service == "nginx":
        extract = f"tar -xzf {q(base + '.tgz')} -C /"
    else:
        extract = f"tar -xzf {q(base + '.tgz')} -C {q(app)}"
    docker_exec(container, "\n".join(["set -eu", *remove_added, extract]))
    nginx_reload = bool(svc.get("reload_nginx"))
    restart_service(container, nginx_reload=nginx_reload)
    ok = wait_health(service)
    print("rollback health", "ok" if ok else "FAILED")
    if not ok:
        raise RuntimeError("rollback health check failed")


def main():
    args = sys.argv[1:]
    mode = "deploy"
    dry_run = False
    if args and args[0] == "--dry-run":
        dry_run = True
        args = args[1:]
    if args and args[0] == "--rollback":
        if len(args) != 3:
            eprint("usage: deploy-in-container.py --rollback <service> <backup-id>")
            sys.exit(2)
        rollback(args[1], args[2])
        return
    if len(args) != 2:
        eprint("usage: deploy-in-container.py [--dry-run] <service> <commit>")
        sys.exit(2)
    deploy_one(args[0], args[1], dry_run=dry_run)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        eprint(str(exc))
        sys.exit(1)