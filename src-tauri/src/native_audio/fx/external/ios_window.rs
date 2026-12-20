//! Plugin windows on the iPhone and iPad: the view controller an Audio Unit extension hands us,
//! shown full screen over the app with a "Done" button, on the main thread (the host thread).
//!
//! The plugin's view controller sits inside a plain one of ours, under a navigation bar with
//! the plugin's name. Only "Done" closes it (the sheet cannot be swiped away); [`watch`] notices
//! that and lets the plugin tidy up before the window is let go of, as on the Mac.

use super::mac_window::{class, ns_string, send, Id, Rect};
use super::thread;
use block2::RcBlock;
use std::ffi::c_void;

#[link(name = "UIKit", kind = "framework")]
extern "C" {}

// AUViewControllerBase lives here; the system's Audio Unit bridge hands such controllers over.
#[link(name = "CoreAudioKit", kind = "framework")]
extern "C" {}

const FLEXIBLE_WIDTH: usize = 1 << 1;
const FLEXIBLE_HEIGHT: usize = 1 << 4;
const PRESENT_FULL_SCREEN: isize = 0;
const BAR_ITEM_DONE: isize = 0;
const RECT_EDGE_NONE: usize = 0;

/// The view controller everything else is shown over (the app's, or what it shows on top).
unsafe fn top_controller() -> Id {
    let app = send!(class("UIApplication"), "sharedApplication"; Id);
    if app.is_null() {
        return app;
    }
    let mut window = send!(app, "keyWindow"; Id);
    if window.is_null() {
        let windows = send!(app, "windows"; Id);
        if !windows.is_null() {
            window = send!(windows, "firstObject"; Id);
        }
    }
    if window.is_null() {
        return window;
    }
    let mut top = send!(window, "rootViewController"; Id);
    while !top.is_null() {
        let above = send!(top, "presentedViewController"; Id);
        if above.is_null() {
            break;
        }
        top = above;
    }
    top
}

/// Shows `plugin` (a view controller we hold a reference to, which this takes over) full screen
/// with `title`. Main thread only. Returns the shown controller, to be let go of with [`close`].
pub unsafe fn present(plugin: Id, title: &str) -> Result<Id, String> {
    let top = top_controller();
    if top.is_null() {
        send!(plugin, "release"; ());
        return Err("no view controller to show the plugin over".into());
    }
    // Ours, holding the plugin's below the bar.
    let holder = send!(class("UIViewController"), "alloc"; Id);
    let holder = send!(holder, "init"; Id);
    send!(holder, "setEdgesForExtendedLayout:", RECT_EDGE_NONE => usize; ());
    send!(holder, "setTitle:", ns_string(title) => Id; ());
    let view = send!(holder, "view"; Id);
    let background = send!(class("UIColor"), "systemBackgroundColor"; Id);
    send!(view, "setBackgroundColor:", background => Id; ());
    send!(holder, "addChildViewController:", plugin => Id; ());
    let inner = send!(plugin, "view"; Id);
    if !inner.is_null() {
        let bounds: Rect = send!(view, "bounds"; Rect);
        send!(inner, "setFrame:", bounds => Rect; ());
        send!(inner, "setAutoresizingMask:", FLEXIBLE_WIDTH | FLEXIBLE_HEIGHT => usize; ());
        send!(view, "addSubview:", inner => Id; ());
    }
    send!(plugin, "didMoveToParentViewController:", holder => Id; ());
    // The holder keeps it from here on.
    send!(plugin, "release"; ());

    let nav = send!(class("UINavigationController"), "alloc"; Id);
    let nav = send!(nav, "initWithRootViewController:", holder => Id; Id);
    send!(holder, "release"; ());
    if nav.is_null() {
        return Err("UINavigationController".into());
    }

    // "Done": dismisses; `watch` sees it go. The block holds the controller without keeping it.
    let shown = nav as usize;
    let done: RcBlock<dyn Fn(*mut c_void)> = RcBlock::new(move |_action: *mut c_void| unsafe {
        send!(
            shown as Id,
            "dismissViewControllerAnimated:completion:",
            1 => i8,
            std::ptr::null_mut() => Id;
            ()
        );
    });
    let action = send!(
        class("UIAction"),
        "actionWithHandler:",
        &*done as *const _ as Id => Id;
        Id
    );
    if !action.is_null() {
        let item = send!(class("UIBarButtonItem"), "alloc"; Id);
        let item = send!(
            item,
            "initWithBarButtonSystemItem:primaryAction:",
            BAR_ITEM_DONE => isize,
            action => Id;
            Id
        );
        if !item.is_null() {
            let navigation = send!(holder, "navigationItem"; Id);
            send!(navigation, "setRightBarButtonItem:", item => Id; ());
            send!(item, "release"; ());
        }
    }

    send!(nav, "setModalPresentationStyle:", PRESENT_FULL_SCREEN => isize; ());
    send!(nav, "setModalInPresentation:", 1 => i8; ());
    send!(
        top,
        "presentViewController:animated:completion:",
        nav => Id,
        1 => i8,
        std::ptr::null_mut() => Id;
        ()
    );
    Ok(nav)
}

/// The window is still shown (or on its way in).
pub unsafe fn visible(shown: Id) -> bool {
    let below = send!(shown, "presentingViewController"; Id);
    let coming = send!(shown, "isBeingPresented"; i8);
    !below.is_null() || coming != 0
}

/// Takes the window away (if still shown), hands the plugin's view controller back to it and
/// lets go of ours. Main thread only.
pub unsafe fn close(shown: Id) {
    if !send!(shown, "presentingViewController"; Id).is_null() {
        send!(
            shown,
            "dismissViewControllerAnimated:completion:",
            0 => i8,
            std::ptr::null_mut() => Id;
            ()
        );
    }
    let holder = send!(shown, "topViewController"; Id);
    if !holder.is_null() {
        let children = send!(holder, "childViewControllers"; Id);
        let plugin = if children.is_null() {
            std::ptr::null_mut()
        } else {
            send!(children, "firstObject"; Id)
        };
        if !plugin.is_null() {
            // The extension may hand out the same controller again next time.
            send!(plugin, "willMoveToParentViewController:", std::ptr::null_mut() => Id; ());
            let inner = send!(plugin, "view"; Id);
            if !inner.is_null() {
                send!(inner, "removeFromSuperview"; ());
            }
            send!(plugin, "removeFromParentViewController"; ());
        }
    }
    send!(shown, "release"; ());
}

/// Runs `closed` on the main thread once the window was closed ("Done"). Looks four times a
/// second from a thread of its own; stops when `closed` ran.
pub fn watch(shown: usize, closed: impl FnOnce() + Send + 'static) {
    let _ = std::thread::Builder::new()
        .name("plugin-window".into())
        .spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            match thread::call(move || unsafe { visible(shown as Id) }) {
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
