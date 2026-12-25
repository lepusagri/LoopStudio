"""Stage the macOS resources and generate the Tauri config for the app and the DMG.

One build per processor: run on an Apple Silicon Mac for arm64 and on an Intel Mac for x64,
after building the native workers (analysis, tab tools, notes recognition, jam).
Everything runs in Rust with ONNX Runtime, no Python: separating stems (Demucs), tab and
sheet music recognition and the jam plugin. --models puts the standard models into the app
(offline: works right after installing, no download).
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil

ROOT = Path(__file__).resolve().parents[1]
# Shared download/extract helpers (same checksum policy as the Windows and Linux installers).
_spec = importlib.util.spec_from_file_location("prepare_installer", ROOT / "scripts/prepare-installer.py")
common = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(common)

STAGE = Path(os.environ.get("LOOPSTUDIO_INSTALLER_STAGE", ROOT / ".installer")).resolve()
RES = STAGE / "macos" / "resources"
ANALYSIS = RES / "LoopStudio-runtime"
TOOLS = RES / "LoopStudio-tools-runtime"
OMR = RES / "LoopStudio-omr-runtime"
JAM = RES / "LoopStudio-jam"
CACHE = Path(os.environ.get("LOOPSTUDIO_DOWNLOAD_CACHE", ROOT / ".runtime-downloads" / "installer")).resolve()

# Per processor: ONNX Runtime folder in the NuGet package, PDFium archive, FFmpeg wheel.
ARCH = {
    "arm64": {
        "ort": "osx-arm64",
        "pdfium": ("pdfium-mac-arm64.tgz", "21a1567b397b571f4f77f21ca91eac7b892774219c3c715a5127a20950ccb18b"),
        "ffmpeg": ("https://files.pythonhosted.org/packages/dc/4d/6dd3d55215c69761ffcdd5042ac761cc8b70f2777f363e0e7850336523d0/imageio_ffmpeg-0.8.2-py3-none-macosx_12_0_arm64.whl", "113f7c0b6ea4bbc67005ddb0d8b63ed27a35b01c13c79ea9c459442f627aa4f3"),
    },
    "x64": {
        "ort": "osx-x64",
        "pdfium": ("pdfium-mac-x64.tgz", "72662ac8eff7bf5381ef82ceebd0a0ad5bddb051b303981115114e6972fd201c"),
        "ffmpeg": ("https://files.pythonhosted.org/packages/9a/ba/3fec33193ac1ac28eb1a096d753955fa1db6cb09affc9eb935f3f6abbb2f/imageio_ffmpeg-0.8.2-py3-none-macosx_10_13_x86_64.whl", "f9cbd6416cf0238f0e94167d91b3326b22d4588eeae1fd788c2e7cac9fc0c7c5"),
    },
}


def arch():
    machine = platform.machine()
    if platform.system() != "Darwin" or machine not in ("arm64", "x86_64"):
        raise SystemExit("prepare-macos.py must run on macOS (arm64 or x86_64)")
    return "arm64" if machine == "arm64" else "x64"


def prepare(models):
    name = arch()
    spec = ARCH[name]
    if RES.exists():
        shutil.rmtree(RES)
    for directory in (CACHE, ANALYSIS / "runtime", ANALYSIS / "models", TOOLS / "runtime", OMR / "runtime", OMR / "models"):
        directory.mkdir(parents=True, exist_ok=True)
    # Workers in their own target folder (WORKERS_TARGET_DIR): macOS ignores case in file names,
    # so the binary loopstudio-jam would clash with the resource folder LoopStudio-jam.
    target = Path(os.environ.get("WORKERS_TARGET_DIR", ROOT / "target-workers")) / "release"
    common.copy(target / "loopstudio-analysis", ANALYSIS / "loopstudio-analysis")
    common.copy(target / "loopstudio-tab-tools", TOOLS / "loopstudio-tab-tools")
    common.copy(target / "loopstudio-omr", OMR / "loopstudio-omr")
    common.copy(target / "loopstudio-jam", JAM / "loopstudio-jam")

    common.stage_onnxruntime(spec["ort"], (ANALYSIS, TOOLS, OMR))
    archive_name, checksum = spec["pdfium"]
    archive = common.download(f"https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8138/{archive_name}", CACHE / archive_name, checksum)
    pdfium = CACHE / f"pdfium-{name}"
    common.extract(archive, pdfium)
    for directory in (TOOLS, OMR):
        common.copy(pdfium / "lib/libpdfium.dylib", directory / "runtime/libpdfium.dylib")
        shutil.copytree(pdfium / "licenses", directory / "runtime/licenses/pdfium", dirs_exist_ok=True)

    # Static FFmpeg 9.0.2 (GPL v3) from the imageio-ffmpeg wheel on PyPI, as on Linux.
    url, checksum = spec["ffmpeg"]
    archive = common.download(url, CACHE / f"imageio_ffmpeg-0.8.2-macos-{name}.whl", checksum)
    ffmpeg_files = CACHE / f"ffmpeg-macos-{name}"
    common.extract(archive, ffmpeg_files)
    ffmpeg = next((ffmpeg_files / "imageio_ffmpeg/binaries").glob("ffmpeg-macos-*"))
    common.copy(ffmpeg, ANALYSIS / "runtime/ffmpeg")
    licenses = ANALYSIS / "runtime/licenses/ffmpeg"
    licenses.mkdir(parents=True, exist_ok=True)
    (licenses / "README.txt").write_text("FFmpeg 9.0.2, static build taken from imageio-ffmpeg 0.8.2 on PyPI.\nLicensed under the GNU General Public License version 3.\nSource code: https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz\n", encoding="utf-8")
    common.copy(ffmpeg_files / "imageio_ffmpeg-0.8.2.dist-info/licenses/LICENSE", licenses / "imageio-ffmpeg-LICENSE.txt")

    common.stage_tab_models(TOOLS)
    common.stage_homr(OMR, models)
    if models:
        # Demucs (stems) and the tab labeler, the same pinned files as in the Windows Setup.
        common.stage_standard_models(RES)
    common.write_models_note(RES, models)

    for path in RES.rglob("*"):
        if path.is_file() and (path.suffix == ".dylib" or path.name in ("ffmpeg", "loopstudio-analysis", "loopstudio-tab-tools", "loopstudio-omr", "loopstudio-jam")):
            path.chmod(0o755)

    config = {
        "bundle": {
            "active": True,
            "targets": ["app", "dmg"],
            "resources": {RES.as_posix() + "/": ""},
            "category": "Music",
            "shortDescription": "Lokales Musikstudio mit Loops und Guitar-Pro-Bearbeitung",
            "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.icns"],
            "macOS": {
                # Ad-hoc signature: no Apple developer account. Gatekeeper asks once (see MACOS.md).
                "signingIdentity": "-",
                # No hardened runtime: it only matters for Apple's notarisation (needs a developer
                # account) and, without the entitlement, silently mutes the audio input.
                "hardenedRuntime": False,
                "entitlements": (ROOT / "src-tauri/Entitlements.macos.plist").as_posix(),
                "minimumSystemVersion": "12.0",
                "infoPlist": (ROOT / "src-tauri/Info.macos.plist").as_posix(),
            },
        }
    }
    flavor = "offline" if models else "light"
    (STAGE / f"tauri-macos-{flavor}.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    size = sum(p.stat().st_size for p in RES.rglob("*") if p.is_file())
    print(f"macOS {name} resources staged ({flavor}, {size / 1e6:.0f} MB)", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", action="store_true")
    prepare(parser.parse_args().models)
