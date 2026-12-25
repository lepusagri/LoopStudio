"""Stage the Linux ARM64 resources (Raspberry Pi 5) and generate the Tauri DEB config.

Light build only: native Rust workers, ONNX Runtime, PDFium and a static FFmpeg.
No Python: tab recognition uses the Rust tools with their models, and the app downloads
the standard models on request. Run on aarch64 Linux after building the native workers.
"""
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil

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
DEPENDS = ["libwebkit2gtk-4.1-0", "libasound2t64 | libasound2", "libgomp1", "libstdc++6"]


def prepare():
    if platform.machine() not in ("aarch64", "arm64"):
        raise SystemExit("prepare-arm64.py must run on aarch64 Linux")
    if RES.exists():
        shutil.rmtree(RES)
    for directory in (CACHE, ANALYSIS / "runtime", ANALYSIS / "models", TOOLS / "runtime"):
        directory.mkdir(parents=True, exist_ok=True)
    target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "src-tauri/target")) / "release"
    common.copy(target / "loopstudio-analysis", ANALYSIS / "loopstudio-analysis")
    common.copy(target / "loopstudio-tab-tools", TOOLS / "loopstudio-tab-tools")
    if (target / "loopstudio-jam").is_file():
        common.copy(target / "loopstudio-jam", JAM / "loopstudio-jam")

    common.stage_onnxruntime("linux-arm64", (ANALYSIS, TOOLS))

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

    common.stage_tab_models(TOOLS)
    (RES / "MODELS.txt").write_text("Included: Guitar Tab OMR (ONNX), PP-OCRv4.\nDownloaded in the app on request: Demucs htdemucs_6s, tab-labeler.\nGuitar Tab OMR model license: other; see https://huggingface.co/kk9293/guitar-tab-omr\nOn a Raspberry Pi, separating tracks and recognising notes are slow; prepare projects on a PC.\n", encoding="utf-8")

    config = {"bundle": {"active": True, "targets": ["deb"], "resources": {RES.as_posix() + "/": ""},
                         "category": "Music", "shortDescription": "Lokales Musikstudio mit Loops und Guitar-Pro-Bearbeitung",
                         "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"],
                         "linux": {"deb": {"depends": DEPENDS}}}}
    (STAGE / "tauri-arm64.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    size = sum(p.stat().st_size for p in RES.rglob("*") if p.is_file())
    print(f"ARM64 resources staged ({size / 1e6:.0f} MB)", flush=True)


if __name__ == "__main__":
    prepare()
