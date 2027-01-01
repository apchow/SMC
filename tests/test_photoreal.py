"""The optional Photoreal preset: loaded only on request, and still matching what it builds on.

The browser checks need a GPU and run by hand: see docs/PHOTOREAL.md.
"""

import hashlib
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from agrisim.config import load

REPO = Path(__file__).resolve().parents[1]
VIEWER = REPO / "src" / "agrisim" / "viewer3d"
FEATURE = VIEWER / "js" / "photoreal"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_only_app_loads_photoreal_and_only_on_request() -> None:
    users = {
        p.relative_to(VIEWER).as_posix()
        for p in [*VIEWER.glob("*.js"), *VIEWER.glob("js/*.js")]
        if "js/photoreal/" in _read(p) or "./photoreal/" in _read(p)
    }
    assert users == {"app.js"}
    app = _read(VIEWER / "app.js")
    assert 'await import("./js/photoreal/index.js")' in app
    assert not re.search(r"^import .*photoreal", app, re.MULTILINE)
    assert '<option value="photoreal">' in _read(VIEWER / "index.html")


def test_every_shader_part_photoreal_replaces_is_still_there() -> None:
    """A change to terrain.js that Photoreal does not know about would switch it off in use."""
    parts = re.findall(r'swap\(f, "((?:[^"\\]|\\.)+)"', _read(FEATURE / "soil.js"))
    assert len(parts) > 15
    terrain = _read(VIEWER / "js" / "terrain.js")
    missing = [p for p in parts if not p.startswith("#include") and terrain.count(p) != 1]
    assert missing == []


def test_every_three_js_part_photoreal_hooks_exists() -> None:
    used = set()
    for name in ("soil.js", "surfaces.js"):
        used |= set(re.findall(r'swap\([fv], "(#include <\w+>)"', _read(FEATURE / name)))
    assert len(used) == 10
    three = _read(VIEWER / "vendor" / "three.module.js")
    assert [u for u in used if u not in three] == []


def test_soil_colours_follow_the_soil_files() -> None:
    source = _read(FEATURE / "soil.js")
    block = re.search(r"const BY_LIMITS = \{(.*?)\}", source)
    assert block
    known = dict(re.findall(r'"([\d.,]+)": "(\w+)"', block[1]))
    limits = {}
    for path in (REPO / "configs" / "soils").glob("*.yaml"):
        low, high = load(path).soil.vwc_clip
        limits[f"{low:g},{high:g}"] = path.stem
    assert set(known) == set(limits)
    assert known["0.12,0.5"] == "black"
    assert "vertisol" in limits["0.12,0.5"]
    assert all(f"  {name}: {{ name:" in source for name in known.values())


def test_maps_match_their_recorded_digests() -> None:
    doc = _read(REPO / "docs" / "PHOTOREAL.md")
    recorded = dict(re.findall(r"\| `([\w.]+\.webp)` \|.*\| `([0-9a-f]{64})` \|", doc))
    files = {p.name: p for p in (VIEWER / "photoreal" / "soil").iterdir()}
    assert set(recorded) == set(files)
    for name, path in files.items():
        assert hashlib.sha256(path.read_bytes()).hexdigest() == recorded[name], name
    assert sum(p.stat().st_size for p in files.values()) < 6_000_000


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_suspension_holds_still_settles_and_restarts() -> None:
    script = REPO / "tests" / "photoreal" / "suspension.mjs"
    done = subprocess.run(
        ["node", str(script)], capture_output=True, text=True, encoding="utf-8", timeout=60
    )
    assert done.returncode == 0, done.stderr
