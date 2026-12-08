"""Update EPISODE_SLUGS in both colab_video_runner.ipynb notebooks and validate the batch.

Usage (from workspace root):
    python claude-3d-animated-shorts/tools/update_batch.py --slugs slug1 slug2 ...
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKSPACE_ROOT = REPO_ROOT.parent
NOTEBOOKS = [
    REPO_ROOT / "colab_video_runner.ipynb",
    WORKSPACE_ROOT / "colab_video_runner.ipynb",
]
VALIDATE_SCRIPT = REPO_ROOT / "tools" / "validate_episode.py"


def replace_episode_slugs(cell_src: str, slugs: list[str]) -> str:
    """Replace the EPISODE_SLUGS = [...] block inside Cell 3/4 source cleanly."""
    formatted_items = ",\n".join(f'    "{s}"' for s in slugs)
    replacement = f"EPISODE_SLUGS = [\n{formatted_items},\n]"
    pattern = r"EPISODE_SLUGS\s*=\s*\[[^\]]*\]"
    new_src, count = re.subn(pattern, replacement, cell_src, count=1, flags=re.DOTALL)
    if count != 1:
        raise RuntimeError("Could not locate EPISODE_SLUGS = [...] block in notebook cell")
    return new_src


def update_notebook(nb_path: Path, slugs: list[str]) -> None:
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    updated_cells = 0
    for cell in nb.get("cells", []):
        if cell.get("cell_type") != "code":
            continue
        src = "".join(cell.get("source", []))
        if "EPISODE_SLUGS" in src:
            src = replace_episode_slugs(src, slugs)
            lines = src.splitlines(keepends=True)
            cell["source"] = lines
            updated_cells += 1
        ast.parse(src)

    if updated_cells < 2:
        raise RuntimeError(f"Expected at least 2 EPISODE_SLUGS cells in {nb_path}, updated {updated_cells}")

    nb_path.write_text(json.dumps(nb, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description="Validate batch episodes and update runner notebooks")
    ap.add_argument("--slugs", nargs="+", required=True, help="Episode folder names in episodes/")
    args = ap.parse_args()

    for slug in args.slugs:
        subprocess.run(
            [sys.executable, str(VALIDATE_SCRIPT), "--episode", slug],
            check=True,
        )

    src_nb = NOTEBOOKS[0]
    update_notebook(src_nb, args.slugs)
    NOTEBOOKS[1].write_bytes(src_nb.read_bytes())

    for nb_path in NOTEBOOKS:
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        for cell in nb.get("cells", []):
            if cell.get("cell_type") == "code":
                ast.parse("".join(cell.get("source", [])))

    print(f"Batch OK ({len(args.slugs)} episodes) & both notebooks synced + AST verified.")


if __name__ == "__main__":
    main()
