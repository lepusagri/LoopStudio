"""Stage the Windows and Linux x64 runtime and generate the Tauri installer config.

The installers contain no Python: separating stems, tab and sheet music recognition and the jam
plugin are Rust programs with ONNX Runtime. This script only prepares the build. --models puts
the standard models into the package (offline); without it the app downloads them on request.
prepare-macos.py and prepare-arm64.py use the download, copy and model helpers below.
"""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import time
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
STAGE = Path(os.environ.get("LOOPSTUDIO_INSTALLER_STAGE", ROOT / ".installer")).resolve()
RES = STAGE / "resources"
ANALYSIS = RES / "LoopStudio-runtime"
TOOLS = RES / "LoopStudio-tools-runtime"
OMR = RES / "LoopStudio-omr-runtime"
JAM = RES / "LoopStudio-jam"
CACHE = Path(os.environ.get("LOOPSTUDIO_DOWNLOAD_CACHE", ROOT / ".runtime-downloads" / "installer")).resolve()
WINDOWS = platform.system() == "Windows"
SYSTEM = "win-x64" if WINDOWS else "linux-x64"
SUFFIX = ".exe" if WINDOWS else ""
PDFIUM_SHA = {
    "win-x64": "8d48973e3eb472dda0f5f2435e595ac043f9f2219dd71883392f549445afa8a5",
    "linux-x64": "d6b1e28950a0392590d79bbdbb7eb19686872b688f8a36f170acb19e41473113",
}
# OpenVINO 2026.4.1 for the analysis on Intel GPUs: only the native libraries of the wheel are used.
OPENVINO = {
    "win-x64": ("https://files.pythonhosted.org/packages/d0/44/66a61b7cfccea1dfa20e95a04b4157f07a0e4dc3f7e894b22a92abb8822b/openvino-2026.4.1-22982-cp312-cp312-win_amd64.whl", "4e04316abff1b99e29b8cbd38deaef9bde4739eba216d982d4b3981e456ecd87"),
    "linux-x64": ("https://files.pythonhosted.org/packages/ec/3a/2a173ac1ad749ff0b041788eefc1ade0d410231fedfc43f77474f3b806cc/openvino-2026.4.1-22982-cp312-cp312-manylinux_2_28_x86_64.whl", "6b4375c17ddcac83a5180349e2e2bb811185c261066e2a920659892d58ef0e3b"),
}
# Standard models of the offline packages. The app downloads the same files for the light
# installation (src-tauri/src/installer.rs; a test there compares the two lists).
MODELS = [
    ("LoopStudio-runtime/models/htdemucs_6s.onnx", "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s.onnx", "48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a"),
    ("LoopStudio-runtime/models/tab-labeler-v3-egset.onnx", "https://huggingface.co/cstr/tab-labeler-onnx/resolve/434976baacaf194d99f09c3c784682766bedcf97/tab-labeler-v3-egset.onnx", "93114786c6f4781e7a0b69abd7e93a0d4966873f8e54908f97a1de8e8cf788af"),
]
# Guitar Tab OMR, converted to ONNX once (setup-tab-tools.ps1) and kept as a release of this
# repository. release.yml checks that it is there; never delete it.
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
# Ubuntu 24.04 packages of the DEB; FFmpeg and all other libraries are inside the package.
DEB_DEPENDS = ["libwebkit2gtk-4.1-0", "libgtk-3-0t64", "libgomp1", "libstdc++6", "libasound2t64", "libgl1", "ocl-icd-libopencl1"]

# Waits between download attempts. Mirrors such as gyan.dev answer 503 now and then; a retry
# saves a whole installer build.
RETRY_DELAYS = (10, 30, 60, 120)

def download(url, destination, checksum):
    destination = Path(destination)
    checksum = checksum.lower()
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file() and digest(destination) == checksum:
        return destination
    # Every verified download is also kept in CACHE by its SHA-256, including files staged
    # outside CACHE (models, scripts). CI restores CACHE between runs, so a build still works
    # while a source is down or a release asset is gone.
    stored = CACHE / "sha256" / checksum
    if stored.is_file() and digest(stored) == checksum:
        copy(stored, destination)
        return destination
    part = destination.with_name(destination.name + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "LoopStudio-installer-build"})
    for attempt, delay in enumerate((*RETRY_DELAYS, None), start=1):
        try:
            with urllib.request.urlopen(request, timeout=120) as response, part.open("wb") as target:
                shutil.copyfileobj(response, target)
            break
        except (urllib.error.URLError, http.client.HTTPException, OSError) as error:
            part.unlink(missing_ok=True)
            if delay is None or not transient(error):
                raise
            print(f"Download failed ({error}), attempt {attempt}, retrying in {delay} s: {url}", flush=True)
            time.sleep(delay)
    if digest(part) != checksum:
        part.unlink()
        raise ValueError(f"SHA256 mismatch: {destination.name}")
    part.replace(destination)
    if not destination.resolve().is_relative_to(CACHE):
        copy(destination, stored)
    return destination

