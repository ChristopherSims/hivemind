# Hivemind for Android

[Download the preview APK](hivemind.apk) for Android 11 or newer. The app displays
the dashboard served by your Docker host in Android System WebView. Keep WebView
updated. The server supplies the UI, projects, Workfloor and chat. No workspace
or login credential is bundled. You need a live connection.

## Start the server

Run `docker compose up -d --build` from the repository root. Compose starts mobile
HTTPS on TCP 8443 and keeps desktop auto-login on 127.0.0.1:8765. No override
file, certificate installation or server IP setting is needed.

Use a trusted private network. The mobile port binds all IPv4 interfaces.
Restrict access to your LAN in the host firewall and avoid internet forwarding.
For local-only access set `HIVEMIND_MOBILE_BIND=127.0.0.1` before starting Compose.
Plain `docker run` does not include this proxy.

Upgrading from the IP-specific preview? Keep using the previous Compose
override and IP to preserve that key, or verify the host before resetting
the app's saved key when switching to default Compose. Keep the `mobile-tls`
volume across restarts.

## Connect the phone

1. Install the APK and open Hivemind. No certificate installation is required.
2. Open http://127.0.0.1:8765 on the Docker host. Select **Pair phone**
   to display the QR and eight-digit code. Keep both private. They grant
   owner access and expire together after two minutes or one successful pairing.
3. On the same trusted Wi-Fi, tap **Scan pairing QR code** in Hivemind, allow
   camera access and point at the QR. The app checks the server certificate
   fingerprint before submitting the code. Camera frames stay on the phone.
   If the app opened an old server, press Back at its root to reach the scanner.
4. The desktop dialog closes and displays **Phone paired successfully**.
   Open the app again to reconnect automatically. The paired session lasts
   up to one year. Signing out or clearing app data requires another pairing.
   Back returns to address entry without signing out.

The browser gathers local addresses or temporary .local names while the
dialog stays open. Compose also provides a host hint when available. If the
browser or network blocks discovery, expand **Help the phone find this computer**
and enter the host LAN IP on the desktop to update the QR. If camera access is
unavailable, enter the server IP on the app's address screen, connect, and enter
the eight-digit pairing code on the phone's dashboard login instead.

On the desktop, **Pair phone** lists unexpired phone sessions with a short
ID and local pairing time, newest first. Select **Disconnect** beside a session
and confirm to revoke only that pairing. If you cannot identify a lost phone,
use **Disconnect all phones**. This also cancels pending codes. Previously displayed data may
remain on the device. Protect the phone with a screen lock.

The app accepts the internal service certificate for `hivemind.home.arpa`
or the legacy certificate for the exact IP. It remembers the first matching
public key separately for each private IP.
When pairing manually, someone impersonating the host on the first connection could capture your
login. Only connect initially on a network you control. Subsequent connections
to the internal Caddy certificate check the saved key. The app no longer uses
user-installed CA certificates. You can remove a CA installed solely for the
previous preview.

If the key changes unexpectedly, stop and verify the Docker host. Only after
confirming a deliberate key replacement, clear Hivemind's app storage in
Android Settings to reset all saved keys and sessions. For connection errors,
check the host IP, Wi-Fi isolation, device clock and firewall.

## Build and verify

The build uses ZXing Core 3.5.3 under the [Apache 2.0 license](Apache-2.0.txt).
It downloads the checksum-pinned decoder once into the Android SDK directory.

Set `ANDROID_HOME` to the Android SDK with platform 35 and Build Tools 35.0.0.
Put a JDK (tested with 25) on PATH. Run `python android/build.py` from the repo
root. It runs the Java validation tests, builds the APK and checks the signature.
The first build generates a local preview key and passphrase in
`~/.android/hivemind-preview.{p12,pass}`. Keep both private and backed up.
Android updates require the original signing key. A different signer requires
uninstalling the installed copy first. Increment versionCode for releases.

Preview 0.1.4 APK SHA-256
`2e891c7397bbca061b633356a6f369ed53236b0f48eaceaf719ee69df25d7d41`.

Signing certificate SHA-256
`c57af62aeb04e8086873d59300bada4c840906f830d2baa956d0cce73542927a`.
