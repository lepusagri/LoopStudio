fn main() {
    // Signalsmith Stretch for the native audio engine (src/native_audio/stretch.rs). Always
    // optimised: unoptimised it is too slow for real time, also in debug builds.
    let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target != "ios" {
        println!("cargo:rerun-if-changed=vendor/signalsmith");
        let mut build = cc::Build::new();
        build
            .cpp(true)
            .std("c++14")
            .file("vendor/signalsmith/wrapper.cpp")
            .include("vendor/signalsmith")
            .opt_level(3)
            .warnings(false);
        // Android: the C++ library linked in statically, so the APK needs no libc++_shared.so.
        if target == "android" {
            build.cpp_link_stdlib("c++_static");
            println!("cargo:rustc-link-lib=c++abi");
        }
        build.compile("signalsmith_stretch");
    }
    tauri_build::build()
}