def transient(error):
    # A missing file (404) or a refused request does not change on the next attempt.
    if isinstance(error, urllib.error.HTTPError):
        return error.code in (408, 429) or error.code >= 500
    return True

def digest(path):
    with Path(path).open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()

def extract(archive, destination):
    destination.mkdir(parents=True, exist_ok=True)
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            for member in source.infolist():
                if not (destination / member.filename).resolve().is_relative_to(destination.resolve()):
                    raise ValueError("Unsafe ZIP entry")
            source.extractall(destination)
    else:
        with tarfile.open(archive) as source:
            source.extractall(destination, filter="data")

def copy(source, destination):
    source, destination = Path(source), Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination, follow_symlinks=True)

def run(*args):
    subprocess.run([str(value) for value in args], check=True, cwd=ROOT)

def stage_onnxruntime(system, directories):
    """ONNX Runtime 1.23.2 from the official NuGet package, for every platform."""
    # Microsoft removed the GitHub release archives. The native libraries are identical
    # (onnxruntime.dll checked byte for byte).
    archive = download("https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.23.2/microsoft.ml.onnxruntime.1.23.2.nupkg", CACHE / "ort-1.23.2.nupkg", "25fe172f7fcdf34f2b5b02c8b997f6b88abc282956849d4af4335af23d0c4e4a")
    unpacked = CACHE / "ort-nuget"
    with zipfile.ZipFile(archive) as source:
        for name in source.namelist():
            if name.startswith(f"runtimes/{system}/native/") or name in ("LICENSE", "ThirdPartyNotices.txt"):
                source.extract(name, unpacked)
    for directory in directories:
        for file in (unpacked / "runtimes" / system / "native").iterdir():
            if file.suffix in (".dll", ".dylib") or ".so" in file.name:
                copy(file, directory / "runtime" / file.name)
        for name in ("LICENSE", "ThirdPartyNotices.txt"):
            copy(unpacked / name, directory / "runtime/licenses/onnxruntime" / name)

def stage_tab_models(tools):
    """Models of the tab recognition, part of every package: PP-OCRv4 and Guitar Tab OMR."""
    # PP-OCRv4 text recognizer (weights only, from the rapidocr wheel).
    archive = download("https://files.pythonhosted.org/packages/ba/12/1e5497183bdbe782dbb91bad1d0d2297dba4d2831b2652657f7517bfc6df/rapidocr_onnxruntime-1.4.4-py3-none-any.whl", CACHE / "rapidocr_onnxruntime-1.4.4.whl", "971d7d5f223a7a808662229df1ef69893809d8457d834e6373d3854bc1782cbf")
    unpacked = CACHE / "rapidocr"
    extract(archive, unpacked)
    copy(unpacked / "rapidocr_onnxruntime/models/ch_PP-OCRv4_rec_infer.onnx", tools / "models/ocr/recognizer.onnx")
    # The wheel has no license file; its metadata states Apache-2.0.
    copy(unpacked / "rapidocr_onnxruntime-1.4.4.dist-info/METADATA", tools / "runtime/licenses/rapidocr/METADATA.txt")
    # The tab reader of loopstudio-tab-tools is a port of PDF-to-GP5 (MIT).
    copy(ROOT / "native-tab-tools/licenses/PDF-to-GP5.txt", tools / "runtime/licenses/pdf-to-gp5/LICENSE.txt")
    for name, checksum in TAB_OMR_FILES.items():
        download(f"{TAB_OMR}/{name}", tools / "models/omr" / name, checksum)

def stage_homr(omr, models):
    """Marker and sources of the sheet music recognition (homr 0.7.1, AGPL-3.0), with --models its models."""
    if models:
        for model, checksum in HOMR_MODELS.items():
            archive = download(f"{HOMR}/{model}.zip", CACHE / f"homr-{model}.zip", checksum)
            extract(archive, omr / "models")
            if not (omr / "models" / f"{model}.onnx").is_file():
                raise SystemExit(f"homr model {model} missing after unpacking")
    omr.mkdir(parents=True, exist_ok=True)
    (omr / "SOURCES.json").write_text(json.dumps({"program": "loopstudio-omr (native-omr, Rust port of homr 0.7.1)", "source": "https://github.com/liebharc/homr", "models": list(HOMR_MODELS), "license": "AGPL-3.0"}, indent=2), encoding="utf-8")
    # Program and libraries are complete. Without the models the app offers their download.
    (omr / "ready.txt").write_text("loopstudio-omr\n", encoding="ascii")

