import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]


class BenchPerfSuiteTests(unittest.TestCase):
    def test_filtered_mod_bench_save_and_compare(self):
        with tempfile.TemporaryDirectory(prefix="herdr-bench-test-") as tmp:
            p1 = Path(tmp) / "run1.json"
            p2 = Path(tmp) / "run2.json"
            res = subprocess.run(
                [
                    sys.executable,
                    str(REPO_ROOT / "scripts/bench_perf.py"),
                    "--suite",
                    "mods",
                    "--filter",
                    "S11_scratch",
                    "--save",
                    str(p1),
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("S11 ScratchClose", res.stdout)
            self.assertIn("UX Gate: PASS", res.stdout)
            data = json.loads(p1.read_text(encoding="utf-8"))
            self.assertEqual(data["mods"]["errors"], {})
            self.assertIn("S11_scratch_hotpath_ffi", data["mods"]["scenarios"])
            self.assertTrue(data["ux_gate"]["passed"])
            self.assertEqual(data["ux_gate"]["fail"], 0)
            self.assertGreaterEqual(data["ux_gate"]["pass"], 11)

            # Mutate metrics in both snapshots so --compare always verifies an exact -100.0% delta
            before_snap = json.loads(p1.read_text(encoding="utf-8"))
            before_snap["mods"]["scenarios"]["S11_scratch_hotpath_ffi"]["metrics"]["scratch_close_normal_shell_tab"]["terminals_ffi_per_cmd_w"] = 2
            p1.write_text(json.dumps(before_snap), encoding="utf-8")
            modified = json.loads(p1.read_text(encoding="utf-8"))
            modified["mods"]["scenarios"]["S11_scratch_hotpath_ffi"]["metrics"]["scratch_close_normal_shell_tab"]["terminals_ffi_per_cmd_w"] = 0
            p2.write_text(json.dumps(modified), encoding="utf-8")

            cmp_res = subprocess.run(
                [
                    sys.executable,
                    str(REPO_ROOT / "scripts/bench_perf.py"),
                    "--compare",
                    str(p1),
                    str(p2),
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("Benchmark Comparison", cmp_res.stdout)
            self.assertIn("-100.0%", cmp_res.stdout)


if __name__ == "__main__":
    unittest.main()
