#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GEN_APP="${SCRIPT_DIR}/../gen/android/app"
GRADLE_FILE="${GEN_APP}/build.gradle.kts"
MAIN_DIR="${GEN_APP}/src/main"

if [ ! -d "${MAIN_DIR}" ]; then
  echo "Error: ${MAIN_DIR} does not exist. Run 'npx tauri android init --ci' first." >&2
  exit 1
fi

# Patch generated Gradle config for Android SDK 36 + cleartext LAN server support.
sed -i 's/compileSdk = [0-9]\+/compileSdk = 36/' "${GRADLE_FILE}"
sed -i 's/targetSdk = [0-9]\+/targetSdk = 36/' "${GRADLE_FILE}"
sed -i 's/manifestPlaceholders\["usesCleartextTraffic"\] = "false"/manifestPlaceholders["usesCleartextTraffic"] = "true"/' "${GRADLE_FILE}"

# Copy custom AndroidManifest + Kotlin sources (ForegroundService, BootCompletedReceiver, MainActivity bridge).
cp "${SCRIPT_DIR}/AndroidManifest.xml" "${MAIN_DIR}/AndroidManifest.xml"
mkdir -p "${MAIN_DIR}/java/top/inpace/app"
cp "${SCRIPT_DIR}/java/top/inpace/app/"*.kt "${MAIN_DIR}/java/top/inpace/app/"

# Replace default Tauri/Android template launcher icons with Inpace Adaptive Icon & status-bar vector assets.
if [ -d "${SCRIPT_DIR}/res" ]; then
  rm -f "${MAIN_DIR}/res/drawable-v24/ic_launcher_foreground.xml"
  rmdir "${MAIN_DIR}/res/drawable-v24" 2>/dev/null || true
  cp -R "${SCRIPT_DIR}/res/." "${MAIN_DIR}/res/"
fi

echo "Applied Inpace Android overlay to ${GEN_APP}"