def stage_standard_models(resources):
    for relative, url, checksum in MODELS:
        download(url, resources / relative, checksum)

def write_models_note(resources, models):
    included = "Tab recognition: Guitar Tab OMR (ONNX), PP-OCRv4."
    standard = "Demucs htdemucs_6s, tab-labeler, homr 0.7.1 (sheet music)."
    (resources / "MODELS.txt").write_text(
        f"Included: {included}\n"
        + (f"Included standard models: {standard}\n" if models else f"Downloaded in the app on request: {standard}\n")
        + "MuScriptor and the lyrics aligner remain optional downloads in the app.\n"
        "Guitar Tab OMR model license: other; see https://huggingface.co/kk9293/guitar-tab-omr\n", encoding="utf-8")

def stage_openvino():
    url, checksum = OPENVINO[SYSTEM]
    archive = download(url, CACHE / f"openvino-2026.4.1-{SYSTEM}.whl", checksum)
    unpacked = CACHE / f"openvino-{SYSTEM}"
    extract(archive, unpacked)
    for file in (unpacked / "openvino/libs").iterdir():
        # Only CPU and Intel GPU are exposed by LoopStudio, not Intel NPU; no linker libraries.
        if file.is_file() and "npu" not in file.name.lower() and file.suffix.lower() not in (".lib", ".a"):
            copy(file, ANALYSIS / "runtime/openvino-2026.4.1" / file.name)
    for file in (unpacked / "openvino-2026.4.1.dist-info").rglob("*"):
        if file.is_file() and "licenses" in file.parts:
            copy(file, ANALYSIS / "runtime/licenses/openvino" / file.name)

def stage_ffmpeg():
    if WINDOWS:
        archive = download("https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip", CACHE / "ffmpeg.zip", "60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba")
        extract(archive, CACHE / "ffmpeg")
        ffmpeg = next((CACHE / "ffmpeg").rglob("ffmpeg.exe"))
    else:
        # BtbN deletes its dated autobuilds after a while. PyPI keeps files permanently:
        # imageio-ffmpeg 0.8.2 ships a static BtbN FFmpeg 9.0.2 build (GPL v3), the same
        # version as the Windows package.
        archive = download("https://files.pythonhosted.org/packages/5d/14/3b70aad546d18016d41ab45f41046ea0ab857a9b353fdf12f3f07a7a6f15/imageio_ffmpeg-0.8.2-py3-none-manylinux_2_28_x86_64.whl", CACHE / "imageio_ffmpeg-0.8.2-linux64.whl", "4749aa8d7c46c0c194373e97d0dba0b8cee66cd1c4fcea84a91ac37d46f79dc1")
        extract(archive, CACHE / "ffmpeg")
        ffmpeg = CACHE / "ffmpeg/imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-v9.0.2"
    copy(ffmpeg, ANALYSIS / "runtime" / f"ffmpeg{SUFFIX}")
    if WINDOWS:
        for license_file in ffmpeg.parent.parent.rglob("*LICENSE*"):
            if license_file.is_file():
                copy(license_file, ANALYSIS / "runtime/licenses/ffmpeg" / license_file.name)
    else:
        (ANALYSIS / "runtime" / "ffmpeg").chmod(0o755)
        licenses = ANALYSIS / "runtime/licenses/ffmpeg"
        licenses.mkdir(parents=True, exist_ok=True)
        (licenses / "README.txt").write_text("FFmpeg 9.0.2, static build from BtbN/FFmpeg-Builds (https://github.com/BtbN/FFmpeg-Builds),\ntaken from imageio-ffmpeg 0.8.2 on PyPI. Configured with --enable-gpl --enable-version3,\nso it is licensed under the GNU General Public License version 3.\nSource code: https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz\n", encoding="utf-8")
        gpl = Path("/usr/share/common-licenses/GPL-3")
        if gpl.is_file():
            copy(gpl, licenses / "COPYING.GPLv3")
        copy(CACHE / "ffmpeg/imageio_ffmpeg-0.8.2.dist-info/licenses/LICENSE", licenses / "imageio-ffmpeg-LICENSE.txt")

