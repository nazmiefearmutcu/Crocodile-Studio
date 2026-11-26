from __future__ import annotations

import subprocess
from pathlib import Path
from zipfile import ZipFile, ZipInfo

import pytest
from studio.tools import package_release as release


@pytest.fixture
def release_tree(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    root.mkdir()
    licenses = [f"studio/node_modules/{name}/LICENSE" for name in release.DEPENDENCY_LICENSES]
    inputs = {
        *release.PROJECT_FILES,
        *release.REQUIRED,
        *(f"studio/{name}" for name in release.STUDIO_FILES),
        *licenses,
        "studio/src/main.tsx",
        "studio/public/favicon.svg",
        "studio/tools/package_release.py",
        "studio/tools/licenses/fancy-canvas.txt",
    }
    for name in inputs:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name, encoding="utf-8")
    (root / "studio/package.json").write_text('{"version":"0.1.0"}', encoding="utf-8")
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    subprocess.run(["git", "add", "src"], cwd=root, check=True)
    return root


def test_package_is_reproducible_and_does_not_overwrite(release_tree: Path, tmp_path: Path):
    first, second = tmp_path / "first.zip", tmp_path / "second.zip"
    manifest = release.build_release(release_tree, first)
    assert release.build_release(release_tree, second) == manifest
    assert first.read_bytes() == second.read_bytes()
    assert release.verify_release(first) == manifest
    assert not any("node_modules" in path for path in manifest["sha256"])
    with pytest.raises(FileExistsError):
        release.build_release(release_tree, first)
    assert first.read_bytes() == second.read_bytes()


def test_packager_rejects_state_or_secret_inside_input_tree(release_tree: Path, tmp_path: Path):
    (release_tree / "studio/dist/private.sqlite3").write_bytes(b"")
    with pytest.raises(ValueError, match="Unexpected release path"):
        release.build_release(release_tree, tmp_path / "bad.zip")
    assert not (tmp_path / "bad.zip").exists()


def test_verification_checks_modified_payload(release_tree: Path, tmp_path: Path):
    original, modified = tmp_path / "original.zip", tmp_path / "modified.zip"
    release.build_release(release_tree, original)
    with ZipFile(original) as source, ZipFile(modified, "w") as rewritten:
        for name in source.namelist():
            data = source.read(name) if not name.endswith("/server.py") else b"changed"
            rewritten.writestr(ZipInfo(name), data)
    with pytest.raises(ValueError, match=r"SHA-256 mismatch: studio/server\.py"):
        release.verify_release(modified)
