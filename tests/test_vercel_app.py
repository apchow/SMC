"""The app as Vercel runs it: staged files, no Gradio, and nothing kept between servers.

Needs FastAPI, which is not a dependency of the simulator:

    uv run --with fastapi==0.170.8 --with httpx pytest -q tests/test_vercel_app.py
"""

import importlib.util
import json
import shutil
import sys
import threading
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")
from fastapi.testclient import TestClient

REPO = Path(__file__).resolve().parents[1]
RUN = {"field": "demo.yaml", "policy": "planned_survey", "stops": 10, "seed": 7}
RUN_ID = "demo-run.planned_survey.10.7.demo"


def _load(name: str, path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # pydantic looks the module up to resolve annotations
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def server(tmp_path_factory: pytest.TempPathFactory) -> Any:
    tmp = tmp_path_factory.mktemp("vercel")
    with pytest.MonkeyPatch.context() as mp:
        mp.syspath_prepend(str(REPO / "scripts"))
        deploy = _load("deploy_vercel", REPO / "scripts" / "deploy_vercel.py")
        deploy.stage_vercel(tmp / "stage")
        mp.setenv("VERCEL", "1")
        mp.setenv("SMC_RUNS", str(tmp / "runs"))
        yield _load("vercel_app", tmp / "stage" / "app.py")


def test_stage_has_what_vercel_needs(server: Any) -> None:
    stage = Path(server.__file__).parent
    assert json.loads((stage / "vercel.json").read_text(encoding="utf-8"))["functions"]["app.py"]
    requirements = (stage / "requirements.txt").read_text(encoding="utf-8")
    assert "\nfastapi==" in requirements
    assert "gradio==" not in requirements
    assert (stage / "benchmarks" / "v1" / "worlds" / "harsh.yaml").is_file()


def test_run_survives_a_server_that_never_saw_it(server: Any) -> None:
    client = TestClient(server.app)
    job = client.post("/api/runs", json=RUN).json()["job"]
    assert job == RUN_ID
    assert client.get(f"/api/jobs/{job}").json() == {"state": "done", "seed": 7, "run": RUN_ID}
    paths = ("/api/run", "/api/run/scene.json", "/api/run/readings.csv", "/api/run/maps.png")
    first = {p: client.get(p, params={"id": job}) for p in paths}
    assert all(r.status_code == 200 for r in first.values())
    assert first["/api/run"].json()["field"] == "demo.yaml"

    shutil.rmtree(server.STORE.root / RUN_ID)  # the next request reaches another server
    for path in paths[1:3]:
        again = client.get(path, params={"id": job})
        assert again.status_code == 200
        assert again.content == first[path].content


def test_one_visitor_cannot_block_another(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(server, "RECOMPUTE_LIMIT", (1, 60.0))
    client = TestClient(server.app)

    def ask(seed: int, ip: str) -> int:
        run_id = f"demo-run.planned_survey.10.{seed}.demo"
        headers = {"x-forwarded-for": ip}
        return client.get("/api/run", params={"id": run_id}, headers=headers).status_code

    assert [ask(1, "1.1.1.1"), ask(2, "1.1.1.1"), ask(3, "2.2.2.2")] == [200, 429, 200]


def test_a_saved_run_does_not_wait_for_a_running_survey(server: Any) -> None:
    client = TestClient(server.app)
    assert client.post("/api/runs", json=RUN).status_code == 200
    reader = threading.Thread(target=server._row_and_folder, args=(RUN_ID, None), daemon=True)
    with server.ONE_AT_A_TIME:  # another survey is computing
        reader.start()
        reader.join(timeout=5)
        assert not reader.is_alive()


@pytest.mark.parametrize(
    "run_id",
    [
        "demo-run.planned_survey.10.7.nope",
        "demo-run.nope.10.7.demo",
        "demo-run.planned_survey.1000.7.demo",
        "demo-run.planned_survey.10.-1.demo",
        "demo-run.planned_survey.10.007.demo",
        "demo-run.planned_survey.10.7.../demo",
        "../../etc",
        "",
    ],
)
def test_foreign_ids_are_refused(server: Any, run_id: str) -> None:
    assert TestClient(server.app).get("/api/run", params={"id": run_id}).status_code == 404


def test_every_field_has_an_id(server: Any) -> None:
    for field in server.FIELDS:
        req = server.SurveyRequest(field=field, policy="planned_survey", stops=10)
        parsed = server._parse_stateless_id(server._stateless_id(req, 3))
        assert parsed is not None
        assert parsed[0].field == field


def test_history_is_left_to_the_browser_and_rules_are_locked(server: Any) -> None:
    client = TestClient(server.app)
    listed = client.get("/api/runs").json()
    assert listed["browser_history"] is True
    assert listed["runs"] == []
    assert client.get("/api/rules").json()["locked"] is True
    assert client.post("/api/rules", json={"rules": {}, "by": "x"}).status_code == 403
    for page in ("/", "/console", "/web/history.js", "/viewer/index.html"):
        assert client.get(page).status_code == 200
    # Old and new scripts must not mix after a deploy.
    viewer = client.get("/viewer/app.js").headers
    assert viewer["cache-control"] == "no-cache"  # the browser asks every time
    assert viewer["vercel-cdn-cache-control"] == "max-age=31536000"  # the edge answers
    assert "vercel-cdn-cache-control" not in client.get("/viewer/missing.js").headers


def test_a_full_lockout_also_refuses_the_right_password(
    server: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # The same route as the Space and a laptop: writable rules behind a password.
    monkeypatch.setattr(server, "STATELESS", False)
    monkeypatch.setattr(server, "ADMIN_PASSWORD", "right")
    monkeypatch.setattr(server, "SAVED_RULES", tmp_path / "rules.yaml")
    monkeypatch.setattr(server, "_AUTH_FAILS", {})
    monkeypatch.setattr(server, "_AUTH_ALL", {})
    client = TestClient(server.app)
    body = {"rules": server.rules().rules.model_dump(), "by": "tester", "note": ""}

    def save(password: str, who: str, **changes: str) -> int:
        headers = {"X-Admin-Password": password, "X-Forwarded-For": who}
        return client.post("/api/rules", json=body | changes, headers=headers).status_code

    assert [save("wrong", "10.0.0.1") for _ in range(5)] == [403] * 5
    assert save("right", "10.0.0.1") == 429
    assert save("right", "10.0.0.2", by="   ") == 422
    assert save("right", "10.0.0.2") == 200
    for n in range(25):
        save("wrong", f"10.0.1.{n}")
    assert save("right", "10.0.0.3") == 429  # the shared limit
