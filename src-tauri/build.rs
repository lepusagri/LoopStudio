fn main() {
    // Signalsmith Stretch for the native audio engine (src/native_audio/stretch.rs). Always
    // optimised: unoptimised it is too slow for real time, also in debug builds.
    let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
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
    // The sample-rate conversion beside it (src/native_audio/direct.rs), optimised the same way.
    println!("cargo:rerun-if-changed=csrc");
    cc::Build::new()
        .file("csrc/weighted_sum.c")
        .opt_level(3)
        .compile("weighted_sum");
    // Android: libusb (LGPL-2.1) and the USB audio driver on it (src/usb_audio.rs).
    if target == "android" {
        println!("cargo:rerun-if-changed=vendor/libusb");
        println!("cargo:rerun-if-changed=vendor/usb_audio");
        let mut build = cc::Build::new();
        build
            .include("vendor/libusb/android")
            .include("vendor/libusb/libusb")
            .include("vendor/libusb/libusb/os")
            .flag("-fvisibility=hidden")
            .flag("-pthread")
            .opt_level(2)
            .warnings(false);
        for file in [
            "core.c",
            "descriptor.c",
            "hotplug.c",
            "io.c",
            "sync.c",
            "strerror.c",
            "os/linux_usbfs.c",
            "os/events_posix.c",
            "os/threads_posix.c",
            "os/linux_netlink.c",
        ] {
            build.file(format!("vendor/libusb/libusb/{file}"));
        }
        build.compile("usb1");
        cc::Build::new()
            .include("vendor/libusb/libusb")
            .file("vendor/usb_audio/usb_audio.c")
            .flag("-std=c11")
            .define("_GNU_SOURCE", None)
            .opt_level(3)
            .compile("usb_audio");
        println!("cargo:rustc-link-lib=log");
    }
    tauri_build::build()
}
