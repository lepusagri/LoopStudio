#!/usr/bin/env bash
# Build the Raspberry Pi 5 DEB directly on the Pi (Raspberry Pi OS 64-bit).
# The normal way is the "linux-arm64" job in GitHub Actions; this is for a quick local test.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v cargo > /dev/null; then
  echo "Rust fehlt: curl https://sh.rustup.rs -sSf | sh" >&2; exit 1
fi
sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev libasound2-dev nodejs npm python3
export CARGO_TARGET_DIR="$PWD/src-tauri/target"
npm ci
for worker in native-analysis native-tab-tools native-jam; do
  cargo build --manifest-path "$worker/Cargo.toml" --release --locked
done
python3 scripts/prepare-arm64.py
npm run tauri build -- --config .installer/tauri-arm64.json -- --locked
ls -la src-tauri/target/release/bundle/deb/
echo "Installieren: sudo apt install ./src-tauri/target/release/bundle/deb/*.deb"
