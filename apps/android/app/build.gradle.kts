plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "io.github.andreaserick.clockwork"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "io.github.andreaserick.clockwork"
        minSdk = 31
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Installed by hand, not from a store. Signed with this computer's debug key, so updates have to be built
            // on the same computer.
            signingConfig = signingConfigs.getByName("debug")
            // Phones only. The emulator uses the debug build, which keeps x86_64.
            ndk { abiFilters += "arm64-v8a" }
        }
    }

    buildFeatures { compose = true }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.ui)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.litertlm)
    testImplementation(libs.junit)
}
