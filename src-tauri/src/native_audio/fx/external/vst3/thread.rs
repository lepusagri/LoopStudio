//! The thread every VST3 call except `process` runs on: creating, states, plugin windows and
//! freeing. Plugins expect these calls on one "UI thread"; on Windows it pumps messages, so
//! plugin windows live on it as well. Tauri's main thread is never waited for, so nothing here
//! can wait on the interface.

use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread::ThreadId;

type Task = Box<dyn FnOnce() + Send>;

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
pub fn post(task: impl FnOnce() + Send + 'static) {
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

/// Runs `task` on the host thread and waits for its result (at once when called there).
pub fn call<R: Send + 'static>(task: impl FnOnce() -> R + Send + 'static) -> R {
    if std::thread::current().id() == host().id {
        return task();
    }
    let (send, receive) = channel();
    post(move || {
        let _ = send.send(task());
    });
    receive
        .recv()
        .expect("the VST3 host thread ended while a call was waiting")
}
