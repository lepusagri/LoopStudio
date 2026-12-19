//! A VST3 plugin's own window on the Mac: its view in an `NSWindow` (see `../mac_window.rs`),
//! on the main thread.

use super::com::{raw, Shared};
use super::{thread, Instance};
use crate::native_audio::fx::external::mac_window::{self, Id};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use vst3::Steinberg::Vst::IEditControllerTrait;
use vst3::Steinberg::*;
use vst3::{Class, ComPtr, ComWrapper};

struct Frame {
    window: Cell<usize>,
}

impl Class for Frame {
    type Interfaces = (IPlugFrame,);
}

impl IPlugFrameTrait for Frame {
    unsafe fn resizeView(&self, view: *mut IPlugView, size: *mut ViewRect) -> tresult {
        if view.is_null() || size.is_null() {
            return kInvalidArgument;
        }
        let r = &*size;
        mac_window::resize(
            self.window.get() as Id,
            (r.right - r.left) as f64,
            (r.bottom - r.top) as f64,
        );
        if let Some(view) = vst3::ComRef::from_raw(view) {
            view.onSize(size);
        }
        kResultOk
    }
}

struct Open {
    view: ComPtr<IPlugView>,
    _frame: ComWrapper<Frame>,
    instance: Arc<Instance>,
}

thread_local! {
    static OPEN: RefCell<HashMap<usize, Open>> = RefCell::new(HashMap::new());
}

unsafe fn close(window: usize) {
    let open = OPEN.with(|o| o.borrow_mut().remove(&window));
    if let Some(open) = open {
        open.view.setFrame(std::ptr::null_mut());
        open.view.removed();
        open.instance.editing.store(false, Ordering::Relaxed);
        drop(open);
    }
    mac_window::close(window as Id);
}

/// Opens the window of `instance` in front of the window `owner` (an `NSWindow`, 0: none).
/// `closed` runs on the main thread when it closes. False when the plugin has no window or one
/// is open already (that one comes to the front).
pub fn open(
    instance: Arc<Instance>,
    owner: usize,
    closed: Box<dyn FnOnce() + Send>,
) -> Result<bool, String> {
    let instance = Shared(instance);
    thread::call(move || unsafe {
        let instance = instance.0;
        if instance.editing.load(Ordering::Relaxed) {
            let found = OPEN.with(|o| {
                o.borrow()
                    .iter()
                    .find(|(_, open)| Arc::ptr_eq(&open.instance, &instance))
                    .map(|(w, _)| *w)
            });
            if let Some(w) = found {
                mac_window::show(w as Id);
            }
            return Ok(false);
        }
        let Some(controller) = instance.controller() else {
            return Ok(false);
        };
        let Some(view) =
            ComPtr::from_raw(controller.createView(vst3::Steinberg::Vst::ViewType::kEditor))
        else {
            return Ok(false);
        };
        if view.isPlatformTypeSupported(kPlatformTypeNSView) != kResultTrue {
            return Ok(false);
        }
        let mut size: ViewRect = std::mem::zeroed();
        view.getSize(&mut size);
        let (width, height) = (
            (size.right - size.left).max(100),
            (size.bottom - size.top).max(60),
        );
        let window = mac_window::create(&instance.name, width as f64, height as f64, false, owner);
        if window.is_null() {
            return Err("NSWindow".into());
        }
        let frame = ComWrapper::new(Frame {
            window: Cell::new(window as usize),
        });
        view.setFrame(raw::<_, IPlugFrame>(&frame));
        let inside = mac_window::content(window);
        if view.attached(inside as *mut c_void, kPlatformTypeNSView) != kResultOk {
            view.setFrame(std::ptr::null_mut());
            mac_window::close(window);
            return Ok(false);
        }
        OPEN.with(|o| {
            o.borrow_mut().insert(
                window as usize,
                Open {
                    view: Clone::clone(&view),
                    _frame: frame,
                    instance: instance.clone(),
                },
            )
        });
        instance.editing.store(true, Ordering::Relaxed);
        mac_window::show(window);
        let window = window as usize;
        mac_window::watch(window, move || {
            close(window);
            closed();
        });
        Ok(true)
    })?
}
