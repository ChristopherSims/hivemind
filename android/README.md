# Hivemind for Android

[Download the preview APK](hivemind.apk) for Android 11 or newer. The app displays
the dashboard served by your Docker host in Android System WebView and adds native
Chat and Agents tabs. Keep WebView updated. The server supplies the UI, projects,
Workfloor and chat. No workspace or login credential is bundled. You need a live
connection.

## Start the server

Run `docker compose up -d` from the repository root to pull and run the prebuilt
image, or `docker compose up -d --build` to build it locally. Compose starts
mobile HTTPS on TCP 8443 and keeps desktop auto-login on 127.0.0.1:8765. No
override file, certificate installation or server IP setting is needed.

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
unavailable, enter the server IP on the app's address screen, tap
**Connect to server**, and enter the eight-digit pairing code requested
on the next screen.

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

## App surfaces

The app is a Kotlin + Jetpack Compose client. After pairing it opens four tabs
(a navigation rail on tablets, a bottom bar on phones) with a project picker:

- **Dashboard** - the main Bento dashboard at `<origin>/projects/<id>/board` in a WebView
  with the same URL allow-list and public-key pinning as before.
- **Workfloor** - the standalone headerless Workfloor page at `<origin>/workfloor/<id>`
  in a WebView, with no Bento shell header stacked under the native app bar. Its
  Overview link switches the native tab back to Dashboard; Workfloor links in the
  dashboard switch the native tab to Workfloor.
- **Chat** - native Workfloor chat feed (3 second polling) with Floor or
  per-agent targeting and an operator composer.
- **Agents** - one showcase card per agent from `agent-studio`: presence, role,
  labelled zone, current task, self-reported progress (`Progress unknown` when absent),
  activity and capture health with one muted footer line; the visible **Message** button
  on each card opens Chat for that agent, and tapping a card opens the detail sheet.

Native API calls use the paired session cookie, a CSRF token from `GET /v1/session`
and the saved server public-key pin.

## Tablet showcase

Captured on the 12.1-inch tablet AVD (`Hivemind_Tablet_API_37`, 2560x1600) against the
Example workspace:

![Connect screen](../docs/assets/android-tablet-connect.png)

![Native Chat tab](../docs/assets/android-tablet-chat.png)

![Native Agents tab](../docs/assets/android-tablet-agents.png)

## Build and verify

The app is built with Gradle (wrapper included: Gradle 9.9.4, AGP 9.5.3, Compose
compiler 2.4.21) and uses ZXing Core 3.5.4 under the [Apache 2.0 license](Apache-2.0.txt).

Set `ANDROID_HOME` to an Android SDK with platform `android-37.1` (install with
`sdkmanager "platforms;android-37.1"`) and build tools 36.0.0 or newer. Put a
JDK 17+ (tested with 25) on PATH. From `android/` run:

    ./gradlew testDebugUnitTest connectedDebugAndroidTest
    ./gradlew copyPreviewApk

`copyPreviewApk` signs the release APK with `~/.android/hivemind-preview.p12`
(passphrase in `~/.android/hivemind-preview.pass`) and writes `android/hivemind.apk`.
Keep both files private and backed up. Android updates require the original
signing key; a different signer requires uninstalling the installed copy first.
If the key files are missing, create them once:

    python -c "import pathlib,secrets; pathlib.Path.home().joinpath('.android/hivemind-preview.pass').write_text(secrets.token_urlsafe(32))"
    keytool -genkeypair -keystore ~/.android/hivemind-preview.p12 -storetype PKCS12 -storepass:file ~/.android/hivemind-preview.pass -alias preview -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Hivemind Android Preview"

Connected tests need a device or emulator; the development showcase AVD is
`Hivemind_Tablet_API_37` (2560x1600, 250 dpi, about 12.1 inches, landscape).

Preview 0.1.5 APK SHA-256
`1545f5748a3d1149af2d739896f903b1dc50cec23e0fda96557007fded4a2bb0`.

Preview 0.1.4 APK SHA-256
`2e891c7397bbca061b633356a6f369ed53236b0f48eaceaf719ee69df25d7d41`.

Signing certificate SHA-256
`c57af62aeb04e8086873d59300bada4c840906f830d2baa956d0cce73542927a`.
