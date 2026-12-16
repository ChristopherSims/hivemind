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
2. On trusted Wi-Fi, enter the host IP, such as `192.168.1.20`, and tap **Connect**.
   The app remembers the IP and uses HTTPS on port 8443.
3. Open http://127.0.0.1:8765 on the Docker host. Select **Pair phone**,
   then **Generate code**. Enter the eight digits on your phone within two
   minutes and tap **Pair and open**. Keep the code private. It grants owner access.
4. Open the app again to reconnect automatically. The paired session lasts
   up to one year. Signing out or clearing app data requires another pairing.
   Back returns to address entry without signing out.

If you lose a phone, select **Pair phone** then **Disconnect all phones** on
the desktop. This also cancels pending codes. Previously displayed data may
remain on the device. Protect the phone with a screen lock.

The app accepts the internal service certificate for `hivemind.home.arpa`
or the legacy certificate for the exact IP. It remembers the first matching
public key separately for each private IP.
Someone impersonating the host on that first connection could capture your
login. Only connect initially on a network you control. Subsequent connections
to the internal Caddy certificate check the saved key. The app no longer uses
user-installed CA certificates. You can remove a CA installed solely for the
previous preview.

If the key changes unexpectedly, stop and verify the Docker host. Only after
confirming a deliberate key replacement, clear Hivemind's app storage in
Android Settings to reset all saved keys and sessions. For connection errors,
check the host IP, Wi-Fi isolation, device clock and firewall.

## Build and verify

Set `ANDROID_HOME` to the Android SDK with platform 35 and Build Tools 35.0.0.
Put a JDK (tested with 25) on PATH. Run `python android/build.py` from the repo
root. It runs the Java validation tests, builds the APK and checks the signature.
The first build generates a local preview key and passphrase in
`~/.android/hivemind-preview.{p12,pass}`. Keep both private and backed up.
Android updates require the original signing key. A different signer requires
uninstalling the installed copy first. Increment versionCode for releases.

Preview 0.1.4 APK SHA-256
`3f2f0cf463870159f2b5f087a5b436dedd217761d65359d2a86c4a6f67ed23a5`.

Signing certificate SHA-256
`c57af62aeb04e8086873d59300bada4c840906f830d2baa956d0cce73542927a`.
