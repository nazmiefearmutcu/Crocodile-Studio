"""Build standalone Crocodile Studio Windows .exe using PyInstaller."""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
STUDIO_DIR = REPO_ROOT / "studio"
DIST_DIR = STUDIO_DIR / "dist"
ICON_PATH = STUDIO_DIR / "public" / "favicon.ico"
OUTPUT_DIR = REPO_ROOT.parent.parent / "outputs"
APP_VERSION = "0.15.0"
EXE_NAME = f"Crocodile-Studio-{APP_VERSION}-win64"

STUDIO_MODULES = [
    "alert_service",
    "backtest",
    "bist_tradebook",
    "desktop",
    "equity_live",
    "flow",
    "identity",
    "live",
    "market",
    "overnight",
    "server",
    "stock_delta",
    "stock_stream",
    "stocks",
    "strategy_data",
]

EXTRA_HIDDEN_IMPORTS = [
    "clr",
    "webview.platforms.winforms",
    "webview.platforms.edgechromium",
    "crocodile.core.tape",
    "crocodile.equity.universal.live.tape",
    "crocodile.equity.universal.live.sources.cboe_books",
]


def main() -> None:
    if not DIST_DIR.exists() or not (DIST_DIR / "index.html").exists():
        raise SystemExit(f"Frontend dist missing at {DIST_DIR}. Run npm run build in studio/ first.")
    if not ICON_PATH.exists():
        raise SystemExit(f"Icon missing at {ICON_PATH}.")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    temp_root = Path(os.environ.get("TEMP") or (REPO_ROOT / "build")) / "crocodile-studio-pyinstaller"
    work_dir = temp_root / "work"
    spec_dir = temp_root / "spec"
    if work_dir.exists():
        shutil.rmtree(work_dir, ignore_errors=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    spec_dir.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onefile",
        "--windowed",
        "--noconfirm",
        "--clean",
        "--name",
        EXE_NAME,
        "--icon",
        str(ICON_PATH),
        "--distpath",
        str(OUTPUT_DIR),
        "--workpath",
        str(work_dir),
        "--specpath",
        str(spec_dir),
        "--paths",
        str(STUDIO_DIR),
        "--paths",
        str(REPO_ROOT / "src"),
        "--add-data",
        f"{DIST_DIR}{os.pathsep}studio/dist",
        "--add-data",
        f"{ICON_PATH}{os.pathsep}studio/public",
        "--collect-all",
        "webview",
        "--collect-all",
        "clr_loader",
        "--collect-all",
        "pythonnet",
        "--collect-data",
        "crocodile",
        "--collect-data",
        "tzdata",
        "--collect-data",
        "exchange_calendars",
        "--collect-data",
        "certifi",
    ]
    for mod in [*STUDIO_MODULES, *EXTRA_HIDDEN_IMPORTS]:
        cmd.extend(["--hidden-import", mod])
    cmd.append(str(STUDIO_DIR / "desktop.py"))

    print("Running PyInstaller:", " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=REPO_ROOT, check=True)

    exe_path = OUTPUT_DIR / f"{EXE_NAME}.exe"
    if not exe_path.exists():
        raise SystemExit(f"Expected output missing: {exe_path}")

    digest = hashlib.sha256(exe_path.read_bytes()).hexdigest()
    checksums_path = OUTPUT_DIR / "SHA256SUMS.txt"
    checksums_path.write_text(f"{digest}  {exe_path.name}\n", encoding="utf-8")
    print(f"Built {exe_path} ({exe_path.stat().st_size} bytes)")
    print(f"SHA256: {digest}")


if __name__ == "__main__":
    main()
