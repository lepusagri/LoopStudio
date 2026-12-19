//! A plugin's own window on Windows. It lives on the host thread, which pumps its messages.

use super::com::Shared;
use super::{thread, Instance};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use vst3::Steinberg::Vst::IEditControllerTrait;
use vst3::Steinberg::*;
use vst3::{Class, ComPtr, ComWrapper};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

struct Frame {
    window: Cell<HWND>,
}

impl Class for Frame {
    type Interfaces = (IPlugFrame,);
}

fn style(resizable: bool) -> u32 {
    let mut style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    if resizable {
        style |= WS_THICKFRAME;
    }
    style
}

/// Sizes `window` so that its inside is `width` × `height`.
unsafe fn fit(window: HWND, width: i32, height: i32) {
    let style = GetWindowLongPtrW(window, GWL_STYLE) as u32;
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: width,
        bottom: height,
    };
    AdjustWindowRectEx(&mut rect, style, 0, 0);
    SetWindowPos(
        window,
        std::ptr::null_mut(),
        0,
        0,
        rect.right - rect.left,
        rect.bottom - rect.top,
        SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
    );
}

impl IPlugFrameTrait for Frame {
    unsafe fn resizeView(&self, view: *mut IPlugView, size: *mut ViewRect) -> tresult {
        if view.is_null() || size.is_null() {
            return kInvalidArgument;
        }
        let r = &*size;
        fit(self.window.get(), r.right - r.left, r.bottom - r.top);
        if let Some(view) = vst3::ComRef::from_raw(view) {
            view.onSize(size);
        }
        kResultOk
    }
}

struct Open {
    view: ComPtr<IPlugView>,
    frame: ComWrapper<Frame>,
    instance: Arc<Instance>,
    closed: Option<Box<dyn FnOnce() + Send>>,
    /// Inside the view's `onSize`, so that our own resize does not call it again.
    sizing: bool,
}

thread_local! {
    static OPEN: RefCell<HashMap<usize, Open>> = RefCell::new(HashMap::new());
}

const CLASS: &str = "LoopStudioPluginWindow";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn register() {
    thread_local!(static DONE: Cell<bool> = const { Cell::new(false) });
    if DONE.with(|d| d.replace(true)) {
        return;
    }
    let name = wide(CLASS);
    let class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: CS_HREDRAW | CS_VREDRAW,
        lpfnWndProc: Some(procedure),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: GetModuleHandleW(std::ptr::null()),
        hIcon: std::ptr::null_mut(),
        hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
        hbrBackground: std::ptr::null_mut(),
        lpszMenuName: std::ptr::null(),
        lpszClassName: name.as_ptr(),
        hIconSm: std::ptr::null_mut(),
    };
    RegisterClassExW(&class);
}

unsafe fn close(window: HWND) {
    let open = OPEN.with(|o| o.borrow_mut().remove(&(window as usize)));
    if let Some(mut open) = open {
        open.view.setFrame(std::ptr::null_mut());
        open.view.removed();
        open.instance.editing.store(false, Ordering::Relaxed);
        DestroyWindow(window);
        let closed = open.closed.take();
        drop(open);
        if let Some(closed) = closed {
            closed();
        }
    } else {
        DestroyWindow(window);
    }
}

unsafe extern "system" fn procedure(
    window: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CLOSE => {
            close(window);
            0
        }
        WM_SIZE => {
            let view = OPEN.with(|o| {
                let mut o = o.borrow_mut();
                let open = o.get_mut(&(window as usize))?;
                if open.sizing {
                    return None;
                }
                open.sizing = true;
                Some(Clone::clone(&open.view))
            });
            if let Some(view) = view {
                let mut rect: RECT = std::mem::zeroed();
                GetClientRect(window, &mut rect);
                let mut size = ViewRect {
                    left: 0,
                    top: 0,
                    right: rect.right,
                    bottom: rect.bottom,
                };
                if view.canResize() == kResultTrue {
                    view.onSize(&mut size);
                }
                OPEN.with(|o| {
                    if let Some(open) = o.borrow_mut().get_mut(&(window as usize)) {
                        open.sizing = false;
                    }
                });
            }
            0
        }
        _ => DefWindowProcW(window, msg, wparam, lparam),
    }
}

/// Opens the window of `instance`, owned by the window `owner` (0: none). `closed` runs on the
/// host thread when the window closes. Returns false when the plugin has no window or one is
/// open already (that one comes to the front).
pub fn open(
    instance: Arc<Instance>,
    owner: isize,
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
                ShowWindow(w as HWND, SW_RESTORE);
                SetForegroundWindow(w as HWND);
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
        if view.isPlatformTypeSupported(kPlatformTypeHWND) != kResultTrue {
            return Ok(false);
        }
        register();
        let mut size: ViewRect = std::mem::zeroed();
        view.getSize(&mut size);
        let (width, height) = (
            (size.right - size.left).max(100),
            (size.bottom - size.top).max(60),
        );
        let resizable = view.canResize() == kResultTrue;
        let title = wide(&instance.name);
        let class = wide(CLASS);
        let window = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class.as_ptr(),
            title.as_ptr(),
            style(resizable),
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            width,
            height,
            owner as HWND,
            std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()),
            std::ptr::null(),
        );
        if window.is_null() {
            return Err("CreateWindowExW".into());
        }
        fit(window, width, height);
        let frame = ComWrapper::new(Frame {
            window: Cell::new(window),
        });
        view.setFrame(super::com::raw::<_, IPlugFrame>(&frame));
        OPEN.with(|o| {
            o.borrow_mut().insert(
                window as usize,
                Open {
                    view: Clone::clone(&view),
                    frame,
                    instance: instance.clone(),
                    closed: Some(closed),
                    sizing: true,
                },
            )
        });
        if view.attached(window as *mut c_void, kPlatformTypeHWND) != kResultOk {
            OPEN.with(|o| o.borrow_mut().remove(&(window as usize)));
            DestroyWindow(window);
            return Ok(false);
        }
        OPEN.with(|o| {
            if let Some(open) = o.borrow_mut().get_mut(&(window as usize)) {
                open.sizing = false;
                let _ = &open.frame;
            }
        });
        instance.editing.store(true, Ordering::Relaxed);
        ShowWindow(window, SW_SHOW);
        SetForegroundWindow(window);
        Ok(true)
    })?
}

/// Closes every plugin window (when the app ends).
#[allow(dead_code)]
pub fn close_all() {
    let _ = thread::call(|| unsafe {
        let windows: Vec<usize> = OPEN.with(|o| o.borrow().keys().copied().collect());
        for w in windows {
            close(w as HWND);
        }
    });
}
