import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.net.URI
import java.util.Properties

plugins {
    // AGP 9 compiles Kotlin itself: the org.jetbrains.kotlin.android plugin is no longer applied here.
    id("com.android.application")
}

val apiBaseUrlProperty = "LETEC_API_BASE_URL"
val apiBaseUrl = (gradle.startParameter.projectProperties[apiBaseUrlProperty]
    ?: providers.environmentVariable(apiBaseUrlProperty).orNull?.takeIf { it.isNotBlank() }
    ?: providers.gradleProperty(apiBaseUrlProperty).getOrElse("")).trim()
val normalizedApiBaseUrl = if (apiBaseUrl.isEmpty()) "" else {
    val uri = runCatching { URI(apiBaseUrl) }.getOrNull()
    require(uri != null && uri.scheme.equals("https", ignoreCase = true) && uri.host != null &&
        (uri.port == -1 || uri.port in 1..65535) &&
        uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null
    ) { "LETEC_API_BASE_URL doit être une URL HTTPS sans identifiants, paramètres ni fragment." }
    uri.toASCIIString().trimEnd('/')
}

// Release signing key: kept outside the repository (default ~/.letec/release.properties, or the path in
// LETEC_RELEASE_PROPERTIES) with storeFile, storePassword, keyAlias and keyPassword. See tools/LetecPublisher.ps1.
val releaseSigning = Properties().apply {
    val path = providers.environmentVariable("LETEC_RELEASE_PROPERTIES").orNull
        ?: File(System.getProperty("user.home"), ".letec/release.properties").path
    val properties = File(path)
    if (properties.isFile) properties.inputStream().use { load(it) }
}

android {
    namespace = "be.letecplus"
    compileSdk = 36
    defaultConfig {
        minSdk = 26
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "LETEC_API_BASE_URL", "\"$normalizedApiBaseUrl\"")
        // Phones (arm64-v8a, armeabi-v7a) and current emulators (x86_64); 32-bit x86 emulators are not supported.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    }
    // Two application ids from the same code. For Android they are two different apps, so each reads its own update
    // file, and every GitHub release carries both files (tools/LetecPublisher.ps1).
    //  - transit: the app. Its id is neutral on purpose and never changes, whatever the app is called.
    //  - legacy: last version of the former app (be.letecplus). It announces the new one and hands over the
    //    favourites (AppTransition.kt). To be removed, with src/legacy, once everybody has moved.
    // Each GitHub release needs a higher versionCode: the app only installs newer versions.
    // tools/LetecPublisher.ps1 passes the next version with -PletecVersionCode / -PletecVersionName.
    val releases = "https://github.com/vidgame/letec-plus/releases/latest/download"
    flavorDimensions += "identity"
    productFlavors {
        create("transit") {
            dimension = "identity"
            isDefault = true
            applicationId = "com.norlide.transit"
            versionCode = providers.gradleProperty("letecVersionCode").orNull?.toInt() ?: 12
            versionName = providers.gradleProperty("letecVersionName").orNull ?: "2.0.0"
            buildConfigField("String", "UPDATE_URL", "\"$releases/update-transit.json\"")
            buildConfigField("String", "PREDECESSOR_ID", "\"be.letecplus\"")
            buildConfigField("String", "SUCCESSOR_ID", "\"\"")
            buildConfigField("String", "SUCCESSOR_URL", "\"\"")
        }
        create("legacy") {
            dimension = "identity"
            applicationId = "be.letecplus"
            versionCode = providers.gradleProperty("letecVersionCode").orNull?.toInt() ?: 11
            versionName = providers.gradleProperty("letecVersionName").orNull ?: "1.1.0"
            buildConfigField("String", "UPDATE_URL", "\"$releases/update.json\"")
            buildConfigField("String", "PREDECESSOR_ID", "\"\"")
            buildConfigField("String", "SUCCESSOR_ID", "\"com.norlide.transit\"")
            buildConfigField("String", "SUCCESSOR_URL", "\"$releases/update-transit.json\"")
        }
    }
    signingConfigs {
        if (releaseSigning.getProperty("storeFile") != null) create("release") {
            storeFile = file(releaseSigning.getProperty("storeFile"))
            storePassword = releaseSigning.getProperty("storePassword")
            keyAlias = releaseSigning.getProperty("keyAlias")
            keyPassword = releaseSigning.getProperty("keyPassword")
            enableV2Signing = true
            enableV3Signing = true
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
            // R8: removes unused code and resources (MapLibre and protobuf are large). Rules in proguard-rules.pro.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    buildFeatures {
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        unitTests.all { test ->
            // Folder with two successive publications (a/ and b/) for ScheduleRealDataTest; skipped when empty.
            test.systemProperty("letec.publications", providers.gradleProperty("letecPublications").getOrElse(""))
            test.maxHeapSize = "2g"
        }
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("org.maplibre.gl:android-sdk:13.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("org.mobilitydata:gtfs-realtime-bindings:0.2.0")
    implementation("org.tukaani:xz:1.13")
    testImplementation("junit:junit:4.13.2")
    // The android.jar org.json is a stub in local unit tests.
    testImplementation("org.json:json:20261213")
}

kotlin {
    compilerOptions { jvmTarget = JvmTarget.JVM_17 }
}
