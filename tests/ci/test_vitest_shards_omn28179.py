# SPDX-FileCopyrightText: 2026 OmniNode.ai Inc.
# SPDX-License-Identifier: MIT
"""OMN-28179: the vitest suite runs as 3 parallel shards, merged once for coverage.

Each check is a way the split could quietly stop testing everything or stop
gating: a shard dropped (fewer tests run), a shard judged against the whole-suite
coverage floor (a third of the suite fails it), the merge step judged without the
floor (coverage can collapse), or CI Summary not reading the new jobs (a red shard
merges), a matrix leg running a fixed shard number (one shard twice, another
never), a flag that narrows what a shard runs or lets the merge pass with nothing
to read (`--exclude`, a test-name filter, a path, `--passWithNoTests`), or a
failure swallowed or skipped (a red shard reads green): a second command after
vitest (`|| true`, `; true`, `|| echo`), continue-on-error, or an if: that skips a
vitest, blob or merge step or a whole job. "Typecheck & Tests" itself keeps no
needs: and no if:, which OMN-19612's backstop test pins separately.

Run with plain pytest + pyyaml, like the other tests in tests/ci.
"""

from __future__ import annotations

import re
import shlex
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
CI_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci.yml"
SHARDS = 3
THRESHOLDS_OFF = tuple(
    f"--coverage.thresholds.{metric}=0" for metric in ("lines", "functions", "statements", "branches")
)
# The merge reads every shard's blob and judges the merged total against the floor in vitest.config.ts.
MERGE_WORDS = ("npx", "vitest", "run", "--merge-reports", "--coverage")
# A GitHub expression such as ${{ matrix.shard }} is read as one word, EXPR:matrix.shard.
_EXPRESSION = re.compile(r"\$\{\{(.*?)\}\}")
_OPERATOR_CHARS = set("();<>|&")


def _shard_words(shard: str) -> tuple[str, ...]:
    """The whole command of one shard. Any other word could narrow what it runs or what it reports."""
    return (
        "npx",
        "vitest",
        "run",
        f"--shard={shard}/{SHARDS}",
        "--reporter=default",  # the log names a failing test
        "--reporter=blob",  # the merge reads this shard's results
        f"--outputFile.blob=.vitest-reports/blob-{shard}.json",
        "--coverage",
        *THRESHOLDS_OFF,  # one shard is never judged against the whole-suite floor
    )


def _jobs() -> dict:
    return yaml.safe_load(CI_WORKFLOW.read_text(encoding="utf-8"))["jobs"]


def _vitest_steps(job: dict) -> list[dict]:
    return [step for step in job["steps"] if "vitest" in str(step.get("run", ""))]


def _command(step: dict) -> list[str]:
    """The step's run script as the words of one command, read the way the shell reads it.

    A second line, `;`, `&&`, `||` or a pipe could run something after vitest that
    decides the step's exit status, so a vitest step holds the vitest command alone.
    Comments are dropped as the shell drops them, so a commented-out flag does not count.
    """
    name = step.get("name")
    script = _EXPRESSION.sub(lambda m: "EXPR:" + "".join(m.group(1).split()), str(step["run"]))
    lines = [
        line
        for line in script.replace("\\\n", " ").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    assert len(lines) == 1, f"{name!r} must run one command, not {len(lines)} lines"
    lexer = shlex.shlex(lines[0], posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    words = list(lexer)
    operators = [word for word in words if word and set(word) <= _OPERATOR_CHARS]
    assert not operators, f"{name!r} must run vitest alone, found {operators}"
    assert words[:3] == ["npx", "vitest", "run"], f"{name!r} must be the vitest run itself"
    return words


def _the_vitest_command(job: dict) -> list[str]:
    (step,) = _vitest_steps(job)
    return _command(step)


def _blob_steps(job: dict) -> list[dict]:
    return [step for step in job["steps"] if "blob-report" in str(step.get("with") or {})]


def _differs(words: list[str], expected: tuple[str, ...]) -> str:
    extra = sorted(set(words) - set(expected))
    missing = sorted(set(expected) - set(words))
    return f"extra {extra}, missing {missing}, {len(words)} words for {len(expected)}"


def test_every_shard_of_three_runs_exactly_once() -> None:
    jobs = _jobs()
    in_test = [word for word in _the_vitest_command(jobs["test"]) if word.startswith("--shard=")]
    assert in_test == [f"--shard=1/{SHARDS}"]
    matrix = jobs["test-shard"]["strategy"]["matrix"]["shard"]
    assert sorted([1, *matrix]) == list(range(1, SHARDS + 1)), "a shard is missing or doubled"
    assert jobs["test-shard"]["strategy"].get("fail-fast") is False
    in_matrix = [word for word in _the_vitest_command(jobs["test-shard"]) if word.startswith("--shard=")]
    assert in_matrix == [f"--shard=EXPR:matrix.shard/{SHARDS}"], (
        "the matrix job must take its shard number from the matrix, or one shard runs twice and another never"
    )


def test_each_shard_writes_a_blob_and_skips_the_floor() -> None:
    jobs = _jobs()
    for job_id, shard in (("test", "1"), ("test-shard", "EXPR:matrix.shard")):
        words = _the_vitest_command(jobs[job_id])
        expected = _shard_words(shard)
        assert sorted(words) == sorted(expected), (
            f"{job_id} is not its pinned shard command: {_differs(words, expected)}"
        )
        (upload,) = _blob_steps(jobs[job_id])
        assert upload["with"]["if-no-files-found"] == "error", f"{job_id} could upload no blob and read green"


def test_the_merge_applies_the_coverage_floor_once() -> None:
    merge = _jobs()["test-coverage"]
    assert merge["name"] == "Tests (merged coverage)"
    assert set(merge["needs"]) == {"test", "test-shard"}
    assert "if" not in merge, "the merge must not run when a shard failed"
    words = _the_vitest_command(merge)
    assert sorted(words) == sorted(MERGE_WORDS), (
        "the merge must judge the merged total against vitest.config.ts and nothing else: "
        f"{_differs(words, MERGE_WORDS)}"
    )
    downloads = [s for s in merge["steps"] if str(s.get("uses", "")).startswith("actions/download-artifact")]
    assert downloads and downloads[0]["with"]["pattern"] == "blob-report-*"
    assert "thresholds:" in (REPO_ROOT / "vitest.config.ts").read_text(encoding="utf-8")


def test_ci_summary_fails_on_every_new_job() -> None:
    summary = _jobs()["ci-summary"]
    script = "\n".join(str(step.get("run", "")) for step in summary["steps"])
    for job_id in ("test-shard", "test-coverage", "storybook"):
        assert job_id in summary["needs"], job_id
        assert f'"${{{{ needs.{job_id}.result }}}}" != "success"' in script, job_id


def test_ci_summary_sees_every_shard_and_merge_failure() -> None:
    jobs = _jobs()
    for job_id in ("test", "test-shard", "test-coverage"):
        job = jobs[job_id]
        # Only an explicit `false` is harmless; `true` or an expression lets a failure read as success.
        assert job.get("continue-on-error", False) is False, f"a failure in {job_id} would read as success"
        assert "if" not in job, f"{job_id} could be skipped"
        for step in job["steps"]:
            assert step.get("continue-on-error", False) is False, (
                f"a failed step of {job_id} would read as success"
            )
        _the_vitest_command(job)  # one vitest command and nothing after it
        for step in [*_vitest_steps(job), *_blob_steps(job)]:
            assert "if" not in step, f"{job_id} could skip {step.get('name')!r} and still read green"
