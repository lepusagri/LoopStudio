//! Audio Units on the Mac (version 2 API, which also reaches version 3 effects through the
//! system's bridge) and Audio Unit extensions (AUv3) on the iPhone and iPad, through the same
//! bridge. See `mod.rs`.
//!
//! On iOS every unit is an app extension running in a process of its own: it is created
//! asynchronously ([`instantiate`]) and its window is a view controller it hands over
//! (`kAudioUnitProperty_RequestViewController`), shown by `ios_window.rs`.
//!
//! Like VST3, everything but `process` runs on the host thread (the main thread on the Mac):
//! creating, states, the window and freeing. `process` pulls our input through a render
//! callback and lets the unit write into our buffers, without allocating.
//!
//! A link names a unit by its type, subtype and maker (`class_id`, 24 hex digits); its state is
//! the unit's `ClassInfo` property list as a binary plist.

use super::mac_cf::{self, CFRef};
#[cfg(target_os = "macos")]
use super::mac_window::{self, send, Id, Size};
#[cfg(target_os = "ios")]
use super::{ios_window, mac_window::send, mac_window::Id};
use super::{thread, FoundPlugin, Live, PluginRef};
use crate::native_audio::fx::plugin::{ParamInfo, Plugin};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// Longest block handed to a unit; longer ones are split.
pub const MAX_BLOCK: usize = 2048;

/// Stands for every Audio Unit in the plugin list (they are not files).
pub const LIST_PATH: &str = "Audio Units";

