import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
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

android {
    namespace = "be.letecplus"
    compileSdk = 35
    defaultConfig {
        applicationId = "be.letecplus"
        minSdk = 26
        targetSdk = 35
        versionCode = 5
        versionName = "0.2.3"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "LETEC_API_BASE_URL", "\"$normalizedApiBaseUrl\"")
        // Phones (arm64-v8a, armeabi-v7a) and current emulators (x86_64); 32-bit x86 emulators are not supported.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    }
    buildFeatures {
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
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
    implementation("org.maplibre.gl:android-sdk:11.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.mobilitydata:gtfs-realtime-bindings:0.0.8")
    implementation("org.tukaani:xz:1.12")
    testImplementation("junit:junit:4.13.2")
    // The android.jar org.json is a stub in local unit tests.
    testImplementation("org.json:json:20240303")
}
