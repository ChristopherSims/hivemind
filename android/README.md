# Hivemind for Android

[Download the preview APK](hivemind.apk) for Android 11 or newer. The app displays
the dashboard served by your Docker host in Android System WebView. Keep WebView
updated. The server supplies the UI, projects, Workfloor and chat. No workspace
or login credential is bundled. You need a live connection.

## Enable mobile access

Use a private network you control. Reserve a stable private IPv4 address for
the Docker host. Allow TCP 8443 only from your phone on that network. Keep
port 8765 on loopback. Do not forward these ports from the internet.

From the repository root, substitute your host address in PowerShell.

```powershell
$env:HIVEMIND_LAN_IP = "192.168.1.20"
docker compose -f docker-compose.yml -f android/compose.yaml up -d
docker compose -f docker-compose.yml -f android/compose.yaml restart mobile-https
```

On Linux, use `export HIVEMIND_LAN_IP=192.168.1.20` before the Compose commands.
The restart loads the updated Caddyfile on existing installations. Keep the
`mobile-tls` volume so Caddy can reuse its server key across renewals.

The override starts Caddy alongside Hivemind and disables automatic owner
login for **both desktop and mobile**. It can recreate the Compose service
and uses the same named data volume as the base project. Use your existing
Compose project name and image settings. If your existing server was launched
with `docker run`, check the data volume and port assignments before switching.
To serve this checkout's UI, add `--build` to the Compose up command.

## Connect the phone

1. Install the APK and open Hivemind. No certificate installation is required.
2. On trusted Wi-Fi, enter the host IP, such as `192.168.1.20`, and tap **Connect**.
   The app remembers the IP and uses HTTPS on port 8443.
3. Sign in at the dashboard prompt. See [container credentials](../docs/containers.md#run-the-api-and-dashboard).
   Back returns to address entry without signing out.

The app trusts the first matching server key it sees for each private IP.
Someone impersonating the host on that first connection could capture your
login. Only connect initially on a network you control. Subsequent connections
to the internal Caddy certificate check the saved key. The app no longer uses
user-installed CA certificates. You can remove a CA installed solely for the
previous preview.

If the key changes unexpectedly, stop and verify the Docker host. Only after
confirming a deliberate key replacement, clear Hivemind's app storage in
Android Settings to reset all saved keys and sessions. For connection errors,
check the host IP, Wi-Fi isolation, device clock and firewall.

To disable mobile
access, run `docker compose -f docker-compose.yml -f android/compose.yaml rm -s -f mobile-https`
with the same IP set, then `docker compose -f docker-compose.yml up -d hivemind`
to restore the normal loopback login policy.

## Build and verify

Set `ANDROID_HOME` to the Android SDK with platform 35 and Build Tools 35.0.0.
Put a JDK (tested with 25) on PATH. Run `python android/build.py` from the repo
root. It runs the Java validation tests, builds the APK and checks the signature.
The first build generates a local preview key and passphrase in
`~/.android/hivemind-preview.{p12,pass}`. Keep both private and backed up.
Android updates require the original signing key. A different signer requires
uninstalling the installed copy first. Increment versionCode for releases.

Preview 0.1.4 APK SHA-256
`a30848aa4072f17e1e275bc7f3f2ba25f755062a4fffcb3757fad11cc8ef4420`.

Signing certificate SHA-256
`c57af62aeb04e8086873d59300bada4c840906f830d2baa956d0cce73542927a`.
