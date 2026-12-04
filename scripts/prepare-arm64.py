"""Stage the Linux ARM64 resources (Raspberry Pi 5) and generate the Tauri DEB config.

Light build only: native Rust workers, ONNX Runtime, PDFium and a static FFmpeg.
No bundled Python and no torch: tab recognition uses the Rust tools (default
features), and model setup runs the standard-library downloader with the system
python3. Run on aarch64 Linux after building the native workers.
"""
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]
# Shared download/extract helpers (same checksums policy as the x64 installers).
_spec = importlib.util.spec_from_file_location("prepare_installer", ROOT / "scripts/prepare-installer.py")
common = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(common)

STAGE = Path(os.environ.get("LOOPSTUDIO_INSTALLER_STAGE", ROOT / ".installer")).resolve()
RES = STAGE / "arm64" / "resources"
ANALYSIS = RES / "LoopStudio-runtime"
TOOLS = RES / "LoopStudio-tools-runtime"
JAM = RES / "LoopStudio-jam"
CACHE = Path(os.environ.get("LOOPSTUDIO_DOWNLOAD_CACHE", ROOT / ".runtime-downloads" / "installer")).resolve()
# Built on Ubuntu 22.04 (glibc 2.35): runs on Raspberry Pi OS Bookworm and Trixie (64-bit).
DEPENDS = ["libwebkit2gtk-4.1-0", "libasound2t64 | libasound2", "libgomp1", "libstdc++6", "python3 (>= 3.9)"]


def prepare():
    if platform.machine() not in ("aarch64", "arm64"):
        raise SystemExit("prepare-arm64.py must run on aarch64 Linux")
    if RES.exists():
        shutil.rmtree(RES)
    for directory in (CACHE, ANALYSIS / "runtime", ANALYSIS / "models", TOOLS / "runtime", TOOLS / "bin"):
        directory.mkdir(parents=True, exist_ok=True)
    target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "src-tauri/target")) / "release"
    common.copy(target / "loopstudio-analysis", ANALYSIS / "loopstudio-analysis")
    common.copy(target / "loopstudio-tab-tools", TOOLS / "loopstudio-tab-tools")
    if (target / "loopstudio-jam").is_file():
        common.copy(target / "loopstudio-jam", JAM / "loopstudio-jam")

    # ONNX Runtime 1.23.2: the same NuGet package as x64, its linux-arm64 libraries.
    ort_archive = common.download("https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.23.2/microsoft.ml.onnxruntime.1.23.2.nupkg", CACHE / "ort-1.23.2.nupkg", "25fe172f7fcdf34f2b5b02c8b997f6b88abc282956849d4af4335af23d0c4e4a")
    ort = CACHE / "ort-nuget"
    with zipfile.ZipFile(ort_archive) as source:
        for name in source.namelist():
            if name.startswith("runtimes/linux-arm64/native/") or name in ("LICENSE", "ThirdPartyNotices.txt"):
                source.extract(name, ort)
    for directory in (ANALYSIS, TOOLS):
        for file in (ort / "runtimes/linux-arm64/native").iterdir():
            common.copy(file, directory / "runtime" / file.name)
        for name in ("LICENSE", "ThirdPartyNotices.txt"):
            common.copy(ort / name, directory / "runtime/licenses/onnxruntime" / name)

    archive = common.download("https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8138/pdfium-linux-arm64.tgz", CACHE / "pdfium-arm64.tgz", "c70b1ce4d13257f741af19e0aeee575890875995eb81370a65be942e601a1862")
    common.extract(archive, CACHE / "pdfium-arm64")
    common.copy(CACHE / "pdfium-arm64/lib/libpdfium.so", TOOLS / "runtime/libpdfium.so")
    shutil.copytree(CACHE / "pdfium-arm64/licenses", TOOLS / "runtime/licenses/pdfium", dirs_exist_ok=True)

    # Static FFmpeg 9.0.2 (BtbN build, GPL v3) from the aarch64 imageio-ffmpeg wheel, as on x64.
    archive = common.download("https://files.pythonhosted.org/packages/1f/bb/215ed2738b3bc7ecfd2021d6017fcecfdd596615ff2ee4316e04ddd34868/imageio_ffmpeg-0.8.2-py3-none-manylinux_2_28_aarch64.whl", CACHE / "imageio_ffmpeg-0.8.2-linuxaarch64.whl", "adc2265a001ea60b92b11898c01e47a4d1f3ff8443d7d5992c8e907dbfe8da92")
    common.extract(archive, CACHE / "ffmpeg-arm64")
    ffmpeg = next((CACHE / "ffmpeg-arm64/imageio_ffmpeg/binaries").glob("ffmpeg-linux-aarch64*"))
    common.copy(ffmpeg, ANALYSIS / "runtime/ffmpeg")
    (ANALYSIS / "runtime/ffmpeg").chmod(0o755)
    licenses = ANALYSIS / "runtime/licenses/ffmpeg"
    licenses.mkdir(parents=True, exist_ok=True)
    (licenses / "README.txt").write_text("FFmpeg 9.0.2, static build from BtbN/FFmpeg-Builds (https://github.com/BtbN/FFmpeg-Builds),\ntaken from imageio-ffmpeg 0.8.2 on PyPI. Configured with --enable-gpl --enable-version3,\nso it is licensed under the GNU General Public License version 3.\nSource code: https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz\n", encoding="utf-8")
    common.copy(CACHE / "ffmpeg-arm64/imageio_ffmpeg-0.8.2.dist-info/licenses/LICENSE", licenses / "imageio-ffmpeg-LICENSE.txt")

    # "Set up models" in the app runs install-models.py (standard library only) with this python.
    wrapper = TOOLS / "bin/python3"
    wrapper.write_text('#!/bin/sh\nexec /usr/bin/python3 -s "$@"\n', encoding="utf-8")
    wrapper.chmod(0o755)
    common.copy(ROOT / "scripts/install-models.py", RES / "install-models.py")
    (RES / "MODELS.txt").write_text("Standard models: Demucs htdemucs_6s, Guitar Tab OMR, tab-labeler (download in the app).\nOn a Raspberry Pi, separating tracks and recognising notes are slow; prepare projects on a PC.\n", encoding="utf-8")

    config = {"bundle": {"active": True, "targets": ["deb"], "resources": {RES.as_posix() + "/": ""},
                         "category": "Music", "shortDescription": "Lokales Musikstudio mit Loops und Guitar-Pro-Bearbeitung",
                         "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"],
                         "linux": {"deb": {"depends": DEPENDS}}}}
    (STAGE / "tauri-arm64.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    size = sum(p.stat().st_size for p in RES.rglob("*") if p.is_file())
    print(f"ARM64 resources staged ({size / 1e6:.0f} MB)", flush=True)


if __name__ == "__main__":
    prepare()
