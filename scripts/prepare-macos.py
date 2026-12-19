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
import zipfile

ROOT = Path(__file__).resolve().parents[1]
# Shared download/extract helpers (same checksum policy as the Windows and Linux installers).
_spec = importlib.util.spec_from_file_location("prepare_installer", ROOT / "scripts/prepare-installer.py")
common = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(common)
_spec = importlib.util.spec_from_file_location("install_models", ROOT / "scripts/install-models.py")
standard_models = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(standard_models)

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

# Guitar Tab OMR, converted to ONNX once (setup-tab-tools.ps1) and kept as a release of this repository.
TAB_OMR = "https://github.com/lepusagri/LoopStudio/releases/download/models-omr-1"
TAB_OMR_FILES = {
    "manifest.json": "7eb55aea1d67a23dd9866b5dc1c8357d2e3f643f839a6a9cb61cd2697915b7d6",
    "encoder.onnx": "049331bc7e87282f0fb5c9e13cf2a761c661795aeeb76ee4b98fc877bbd800f6",
    "decoder.onnx": "07041fed9c1922cab03a61b5587e7cd52672e2e9f594a1f34f243093dcb30138",
}
# homr 0.7.1 models for sheet music recognition (as in notes_ocr_mobile.rs).
HOMR = "https://github.com/liebharc/homr/releases/download/onnx_checkpoints"
HOMR_MODELS = {
    "segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f": "1d4277354a8397a6830ef1279232e6d989c2d254b7451525e53ff3d3754b1f70",
    "encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31": "d1c89a93a83a85a7a6980da624b60eb58c18ad453e7d72714b87d1265ea17d5b",
    "decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31": "3875da31b68c8f4a8a0c875760a6476bf96a7b5bc25d3c020a05610c709dcf64",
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
    for directory in (CACHE, ANALYSIS / "runtime", ANALYSIS / "models", TOOLS / "runtime", TOOLS / "models/ocr", OMR / "runtime", OMR / "models"):
        directory.mkdir(parents=True, exist_ok=True)
    # Workers in their own target folder (WORKERS_TARGET_DIR): macOS ignores case in file names,
    # so the binary loopstudio-jam would clash with the resource folder LoopStudio-jam.
    target = Path(os.environ.get("WORKERS_TARGET_DIR", ROOT / "target-workers")) / "release"
    common.copy(target / "loopstudio-analysis", ANALYSIS / "loopstudio-analysis")
    common.copy(target / "loopstudio-tab-tools", TOOLS / "loopstudio-tab-tools")
    common.copy(target / "loopstudio-omr", OMR / "loopstudio-omr")
    common.copy(target / "loopstudio-jam", JAM / "loopstudio-jam")

    # ONNX Runtime 1.23.2 from the official NuGet package (also holds both macOS builds).
    ort_archive = common.download("https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.23.2/microsoft.ml.onnxruntime.1.23.2.nupkg", CACHE / "ort-1.23.2.nupkg", "25fe172f7fcdf34f2b5b02c8b997f6b88abc282956849d4af4335af23d0c4e4a")
    ort = CACHE / "ort-nuget"
    with zipfile.ZipFile(ort_archive) as source:
        for member in source.namelist():
            if member.startswith(f"runtimes/{spec['ort']}/native/") or member in ("LICENSE", "ThirdPartyNotices.txt"):
                source.extract(member, ort)
    for directory in (ANALYSIS, TOOLS, OMR):
        common.copy(ort / "runtimes" / spec["ort"] / "native/libonnxruntime.dylib", directory / "runtime/libonnxruntime.dylib")
        for license_name in ("LICENSE", "ThirdPartyNotices.txt"):
            common.copy(ort / license_name, directory / "runtime/licenses/onnxruntime" / license_name)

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

    # Tab recognition: PP-OCRv4 text recognizer (weights only, from the rapidocr wheel).
    archive = common.download("https://files.pythonhosted.org/packages/ba/12/1e5497183bdbe782dbb91bad1d0d2297dba4d2831b2652657f7517bfc6df/rapidocr_onnxruntime-1.4.4-py3-none-any.whl", CACHE / "rapidocr_onnxruntime-1.4.4.whl", "971d7d5f223a7a808662229df1ef69893809d8457d834e6373d3854bc1782cbf")
    common.extract(archive, CACHE / "rapidocr")
    common.copy(CACHE / "rapidocr/rapidocr_onnxruntime/models/ch_PP-OCRv4_rec_infer.onnx", TOOLS / "models/ocr/recognizer.onnx")
    for license_file in (CACHE / "rapidocr").rglob("*LICENSE*"):
        if license_file.is_file():
            common.copy(license_file, TOOLS / "runtime/licenses/rapidocr" / license_file.name)
    for file_name, checksum in TAB_OMR_FILES.items():
        common.download(f"{TAB_OMR}/{file_name}", TOOLS / "models/omr" / file_name, checksum)

    if models:
        # Demucs (stems) and the tab labeler, the same pinned files as in the Windows Setup.
        for relative, url, checksum in standard_models.MODELS:
            if relative.endswith(".onnx"):
                common.download(url, RES / relative, checksum)
        # Sheet music recognition (homr 0.7.1, AGPL-3.0).
        for model, checksum in HOMR_MODELS.items():
            archive = common.download(f"{HOMR}/{model}.zip", CACHE / f"homr-{model}.zip", checksum)
            common.extract(archive, OMR / "models")
            if not (OMR / "models" / f"{model}.onnx").is_file():
                raise SystemExit(f"homr model {model} missing after unpacking")
        (OMR / "SOURCES.json").write_text(json.dumps({"program": "loopstudio-omr (native-omr, Rust port of homr 0.7.1)", "source": "https://github.com/liebharc/homr", "models": list(HOMR_MODELS), "license": "AGPL-3.0"}, indent=2), encoding="utf-8")
        (OMR / "ready.txt").write_text("loopstudio-omr\n", encoding="ascii")
        (RES / "MODELS.txt").write_text("Included: Demucs htdemucs_6s, tab-labeler, Guitar Tab OMR (ONNX), PP-OCRv4, homr 0.7.1.\nMuScriptor and the lyrics aligner remain optional downloads in the app.\nGuitar Tab OMR model license: other; see https://huggingface.co/kk9293/guitar-tab-omr\n", encoding="utf-8")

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
