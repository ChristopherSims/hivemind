plugins {
    id("com.android.application") version "9.5.3" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false
}

tasks.register("copyPreviewApk") {
    group = "build"
    description = "Build the signed preview APK into android/hivemind.apk"
    dependsOn(":app:assembleRelease")
    doLast {
        val source = project(":app").layout.buildDirectory
            .file("outputs/apk/release/app-release.apk").get().asFile
        val target = layout.projectDirectory.file("hivemind.apk").asFile
        source.copyTo(target, overwrite = true)
        println("Wrote ${target.path} (${target.length()} bytes)")
    }
}