def check(models):
    """Run the staged programs with the staged libraries, as the installed app does."""
    smoke = STAGE / "smoke"
    if smoke.exists():
        shutil.rmtree(smoke)
    smoke.mkdir(parents=True)
    fixtures = ROOT / "native-tab-tools/tests/fixtures"
    for name in ("tab.png", "tab.pdf"):
        output = smoke / name.replace(".", "-")
        run(TOOLS / f"loopstudio-tab-tools{SUFFIX}", "--engine", "pdf", "--source", fixtures / name, "--runtime", TOOLS, "--output", output)
        report = json.loads((output / "result.json").read_text(encoding="utf-8"))["report"]
        if not report["notes"] or not (output / "result.gp5").is_file():
            raise SystemExit(f"Tab recognition found no notes in {name}")
    if models:
        library, pdfium = ("onnxruntime.dll", "pdfium.dll") if WINDOWS else ("libonnxruntime.so", "libpdfium.so")
        notes = smoke / "notes.musicxml"
        omr_fixtures = ROOT / "native-omr/tests/fixtures"
        run(OMR / f"loopstudio-omr{SUFFIX}", "transcribe", omr_fixtures / "synth.png", omr_fixtures / "synth.pdf", "--out", notes, "--models", OMR / "models", "--onnxruntime", OMR / "runtime" / library, "--pdfium", OMR / "runtime" / pdfium)
        if not notes.is_file() or not notes.stat().st_size:
            raise SystemExit("Sheet music recognition wrote no MusicXML")
        tone = smoke / "tone.wav"
        run(ANALYSIS / f"runtime/ffmpeg{SUFFIX}", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=196:duration=10", "-ac", "2", "-ar", "44100", tone)
        # Build machines have no Intel GPU: "auto" must fall back to the processor.
        run(ANALYSIS / f"loopstudio-analysis{SUFFIX}", "--source", tone, "--start", "0", "--end", "10", "--output", smoke / "analysis", "--home", ANALYSIS, "--instruments", "none", "--device", "auto")
    python = [path for path in RES.rglob("*") if path.name.lower().startswith("python") or path.suffix in (".py", ".pyd")]
    if python:
        raise SystemExit(f"Python files in the package: {python[:5]}")
    print("Staged programs verified, no Python in the package", flush=True)

def prepare(models):
    # Always from scratch: older builds left a portable Python with PyTorch here.
    if RES.exists():
        shutil.rmtree(RES)
    for directory in (CACHE, ANALYSIS / "runtime", ANALYSIS / "models", TOOLS / "runtime", OMR / "runtime"):
        directory.mkdir(parents=True, exist_ok=True)
    target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "src-tauri/target")) / "release"
    # The jam plugin is started only for a session.
    for name, directory in (("analysis", ANALYSIS), ("tab-tools", TOOLS), ("omr", OMR), ("jam", JAM)):
        copy(target / f"loopstudio-{name}{SUFFIX}", directory / f"loopstudio-{name}{SUFFIX}")
    stage_onnxruntime(SYSTEM, (ANALYSIS, TOOLS, OMR))
    archive = download(f"https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8138/pdfium-{SYSTEM}.tgz", CACHE / "pdfium.tgz", PDFIUM_SHA[SYSTEM])
    extract(archive, CACHE / "pdfium")
    library = CACHE / "pdfium" / ("bin/pdfium.dll" if WINDOWS else "lib/libpdfium.so")
    for directory in (TOOLS, OMR):
        copy(library, directory / "runtime" / library.name)
        shutil.copytree(CACHE / "pdfium/licenses", directory / "runtime/licenses/pdfium", dirs_exist_ok=True)
    stage_openvino()
    stage_ffmpeg()
    stage_tab_models(TOOLS)
    stage_homr(OMR, models)
    if models:
        stage_standard_models(RES)
    write_models_note(RES, models)
    check(models)
    flavor = "offline" if models else "light"
    config = {"bundle": {"active": True, "targets": ["nsis"] if WINDOWS else ["appimage", "deb"], "resources": {RES.as_posix()+"/": ""}, "category": "Music", "shortDescription": "Lokales Musikstudio mit Loops und Guitar-Pro-Bearbeitung", "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"]}}
    if WINDOWS:
        # The hooks remove the Python runtime that versions up to 0.9.7 installed.
        config["bundle"]["windows"] = {"bundleVCRuntime": True, "nsis": {"installMode": "currentUser", "languages": ["German", "English"], "displayLanguageSelector": True, "installerHooks": "./windows/hooks.nsh"}}
    else:
        config["bundle"]["linux"] = {"appimage": {"bundleMediaFramework": True}, "deb": {"depends": DEB_DEPENDS}}
    (STAGE / f"tauri-{flavor}.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    size = sum(path.stat().st_size for path in RES.rglob("*") if path.is_file())
    print(f"Installer resources staged ({flavor}, {size / 1e6:.0f} MB)", flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", action="store_true")
    prepare(parser.parse_args().models)
