#!/usr/bin/env python3
"""Offline checks for in-container deploy helpers (no docker)."""
import importlib.util
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("dic", ROOT / "deploy-in-container.py")
dic = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(dic)


class DeployMappingTests(unittest.TestCase):
    def test_botz_path(self):
        self.assertEqual(
            dic.zoto_path_to_container("botz", "backends/botz.ai/index.js"),
            "index.js",
        )

    def test_auth_screenshot(self):
        self.assertTrue(
            dic.zoto_path_to_container("auth", "docs/screenshots/auth/sign-in.png").endswith(
                "sign-in.png"
            )
        )

    def test_nginx_blocks_cache_mount(self):
        with self.assertRaises(RuntimeError):
            dic.zoto_path_to_container("nginx", "www/botz.ai/cache/x.json")

    def test_dep_kind_dockerfile(self):
        self.assertEqual(dic.dep_kind("backends/botz.ai/Dockerfile"), "dependency")

    def test_is_runtime_skips_docs(self):
        self.assertFalse(dic.is_runtime("docs/DEPLOYMENT.md"))


class DeploySitesPolicyTests(unittest.TestCase):
    def test_deploy_sites_has_no_build_commands(self):
        lines = [
            ln
            for ln in (ROOT / "deploy-sites.sh").read_text().splitlines()
            if ln.strip() and not ln.lstrip().startswith("#")
        ]
        text = "\n".join(lines)
        self.assertNotIn("docker compose build", text)
        self.assertNotIn("docker build", text)
        self.assertNotIn("up -d --build", text)
        self.assertNotIn("dc build", text)

    def test_manifest_loads(self):
        import json

        data = json.loads((ROOT / "deploy-services.manifest.json").read_text())
        self.assertIn("botz", data["services"])
        self.assertIn("nginx", data["services"])


if __name__ == "__main__":
    unittest.main()