# SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
# SPDX-License-Identifier: MIT
"""OMN-28179: the vitest suite runs as 3 parallel shards, merged once for coverage.

Each check is a way the split could quietly stop testing everything or stop
gating: a shard dropped (fewer tests run), a shard judged against the whole-suite
coverage floor (a third of the suite fails it), the merge step judged without the
floor (coverage can collapse), or CI Summary not reading the new jobs (a red shard
merges), a matrix leg running a fixed shard number (one shard twice, another
never), or a failure swallowed by continue-on-error or `|| true` (a red shard
reads green). "Typecheck & Tests" itself keeps no needs: and no if:, which
OMN-19612's backstop test pins separately.

Run with plain pytest + pyyaml, like the other tests in tests/ci.
"""

from __future__ import annotations

from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
CI_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci.yml"
SHARDS = 3
THRESHOLDS_OFF = tuple(
    f"--coverage.thresholds.{metric}=0" for metric in ("lines", "functions", "statements", "branches")
)


def _jobs() -> dict:
    return yaml.safe_load(CI_WORKFLOW.read_text(encoding="utf-8"))["jobs"]


def _runs(job: dict) -> list[str]:
    return [" ".join(str(step.get("run", "")).split()) for step in job["steps"] if step.get("run")]


def _shard_commands(job: dict) -> list[str]:
    return [run for run in _runs(job) if "vitest run --shard=" in run]


def test_every_shard_of_three_runs_exactly_once() -> None:
    jobs = _jobs()
    in_test = _shard_commands(jobs["test"])
    assert len(in_test) == 1 and "--shard=1/3" in in_test[0]
    matrix = jobs["test-shard"]["strategy"]["matrix"]["shard"]
    assert sorted([1, *matrix]) == list(range(1, SHARDS + 1)), "a shard is missing or doubled"
    assert jobs["test-shard"]["strategy"].get("fail-fast") is False
    in_matrix = _shard_commands(jobs["test-shard"])
    assert len(in_matrix) == 1 and f"--shard=${{{{ matrix.shard }}}}/{SHARDS}" in in_matrix[0], (
        "the matrix job must take its shard number from the matrix, or one shard runs twice and another never"
    )


def test_each_shard_writes_a_blob_and_skips_the_floor() -> None:
    jobs = _jobs()
    for job_id in ("test", "test-shard"):
        (command,) = _shard_commands(jobs[job_id])
        assert "--reporter=blob" in command and "--coverage" in command, job_id
        assert "--reporter=default" in command, f"{job_id}'s log would not name a failing test"
        assert "--outputFile.blob=" in command, job_id
        for flag in THRESHOLDS_OFF:
            assert flag in command, f"{job_id} would judge one shard against the whole-suite floor ({flag})"


def test_the_merge_applies_the_coverage_floor_once() -> None:
    merge = _jobs()["test-coverage"]
    assert merge["name"] == "Tests (merged coverage)"
    assert set(merge["needs"]) == {"test", "test-shard"}
    assert "if" not in merge, "the merge must not run when a shard failed"
    merges = [run for run in _runs(merge) if "--merge-reports" in run]
    assert len(merges) == 1 and "--coverage" in merges[0]
    assert "thresholds" not in merges[0], "the merge must judge the merged total against vitest.config.ts"
    downloads = [s for s in merge["steps"] if str(s.get("uses", "")).startswith("actions/download-artifact")]
    assert downloads and downloads[0]["with"]["pattern"] == "blob-report-*"
    assert "thresholds:" in (REPO_ROOT / "vitest.config.ts").read_text(encoding="utf-8")


def test_ci_summary_fails_on_every_new_job() -> None:
    summary = _jobs()["ci-summary"]
    script = "\n".join(str(step.get("run", "")) for step in summary["steps"])
    for job_id in ("test-shard", "test-coverage", "storybook"):
        assert job_id in summary["needs"], job_id
        assert f'"${{{{ needs.{job_id}.result }}}}" != "success"' in script, job_id


def test_no_shard_or_merge_failure_is_swallowed() -> None:
    jobs = _jobs()
    for job_id in ("test", "test-shard", "test-coverage"):
        job = jobs[job_id]
        assert "continue-on-error" not in job, f"a failure in {job_id} would read as success"
        for step in job["steps"]:
            assert "continue-on-error" not in step, f"a failed step of {job_id} would read as success"
        vitest = [run for run in _runs(job) if "vitest run" in run]
        assert vitest, job_id
        for run in vitest:
            assert "|| true" not in run and "|| exit 0" not in run, f"{job_id} drops the vitest exit code"
