"""Stage a self-contained x64 runtime and generate the Tauri installer config.

The original Python PDF converter is retained. Python is bundled privately and
does not change the machine's Python installation. --models adds standard models.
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
JAM = RES / "LoopStudio-jam"
CACHE = Path(os.environ.get("LOOPSTUDIO_DOWNLOAD_CACHE", ROOT / ".runtime-downloads" / "installer")).resolve()
WINDOWS = platform.system() == "Windows"
PYTHON = {
    True: ("x86_64-pc-windows-msvc", "1f2ab53880fc67ea323398c6388e05af28addc99a8e389209f08a51fdff4b149"),
    False: ("x86_64-unknown-linux-gnu", "ce4f6d0a6cfdb3bed6e44c2f9affd85943c76a42e25ad3a259002f31d6fb8a20"),
}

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

def prepare(models):
    for directory in (CACHE, ANALYSIS / "runtime", ANALYSIS / "models", TOOLS / "runtime", TOOLS / "omr/scripts", TOOLS / "omr/model"):
        directory.mkdir(parents=True, exist_ok=True)
    target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "src-tauri/target")) / "release"
    suffix = ".exe" if WINDOWS else ""
    copy(target / f"loopstudio-analysis{suffix}", ANALYSIS / f"loopstudio-analysis{suffix}")
    copy(target / f"loopstudio-tab-tools{suffix}", TOOLS / f"loopstudio-tab-tools{suffix}")
    # The jam plugin: started only for a session.
    jam = target / f"loopstudio-jam{suffix}"
    if jam.is_file():
        copy(jam, JAM / f"loopstudio-jam{suffix}")
    triple, checksum = PYTHON[WINDOWS]
    archive = download(f"https://github.com/astral-sh/python-build-standalone/releases/download/20261026/cpython-3.12.16%2B20261026-{triple}-install_only_stripped.tar.gz", CACHE / "python.tar.gz", checksum)
    if not (TOOLS / "python").exists():
        extract(archive, TOOLS)
    python = TOOLS / ("python/python.exe" if WINDOWS else "python/bin/python3")
    marker = TOOLS / "python" / ".loopstudio-dependencies-v2"
    if not marker.exists():
        run(python, "-m", "pip", "install", "--disable-pip-version-check", "numpy==1.26.4", "Pillow==13.0.0", "pdfplumber==0.11.10", "PyGuitarPro==0.9.3", "onnxruntime==1.31.1", "opencv-python==4.11.0.86", "rapidocr-onnxruntime==1.4.4", "pyclipper==1.4.0", "Shapely==2.1.2", "PyYAML==6.0.3", "openvino==2026.4.1")
        run(python, "-m", "pip", "install", "--disable-pip-version-check", "torch==2.5.1+cpu", "torchvision==0.20.1+cpu", "--index-url", "https://download.pytorch.org/whl/cpu")
        run(python, "-m", "pip", "install", "--disable-pip-version-check", "timm==1.0.20")
        marker.write_text("1", encoding="ascii")
    print("Portable Python and original OCR dependencies ready", flush=True)
    revision = "652653d64ddb4ccc88c56a3bf65946f44e6a6fbb"
    pdf = download(f"https://codeload.github.com/F100Pilot/PDF-to-GP5/zip/{revision}", CACHE / "pdf.zip", "fbaa6c96a88382f869a4bcc02e7069b1d04d6739e9483e7fc5c05627412b96d7")
    extract(pdf, CACHE / "pdf")
    source = CACHE / "pdf" / f"PDF-to-GP5-{revision}"
    shutil.copytree(source / "app", TOOLS / "pdf-to-gp5/app", dirs_exist_ok=True)
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        copy(source / name, TOOLS / "pdf-to-gp5" / name)
    scripts = {
        "guitar_omr_dataset_smoke.py": "856f269bd545430046339b31a46ce0dc41fb0a8b1624e2287c91d9a76155efeb",
        "guitar_omr_eval.py": "da2bf2e41aa76ecb345f12cc3fc745263eddcee7d78337467fa2800b2b0e7d24",
        "guitar_omr_train.py": "2c268da08bc3c65d448b1ed584967390679de656ea055709eae1a4adf3059e18",
        "guitar_omr_infer.py": "f3fb679bbef3a634a02566b7cc7b36746237f7eca71a4f78c6c91c935b234aed",
    }
    for name, sha in scripts.items():
        download(f"https://huggingface.co/spaces/kk9293/guitar-tab-omr/resolve/db9d40b3c5a686f875cbc0e4e48af63f4ac75187/scripts/{name}", TOOLS / "omr/scripts" / name, sha)
    # ONNX Runtime 1.23.2 from the official NuGet package: Microsoft removed the GitHub release
    # archives. The native libraries are identical (onnxruntime.dll checked byte for byte).
    system = "win-x64" if WINDOWS else "linux-x64"
    ort_archive = download("https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.23.2/microsoft.ml.onnxruntime.1.23.2.nupkg", CACHE / "ort-1.23.2.nupkg", "25fe172f7fcdf34f2b5b02c8b997f6b88abc282956849d4af4335af23d0c4e4a")
    ort = CACHE / "ort-nuget"
    with zipfile.ZipFile(ort_archive) as source:
        for name in source.namelist():
            if name.startswith(f"runtimes/{system}/native/") or name in ("LICENSE", "ThirdPartyNotices.txt"):
                source.extract(name, ort)
    for directory in (ANALYSIS, TOOLS):
        for file in (ort / "runtimes" / system / "native").iterdir():
            if (WINDOWS and file.suffix == ".dll") or (not WINDOWS and ".so" in file.name):
                copy(file, directory / "runtime" / file.name)
        for name in ("LICENSE", "ThirdPartyNotices.txt"):
            copy(ort / name, directory / "runtime/licenses/onnxruntime" / name)
    pdfium_sha = "8d48973e3eb472dda0f5f2435e595ac043f9f2219dd71883392f549445afa8a5" if WINDOWS else "d6b1e28950a0392590d79bbdbb7eb19686872b688f8a36f170acb19e41473113"
    archive = download(f"https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8138/pdfium-{system}.tgz", CACHE / "pdfium.tgz", pdfium_sha)
    extract(archive, CACHE / "pdfium")
    copy(CACHE / "pdfium" / ("bin/pdfium.dll" if WINDOWS else "lib/libpdfium.so"), TOOLS / "runtime" / ("pdfium.dll" if WINDOWS else "libpdfium.so"))
    shutil.copytree(CACHE / "pdfium/licenses", TOOLS / "runtime/licenses/pdfium", dirs_exist_ok=True)
    site = TOOLS / ("python/Lib/site-packages" if WINDOWS else "python/lib/python3.12/site-packages")
    for file in (site / "openvino/libs").iterdir():
        if file.is_file():
            copy(file, ANALYSIS / "runtime/openvino-2026.4.1" / file.name)
    # Model inference needs shared libraries, not the C++ development SDK.
    # Keeping large static linker libraries can exceed NSIS's data-block limit.
    for directory in (site / "torch/include", site / "torch/share"):
        if directory.exists():
            if not directory.resolve().is_relative_to(RES.resolve()):
                raise ValueError("SDK cleanup outside installer staging")
            shutil.rmtree(directory)
    for file in (site / "torch/lib").iterdir():
        if file.suffix.lower() in (".lib", ".a", ".pdb"):
            file.unlink()
    # Only CPU and Intel GPU are exposed by LoopStudio, not Intel NPU.
    for directory in (site / "openvino/libs", ANALYSIS / "runtime/openvino-2026.4.1"):
        for file in directory.iterdir():
            if file.is_file() and ("npu" in file.name.lower() or file.suffix.lower() in (".lib", ".a")):
                file.unlink()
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
    copy(ffmpeg, ANALYSIS / "runtime" / f"ffmpeg{suffix}")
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
    # A standard-library-only downloader is also shipped for the light package.
    copy(ROOT / "scripts/install-models.py", RES / "install-models.py")
    (RES / "MODELS.txt").write_text("Standard models: Demucs htdemucs_6s, Guitar Tab OMR, tab-labeler.\nMuScriptor models remain an optional separate download.\nGuitar Tab OMR model license: other; see https://huggingface.co/kk9293/guitar-tab-omr\n", encoding="utf-8")
    if models:
        run(python, ROOT / "scripts/install-models.py", "--root", RES)
    else:
        for path in (ANALYSIS / "models/htdemucs_6s.onnx", ANALYSIS / "models/tab-labeler-v3-egset.onnx", TOOLS / "omr/model/best.pt"):
            path.unlink(missing_ok=True)
    # Smoke-check the actual portable interpreter and the original OCR pipeline.
    run(python, "-c", "import torch, torchvision, timm, rapidocr_onnxruntime, pdfplumber, guitarpro; print('Portable OCR/OMR imports verified')")
    run(python, ROOT / "tooling/tab_worker.py", "--engine", "pdf", "--source", ROOT / "native-tab-tools/tests/fixtures/tab.png", "--runtime", TOOLS, "--output", STAGE / "smoke")
    flavor = "offline" if models else "light"
    config = {"bundle": {"active": True, "targets": ["nsis"] if WINDOWS else ["appimage"], "resources": {RES.as_posix()+"/": ""}, "category": "Music", "shortDescription": "Lokales Musikstudio mit Loops und Guitar-Pro-Bearbeitung", "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"]}}
    if WINDOWS:
        config["bundle"]["windows"] = {"bundleVCRuntime": True, "nsis": {"installMode": "currentUser", "languages": ["German", "English"], "displayLanguageSelector": True}}
    else:
        config["bundle"]["linux"] = {"appimage": {"bundleMediaFramework": True}}
    (STAGE / f"tauri-{flavor}.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    print(f"Installer resources staged ({flavor})", flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", action="store_true")
    prepare(parser.parse_args().models)