type AudioComponent = *mut c_void;
type AudioUnit = *mut c_void;
type OSStatus = i32;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Description {
    kind: u32,
    sub_kind: u32,
    maker: u32,
    flags: u32,
    flags_mask: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct StreamFormat {
    sample_rate: f64,
    format: u32,
    flags: u32,
    bytes_per_packet: u32,
    frames_per_packet: u32,
    bytes_per_frame: u32,
    channels: u32,
    bits: u32,
    reserved: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Smpte {
    subframes: i16,
    subframe_divisor: i16,
    counter: u32,
    kind: u32,
    flags: u32,
    hours: i16,
    minutes: i16,
    seconds: i16,
    frames: i16,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct TimeStamp {
    sample_time: f64,
    host_time: u64,
    rate_scalar: f64,
    word_clock_time: u64,
    smpte: Smpte,
    flags: u32,
    reserved: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Buffer {
    channels: u32,
    size: u32,
    data: *mut c_void,
}

/// An `AudioBufferList` with room for two buffers.
#[repr(C)]
struct BufferList {
    count: u32,
    buffers: [Buffer; 2],
}

type RenderProc = unsafe extern "C" fn(
    *mut c_void,
    *mut u32,
    *const TimeStamp,
    u32,
    u32,
    *mut BufferList,
) -> OSStatus;

#[repr(C)]
struct RenderCallback {
    proc_: RenderProc,
    context: *mut c_void,
}

#[repr(C)]
struct Parameter {
    unit: AudioUnit,
    id: u32,
    scope: u32,
    element: u32,
}

#[link(name = "AudioToolbox", kind = "framework")]
extern "C" {
    fn AudioComponentFindNext(after: AudioComponent, desc: *const Description) -> AudioComponent;
    fn AudioComponentCopyName(component: AudioComponent, name: *mut CFRef) -> OSStatus;
    fn AudioComponentGetDescription(component: AudioComponent, desc: *mut Description) -> OSStatus;
    fn AudioComponentInstanceNew(component: AudioComponent, unit: *mut AudioUnit) -> OSStatus;
    #[cfg(target_os = "ios")]
    fn AudioComponentInstantiate(component: AudioComponent, options: u32, handler: *const c_void);
    fn AudioComponentInstanceDispose(unit: AudioUnit) -> OSStatus;
    fn AudioUnitInitialize(unit: AudioUnit) -> OSStatus;
    fn AudioUnitUninitialize(unit: AudioUnit) -> OSStatus;
    #[cfg(target_os = "macos")]
    fn AudioUnitGetPropertyInfo(
        unit: AudioUnit,
        id: u32,
        scope: u32,
        element: u32,
        size: *mut u32,
        writable: *mut u8,
    ) -> OSStatus;
    fn AudioUnitGetProperty(
        unit: AudioUnit,
        id: u32,
        scope: u32,
        element: u32,
        data: *mut c_void,
        size: *mut u32,
    ) -> OSStatus;
    fn AudioUnitSetProperty(
        unit: AudioUnit,
        id: u32,
        scope: u32,
        element: u32,
        data: *const c_void,
        size: u32,
    ) -> OSStatus;
    fn AudioUnitRender(
        unit: AudioUnit,
        flags: *mut u32,
        stamp: *const TimeStamp,
        bus: u32,
        frames: u32,
        data: *mut BufferList,
    ) -> OSStatus;
    fn AUParameterListenerNotify(
        listener: *mut c_void,
        object: *mut c_void,
        parameter: *const Parameter,
    ) -> OSStatus;
}

// The generic window for units without one of their own.
#[cfg(target_os = "macos")]
#[link(name = "CoreAudioKit", kind = "framework")]
extern "C" {}

/// Writes to the log when `LOOPSTUDIO_VST3_LOG` is set.
#[cfg(target_os = "macos")]
use super::vst3::log;
#[cfg(target_os = "ios")]
fn log(what: &str) {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *ON.get_or_init(|| std::env::var_os("LOOPSTUDIO_VST3_LOG").is_some()) {
        eprintln!("[au] {what}");
    }
}

const fn four(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

const TYPE_EFFECT: u32 = four(b"aufx");
const TYPE_MUSIC_EFFECT: u32 = four(b"aumf");

const PROP_CLASS_INFO: u32 = 0;
const PROP_STREAM_FORMAT: u32 = 8;
const PROP_MAX_FRAMES: u32 = 14;
const PROP_RENDER_CALLBACK: u32 = 23;
#[cfg(target_os = "macos")]
const PROP_COCOA_UI: u32 = 31;
#[cfg(target_os = "ios")]
const PROP_REQUEST_VIEW_CONTROLLER: u32 = 56;

#[cfg(target_os = "ios")]
const FLAG_ASYNC: u32 = 8;
#[cfg(target_os = "ios")]
const LOAD_OUT_OF_PROCESS: u32 = 1;
/// How long creating a unit or getting its window may take (an extension's process starts).
#[cfg(target_os = "ios")]
const IOS_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

const SCOPE_GLOBAL: u32 = 0;
const SCOPE_INPUT: u32 = 1;
const SCOPE_OUTPUT: u32 = 2;

const FORMAT_LPCM: u32 = four(b"lpcm");
/// Float, packed, one buffer per channel.
const FLAGS_FLOAT_SPLIT: u32 = 1 | 8 | 32;
const STAMP_SAMPLE_TIME_VALID: u32 = 1;
const ANY_PARAMETER: u32 = 0xFFFF_FFFF;

fn code_text(code: u32) -> String {
    format!("{code:08X}")
}

fn parse_class(text: &str) -> Option<Description> {
    if text.len() != 24 {
        return None;
    }
    let part = |i: usize| u32::from_str_radix(text.get(8 * i..8 * i + 8)?, 16).ok();
    Some(Description {
        kind: part(0)?,
        sub_kind: part(1)?,
        maker: part(2)?,
        ..Default::default()
    })
}

/// The effects among the installed Audio Units. Does not load them.
pub fn list() -> Vec<FoundPlugin> {
    let mut found = Vec::new();
    for (kind, category) in [(TYPE_EFFECT, "Fx"), (TYPE_MUSIC_EFFECT, "Fx|Music")] {
        let wanted = Description {
            kind,
            ..Default::default()
        };
        let mut component: AudioComponent = std::ptr::null_mut();
        loop {
            component = unsafe { AudioComponentFindNext(component, &wanted) };
            if component.is_null() {
                break;
            }
            let mut desc = Description::default();
            if unsafe { AudioComponentGetDescription(component, &mut desc) } != 0 {
                continue;
            }
            let mut name_ref: CFRef = std::ptr::null();
            let full = unsafe {
                if AudioComponentCopyName(component, &mut name_ref) == 0 {
                    let text = mac_cf::string(name_ref);
                    mac_cf::release(name_ref);
                    text
                } else {
                    String::new()
                }
            };
            // "Maker: Name".
            let (vendor, name) = match full.split_once(':') {
                Some((v, n)) => (v.trim().to_string(), n.trim().to_string()),
                None => (String::new(), full.trim().to_string()),
            };
            found.push(FoundPlugin {
                plugin: PluginRef {
                    format: "au".into(),
                    path: LIST_PATH.into(),
                    class_id: format!(
                        "{}{}{}",
                        code_text(desc.kind),
                        code_text(desc.sub_kind),
                        code_text(desc.maker)
                    ),
                    name,
                    vendor,
                },
                categories: category.into(),
            });
        }
    }
    found.sort_by(|a, b| {
        (a.plugin.vendor.to_lowercase(), a.plugin.name.to_lowercase())
            .cmp(&(b.plugin.vendor.to_lowercase(), b.plugin.name.to_lowercase()))
    });
    found
}

/// One running unit, shared by the chain link and an open window.
pub struct AuInstance {
    pub name: String,
    unit: usize,
    last_process: AtomicU64,
    editing: AtomicBool,
    dirty: AtomicBool,
    /// Its chain runs in a slot of the callback.
    placed: AtomicBool,
    /// The open window and the state when it opened (host thread).
    window: Mutex<Option<(usize, Vec<u8>)>>,
}

/// How long a unit lives on after its last user let go of it. JUCE plugins (Neural DSP and
/// others) queue messages on the main run loop, e.g. from their last audio block or their
/// window; disposing the unit at once let such a message hit a deleted object (crash on the main
/// thread in the plugin, issue #19). Uninitialised at once, disposed after this.
const DISPOSE_DELAY: std::time::Duration = std::time::Duration::from_secs(2);

impl Drop for AuInstance {
    fn drop(&mut self) {
        let unit = self.unit;
        let name = self.name.clone();
        log(&format!("au free {name} (disposed in {DISPOSE_DELAY:?})"));
        thread::post(move || unsafe {
            AudioUnitUninitialize(unit as AudioUnit);
        });
        thread::post_later(DISPOSE_DELAY, move || unsafe {
            log(&format!("au dispose {name}"));
            AudioComponentInstanceDispose(unit as AudioUnit);
        });
    }
}

/// The unit's state. Host thread only.
unsafe fn read_state(unit: AudioUnit) -> Result<Vec<u8>, String> {
    let mut list: CFRef = std::ptr::null();
    let mut size = std::mem::size_of::<CFRef>() as u32;
    let status = AudioUnitGetProperty(
        unit,
        PROP_CLASS_INFO,
        SCOPE_GLOBAL,
        0,
        &mut list as *mut CFRef as *mut c_void,
        &mut size,
    );
    if status != 0 {
        return Err(format!("ClassInfo ({status})"));
    }
    let bytes = mac_cf::plist_bytes(list);
    mac_cf::release(list);
    bytes.ok_or_else(|| "ClassInfo".to_string())
}

/// Gives the unit `state`. Host thread only.
unsafe fn write_state(unit: AudioUnit, state: &[u8]) -> Result<(), String> {
    let list = mac_cf::plist_from(state).ok_or("state")?;
    let status = AudioUnitSetProperty(
        unit,
        PROP_CLASS_INFO,
        SCOPE_GLOBAL,
        0,
        &list as *const CFRef as *const c_void,
        std::mem::size_of::<CFRef>() as u32,
    );
    mac_cf::release(list);
    if status != 0 {
        return Err(format!("ClassInfo ({status})"));
    }
    // Tells the unit's window (and anyone listening) that every value may have changed.
    let any = Parameter {
        unit,
        id: ANY_PARAMETER,
        scope: SCOPE_GLOBAL,
        element: 0,
    };
    AUParameterListenerNotify(std::ptr::null_mut(), std::ptr::null_mut(), &any);
    Ok(())
}

/// The unit's own view, or the generic one. Host thread only.
#[cfg(target_os = "macos")]
unsafe fn make_view(unit: AudioUnit) -> Id {
    let mut view: Id = std::ptr::null_mut();
    let mut size = 0u32;
    let mut writable = 0u8;
    let pointer = std::mem::size_of::<CFRef>() as u32;
    if AudioUnitGetPropertyInfo(
        unit,
        PROP_COCOA_UI,
        SCOPE_GLOBAL,
        0,
        &mut size,
        &mut writable,
    ) == 0
        && size >= 2 * pointer
    {
        // AudioUnitCocoaViewInfo: the bundle's URL, then the names of its view factories.
        let mut info = vec![std::ptr::null::<c_void>(); (size / pointer) as usize];
        if AudioUnitGetProperty(
            unit,
            PROP_COCOA_UI,
            SCOPE_GLOBAL,
            0,
            info.as_mut_ptr() as *mut c_void,
            &mut size,
        ) == 0
        {
            let url = info[0];
            let names = &info[1..(size / pointer) as usize];
            let bundle = if url.is_null() {
                std::ptr::null_mut()
            } else {
                send!(mac_window::class("NSBundle"), "bundleWithURL:", url as Id => Id; Id)
            };
            if !bundle.is_null() && !names.is_empty() && !names[0].is_null() {
                let factory_class = send!(bundle, "classNamed:", names[0] as Id => Id; Id);
                if !factory_class.is_null() {
                    let factory = send!(factory_class, "alloc"; Id);
                    let factory = send!(factory, "init"; Id);
                    if !factory.is_null() {
                        view = send!(
                            factory,
                            "uiViewForAudioUnit:withSize:",
                            unit => AudioUnit,
                            Size { width: 600.0, height: 400.0 } => Size;
                            Id
                        );
                        send!(factory, "release"; ());
                    }
                }
            }
            mac_cf::release(url);
            for name in names {
                mac_cf::release(*name);
            }
        }
    }
    if view.is_null() {
        let generic = mac_window::class("AUGenericView");
        if !generic.is_null() {
            let v = send!(generic, "alloc"; Id);
            let v = send!(v, "initWithAudioUnit:", unit => AudioUnit; Id);
            if !v.is_null() {
                view = send!(v, "autorelease"; Id);
            }
        }
    }
    view
}

/// Closes the window of `instance` (host thread): notes whether something changed.
unsafe fn close_window(instance: &AuInstance) {
    let open = instance.window.lock().ok().and_then(|mut w| w.take());
    if let Some((window, before)) = open {
        if let Ok(now) = read_state(instance.unit as AudioUnit) {
            if now != before {
                instance.dirty.store(true, Ordering::Relaxed);
            }
        }
        #[cfg(target_os = "macos")]
        mac_window::close(window as Id);
        #[cfg(target_os = "ios")]
        ios_window::close(window as Id);
    }
    instance.editing.store(false, Ordering::Relaxed);
}

impl Live for AuInstance {
    fn editing(&self) -> bool {
        self.editing.load(Ordering::Relaxed)
    }

    fn last_process(&self) -> u64 {
        self.last_process.load(Ordering::Relaxed)
    }

    fn in_slot(&self) -> bool {
        self.placed.load(Ordering::Relaxed)
    }

    fn state(self: Arc<Self>) -> Result<Vec<u8>, String> {
        thread::call(move || unsafe { read_state(self.unit as AudioUnit) })?
    }

    fn take_dirty(&self) -> bool {
        self.dirty.swap(false, Ordering::Relaxed)
    }

    #[cfg(target_os = "ios")]
    fn open_window(
        self: Arc<Self>,
        _owner: usize,
        closed: Box<dyn FnOnce() + Send>,
    ) -> Result<bool, String> {
        let open = self.window.lock().ok().and_then(|w| w.clone()).is_some();
        if open {
            return Ok(false);
        }
        let Some(controller) = request_view_controller(self.unit)? else {
            return Ok(false);
        };
        let me = self.clone();
        let shown = thread::call(move || unsafe {
            let before = read_state(me.unit as AudioUnit).unwrap_or_default();
            let shown = ios_window::present(controller as Id, &me.name)? as usize;
            if let Ok(mut w) = me.window.lock() {
                *w = Some((shown, before));
            }
            me.editing.store(true, Ordering::Relaxed);
            Ok::<usize, String>(shown)
        })??;
        let me = self.clone();
        ios_window::watch(shown, move || {
            unsafe { close_window(&me) };
            closed();
        });
        Ok(true)
    }

    #[cfg(target_os = "macos")]
    fn open_window(
        self: Arc<Self>,
        owner: usize,
        closed: Box<dyn FnOnce() + Send>,
    ) -> Result<bool, String> {
        thread::call(move || unsafe {
            if let Some((window, _)) = self.window.lock().ok().and_then(|w| w.clone()) {
                mac_window::show(window as Id);
                return Ok(false);
            }
            let unit = self.unit as AudioUnit;
            let view = make_view(unit);
            if view.is_null() {
                return Ok(false);
            }
            let size = mac_window::view_size(view);
            let window = mac_window::create(
                &self.name,
                size.width.max(200.0),
                size.height.max(100.0),
                false,
                owner,
            );
            if window.is_null() {
                return Err("NSWindow".into());
            }
            mac_window::set_content(window, view);
            let before = read_state(unit).unwrap_or_default();
            if let Ok(mut w) = self.window.lock() {
                *w = Some((window as usize, before));
            }
            self.editing.store(true, Ordering::Relaxed);
            mac_window::show(window);
            let me = self.clone();
            mac_window::watch(window as usize, move || {
                close_window(&me);
                closed();
            });
            Ok(true)
        })?
    }
}

/// Creates the unit described by `desc` (iOS). Extensions are created asynchronously, out of
/// process; this waits for that on the calling thread, which must not be the main thread (the
/// system may need it to finish). Returns the unit's address.
#[cfg(target_os = "ios")]
fn instantiate(desc: &Description, name: &str) -> Result<usize, String> {
    let component = unsafe { AudioComponentFindNext(std::ptr::null_mut(), desc) };
    if component.is_null() {
        return Err(crate::trf!(
            "{} is not installed",
            "{} ist nicht installiert",
            name
        ));
    }
    let mut full = Description::default();
    unsafe { AudioComponentGetDescription(component, &mut full) };
    let synchronous = full.flags & FLAG_ASYNC == 0;
    if synchronous || thread::on_host() {
        let mut unit: AudioUnit = std::ptr::null_mut();
        let status = unsafe { AudioComponentInstanceNew(component, &mut unit) };
        if status != 0 || unit.is_null() {
            return Err(format!("{name}: AudioComponentInstanceNew ({status})"));
        }
        return Ok(unit as usize);
    }
    let (send, receive) = std::sync::mpsc::channel::<Result<usize, i32>>();
    let send = Mutex::new(Some(send));
    let handler: block2::RcBlock<dyn Fn(*mut c_void, i32)> =
        block2::RcBlock::new(move |unit: *mut c_void, status: i32| {
            let answer = if status == 0 && !unit.is_null() {
                Ok(unit as usize)
            } else {
                Err(status)
            };
            let sender = send.lock().ok().and_then(|mut s| s.take());
            let delivered = sender.is_some_and(|s| s.send(answer).is_ok());
            // Too late (the caller gave up): nobody will free it otherwise.
            if !delivered && status == 0 && !unit.is_null() {
                unsafe { AudioComponentInstanceDispose(unit) };
            }
        });
    log(&format!("au instantiate {name} (out of process)"));
    unsafe {
        AudioComponentInstantiate(
            component,
            LOAD_OUT_OF_PROCESS,
            &*handler as *const _ as *const c_void,
        )
    };
    match receive.recv_timeout(IOS_WAIT) {
        Ok(Ok(unit)) => Ok(unit),
        Ok(Err(status)) => Err(format!("{name}: AudioComponentInstantiate ({status})")),
        Err(_) => Err(crate::trf!(
            "{} did not start in time",
            "{} ist nicht rechtzeitig gestartet",
            name
        )),
    }
}

/// The view controller of an extension (iOS), retained for the caller; None: it has none.
/// Waits on the calling thread, which must not be the main thread.
#[cfg(target_os = "ios")]
fn request_view_controller(unit: usize) -> Result<Option<usize>, String> {
    if thread::on_host() {
        return Err("plugin window requested on the main thread".into());
    }
    let (send, receive) = std::sync::mpsc::channel::<usize>();
    let send = Mutex::new(Some(send));
    let handler: block2::RcBlock<dyn Fn(*mut c_void)> =
        block2::RcBlock::new(move |controller: *mut c_void| {
            let held = if controller.is_null() {
                0
            } else {
                unsafe { send!(controller as Id, "retain"; Id) as usize }
            };
            let sender = send.lock().ok().and_then(|mut s| s.take());
            let delivered = sender.is_some_and(|s| s.send(held).is_ok());
            if !delivered && held != 0 {
                unsafe { send!(held as Id, "release"; ()) };
            }
        });
    let block: *const c_void = &*handler as *const _ as *const c_void;
    let status = unsafe {
        AudioUnitSetProperty(
            unit as AudioUnit,
            PROP_REQUEST_VIEW_CONTROLLER,
            SCOPE_GLOBAL,
            0,
            &block as *const *const c_void as *const c_void,
            std::mem::size_of::<*const c_void>() as u32,
        )
    };
    if status != 0 {
        log(&format!("au request view controller: {status}"));
        return Ok(None);
    }
    match receive.recv_timeout(IOS_WAIT) {
        Ok(0) => Ok(None),
        Ok(controller) => Ok(Some(controller)),
        Err(_) => Err(crate::tr!(
            "The plugin did not show its window in time",
            "Das Plugin hat sein Fenster nicht rechtzeitig gezeigt"
        )
        .to_string()),
    }
}

/// What the render callback hands the unit: our input, already filled.
struct Feed {
    input: [Vec<f32>; 2],
    frames: usize,
}

unsafe extern "C" fn feed_input(
    context: *mut c_void,
    _flags: *mut u32,
    _stamp: *const TimeStamp,
    _bus: u32,
    frames: u32,
    data: *mut BufferList,
) -> OSStatus {
    let feed = &*(context as *const Feed);
    let n = (frames as usize).min(feed.frames);
    let count = (*data).count as usize;
    let buffers = std::ptr::addr_of_mut!((*data).buffers) as *mut Buffer;
    for i in 0..count {
        let buffer = &mut *buffers.add(i);
        let source = &feed.input[i.min(1)];
        if buffer.data.is_null() {
            buffer.data = source.as_ptr() as *mut c_void;
            buffer.size = (n * 4) as u32;
        } else {
            let room = (buffer.size as usize / 4).min(n);
            std::ptr::copy_nonoverlapping(source.as_ptr(), buffer.data as *mut f32, room);
        }
    }
    0
}

/// An Audio Unit as a link of the chain.
pub struct AuPlugin {
    instance: Arc<AuInstance>,
    feed: *mut Feed,
    output: [Vec<f32>; 2],
    list: BufferList,
    stamp: TimeStamp,
    ins: usize,
    outs: usize,
    active: bool,
}

// The raw pointers belong to this link alone.
unsafe impl Send for AuPlugin {}

impl AuPlugin {
    /// Creates the unit and gives it `state` (empty: its defaults). Waits for the host thread.
    pub fn create(plugin: &PluginRef, state: &[u8]) -> Result<Self, String> {
        let desc = parse_class(&plugin.class_id).ok_or("class id")?;
        let name = plugin.name.clone();
        let state = state.to_vec();
        #[cfg(target_os = "ios")]
        let unit = {
            let unit = instantiate(&desc, &name)?;
            if !state.is_empty() {
                let restored =
                    thread::call(move || unsafe { write_state(unit as AudioUnit, &state) });
                if let Err(e) = restored.and_then(|r| r) {
                    eprintln!("[au] {name}: state not restored: {e}");
                }
            }
            unit
        };
        #[cfg(target_os = "macos")]
        let unit = thread::call(move || unsafe {
            let component = AudioComponentFindNext(std::ptr::null_mut(), &desc);
            if component.is_null() {
                return Err(crate::trf!(
                    "{} is not installed",
                    "{} ist nicht installiert",
                    name
                ));
            }
            let mut unit: AudioUnit = std::ptr::null_mut();
            let status = AudioComponentInstanceNew(component, &mut unit);
            if status != 0 || unit.is_null() {
                return Err(format!("{name}: AudioComponentInstanceNew ({status})"));
            }
            if !state.is_empty() {
                if let Err(e) = write_state(unit, &state) {
                    eprintln!("[au] {name}: state not restored: {e}");
                }
            }
            Ok(unit as usize)
        })??;
        let feed = Box::into_raw(Box::new(Feed {
            input: [vec![0.0; MAX_BLOCK], vec![0.0; MAX_BLOCK]],
            frames: 0,
        }));
        let empty = Buffer {
            channels: 1,
            size: 0,
            data: std::ptr::null_mut(),
        };
        Ok(Self {
            instance: Arc::new(AuInstance {
                name: plugin.name.clone(),
                unit,
                last_process: AtomicU64::new(0),
                editing: AtomicBool::new(false),
                dirty: AtomicBool::new(false),
                placed: AtomicBool::new(false),
                window: Mutex::new(None),
            }),
            feed,
            output: [vec![0.0; MAX_BLOCK], vec![0.0; MAX_BLOCK]],
            list: BufferList {
                count: 2,
                buffers: [empty, empty],
            },
            stamp: TimeStamp::default(),
            ins: 2,
            outs: 2,
            active: false,
        })
    }

    pub fn instance(&self) -> &Arc<AuInstance> {
        &self.instance
    }

    fn run_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        let n = left.len();
        unsafe {
            let feed = &mut *self.feed;
            feed.frames = n;
            if self.ins >= 2 {
                feed.input[0][..n].copy_from_slice(left);
                feed.input[1][..n].copy_from_slice(right);
            } else {
                for i in 0..n {
                    feed.input[0][i] = 0.5 * (left[i] + right[i]);
                }
            }
        }
        self.list.count = self.outs as u32;
        for i in 0..self.outs {
            self.list.buffers[i] = Buffer {
                channels: 1,
                size: (n * 4) as u32,
                data: self.output[i].as_mut_ptr() as *mut c_void,
            };
        }
        self.stamp.flags = STAMP_SAMPLE_TIME_VALID;
        let mut flags = 0u32;
        let status = unsafe {
            AudioUnitRender(
                self.instance.unit as AudioUnit,
                &mut flags,
                &self.stamp,
                0,
                n as u32,
                &mut self.list,
            )
        };
        self.stamp.sample_time += n as f64;
        if status != 0 {
            return;
        }
        // The unit may have pointed the buffers at its own memory.
        unsafe {
            let first = self.list.buffers[0].data as *const f32;
            if first.is_null() {
                return;
            }
            left.copy_from_slice(std::slice::from_raw_parts(first, n));
            let second = if self.outs >= 2 {
                self.list.buffers[1].data as *const f32
            } else {
                first
            };
            if !second.is_null() {
                right.copy_from_slice(std::slice::from_raw_parts(second, n));
            }
        }
    }
}

impl Drop for AuPlugin {
    fn drop(&mut self) {
        let feed = self.feed as usize;
        let unit = self.instance.unit;
        // Only this link renders; once the unit stops, the feed can go (an open window may
        // keep the unit itself a while longer).
        thread::post(move || unsafe {
            AudioUnitUninitialize(unit as AudioUnit);
            drop(Box::from_raw(feed as *mut Feed));
        });
    }
}

impl Plugin for AuPlugin {
    fn placed(&self) {
        self.instance.placed.store(true, Ordering::Relaxed);
    }

    fn kind(&self) -> &'static str {
        "au"
    }

    /// A unit always gets and gives both sides (a mono one gets them mixed).
    fn stereo(&self) -> bool {
        true
    }

    fn params(&self) -> &'static [ParamInfo] {
        &[]
    }

    fn set_param(&mut self, _id: &str, _value: f64) {}

    fn param(&self, _id: &str) -> Option<f64> {
        None
    }

    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.active = false;
        let unit = self.instance.unit;
        let feed = self.feed as usize;
        let (ins, outs) = thread::call(move || unsafe {
            let unit = unit as AudioUnit;
            AudioUnitUninitialize(unit);
            let frames = MAX_BLOCK as u32;
            AudioUnitSetProperty(
                unit,
                PROP_MAX_FRAMES,
                SCOPE_GLOBAL,
                0,
                &frames as *const u32 as *const c_void,
                4,
            );
            let callback = RenderCallback {
                proc_: feed_input,
                context: feed as *mut c_void,
            };
            let status = AudioUnitSetProperty(
                unit,
                PROP_RENDER_CALLBACK,
                SCOPE_INPUT,
                0,
                &callback as *const RenderCallback as *const c_void,
                std::mem::size_of::<RenderCallback>() as u32,
            );
            if status != 0 {
                return Err(format!("render callback ({status})"));
            }
            let format = |channels: u32| StreamFormat {
                sample_rate: rate as f64,
                format: FORMAT_LPCM,
                flags: FLAGS_FLOAT_SPLIT,
                bytes_per_packet: 4,
                frames_per_packet: 1,
                bytes_per_frame: 4,
                channels,
                bits: 32,
                reserved: 0,
            };
            let size = std::mem::size_of::<StreamFormat>() as u32;
            for (i, o) in [(2u32, 2u32), (1, 2), (1, 1)] {
                let fi = format(i);
                let fo = format(o);
                let ok_in = AudioUnitSetProperty(
                    unit,
                    PROP_STREAM_FORMAT,
                    SCOPE_INPUT,
                    0,
                    &fi as *const StreamFormat as *const c_void,
                    size,
                ) == 0;
                let ok_out = AudioUnitSetProperty(
                    unit,
                    PROP_STREAM_FORMAT,
                    SCOPE_OUTPUT,
                    0,
                    &fo as *const StreamFormat as *const c_void,
                    size,
                ) == 0;
                if ok_in && ok_out && AudioUnitInitialize(unit) == 0 {
                    return Ok((i as usize, o as usize));
                }
                AudioUnitUninitialize(unit);
            }
            Err(format!("{rate} Hz"))
        })?
        .map_err(|e| {
            crate::trf!(
                "{} does not start ({})",
                "{} startet nicht ({})",
                self.instance.name,
                e
            )
        })?;
        self.ins = ins;
        self.outs = outs;
        self.stamp = TimeStamp::default();
        self.active = true;
        Ok(())
    }

    fn reset(&mut self) {
        // As with VST3: tails ring out.
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        if !self.active {
            return;
        }
        self.instance
            .last_process
            .store(super::now_ms(), Ordering::Relaxed);
        let mut start = 0;
        while start < left.len() {
            let end = (start + MAX_BLOCK).min(left.len());
            let (l, r) = (&mut left[start..end], &mut right[start..end]);
            self.run_block(l, r);
            start = end;
        }
    }
}
