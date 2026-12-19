"""Run every contract scenario. Run: python test_all.py"""

import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
# One process per file: SmartPy keeps its test state in the interpreter.
failed = [f.name for f in sorted(here.glob("test_*.py")) if f.name != "test_all.py" and subprocess.run([sys.executable, f.name], cwd=here).returncode]
sys.exit(f"failed: {', '.join(failed)}" if failed else None)
