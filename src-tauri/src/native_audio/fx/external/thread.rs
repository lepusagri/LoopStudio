//! The thread every plugin call except `process` runs on: creating, states, plugin windows and
//! freeing. Plugins expect these calls on one "UI thread".
//!
//! Windows and Linux: a thread of its own; on Windows it pumps messages, so plugin windows live
//! on it as well. Tauri's main thread is never waited for there.
//!
//! macOS and iOS: the main thread, because Cocoa windows and the plugins' own message handling only work
//! there. A call from another thread waits for it at most [`MAC_WAIT`]; a main thread that is
//! busy for longer (e.g. waiting for a lock the caller holds) turns into an error, not a hang.

use std::sync::mpsc::{channel, Receiver};

type Task = Box<dyn FnOnce() + Send>;

#[cfg(not(target_vendor = "apple"))]
mod own {
    use super::*;
    use std::sync::mpsc::Sender;
    use std::sync::{Mutex, OnceLock};
    use std::thread::ThreadId;

    struct Host {
        tasks: Mutex<Sender<Task>>,
        id: ThreadId,
        #[cfg(windows)]
        native_id: u32,
    }

    static HOST: OnceLock<Host> = OnceLock::new();

    fn host() -> &'static Host {
        HOST.get_or_init(|| {
            let (tasks, inbox) = channel::<Task>();
            let (ready, started) = channel();
            let handle = std::thread::Builder::new()
                .name("vst3-host".into())
                .spawn(move || {
                    #[cfg(windows)]
                    let native_id = unsafe {
                        use windows_sys::Win32::System::Com::{
                            CoInitializeEx, COINIT_APARTMENTTHREADED,
                        };
                        CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
                        windows_sys::Win32::System::Threading::GetCurrentThreadId()
                    };
                    #[cfg(windows)]
                    let _ = ready.send(native_id);
                    #[cfg(not(windows))]
                    let _ = ready.send(0u32);
                    run(inbox);
                })
                .expect("vst3 host thread");
            let _native = started.recv().unwrap_or(0);
            Host {
                tasks: Mutex::new(tasks),
                id: handle.thread().id(),
                #[cfg(windows)]
                native_id: _native,
            }
        })
    }

    #[cfg(not(windows))]
    fn run(inbox: Receiver<Task>) {
        while let Ok(task) = inbox.recv() {
            task();
        }
    }

    /// Windows: runs tasks and pumps the messages of the plugin windows in between.
    #[cfg(windows)]
    fn run(inbox: Receiver<Task>) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            DispatchMessageW, MsgWaitForMultipleObjects, PeekMessageW, TranslateMessage, MSG,
            PM_REMOVE, QS_ALLINPUT,
        };
        loop {
            loop {
                match inbox.try_recv() {
                    Ok(task) => task(),
                    Err(std::sync::mpsc::TryRecvError::Empty) => break,
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => return,
                }
            }
            unsafe {
                let mut msg: MSG = std::mem::zeroed();
                while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                // A posted task wakes the thread at once (see `post`); timers of plugin windows
                // arrive as messages.
                MsgWaitForMultipleObjects(0, std::ptr::null(), 0, 50, QS_ALLINPUT);
            }
        }
    }

    /// Queues `task` on the host thread without waiting.
    pub(super) fn post_task(task: impl FnOnce() + Send + 'static) {
        let host = host();
        if let Ok(tasks) = host.tasks.lock() {
            let _ = tasks.send(Box::new(task));
        }
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_NULL};
            PostThreadMessageW(host.native_id, WM_NULL, 0, 0);
        }
    }

    pub(super) fn here() -> bool {
        std::thread::current().id() == host().id
    }

    pub(super) fn wait<R>(receive: Receiver<R>) -> Result<R, String> {
        receive
            .recv()
            .map_err(|_| "the plugin host thread ended".to_string())
    }
}

#[cfg(not(target_vendor = "apple"))]
use own::{here, post_task, wait};

#[cfg(target_vendor = "apple")]
mod main_queue {
    use super::*;
    use std::ffi::c_void;

    /// How long a call from another thread waits for the main thread.
    pub const MAC_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

    #[repr(C)]
    pub struct DispatchQueue {
        _private: [u8; 0],
    }

    extern "C" {
        static _dispatch_main_q: DispatchQueue;
        fn dispatch_async_f(
            queue: *const DispatchQueue,
            context: *mut c_void,
            work: extern "C" fn(*mut c_void),
        );
        fn dispatch_time(when: u64, delta: i64) -> u64;
        fn dispatch_after_f(
            when: u64,
            queue: *const DispatchQueue,
            context: *mut c_void,
            work: extern "C" fn(*mut c_void),
        );
        fn pthread_main_np() -> i32;
    }

    extern "C" fn run(context: *mut c_void) {
        let task = unsafe { Box::from_raw(context as *mut Task) };
        task();
    }

    pub(super) fn post_task(task: impl FnOnce() + Send + 'static) {
        let task: Box<Task> = Box::new(Box::new(task));
        unsafe { dispatch_async_f(&_dispatch_main_q, Box::into_raw(task) as *mut c_void, run) };
    }

    /// Queues `task` on the main thread once `delay` has passed.
    pub(super) fn post_task_later(
        delay: std::time::Duration,
        task: impl FnOnce() + Send + 'static,
    ) {
        let task: Box<Task> = Box::new(Box::new(task));
        let nanos = i64::try_from(delay.as_nanos()).unwrap_or(i64::MAX);
        unsafe {
            // 0 is DISPATCH_TIME_NOW.
            let when = dispatch_time(0, nanos);
            dispatch_after_f(
                when,
                &_dispatch_main_q,
                Box::into_raw(task) as *mut c_void,
                run,
            );
        }
    }

    pub(super) fn here() -> bool {
        unsafe { pthread_main_np() != 0 }
    }

    pub(super) fn wait<R>(receive: Receiver<R>) -> Result<R, String> {
        receive.recv_timeout(MAC_WAIT).map_err(|_| {
            crate::tr!(
                "The plugin host did not answer (the app's main thread is busy)",
                "Der Plugin-Host antwortet nicht (der Hauptthread der App ist beschäftigt)"
            )
            .to_string()
        })
    }
}

#[cfg(target_vendor = "apple")]
use main_queue::{here, post_task, wait};

/// Queues `task` on the host thread without waiting.
pub fn post(task: impl FnOnce() + Send + 'static) {
    post_task(task);
}

/// Queues `task` on the host thread (the main thread) once `delay` has passed, without waiting.
/// Lets a plugin finish the messages it queued on the main run loop before it goes away.
#[cfg(target_vendor = "apple")]
pub fn post_later(delay: std::time::Duration, task: impl FnOnce() + Send + 'static) {
    main_queue::post_task_later(delay, task);
}

/// Runs `task` on the host thread and waits for its result (at once when called there).
pub fn call<R: Send + 'static>(task: impl FnOnce() -> R + Send + 'static) -> Result<R, String> {
    if here() {
        return Ok(task());
    }
    let (send, receive) = channel();
    post_task(move || {
        let _ = send.send(task());
    });
    wait(receive)
}

/// Whether this is the host thread.
#[allow(dead_code)]
pub fn on_host() -> bool {
    here()
}
