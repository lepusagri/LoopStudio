fn main() {
    // Signalsmith Stretch for the native audio engine (src/native_audio/stretch.rs), not yet on
    // Android. Always optimised: unoptimised it is too slow for real time, also in debug builds.
    let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target != "android" && target != "ios" {
        println!("cargo:rerun-if-changed=vendor/signalsmith");
        cc::Build::new()
            .cpp(true)
            .std("c++14")
            .file("vendor/signalsmith/wrapper.cpp")
            .include("vendor/signalsmith")
            .opt_level(3)
            .warnings(false)
            .compile("signalsmith_stretch");
    }
    tauri_build::build()
}
