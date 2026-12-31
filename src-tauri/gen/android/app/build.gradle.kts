import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// Android expands .gz assets during packaging. Keep the original gzip bytes
// under a neutral filename so the app can use the same hash as desktop.
// Maia (docs/maia.md) goes in once too, for every ABI, with its licence.
abstract class SharedAssets : DefaultTask() {
    @get:InputFile abstract val archive: RegularFileProperty
    @get:InputFiles abstract val maia: ConfigurableFileCollection
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction fun copyArchive() {
        archive.get().asFile.copyTo(output.file("puzzles.bin").get().asFile, overwrite = true)
        maia.forEach { it.copyTo(output.file(it.name).get().asFile, overwrite = true) }
    }
}

androidComponents.onVariants { variant ->
    val assetsTask = tasks.register<SharedAssets>("prepare${variant.name.replaceFirstChar { it.uppercase() }}Assets") {
        archive.set(layout.projectDirectory.file("../../../resources/puzzles.tsv.gz"))
        maia.from("../../../resources/maia3-5m.onnx", "../../../resources/maia3-5m-LICENSE.txt")
    }
    variant.sources.assets?.addGeneratedSourceDirectory(assetsTask, SharedAssets::output)
}

// Store builds have no installer permissions. R8 also removes the installer code.
// Only the separate APK build can opt into F-Droid. A bundle always goes to Play.
val assemblingApk = gradle.startParameter.taskNames.let { tasks ->
    tasks.isNotEmpty() && tasks.all { it.substringAfterLast(":").startsWith("assemble") }
}

val fdroid = assemblingApk && (providers.gradleProperty("eighthRankFdroid").orNull?.toBooleanStrict() ?: false)
val selfUpdate = assemblingApk && !fdroid

android {
    compileSdk = 37
    ndkVersion = "29.0.14206865"
    namespace = "org.eighthrank.chess"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "org.eighthrank.chess"
        minSdk = 29
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
        buildConfigField("boolean", "FDROID", "$fdroid")
        buildConfigField("boolean", "SELF_UPDATE", "$selfUpdate")
    }
    if (selfUpdate) for (type in listOf("debug", "release"))
        sourceSets.getByName(type).manifest.srcFile("src/selfUpdate/AndroidManifest.xml")
    sourceSets.getByName("main").jniLibs.srcDir("../../../target/android-stockfish/19-universal/jniLibs")
    packaging {
        // Android must install the UCI executable into nativeLibraryDir.
        jniLibs.useLegacyPackaging = true
        jniLibs.keepDebugSymbols.add("**/libstockfish.so")
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
        }
        getByName("release") {
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
