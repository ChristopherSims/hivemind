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
docker compose -f docker-compose.yml -f android/compose.yaml cp mobile-https:/data/caddy/pki/authorities/local/root.crt ./hivemind-ca.crt
curl.exe --cacert ./hivemind-ca.crt "https://${env:HIVEMIND_LAN_IP}:8443/healthz"
```

On Linux, use `export HIVEMIND_LAN_IP=192.168.1.20` and `curl --cacert
./hivemind-ca.crt "https://${HIVEMIND_LAN_IP}:8443/healthz"` around the same
Compose commands. Wait for Caddy to initialize before copying the certificate.

The override starts Caddy alongside Hivemind and disables automatic owner
login for **both desktop and mobile**. It can recreate the Compose service
and uses the same named data volume as the base project. Use your existing
Compose project name and image settings. If your existing server was launched
with `docker run`, check the data volume and port assignments before switching.
To serve this checkout's UI, add `--build` to the Compose up command.

## Connect the phone

1. Transfer the APK and public `hivemind-ca.crt` directly from your trusted
   host. Install the CA via Android Settings, Security, Install a certificate,
   CA certificate. Menu names vary. This grants trust to that CA in apps
   accepting user certificates. Protect the server's `mobile-tls` volume.
   Never export its private key. Remove the CA when you retire the server.
2. Install the APK and open Hivemind. Allow installation from your file manager
   if prompted, then revoke that installation permission.
3. Join the same private network. Enter just the host IP, such as
   `192.168.1.20`. Tap **Connect**. The app remembers the address and uses
   `https://192.168.1.20:8443`. It accepts 10/8, 172.16/12 and 192.168/16.
4. Sign in using the dashboard's token prompt. See [container credentials](../docs/containers.md#run-the-api-and-dashboard).
   Log out before sharing the phone. Back at the dashboard root returns to
   address entry and does not sign you out.

If connection fails, check the host health command, firewall, Wi-Fi client
isolation and the CA. A new TLS volume generates a new CA. To disable mobile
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

Preview 0.1.3 APK SHA-256
`96deb00ee3a4531c07f9d1b973e8b4d91b6bbd78f2a0cfc545cb786f11a85e19`.

Signing certificate SHA-256
`c57af62aeb04e8086873d59300bada4c840906f830d2baa956d0cce73542927a`.
