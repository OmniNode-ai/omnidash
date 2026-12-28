"""The configuration files that named a lab host carry none (OMN-20937)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]

# Shapes, never a list of hosts: a private address, a lab host nickname, a
# bare last-octet nickname, or a tailnet name.
LAB_HOST = re.compile(
    r"(?<![A-Za-z0-9_])(?:\.20[0-9]|h[0-9]{3}|192\.168\.[0-9]+\.[0-9]+)(?![A-Za-z0-9_])"
    r"|\.ts\.net\b"
)

FILES = (
    "contract.local.yaml.example",
    "contracts/OMN-24458.yaml",
    "contracts/OMN-24472.yaml",
    "contracts/OMN-24473.yaml",
    "contracts/OMN-24570.yaml",
    "src/pages/local/served-catalogue.lab.json",
    "src/registry/component-registry.json",
)


@pytest.mark.parametrize("relative_path", FILES)
def test_file_names_no_lab_host(relative_path: str) -> None:
    text = (REPO_ROOT / relative_path).read_text(encoding="utf-8")
    assert LAB_HOST.search(text) is None, relative_path
