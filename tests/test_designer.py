"""docs/DESIGNER.md: runs the designer's Node tests, and validates its DXF with ezdxf when installed."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")


@unittest.skipUnless(NODE, "Node.js not installed")
class DesignerNodeTests(unittest.TestCase):
    def test_node_suite(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = {**os.environ, "DESIGNER_DXF_OUT": str(Path(tmp) / "plan.dxf")}
            proc = subprocess.run([NODE, "--test", str(ROOT / "tests" / "js" / "designer" / "designer.test.mjs")],
                                  capture_output=True, text=True, timeout=900, env=env)
            self.assertEqual(proc.returncode, 0, proc.stdout[-4000:] + proc.stderr[-2000:])
            self._check_dxf(Path(tmp) / "plan.dxf")

    def _check_dxf(self, path):
        """D20: the plan opens in ezdxf without errors, in metres, with the AIA layers in use."""
        try:
            from ezdxf import recover
        except ImportError:
            return
        doc, auditor = recover.readfile(str(path))
        self.assertEqual(len(auditor.errors), 0)
        self.assertEqual(doc.header.get("$INSUNITS"), 6)
        used = {e.dxf.layer for e in doc.modelspace()}
        for layer in ("A-WALL", "A-DOOR", "A-FLOR-OTLN", "A-AREA", "A-AREA-IDEN", "A-EQPM-EXHB",
                      "A-ANNO-TEXT", "A-ANNO-SYMB", "A-ANNO-DIMS"):
            self.assertIn(layer, used)
            self.assertIn(layer, doc.layers)


if __name__ == "__main__":
    unittest.main()
