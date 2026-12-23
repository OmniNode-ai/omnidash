# SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
# SPDX-License-Identifier: MIT
"""OMN-28030: the hard-coded parameter ratchet of omnidash.

limits, timeouts, retries, intervals, counts, URLs, hosts, ports and model names live only as
contract defaults (``contract.yaml``, overridden by ``contract.local.yaml``). The shared check
(omnibase_core ``check-hardcoded-model-config-compute``, families O and B among others) holds the
count that exists today in ``config/hardcoded_model_config_baseline.yaml`` and lets it only shrink.
These tests pin what makes it a ratchet here:

* the pre-commit hook and the ``model-config-guard`` job of ci.yml run one core commit, a dev tag
  that carries families O and B (an older commit leaves them inert);
* ``CI Summary``, the required aggregate, needs the guard and its negative control;
* the negative control plants a literal timeout, requires the refusal and accepts a contract read;
* the baseline holds the findings of the adoption and the six read deadlines are no longer in it;
* the six read deadlines are read from the generated contract defaults, never a literal;
* each read site is pinned to the contract default, because the pinned core guard does not read
  literals passed at a use site or as a TypeScript default parameter.

Only the standard library, pytest and pyyaml are used, so the workflow-script-refs.yml bare
environment runs it with --noconftest.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
CI = REPO_ROOT / ".github" / "workflows" / "ci.yml"
PRECOMMIT = REPO_ROOT / ".pre-commit-config.yaml"
BASELINE = REPO_ROOT / "config" / "hardcoded_model_config_baseline.yaml"
SHA = re.compile(r"^[0-9a-f]{40}$")
HOOK_ID = "check-hardcoded-model-config-compute"
GUARD_JOB = "model-config-guard"
CONTROL_JOB = "model-config-guard-negative-control"
# The omnibase_core dev tag dev-20261221092308-c0b38edbe005: the first that carries families O and B
# with the widened classes, and the one the other repositories of OMN-28030 adopted.
CORE_COMMIT = "c0b38edbe005433ded0e31522e18d9cb3d87f278"
# The read deadlines that moved into contract.yaml's timeouts section, with the file that reads each.
MOVED = {
    "src/data-source/fetch-with-timeout.ts": "FETCH_TIMEOUT_MS_DEFAULT",
    "src/layout/local-page-loader.ts": "LOCAL_READ_TIMEOUT_MS_DEFAULT",
    "src/services/event-dash-api.ts": "GENERATE_REQUEST_TIMEOUT_MS_DEFAULT",
}


# The one deadline the server reads at runtime, starting from the generated default (server/data-source-contract.ts).
SERVER_READ = "cloud_models_timeout_ms"


def _ci() -> dict[str, Any]:
    loaded = yaml.safe_load(CI.read_text(encoding="utf-8"))
    assert isinstance(loaded, dict)
    return loaded


def _hook_rev() -> str:
    for repo in yaml.safe_load(PRECOMMIT.read_text(encoding="utf-8"))["repos"]:
        for hook in repo.get("hooks", []):
            if hook.get("id") == HOOK_ID:
                return str(repo["rev"])
    raise AssertionError(f"{HOOK_ID} is not wired in .pre-commit-config.yaml")


def test_the_hook_and_the_job_run_one_core_commit_that_carries_families_o_and_b() -> None:
    job = _ci()["jobs"][GUARD_JOB]
    job_ref = job["with"]["core_ref"]
    control_pin = _ci()["jobs"][CONTROL_JOB]["env"]["CORE_PIN"]
    assert SHA.fullmatch(job_ref), "core_ref is a full commit"
    assert _hook_rev() == job_ref == CORE_COMMIT
    assert control_pin.endswith("@" + job_ref), "the negative control runs the same commit"


def test_the_guard_job_has_no_condition_that_could_skip_it() -> None:
    job = _ci()["jobs"][GUARD_JOB]
    assert "if" not in job, "an `if:` could skip the ratchet"
    assert "continue-on-error" not in job


def test_ci_summary_requires_the_guard_and_its_negative_control() -> None:
    summary = _ci()["jobs"]["ci-summary"]
    assert {GUARD_JOB, CONTROL_JOB} <= set(summary["needs"])
    run = "\n".join(str(step.get("run", "")) for step in summary["steps"])
    for job in (GUARD_JOB, CONTROL_JOB):
        assert f"needs.{job}.result" in run, f"CI Summary reads the result of {job}"


def test_the_negative_control_plants_a_literal_timeout_and_requires_the_refusal() -> None:
    steps = [
        step
        for step in _ci()["jobs"][CONTROL_JOB]["steps"]
        if "literal timeout" in step.get("name", "")
    ]
    assert len(steps) == 1, "one step plants the literal and requires the refusal"
    run = steps[0]["run"]
    assert "if guard " in run, "the planted literal runs under an `if` that fails on acceptance"
    assert "exit 1" in run
    assert "PROBE_TIMEOUT_MS = %s" in run
    assert "TIMEOUT_MS_DEFAULT" in run, "the accepted sample reads the contract default"
    assert _ci()["jobs"][CONTROL_JOB]["runs-on"] == "ubuntu-latest"


def _entries() -> list[dict[str, Any]]:
    loaded = yaml.safe_load(BASELINE.read_text(encoding="utf-8"))
    entries = loaded["entries"]
    assert entries, "positive control: an empty baseline would pass vacuously"
    return entries


def test_the_baseline_carries_the_adoption_findings_and_no_moved_deadline() -> None:
    entries = _entries()
    families = {entry["family"] for entry in entries}
    assert {"O", "G"} <= families, "positive control: the families were adopted, not skipped"
    in_moved_files = [
        entry for entry in entries if entry["family"] == "O" and entry["path"].startswith("src/")
    ]
    assert in_moved_files == [], "a moved deadline came back into source as a literal"


def test_the_moved_deadlines_are_read_from_the_generated_contract_defaults() -> None:
    for path, name in MOVED.items():
        text = (REPO_ROOT / path).read_text(encoding="utf-8")
        assert name in text, f"{path} reads {name}"
        assert not re.search(r"_TIMEOUT_MS\s*=\s*[\d_]+\s*;", text), f"{path} holds a literal"
    loader = (REPO_ROOT / "src/layout/local-page-loader.ts").read_text(encoding="utf-8")
    for name in ("SPEND_READ_TIMEOUT_MS_DEFAULT", "WORK_FIGURES_READ_TIMEOUT_MS_DEFAULT"):
        assert name in loader


def test_every_moved_deadline_is_declared_in_the_contract_and_generated_from_it() -> None:
    contract = yaml.safe_load((REPO_ROOT / "contract.yaml").read_text(encoding="utf-8"))
    declared = contract["timeouts"]
    assert len(declared) == 6
    generated = (REPO_ROOT / "src/config/generated/data-source-defaults.ts").read_text(
        encoding="utf-8"
    )
    server_generated = json.loads(
        (REPO_ROOT / "src/config/generated/server-defaults.json").read_text(encoding="utf-8")
    )
    for key, value in declared.items():
        name = key.upper().replace("_TIMEOUT_MS", "_TIMEOUT_MS_DEFAULT")
        if key == SERVER_READ:
            assert server_generated[name] == int(value), key
        else:
            assert f"export const {name}: number = {int(value)};" in generated, key


def test_the_cloud_models_deadline_starts_from_the_generated_default() -> None:
    handler = (REPO_ROOT / "src/handlers/cloud-models.ts").read_text(encoding="utf-8")
    assert "DEFAULT_TIMEOUT_MS" not in handler, "the handler holds no default of its own"
    routes = (REPO_ROOT / "server/routes.ts").read_text(encoding="utf-8")
    assert "timeoutMs: loadCloudModelsTimeoutMs()" in routes
    contract = (REPO_ROOT / "server/data-source-contract.ts").read_text(encoding="utf-8")
    assert f"{SERVER_READ}: String(serverDefaults.CLOUD_MODELS_TIMEOUT_MS_DEFAULT)," in contract


READ_SITES: dict[str, tuple[str, ...]] = {
    "src/data-source/fetch-with-timeout.ts": (
        "export const DEFAULT_FETCH_TIMEOUT_MS = FETCH_TIMEOUT_MS_DEFAULT;",
        "timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,",
        "setTimeout(() => controller.abort(), timeoutMs)",
    ),
    "src/layout/local-page-loader.ts": (
        "export const LOCAL_READ_TIMEOUT_MS = LOCAL_READ_TIMEOUT_MS_DEFAULT;",
        "export const SPEND_READ_TIMEOUT_MS = SPEND_READ_TIMEOUT_MS_DEFAULT;",
        "export const WORK_FIGURES_READ_TIMEOUT_MS = WORK_FIGURES_READ_TIMEOUT_MS_DEFAULT;",
        "? SPEND_READ_TIMEOUT_MS : LOCAL_READ_TIMEOUT_MS;",
        "setTimeout(() => resolve(true), WORK_FIGURES_READ_TIMEOUT_MS)",
    ),
    "src/services/event-dash-api.ts": (
        "export const GENERATE_REQUEST_TIMEOUT_MS = GENERATE_REQUEST_TIMEOUT_MS_DEFAULT;",
        "GENERATE_REQUEST_TIMEOUT_MS, ); if (!res.ok)",
    ),
    "src/handlers/cloud-models.ts": (
        "resolve(UNREADABLE); }, input.timeoutMs);",
    ),
    "server/routes.ts": (
        "timeoutMs: loadCloudModelsTimeoutMs(),",
    ),
}


def test_each_read_site_waits_on_the_contract_default() -> None:
    for path, snippets in READ_SITES.items():
        text = " ".join((REPO_ROOT / path).read_text(encoding="utf-8").split())
        for snippet in snippets:
            assert snippet in text, f"{path} missing snippet: {snippet}"
