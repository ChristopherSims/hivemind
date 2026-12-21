import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val appVersionName: String = rootProject.file("../VERSION").readText().trim()

android {
    namespace = "org.hivemind.workfloor"
    compileSdk = 37
    compileSdkMinor = 1

    defaultConfig {
        applicationId = "org.hivemind.workfloor"
        minSdk = 30
        targetSdk = 36
        versionCode = 10
        versionName = appVersionName
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures { compose = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions { unitTests.isReturnDefaultValues = true }

    // Ship the existing android/Apache-2.0.txt as assets/zxing-LICENSE.txt (ZXing attribution).
    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/assets").get().asFile)

    signingConfigs {
        create("preview") {
            val key = File(System.getProperty("user.home"), ".android/hivemind-preview.p12")
            val passFile = File(System.getProperty("user.home"), ".android/hivemind-preview.pass")
            require(key.exists() && passFile.exists()) {
                "Missing preview keystore or passphrase in ${key.parentFile}"
            }
            storeFile = key
            storeType = "PKCS12"
            storePassword = passFile.readText().trim()
            keyAlias = "preview"
            keyPassword = passFile.readText().trim()
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("preview")
        }
    }
}

val copyZxingLicense = tasks.register<Copy>("copyZxingLicense") {
    from(rootProject.file("Apache-2.0.txt"))
    into(layout.buildDirectory.dir("generated/assets"))
    rename { "zxing-LICENSE.txt" }
}
tasks.named("preBuild") { dependsOn(copyZxingLicense) }

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.camera:camera-core:1.7.0")
    implementation("androidx.camera:camera-camera2:1.7.0")
    implementation("androidx.camera:camera-lifecycle:1.7.0")
    implementation("androidx.camera:camera-view:1.7.0")
    implementation("com.google.zxing:core:3.5.4")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.bouncycastle:bcpkix-jdk18on:1.87")
    testImplementation("org.json:json:20261213")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")

    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
