"""Build and verify the Hivemind Android client with SDK 35 and a JDK."""
import hashlib
import os
import urllib.request
import secrets
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SDK = Path(os.environ["ANDROID_HOME"])
TOOLS = Path(os.environ.get("ANDROID_BUILD_TOOLS", SDK / "build-tools/35.0.0"))
PLATFORM = SDK / "platforms/android-35/android.jar"
VERSION = (ROOT.parent / "VERSION").read_text().strip()
APK = ROOT / "hivemind.apk"


def run(*args, **options):
    subprocess.run([str(part) for part in args], check=True, **options)


def build(tmp):
    decoder = SDK / "zxing-core-3.5.3.jar"
    if not decoder.exists():
        urllib.request.urlretrieve(
            "https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar", decoder)
    if hashlib.sha256(decoder.read_bytes()).hexdigest() != (
            "8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82"):
        raise ValueError("ZXing checksum mismatch")
    classes = tmp / "classes"
    tests = tmp / "tests"
    classes.mkdir()
    tests.mkdir()
    run("javac", "--release", "8", "-encoding", "UTF-8", "-cp", os.pathsep.join(map(str, [PLATFORM, decoder])), "-d", classes,
        *sorted((ROOT / "src").glob("*.java")))
    run("javac", "--release", "8", "-cp", classes, "-d", tests, ROOT / "tests/ServerTest.java")
    # Generate a short-lived test identity outside the APK.
    cert = tmp / "test.der"
    env = dict(os.environ, TEST_KEY_PASS=secrets.token_urlsafe(24))
    test_key = ["-keystore", tmp / "test.p12", "-storepass:env", "TEST_KEY_PASS", "-alias", "test"]
    run("keytool", "-genkeypair", *test_key, "-keyalg", "EC", "-dname", "CN=Test",
        "-ext", "SAN=IP:192.168.1.20", "-validity", 1, env=env)
    run("keytool", "-exportcert", *test_key, "-file", cert, env=env)
    service = tmp / "service.der"
    run("keytool", "-genkeypair", *test_key[:-1], "mobile", "-keyalg", "EC", "-dname", "CN=Mobile",
        "-ext", "SAN=DNS:hivemind.home.arpa", "-validity", 1, env=env)
    run("keytool", "-exportcert", *test_key[:-1], "mobile", "-file", service, env=env)
    run("java", "-ea", "-cp", os.pathsep.join(map(str, [classes, tests])),
        "org.hivemind.workfloor.ServerTest", cert, service)
    run("java", "-cp", TOOLS / "lib/d8.jar", "com.android.tools.r8.D8", "--release",
        "--min-api", 30, "--lib", PLATFORM, "--output", tmp, decoder, *sorted(classes.rglob("*.class")))
    aapt = TOOLS / ("aapt2.exe" if os.name == "nt" else "aapt2")
    run(aapt, "compile", "--dir", ROOT / "res", "-o", tmp / "res.zip")
    run(aapt, "link", "-I", PLATFORM, "--manifest", ROOT / "AndroidManifest.xml",
        "--min-sdk-version", 30, "--target-sdk-version", 35, "--version-code", 5,
        "--version-name", VERSION, "-o", tmp / "raw.apk", tmp / "res.zip")
    with zipfile.ZipFile(tmp / "raw.apk", "a", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(tmp / "classes.dex", "classes.dex")
        archive.write(ROOT / "Apache-2.0.txt", "assets/zxing-LICENSE.txt")
    run(TOOLS / ("zipalign.exe" if os.name == "nt" else "zipalign"),
        4, tmp / "raw.apk", tmp / "aligned.apk")
    key = Path.home() / ".android/hivemind-preview.p12"
    password = key.with_suffix(".pass")
    key.parent.mkdir(mode=0o700, exist_ok=True)
    if not key.exists() and not password.exists():
        with os.fdopen(os.open(password, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
            out.write(secrets.token_urlsafe(32))
        run("keytool", "-genkeypair", "-keystore", key, "-storetype", "PKCS12",
            "-storepass:file", password, "-alias", "preview", "-keyalg", "RSA",
            "-keysize", 3072, "-validity", 10000, "-dname", "CN=Hivemind Android Preview")
    signer = ["java", "-jar", TOOLS / "lib/apksigner.jar"]
    run(*signer, "sign", "--ks", key, "--ks-pass", f"file:{password}",
        "--out", tmp / "signed.apk", tmp / "aligned.apk")
    run(*signer, "verify", "--verbose", "--print-certs", tmp / "signed.apk")
    (tmp / "signed.apk").replace(APK)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir=ROOT) as directory:
        build(Path(directory))
