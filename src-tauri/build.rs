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
    // Oboe (Apache-2.0) and the engine's bridge to it, for the Android audio engine
    // (src/native_audio/android_oboe.rs).
    if target == "android" {
        println!("cargo:rerun-if-changed=vendor/oboe");
        println!("cargo:rerun-if-changed=vendor/oboe_shim");
        let mut build = cc::Build::new();
        build
            .cpp(true)
            .std("c++17")
            .include("vendor/oboe/include")
            .include("vendor/oboe/src")
            .file("vendor/oboe_shim/oboe_shim.cpp")
            .opt_level(3)
            .warnings(false)
            .cpp_link_stdlib("c++_static");
        for dir in [
            "aaudio",
            "common",
            "fifo",
            "flowgraph",
            "flowgraph/resampler",
            "opensles",
        ] {
            let mut files: Vec<_> = std::fs::read_dir(format!("vendor/oboe/src/{dir}"))
                .expect("vendor/oboe/src")
                .filter_map(|entry| entry.ok().map(|e| e.path()))
                .filter(|path| path.extension().is_some_and(|ext| ext == "cpp"))
                .collect();
            files.sort();
            build.files(files);
        }
        build.compile("oboe");
        println!("cargo:rustc-link-lib=log");
        println!("cargo:rustc-link-lib=OpenSLES");
    }
    tauri_build::build()
}
