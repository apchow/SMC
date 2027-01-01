"""Deploy the app to Vercel, from the same staged files as the Hugging Face Space.

Run from the repository root, after `vercel login`:

    uv run python scripts/deploy_vercel.py --dry-run
    uv run python scripts/deploy_vercel.py
    uv run python scripts/deploy_vercel.py --prod

Without --prod Vercel makes a preview, which only the account's members can open.
"""

import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from deploy_huggingface_space import _stage_and_validate

PROJECT = "smc-simulator"
FASTAPI = "fastapi==0.170.8  # stands in for gr.Server, so Gradio is not installed on Vercel\n"
VERCEL_JSON = {
    "$schema": "https://openapi.vercel.sh/vercel.json",
    "framework": "fastapi",
    "functions": {"app.py": {"maxDuration": 60}},
}


def stage_vercel(stage: Path) -> list[Path]:
    """Stage the Space's files, then add what Vercel needs to run them."""
    _stage_and_validate(stage)
    (stage / "README.md").unlink()  # Space settings
    with (stage / "requirements.txt").open("a", encoding="utf-8", newline="\n") as fh:
        fh.write(FASTAPI)
    (stage / ".python-version").write_text("3.13\n", encoding="utf-8")
    (stage / "vercel.json").write_text(json.dumps(VERCEL_JSON, indent=2) + "\n", encoding="utf-8")
    return [p for p in stage.rglob("*") if p.is_file()]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Stage and validate, no upload.")
    parser.add_argument("--prod", action="store_true", help="Deploy to the public address.")
    parser.add_argument("--project", default=PROJECT, help="Vercel project name.")
    args = parser.parse_args()
    vercel = shutil.which("vercel")
    if vercel is None and not args.dry_run:
        raise SystemExit("The Vercel CLI is missing. Install it with: npm install -g vercel")
    # On Windows the Vercel CLI can still hold the folder for a moment after it exits.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        stage = Path(tmp) / args.project
        files = stage_vercel(stage)
        total_mb = sum(p.stat().st_size for p in files) / (1024 * 1024)
        print(f"staged {len(files)} files ({total_mb:.2f} MiB)")
        if args.dry_run or vercel is None:
            return
        link = [vercel, "link", "--yes", "--project", args.project]
        subprocess.run(link, cwd=stage, check=True)
        deploy = [vercel, "deploy", "--yes", *(["--prod"] if args.prod else [])]
        subprocess.run(deploy, cwd=stage, check=True)


if __name__ == "__main__":
    main()
