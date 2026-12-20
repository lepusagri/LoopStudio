//! Plugin windows on the Mac: an `NSWindow` that holds the plugin's `NSView`, on the main thread
//! (the host thread there). Used by VST3 and Audio Units alike.
//!
//! The window hangs on the LoopStudio window as a child window, so it stays in front of it. A
//! closed window is only hidden (`releasedWhenClosed` off); [`watch`] notices that and lets the
//! plugin tidy up before the window is let go of.
//!
//! The Objective-C basics here (`send!`, classes, strings) serve the iPhone as well, whose plugin
//! windows are in `ios_window.rs`.

#[cfg(target_os = "macos")]
use super::thread;
use std::ffi::{c_char, c_void, CString};

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Rect {
    pub origin: Point,
    pub size: Size,
}

/// An Objective-C object (`id`).
pub type Id = *mut c_void;
pub type Sel = *const c_void;

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> Id;
    fn sel_registerName(name: *const c_char) -> Sel;
    pub fn objc_msgSend();
    #[cfg(target_arch = "x86_64")]
    fn objc_msgSend_stret();
}

#[cfg(target_os = "macos")]
#[link(name = "AppKit", kind = "framework")]
extern "C" {}

/// The selector `name`.
pub fn sel(name: &str) -> Sel {
    let name = CString::new(name).unwrap_or_default();
    unsafe { sel_registerName(name.as_ptr()) }
}

/// The Objective-C class `name` (null when it does not exist).
pub fn class(name: &str) -> Id {
    let name = CString::new(name).unwrap_or_default();
    unsafe { objc_getClass(name.as_ptr()) }
}

/// Sends a message: `send!(obj, "selector:with:", a => T, b => U; R)`. Nothing is checked:
/// the types must match the method.
macro_rules! send {
    ($obj:expr, $sel:expr $(, $arg:expr => $t:ty)* ; $ret:ty) => {{
        let f: unsafe extern "C" fn(
            $crate::native_audio::fx::external::mac_window::Id,
            $crate::native_audio::fx::external::mac_window::Sel
            $(, $t)*
        ) -> $ret = std::mem::transmute(
            $crate::native_audio::fx::external::mac_window::objc_msgSend as unsafe extern "C" fn(),
        );
        f($obj, $crate::native_audio::fx::external::mac_window::sel($sel) $(, $arg)*)
    }};
}
pub(crate) use send;

/// A new `NSString` (autoreleased).
pub unsafe fn ns_string(text: &str) -> Id {
    let text = CString::new(text.replace('\0', "")).unwrap_or_default();
    send!(class("NSString"), "stringWithUTF8String:", text.as_ptr() => *const c_char; Id)
}

#[cfg(target_os = "macos")]
const TITLED: usize = 1 << 0;
#[cfg(target_os = "macos")]
const CLOSABLE: usize = 1 << 1;
#[cfg(target_os = "macos")]
const RESIZABLE: usize = 1 << 3;
#[cfg(target_os = "macos")]
const BACKING_BUFFERED: usize = 2;
#[cfg(target_os = "macos")]
const ABOVE: isize = 1;

/// A new window of inside size `width` × `height`, in front of `owner` (an `NSWindow`, 0: none).
/// Not shown yet. Main thread only; let go of it with [`close`].
#[cfg(target_os = "macos")]
pub unsafe fn create(title: &str, width: f64, height: f64, resizable: bool, owner: usize) -> Id {
    let cls = class("NSWindow");
    if cls.is_null() {
        return cls;
    }
    let mut style = TITLED | CLOSABLE;
    if resizable {
        style |= RESIZABLE;
    }
    let rect = Rect {
        origin: Point::default(),
        size: Size { width, height },
    };
    let window = send!(cls, "alloc"; Id);
    let window = send!(
        window,
        "initWithContentRect:styleMask:backing:defer:",
        rect => Rect,
        style => usize,
        BACKING_BUFFERED => usize,
        0 => i8;
        Id
    );
    if window.is_null() {
        return window;
    }
    send!(window, "setReleasedWhenClosed:", 0 => i8; ());
    send!(window, "setTitle:", ns_string(title) => Id; ());
    send!(window, "center"; ());
    let owner = owner as Id;
    if !owner.is_null() {
        send!(owner, "addChildWindow:ordered:", window => Id, ABOVE => isize; ());
    }
    window
}

/// The view inside `window`.
#[cfg(target_os = "macos")]
pub unsafe fn content(window: Id) -> Id {
    send!(window, "contentView"; Id)
}

/// Puts `view` into `window` as its inside.
#[cfg(target_os = "macos")]
pub unsafe fn set_content(window: Id, view: Id) {
    send!(window, "setContentView:", view => Id; ());
}

/// The size of `view`.
#[cfg(target_os = "macos")]
pub unsafe fn view_size(view: Id) -> Size {
    // A struct this big comes back through memory on Intel, in registers on Apple Silicon.
    #[cfg(target_arch = "x86_64")]
    let frame: Rect = {
        let mut frame = Rect::default();
        let f: unsafe extern "C" fn(*mut Rect, Id, Sel) =
            std::mem::transmute(objc_msgSend_stret as unsafe extern "C" fn());
        f(&mut frame, view, sel("frame"));
        frame
    };
    #[cfg(not(target_arch = "x86_64"))]
    let frame: Rect = send!(view, "frame"; Rect);
    frame.size
}

/// Gives `window` an inside of `width` × `height`.
#[cfg(target_os = "macos")]
pub unsafe fn resize(window: Id, width: f64, height: f64) {
    send!(window, "setContentSize:", Size { width, height } => Size; ());
}

/// Shows `window` in front.
#[cfg(target_os = "macos")]
pub unsafe fn show(window: Id) {
    send!(window, "makeKeyAndOrderFront:", std::ptr::null_mut() => Id; ());
}

/// The window is open (shown, possibly behind others).
#[cfg(target_os = "macos")]
pub unsafe fn visible(window: Id) -> bool {
    let shown = send!(window, "isVisible"; i8);
    let small = send!(window, "isMiniaturized"; i8);
    shown != 0 || small != 0
}

/// Hides `window` and lets go of it.
#[cfg(target_os = "macos")]
pub unsafe fn close(window: Id) {
    let parent = send!(window, "parentWindow"; Id);
    if !parent.is_null() {
        send!(parent, "removeChildWindow:", window => Id; ());
    }
    send!(window, "orderOut:", std::ptr::null_mut() => Id; ());
    send!(window, "setContentView:", std::ptr::null_mut() => Id; ());
    send!(window, "release"; ());
}

/// Runs `closed` on the main thread once `window` was closed by the user. Looks four times a
/// second from a thread of its own; stops when `closed` ran.
#[cfg(target_os = "macos")]
pub fn watch(window: usize, closed: impl FnOnce() + Send + 'static) {
    let _ = std::thread::Builder::new()
        .name("plugin-window".into())
        .spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            match thread::call(move || unsafe { visible(window as Id) }) {
                Ok(true) => continue,
                Ok(false) => {
                    thread::post(closed);
                    return;
                }
                // The main thread is busy: look again.
                Err(_) => continue,
            }
        });
}
