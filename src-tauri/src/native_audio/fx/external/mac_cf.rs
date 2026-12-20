//! The bits of CoreFoundation the plugin hosts need on the Mac and the iPhone: bundles for VST3
//! (Mac), strings and property lists (Audio Unit states).

use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::path::Path;

pub type CFRef = *const c_void;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: CFRef);
    #[cfg(target_os = "macos")]
    fn CFURLCreateFromFileSystemRepresentation(
        alloc: CFRef,
        buffer: *const u8,
        length: isize,
        is_directory: u8,
    ) -> CFRef;
    #[cfg(target_os = "macos")]
    fn CFBundleCreate(alloc: CFRef, url: CFRef) -> CFRef;
    fn CFStringGetLength(string: CFRef) -> isize;
    fn CFStringGetMaximumSizeForEncoding(length: isize, encoding: u32) -> isize;
    fn CFStringGetCString(string: CFRef, buffer: *mut u8, size: isize, encoding: u32) -> u8;
    fn CFDataCreate(alloc: CFRef, bytes: *const u8, length: isize) -> CFRef;
    fn CFDataGetLength(data: CFRef) -> isize;
    fn CFDataGetBytePtr(data: CFRef) -> *const u8;
    fn CFPropertyListCreateData(
        alloc: CFRef,
        list: CFRef,
        format: isize,
        options: usize,
        error: *mut CFRef,
    ) -> CFRef;
    fn CFPropertyListCreateWithData(
        alloc: CFRef,
        data: CFRef,
        options: usize,
        format: *mut isize,
        error: *mut CFRef,
    ) -> CFRef;
}

const UTF8: u32 = 0x0800_0100;
const BINARY_PLIST: isize = 200;

/// Lets go of a CoreFoundation object (null is fine).
pub unsafe fn release(cf: CFRef) {
    if !cf.is_null() {
        CFRelease(cf);
    }
}

/// The bundle at `path` (a `CFBundleRef`), kept for good: plugins hold on to it.
#[cfg(target_os = "macos")]
pub fn bundle(path: &Path) -> Option<CFRef> {
    use std::os::unix::ffi::OsStrExt;
    let bytes = path.as_os_str().as_bytes();
    unsafe {
        let url = CFURLCreateFromFileSystemRepresentation(
            std::ptr::null(),
            bytes.as_ptr(),
            bytes.len() as isize,
            1,
        );
        if url.is_null() {
            return None;
        }
        let bundle = CFBundleCreate(std::ptr::null(), url);
        release(url);
        (!bundle.is_null()).then_some(bundle)
    }
}

/// The text of a `CFStringRef`.
pub unsafe fn string(cf: CFRef) -> String {
    if cf.is_null() {
        return String::new();
    }
    let size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(cf), UTF8) + 1;
    let mut buffer = vec![0u8; size.max(1) as usize];
    if CFStringGetCString(cf, buffer.as_mut_ptr(), size, UTF8) == 0 {
        return String::new();
    }
    let end = buffer.iter().position(|&b| b == 0).unwrap_or(buffer.len());
    String::from_utf8_lossy(&buffer[..end]).into_owned()
}

/// A property list as bytes (binary plist).
pub unsafe fn plist_bytes(list: CFRef) -> Option<Vec<u8>> {
    if list.is_null() {
        return None;
    }
    let data = CFPropertyListCreateData(
        std::ptr::null(),
        list,
        BINARY_PLIST,
        0,
        std::ptr::null_mut(),
    );
    if data.is_null() {
        return None;
    }
    let len = CFDataGetLength(data).max(0) as usize;
    let ptr = CFDataGetBytePtr(data);
    let out = if ptr.is_null() {
        Vec::new()
    } else {
        std::slice::from_raw_parts(ptr, len).to_vec()
    };
    release(data);
    Some(out)
}

/// The property list in `bytes` (to be let go of with [`release`]).
pub unsafe fn plist_from(bytes: &[u8]) -> Option<CFRef> {
    let data = CFDataCreate(std::ptr::null(), bytes.as_ptr(), bytes.len() as isize);
    if data.is_null() {
        return None;
    }
    let list = CFPropertyListCreateWithData(
        std::ptr::null(),
        data,
        0,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
    );
    release(data);
    (!list.is_null()).then_some(list)
}
