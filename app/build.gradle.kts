import com.android.build.api.variant.BuildConfigField

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val repositoryDirectory = rootProject.projectDir.canonicalFile
val apiFile = providers.environmentVariable("LOCALAPPDATA").filter { it.isNotBlank() }
    .map { File(it, "LetecPlus/api.local") }
    .orElse(providers.systemProperty("user.home").map { File(it, ".local/share/LetecPlus/api.local") })
    .map {
        val path = it.canonicalFile
        require(!path.toPath().startsWith(repositoryDirectory.toPath())) {
            "Le fichier api.local doit rester hors du dépôt."
        }
        path
    }
val localApiKey = providers.fileContents(layout.file(apiFile)).asText.orElse("").map { contents ->
    val lines = contents.removePrefix("\uFEFF").lineSequence()
        .map(String::trim).filter { it.isNotEmpty() && !it.startsWith("#") }.toList()
    require(lines.size <= 1) { "Mets une seule clé Belgian Mobility dans api.local." }
    val key = lines.singleOrNull().orEmpty().removePrefix("BMC_API_KEY=").trim()
    require(key.matches(Regex("[A-Za-z0-9_-]*"))) { "Format de clé Belgian Mobility invalide dans api.local." }
    key
}

android {
    namespace = "be.letecplus"
    compileSdk = 35
    defaultConfig {
        applicationId = "be.letecplus"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "BMC_API_KEY", "\"\"")
    }
    buildFeatures {
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

if (providers.environmentVariable("GITHUB_ACTIONS").orNull != "true") {
    androidComponents.onVariants(androidComponents.selector().withBuildType("debug")) { variant ->
        variant.buildConfigFields.put(
            "BMC_API_KEY",
            localApiKey.map { key -> BuildConfigField("String", "\"$key\"", null) },
        )
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("org.maplibre.gl:android-sdk:11.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.mobilitydata:gtfs-realtime-bindings:0.0.8")
    testImplementation("junit:junit:4.13.2")
}
