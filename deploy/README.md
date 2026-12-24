# Deploying `inpace-server` & Connecting the Android Client

## 1. Build Release Server Binary

```bash
cargo build --release -p inpace-server
sudo install -m 0755 target/release/inpace-server /usr/local/bin/inpace-server
```

## 2. Create Service User, Config & Secrets

```bash
sudo useradd --system --home-dir /var/lib/inpace --shell /usr/sbin/nologin inpace || true
sudo mkdir -p /etc/inpace /var/lib/inpace/backups
sudo chown -R inpace:inpace /var/lib/inpace

sudo cp config/inpace.example.toml /etc/inpace/inpace.toml
sudo cp deploy/secrets.env.example /etc/inpace/secrets.env
sudo chmod 600 /etc/inpace/secrets.env
```

Edit `/etc/inpace/secrets.env`:
- `INPACE_API_TOKEN`: strong random token (used by Android client as Bearer token).
- `INPACE_COOKIE_SECRET`: random secret for optional cookie signing.
- `INPACE_AUMN_CAL_TOKEN`: your `aumn-cal` **human** token (required for completion writeback).

Edit `/etc/inpace/inpace.toml`:
- Set `timezone = "Asia/Shanghai"` (or your preferred IANA timezone).
- Under `[calendar.aumn_cal]`, set `enabled = true` and `base_url = "http://127.0.0.1:18082"` (or your `aumn-cal` HTTPS URL).

Validate config before starting:

```bash
sudo -u inpace env $(sudo cat /etc/inpace/secrets.env | xargs) \
  /usr/local/bin/inpace-server --config /etc/inpace/inpace.toml check-config
```

## 3. Enable systemd Service & Caddy Reverse Proxy

```bash
sudo cp deploy/inpace.service /etc/systemd/system/inpace.service
sudo systemctl daemon-reload
sudo systemctl enable --now inpace.service
sudo systemctl status inpace.service
```

Add the site block from `deploy/Caddyfile` (keeping `flush_interval -1` so SSE `/v1/stream` events arrive immediately without proxy buffering), then reload Caddy:

```bash
sudo systemctl reload caddy
curl -fsS https://inpace.example.com/healthz
```

## 4. Build & Install the Android Tauri v2 Client

Prerequisites on your build machine:
- Android Studio / Android SDK + NDK (`ANDROID_HOME`, `NDK_HOME`)
- Rust Android targets:
  ```bash
  rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
  ```

Build the APK/AAB:

```bash
cd apps/client
npm install
npm run tauri:android:init       # first time only
npm run tauri:android:configure  # applies SDK 36, dark theme & safe-area WindowInsets
npm run tauri:android:build      # outputs APK/AAB under src-tauri/gen/android/app/build/outputs/
```

Install the APK on your Android phone, launch **Inpace**, and enter:
- **服务器地址**: `https://inpace.example.com`
- **访问令牌**: your `INPACE_API_TOKEN`

> Tip for local LAN HTTP testing (non-HTTPS): in `src-tauri/gen/android/app/src/main/AndroidManifest.xml`, add `android:usesCleartextTraffic="true"` on `<application>` during development; for production always deploy behind HTTPS (Caddy).
