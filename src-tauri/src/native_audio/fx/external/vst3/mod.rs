//! VST3 plugins in the chain (Windows, Linux and macOS). See `../mod.rs`.
//!
//! A plugin is two halves: the component (the processor, which makes the sound) and the edit
//! controller (parameters and the plugin's own window). Everything but `process` happens on the
//! host thread (`thread.rs`); `process` runs in the audio callback without allocating.

// The bindings' enum types differ between Windows (i32) and the rest (u32), so a cast that is
// needed on one is a no-op on the other.
#![allow(clippy::unnecessary_cast)]

mod com;
#[cfg(windows)]
pub mod editor;
#[cfg(target_os = "macos")]
mod mac_editor;

use super::{now_ms, thread, FoundPlugin, Live, PluginRef};
use crate::native_audio::fx::plugin::{ParamInfo, Plugin};
use com::{raw, ComponentHandler, HostApplication, MemoryStream, ParamChanges, Shared};
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{ComPtr, ComWrapper, Interface};

/// With `LOOPSTUDIO_VST3_LOG` set: what the host does with plugins, and on which thread.
pub fn log(what: &str) {
    static ON: OnceLock<bool> = OnceLock::new();
    if *ON.get_or_init(|| std::env::var_os("LOOPSTUDIO_VST3_LOG").is_some()) {
        let t = std::thread::current();
        eprintln!("[vst3] {what} (thread {})", t.name().unwrap_or("?"));
    }
}

/// Longest block handed to a plugin; longer ones are split.
pub const MAX_BLOCK: usize = 2048;

/// A loaded plugin file. Never unloaded: plugins leave threads and hooks behind that crash when
/// their code goes away.
pub struct Module {
    _library: libloading::Library,
    factory: Shared<ComPtr<IPluginFactory>>,
}

static MODULES: Mutex<Option<HashMap<PathBuf, Arc<Module>>>> = Mutex::new(None);

/// The binary inside a `.vst3` bundle for this machine (or `path` itself when it is a file).
pub fn binary_of(bundle: &Path) -> PathBuf {
    if bundle.is_file() {
        return bundle.to_path_buf();
    }
    let stem = bundle
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    #[cfg(windows)]
    let (dir, file) = (
        if cfg!(target_arch = "aarch64") {
            "arm64-win"
        } else {
            "x86_64-win"
        },
        format!("{stem}.vst3"),
    );
    #[cfg(target_os = "linux")]
    let (dir, file) = (
        if cfg!(target_arch = "aarch64") {
            "aarch64-linux"
        } else {
            "x86_64-linux"
        },
        format!("{stem}.so"),
    );
    #[cfg(target_os = "macos")]
    let (dir, file) = ("MacOS", stem.clone());
    let binary = bundle.join("Contents").join(dir).join(file);
    // On the Mac the binary is named in Info.plist; it is the only file in Contents/MacOS.
    #[cfg(target_os = "macos")]
    if !binary.is_file() {
        if let Some(first) = std::fs::read_dir(bundle.join("Contents").join(dir))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .find(|p| p.is_file())
        {
            return first;
        }
    }
    binary
}

/// Loads the plugin file at `bundle` (once per process).
pub fn module(bundle: &Path) -> Result<Arc<Module>, String> {
    let key = bundle.to_path_buf();
    if let Some(m) = MODULES
        .lock()
        .ok()
        .and_then(|m| m.as_ref().and_then(|m| m.get(&key).cloned()))
    {
        return Ok(m);
    }
    let binary = binary_of(bundle);
    let fail = |e: String| {
        crate::trf!(
            "Cannot load {}: {}",
            "{} lässt sich nicht laden: {}",
            bundle.display(),
            e
        )
    };
    let library = unsafe { libloading::Library::new(&binary) }.map_err(|e| fail(e.to_string()))?;
    unsafe {
        #[cfg(windows)]
        if let Ok(init) = library.get::<unsafe extern "system" fn() -> bool>(b"InitDll\0") {
            if !init() {
                return Err(fail("InitDll".into()));
            }
        }
        #[cfg(target_os = "linux")]
        if let Ok(entry) =
            library.get::<unsafe extern "system" fn(*mut c_void) -> bool>(b"ModuleEntry\0")
        {
            // The SDK passes the dlopen handle; plugins hardly use it.
            if !entry(std::ptr::null_mut()) {
                return Err(fail("ModuleEntry".into()));
            }
        }
        #[cfg(target_os = "macos")]
        {
            // The plugin gets its bundle (CFBundleRef), kept for good like the library.
            let entry = library
                .get::<unsafe extern "C" fn(*mut c_void) -> bool>(b"bundleEntry\0")
                .or_else(|_| {
                    library.get::<unsafe extern "C" fn(*mut c_void) -> bool>(b"BundleEntry\0")
                });
            if let Ok(entry) = entry {
                let cf = super::mac_cf::bundle(bundle).ok_or_else(|| fail("CFBundle".into()))?;
                if !entry(cf as *mut c_void) {
                    return Err(fail("bundleEntry".into()));
                }
            }
        }
        let get = library
            .get::<unsafe extern "system" fn() -> *mut IPluginFactory>(b"GetPluginFactory\0")
            .map_err(|e| fail(e.to_string()))?;
        let factory = ComPtr::from_raw(get()).ok_or_else(|| fail("GetPluginFactory".into()))?;
        if let Some(f3) = factory.cast::<IPluginFactory3>() {
            f3.setHostContext(host_context());
        }
        let module = Arc::new(Module {
            _library: library,
            factory: Shared(factory),
        });
        if let Ok(mut all) = MODULES.lock() {
            all.get_or_insert_with(HashMap::new)
                .insert(key, module.clone());
        }
        Ok(module)
    }
}

fn host_context() -> *mut FUnknown {
    static HOST: OnceLock<Shared<ComWrapper<HostApplication>>> = OnceLock::new();
    raw::<_, FUnknown>(
        &HOST
            .get_or_init(|| Shared(ComWrapper::new(HostApplication)))
            .0,
    )
}

fn hex(cid: &TUID) -> String {
    cid.iter().map(|c| format!("{:02X}", *c as u8)).collect()
}

fn parse_cid(text: &str) -> Option<TUID> {
    if text.len() != 32 {
        return None;
    }
    let mut cid: TUID = [0; 16];
    for (i, c) in cid.iter_mut().enumerate() {
        *c = u8::from_str_radix(text.get(2 * i..2 * i + 2)?, 16).ok()? as _;
    }
    Some(cid)
}

/// The effects in the plugin file at `bundle`. Instruments are left out. Run it in a process of
/// its own (`--vst3-scan`): a broken plugin may crash.
pub fn scan(bundle: &Path) -> Result<Vec<FoundPlugin>, String> {
    let module = module(bundle)?;
    let factory = &module.factory.0;
    let mut vendor = String::new();
    unsafe {
        let mut info: PFactoryInfo = std::mem::zeroed();
        if factory.getFactoryInfo(&mut info) == kResultOk {
            vendor = com::read_narrow(&info.vendor);
        }
        let f2 = factory.cast::<IPluginFactory2>();
        let mut found = Vec::new();
        for i in 0..factory.countClasses() {
            let mut info: PClassInfo = std::mem::zeroed();
            if factory.getClassInfo(i, &mut info) != kResultOk {
                continue;
            }
            if com::read_narrow(&info.category) != "Audio Module Class" {
                continue;
            }
            let mut name = com::read_narrow(&info.name);
            let mut class_vendor = vendor.clone();
            let mut categories = String::new();
            if let Some(f2) = &f2 {
                let mut info2: PClassInfo2 = std::mem::zeroed();
                if f2.getClassInfo2(i, &mut info2) == kResultOk {
                    name = com::read_narrow(&info2.name);
                    categories = com::read_narrow(&info2.subCategories);
                    let v = com::read_narrow(&info2.vendor);
                    if !v.is_empty() {
                        class_vendor = v;
                    }
                }
            }
            let instrument = categories.split('|').any(|c| c == "Instrument")
                && !categories.split('|').any(|c| c == "Fx");
            if instrument {
                continue;
            }
            found.push(FoundPlugin {
                plugin: PluginRef {
                    format: "vst3".into(),
                    path: bundle.to_string_lossy().to_string(),
                    class_id: hex(&info.cid),
                    name,
                    vendor: class_vendor,
                },
                categories,
            });
        }
        Ok(found)
    }
}

/// The COM objects of one plugin. Freed on the host thread only (see [`Instance`]'s drop):
/// plugins tear down windows and timers there and crash when another thread does it.
pub struct Halves {
    component: Shared<ComPtr<IComponent>>,
    processor: Shared<ComPtr<IAudioProcessor>>,
    controller: Option<Shared<ComPtr<IEditController>>>,
    /// The controller is an object of its own (not the component itself).
    separate: bool,
    connected: Option<Shared<(ComPtr<IConnectionPoint>, ComPtr<IConnectionPoint>)>>,
    handler: Shared<ComWrapper<ComponentHandler>>,
}

/// The halves of one plugin, shared by the chain link and an open plugin window.
pub struct Instance {
    pub name: String,
    halves: std::mem::ManuallyDrop<Halves>,
    /// When `process` last ran, in milliseconds since an arbitrary start.
    pub last_process: AtomicU64,
    /// The plugin window is open.
    pub editing: AtomicBool,
    /// Its chain runs in a slot of the callback.
    placed: AtomicBool,
    _module: Arc<Module>,
}

impl std::ops::Deref for Instance {
    type Target = Halves;
    fn deref(&self) -> &Halves {
        &self.halves
    }
}

impl Halves {
    pub fn controller(&self) -> Option<&ComPtr<IEditController>> {
        self.controller.as_ref().map(|c| &c.0)
    }

    /// Every parameter's value as the controller has it. Host thread only.
    fn values(&self) -> HashMap<u32, f64> {
        let mut values = HashMap::new();
        let Some(c) = self.controller() else {
            return values;
        };
        unsafe {
            for i in 0..c.getParameterCount().max(0) {
                let mut info: ParameterInfo = std::mem::zeroed();
                if c.getParameterInfo(i, &mut info) == kResultOk {
                    values.insert(info.id as u32, c.getParamNormalized(info.id));
                }
            }
        }
        values
    }

    /// Gives the controller (and so the plugin's window) these parameter values. Host thread only.
    fn show_values(&self, params: &[(u32, f64)]) {
        if let Some(c) = self.controller() {
            for &(id, value) in params {
                unsafe { c.setParamNormalized(id as ParamID, value) };
            }
        }
    }

    /// The state of both halves, for a preset. Host thread only.
    pub fn state(&self) -> Result<Vec<u8>, String> {
        unsafe {
            let stream = MemoryStream::empty();
            if self.component.getState(raw(&stream)) != kResultOk {
                return Err("getState".into());
            }
            let component = stream.take();
            let mut controller = Vec::new();
            if let Some(c) = self.controller() {
                let stream = MemoryStream::empty();
                if c.getState(raw(&stream)) == kResultOk {
                    controller = stream.take();
                }
            }
            Ok(pack_state(&component, &controller))
        }
    }

    fn set_state(&self, state: &[u8]) -> Result<(), String> {
        let (component, controller) = unpack_state(state).ok_or("state")?;
        unsafe {
            let stream = MemoryStream::with(component.to_vec());
            if self.component.setState(raw(&stream)) != kResultOk {
                return Err("setState".into());
            }
            if let Some(c) = self.controller() {
                stream.rewind();
                c.setComponentState(raw(&stream));
                if !controller.is_empty() {
                    let stream = MemoryStream::with(controller.to_vec());
                    c.setState(raw(&stream));
                }
            }
        }
        Ok(())
    }
}

const STATE_MAGIC: &[u8; 4] = b"LSV3";

fn pack_state(component: &[u8], controller: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + component.len() + controller.len());
    out.extend_from_slice(STATE_MAGIC);
    out.extend_from_slice(&(component.len() as u32).to_le_bytes());
    out.extend_from_slice(component);
    out.extend_from_slice(controller);
    out
}

fn unpack_state(state: &[u8]) -> Option<(&[u8], &[u8])> {
    if state.len() < 8 || &state[..4] != STATE_MAGIC {
        return None;
    }
    let len = u32::from_le_bytes(state[4..8].try_into().ok()?) as usize;
    let rest = &state[8..];
    (rest.len() >= len).then(|| rest.split_at(len))
}

impl Drop for Instance {
    fn drop(&mut self) {
        // Whichever thread lets go last, the plugin is torn down on the host thread.
        let halves = Shared(unsafe { std::mem::ManuallyDrop::take(&mut self.halves) });
        log(&format!("free {}", self.name));
        thread::post(move || drop(halves));
    }
}

impl Drop for Halves {
    fn drop(&mut self) {
        unsafe {
            if let Some(pair) = &self.connected {
                pair.0 .0.disconnect(pair.0 .1.as_ptr());
                pair.0 .1.disconnect(pair.0 .0.as_ptr());
            }
            if let Some(c) = &self.controller {
                c.setComponentHandler(std::ptr::null_mut());
                if self.separate {
                    c.terminate();
                }
            }
            self.component.terminate();
        }
    }
}

fn create_instance(
    plugin: &PluginRef,
) -> Result<(Instance, rtrb::Consumer<(ParamID, ParamValue)>), String> {
    let module = module(Path::new(&plugin.path))?;
    let cid = parse_cid(&plugin.class_id).ok_or("class id")?;
    let fail = |what: &str| {
        crate::trf!(
            "{} does not start ({})",
            "{} startet nicht ({})",
            plugin.name,
            what
        )
    };
    unsafe {
        let factory = &module.factory.0;
        let mut obj: *mut c_void = std::ptr::null_mut();
        if factory.createInstance(
            cid.as_ptr(),
            IComponent::IID.as_ptr() as FIDString,
            &mut obj,
        ) != kResultOk
        {
            return Err(fail("createInstance"));
        }
        let component = ComPtr::<IComponent>::from_raw(obj as *mut IComponent)
            .ok_or_else(|| fail("component"))?;
        if component.initialize(host_context()) != kResultOk {
            return Err(fail("initialize"));
        }
        let processor = match component.cast::<IAudioProcessor>() {
            Some(p) => p,
            None => {
                component.terminate();
                return Err(fail("no audio processor"));
            }
        };
        // The controller: a class of its own, or the component itself.
        let mut separate = false;
        let mut controller = None;
        let mut controller_cid: TUID = [0; 16];
        if component.getControllerClassId(&mut controller_cid) == kResultOk {
            let mut obj: *mut c_void = std::ptr::null_mut();
            if factory.createInstance(
                controller_cid.as_ptr(),
                IEditController::IID.as_ptr() as FIDString,
                &mut obj,
            ) == kResultOk
            {
                if let Some(c) = ComPtr::<IEditController>::from_raw(obj as *mut IEditController) {
                    if c.initialize(host_context()) == kResultOk {
                        separate = true;
                        controller = Some(c);
                    }
                }
            }
        }
        if controller.is_none() {
            controller = component.cast::<IEditController>();
        }
        let (producer, consumer) = rtrb::RingBuffer::new(1024);
        let handler = ComWrapper::new(ComponentHandler {
            edits: Mutex::new(producer),
            dirty: AtomicBool::new(false),
            touched: Mutex::new(Vec::new()),
        });
        let mut connected = None;
        if let Some(c) = &controller {
            c.setComponentHandler(raw(&handler));
            if separate {
                if let (Some(a), Some(b)) = (
                    component.cast::<IConnectionPoint>(),
                    c.cast::<IConnectionPoint>(),
                ) {
                    a.connect(b.as_ptr());
                    b.connect(a.as_ptr());
                    connected = Some(Shared((a, b)));
                }
            }
            // The controller starts from the component's state.
            let stream = MemoryStream::empty();
            if component.getState(raw(&stream)) == kResultOk {
                stream.rewind();
                c.setComponentState(raw(&stream));
            }
        }
        Ok((
            Instance {
                name: plugin.name.clone(),
                halves: std::mem::ManuallyDrop::new(Halves {
                    component: Shared(component),
                    processor: Shared(processor),
                    controller: controller.map(Shared),
                    separate,
                    connected,
                    handler: Shared(handler),
                }),
                last_process: AtomicU64::new(0),
                editing: AtomicBool::new(false),
                placed: AtomicBool::new(false),
                _module: module,
            },
            consumer,
        ))
    }
}

/// A VST3 plugin as a link of a chain.
pub struct Vst3Plugin {
    instance: Arc<Instance>,
    edits: rtrb::Consumer<(ParamID, ParamValue)>,
    /// Values set from outside (scenes) for the next block; never grows past its capacity.
    pending: Vec<(ParamID, ParamValue)>,
    changes: Shared<ComWrapper<ParamChanges>>,
    context: Box<ProcessContext>,
    /// Channels of the main input and output bus (1 or 2).
    ins: usize,
    outs: usize,
    /// Every bus's channels, the main ones first; other buses get silence.
    input_buses: Vec<i32>,
    output_buses: Vec<i32>,
    input: Vec<Vec<f32>>,
    output: Vec<Vec<f32>>,
    in_pointers: Vec<*mut f32>,
    out_pointers: Vec<*mut f32>,
    in_buffers: Vec<AudioBusBuffers>,
    out_buffers: Vec<AudioBusBuffers>,
    active: bool,
}

unsafe impl Send for Vst3Plugin {}

impl Vst3Plugin {
    /// Creates the plugin and gives it `state` (bytes from [`Instance::state`]; empty: its
    /// defaults), then `params` over it (`ParamID`, normalized value: a scene's). Waits for the
    /// host thread.
    pub fn create(plugin: &PluginRef, state: &[u8], params: &[(u32, f64)]) -> Result<Self, String> {
        let plugin = plugin.clone();
        let state = state.to_vec();
        let shown = params.to_vec();
        let (instance, edits) = thread::call(move || {
            log(&format!("create {}", plugin.name));
            let (instance, edits) = create_instance(&plugin)?;
            if !state.is_empty() {
                if let Err(e) = instance.set_state(&state) {
                    eprintln!("[vst3] {}: state not restored: {e}", plugin.name);
                }
            }
            instance.show_values(&shown);
            Ok::<_, String>(Shared((Arc::new(instance), edits)))
        })??
        .0;
        let mut pending = Vec::with_capacity(com::MAX_CHANGES.max(params.len()));
        pending.extend(params.iter().map(|&(id, v)| (id as ParamID, v)));
        Ok(Self {
            instance,
            edits,
            pending,
            changes: Shared(ParamChanges::new()),
            context: Box::new(unsafe { std::mem::zeroed() }),
            ins: 2,
            outs: 2,
            input_buses: Vec::new(),
            output_buses: Vec::new(),
            input: Vec::new(),
            output: Vec::new(),
            in_pointers: Vec::new(),
            out_pointers: Vec::new(),
            in_buffers: Vec::new(),
            out_buffers: Vec::new(),
            active: false,
        })
    }

    pub fn instance(&self) -> &Arc<Instance> {
        &self.instance
    }

    fn deactivate(&mut self) {
        if !self.active {
            return;
        }
        self.active = false;
        log(&format!("deactivate {}", self.instance.name));
        let instance = self.instance.clone();
        let _ = thread::call(move || unsafe {
            instance.processor.setProcessing(0);
            instance.component.setActive(0);
        });
    }

    /// Lays out buffers after the bus setup is known. Allocates.
    fn lay_out(&mut self) {
        let channels_in: usize = self.input_buses.iter().map(|&c| c.max(0) as usize).sum();
        let channels_out: usize = self.output_buses.iter().map(|&c| c.max(0) as usize).sum();
        self.input = vec![vec![0.0; MAX_BLOCK]; channels_in];
        self.output = vec![vec![0.0; MAX_BLOCK]; channels_out];
        self.in_pointers = self.input.iter_mut().map(|b| b.as_mut_ptr()).collect();
        self.out_pointers = self.output.iter_mut().map(|b| b.as_mut_ptr()).collect();
        let mut at = 0;
        self.in_buffers = self
            .input_buses
            .iter()
            .map(|&n| {
                let mut b: AudioBusBuffers = unsafe { std::mem::zeroed() };
                b.numChannels = n;
                b.__field0.channelBuffers32 = unsafe { self.in_pointers.as_mut_ptr().add(at) };
                at += n.max(0) as usize;
                b
            })
            .collect();
        let mut at = 0;
        self.out_buffers = self
            .output_buses
            .iter()
            .map(|&n| {
                let mut b: AudioBusBuffers = unsafe { std::mem::zeroed() };
                b.numChannels = n;
                b.__field0.channelBuffers32 = unsafe { self.out_pointers.as_mut_ptr().add(at) };
                at += n.max(0) as usize;
                b
            })
            .collect();
    }

    fn run_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        let n = left.len();
        // The main input: stereo, or the two sides mixed for a mono plugin.
        if self.ins >= 2 {
            self.input[0][..n].copy_from_slice(left);
            self.input[1][..n].copy_from_slice(right);
        } else {
            for i in 0..n {
                self.input[0][i] = 0.5 * (left[i] + right[i]);
            }
        }
        self.changes.clear();
        for (id, value) in self.pending.drain(..) {
            self.changes.set(id, value);
        }
        while let Ok((id, value)) = self.edits.pop() {
            self.changes.set(id, value);
        }
        let mut data: ProcessData = unsafe { std::mem::zeroed() };
        data.processMode = ProcessModes_::kRealtime as i32;
        data.symbolicSampleSize = SymbolicSampleSizes_::kSample32 as i32;
        data.numSamples = n as i32;
        data.numInputs = self.in_buffers.len() as i32;
        data.numOutputs = self.out_buffers.len() as i32;
        data.inputs = self.in_buffers.as_mut_ptr();
        data.outputs = self.out_buffers.as_mut_ptr();
        data.inputParameterChanges = raw::<_, IParameterChanges>(&self.changes.0);
        data.processContext = &mut *self.context;
        let ok = unsafe { self.instance.processor.process(&mut data) } == kResultOk;
        self.context.projectTimeSamples += n as i64;
        self.context.continousTimeSamples += n as i64;
        if !ok {
            return;
        }
        left.copy_from_slice(&self.output[0][..n]);
        if self.outs >= 2 {
            right.copy_from_slice(&self.output[1][..n]);
        } else {
            right.copy_from_slice(&self.output[0][..n]);
        }
    }
}

impl Drop for Vst3Plugin {
    fn drop(&mut self) {
        self.deactivate();
        // The last reference to the instance frees it on the host thread (see its drop).
    }
}

/// Puts the processor's buses in order: the main ones in stereo (or mono), the rest off.
unsafe fn arrange(
    processor: &ComPtr<IAudioProcessor>,
    component: &ComPtr<IComponent>,
) -> Result<(Vec<i32>, Vec<i32>), String> {
    let audio = MediaTypes_::kAudio as MediaType;
    let input = BusDirections_::kInput as BusDirection;
    let output = BusDirections_::kOutput as BusDirection;
    let n_in = component.getBusCount(audio, input).max(0) as usize;
    let n_out = component.getBusCount(audio, output).max(0) as usize;
    if n_in == 0 || n_out == 0 {
        return Err("no audio input".into());
    }
    let current = |dir: BusDirection, count: usize| -> Vec<SpeakerArrangement> {
        (0..count)
            .map(|i| {
                let mut arr: SpeakerArrangement = 0;
                processor.getBusArrangement(dir, i as i32, &mut arr);
                arr
            })
            .collect()
    };
    let mut ins = current(input, n_in);
    let mut outs = current(output, n_out);
    let stereo = SpeakerArr::kStereo;
    let mono = SpeakerArr::kMono;
    let mut accepted = false;
    for (i, o) in [(stereo, stereo), (mono, stereo), (mono, mono)] {
        ins[0] = i;
        outs[0] = o;
        if processor.setBusArrangements(
            ins.as_mut_ptr(),
            n_in as i32,
            outs.as_mut_ptr(),
            n_out as i32,
        ) == kResultTrue
        {
            accepted = true;
            break;
        }
    }
    // A plugin that refuses all keeps its own; read back what holds.
    let _ = accepted;
    let ins = current(input, n_in);
    let outs = current(output, n_out);
    let channels = |arr: SpeakerArrangement| arr.count_ones() as i32;
    for (dir, count) in [(input, n_in), (output, n_out)] {
        for i in 0..count {
            component.activateBus(audio, dir, i as i32, (i == 0) as TBool);
        }
    }
    let events = MediaTypes_::kEvent as MediaType;
    for dir in [input, output] {
        for i in 0..component.getBusCount(events, dir) {
            component.activateBus(events, dir, i, 0);
        }
    }
    let main_in = channels(ins[0]);
    let main_out = channels(outs[0]);
    if !(1..=2).contains(&main_in) || !(1..=2).contains(&main_out) {
        return Err(format!("{main_in} in / {main_out} out channels"));
    }
    Ok((
        ins.iter()
            .enumerate()
            .map(|(i, &a)| if i == 0 { main_in } else { channels(a) })
            .collect(),
        outs.iter()
            .enumerate()
            .map(|(i, &a)| if i == 0 { main_out } else { channels(a) })
            .collect(),
    ))
}

impl Plugin for Vst3Plugin {
    fn kind(&self) -> &'static str {
        "vst3"
    }

    fn placed(&self) {
        self.instance.placed.store(true, Ordering::Relaxed);
    }

    /// A plugin always gets and gives both sides (a mono one gets them mixed).
    fn stereo(&self) -> bool {
        true
    }

    fn params(&self) -> &'static [ParamInfo] {
        &[]
    }

    fn set_param(&mut self, _id: &str, _value: f64) {}

    fn set_external(&mut self, id: u32, value: f64) {
        let id = id as ParamID;
        if let Some(entry) = self.pending.iter_mut().find(|(i, _)| *i == id) {
            entry.1 = value;
        } else if self.pending.len() < self.pending.capacity() {
            // Within the capacity: no allocation in the callback.
            self.pending.push((id, value));
        }
    }

    fn param(&self, _id: &str) -> Option<f64> {
        None
    }

    fn activate(&mut self, rate: u32) -> Result<(), String> {
        self.deactivate();
        log(&format!("activate {} at {rate} Hz", self.instance.name));
        let instance = self.instance.clone();
        let (ins, outs) = thread::call(move || unsafe {
            let mut setup = ProcessSetup {
                processMode: ProcessModes_::kRealtime as i32,
                symbolicSampleSize: SymbolicSampleSizes_::kSample32 as i32,
                maxSamplesPerBlock: MAX_BLOCK as i32,
                sampleRate: rate as f64,
            };
            if instance
                .processor
                .canProcessSampleSize(SymbolicSampleSizes_::kSample32 as i32)
                != kResultOk
            {
                return Err("32-bit".to_string());
            }
            if instance.processor.setupProcessing(&mut setup) != kResultOk {
                return Err(format!("{rate} Hz"));
            }
            let buses = arrange(&instance.processor, &instance.component)?;
            if instance.component.setActive(1) != kResultOk {
                return Err("setActive".into());
            }
            instance.processor.setProcessing(1);
            Ok(buses)
        })
        .and_then(|r| r)
        .map_err(|e| {
            crate::trf!(
                "{} does not start ({})",
                "{} startet nicht ({})",
                self.instance.name,
                e
            )
        })?;
        self.ins = ins[0] as usize;
        self.outs = outs[0] as usize;
        self.input_buses = ins;
        self.output_buses = outs;
        self.lay_out();
        let context = &mut *self.context;
        *context = unsafe { std::mem::zeroed() };
        context.sampleRate = rate as f64;
        context.tempo = 120.0;
        context.timeSigNumerator = 4;
        context.timeSigDenominator = 4;
        let flags = (ProcessContext_::StatesAndFlags_::kTempoValid
            | ProcessContext_::StatesAndFlags_::kTimeSigValid) as u32;
        context.state = flags;
        self.active = true;
        Ok(())
    }

    fn reset(&mut self) {
        // VST3 has no call for it without leaving the callback; tails ring out.
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        if !self.active {
            return;
        }
        self.instance
            .last_process
            .store(now_ms(), Ordering::Relaxed);
        let mut start = 0;
        while start < left.len() {
            let end = (start + MAX_BLOCK).min(left.len());
            let (l, r) = (&mut left[start..end], &mut right[start..end]);
            self.run_block(l, r);
            start = end;
        }
    }
}

impl Live for Instance {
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
        let instance = Shared(self);
        thread::call(move || Halves::state(&instance.0))?
    }

    fn take_dirty(&self) -> bool {
        self.handler.dirty.swap(false, Ordering::Relaxed)
    }

    fn take_touched(&self) -> Vec<(u32, f64)> {
        self.handler
            .touched
            .lock()
            .map(|mut t| std::mem::take(&mut *t))
            .unwrap_or_default()
            .into_iter()
            .map(|(id, value)| (id as u32, value))
            .collect()
    }

    fn values(self: Arc<Self>) -> HashMap<u32, f64> {
        let instance = Shared(self);
        thread::call(move || Halves::values(&instance.0)).unwrap_or_default()
    }

    fn show_values(self: Arc<Self>, params: Vec<(u32, f64)>) {
        let instance = Shared(self);
        let _ = thread::call(move || Halves::show_values(&instance.0, &params));
    }

    fn open_window(
        self: Arc<Self>,
        owner: usize,
        closed: Box<dyn FnOnce() + Send>,
    ) -> Result<bool, String> {
        #[cfg(windows)]
        return editor::open(self, owner as isize, closed);
        #[cfg(target_os = "macos")]
        return mac_editor::open(self, owner, closed);
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = (owner, closed);
            Err(crate::tr!(
                "Plugin windows are only available on Windows and the Mac so far",
                "Plugin-Fenster gibt es bisher nur unter Windows und auf dem Mac"
            )
            .to_string())
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    //! Runs against the test plugin in `tooling/vst3-test-plugin` (a gain that keeps its gain in
    //! its state). Build it first: `cargo build --manifest-path tooling/vst3-test-plugin/Cargo.toml`;
    //! without it the tests say so and pass.
    use super::*;
    use crate::native_audio::fx::chain::{Chain, ChainSpec, LinkSpec};
    use base64::Engine;

    /// The bundle, laid out once: copying over a loaded plugin file would crash its users.
    fn test_bundle() -> Option<PathBuf> {
        static BUNDLE: OnceLock<Option<PathBuf>> = OnceLock::new();
        BUNDLE.get_or_init(lay_out_bundle).clone()
    }

    fn lay_out_bundle() -> Option<PathBuf> {
        let built = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tooling/vst3-test-plugin/target/debug/libloopstudio_vst3_test_plugin.so");
        if !built.exists() {
            eprintln!("test plugin not built: {}", built.display());
            return None;
        }
        let dir = std::env::temp_dir().join(format!("loopstudio-vst3-{}", std::process::id()));
        let bundle = dir.join("TestGain.vst3");
        let binary = binary_of(&bundle);
        std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
        std::fs::copy(&built, &binary).unwrap();
        Some(bundle)
    }

    fn gain_state(gain: f64) -> String {
        base64::engine::general_purpose::STANDARD.encode(pack_state(&gain.to_le_bytes(), &[]))
    }

    fn found(bundle: &Path) -> PluginRef {
        let found = scan(bundle).unwrap();
        assert_eq!(found.len(), 1, "{found:?}");
        found[0].plugin.clone()
    }

    #[test]
    fn the_test_plugin_is_found_loaded_and_heard_with_its_state() {
        let Some(bundle) = test_bundle() else { return };
        let plugin = found(&bundle);
        assert_eq!(plugin.name, "LoopStudio Test Gain");
        assert_eq!(plugin.format, "vst3");

        let spec = ChainSpec {
            links: vec![LinkSpec {
                kind: "vst3".into(),
                external: Some(plugin.clone()),
                state: gain_state(0.5),
                id: "test-link".into(),
                ..Default::default()
            }],
            level_db: 0.0,
        };
        let mut chain = Chain::build(&spec, 48_000).unwrap();
        assert_eq!(chain.kinds(), vec!["vst3"]);
        // Longer than one plugin block, to cross a split.
        let mut left = vec![0.8f32; MAX_BLOCK + 100];
        let mut right = vec![0.0f32; MAX_BLOCK + 100];
        chain.process(&mut left, &mut right);
        assert!(left.iter().all(|&x| (x - 0.4).abs() < 1e-6), "{}", left[0]);
        assert!(
            right.iter().all(|&x| (x - 0.4).abs() < 1e-6),
            "{}",
            right[0]
        );

        // The running instance can be found by its link id and gives its state back.
        let instance = crate::native_audio::fx::external::live::find("test-link").unwrap();
        let state = instance.clone().state().unwrap();
        let (component, _) = unpack_state(&state).unwrap();
        assert_eq!(component, &0.5f64.to_le_bytes());
        drop(instance);
        drop(chain);
    }

    #[test]
    fn a_knob_turned_in_the_plugin_window_reaches_the_sound_and_the_state() {
        let Some(bundle) = test_bundle() else { return };
        let plugin = found(&bundle);
        let mut p = Vst3Plugin::create(&plugin, &[], &[]).unwrap();
        p.activate(44_100).unwrap();
        // What the window's controller reports when a knob turns.
        unsafe { p.instance().handler.performEdit(0, 0.25) };
        let mut left = vec![1.0f32; 64];
        let mut right = vec![1.0f32; 64];
        p.process(&mut left, &mut right);
        assert!((left[0] - 0.25).abs() < 1e-6, "{}", left[0]);
        assert!(p.instance().take_dirty());
        let state = p.instance().clone().state().unwrap();
        assert_eq!(unpack_state(&state).unwrap().0, &0.25f64.to_le_bytes());
    }

    #[test]
    fn a_scene_sets_plugin_parameters_without_loading() {
        let Some(bundle) = test_bundle() else { return };
        let plugin = found(&bundle);
        // The state says 0.5; the scene's parameter is set over it.
        let link = |gain: f64| LinkSpec {
            kind: "vst3".into(),
            external: Some(plugin.clone()),
            state: gain_state(0.5),
            params: [("0".to_string(), gain), ("no id".to_string(), 1.0)].into(),
            ..Default::default()
        };
        let preset = ChainSpec {
            links: vec![link(0.25)],
            level_db: 0.0,
        };
        let scene = ChainSpec {
            links: vec![link(0.75)],
            level_db: 0.0,
        };
        assert!(preset.same_structure(&scene));
        assert_eq!(scene.state().unwrap().links[0].external, vec![(0, 0.75)]);
        let mut chain = Chain::build(&preset, 48_000).unwrap();
        let played = |chain: &mut Chain| {
            let mut left = vec![1.0f32; 64];
            let mut right = vec![1.0f32; 64];
            chain.process(&mut left, &mut right);
            left[63]
        };
        assert!((played(&mut chain) - 0.25).abs() < 1e-6);
        chain.adjust(&scene.state().unwrap(), true);
        assert!((played(&mut chain) - 0.75).abs() < 1e-6);
        chain.adjust(&preset.state().unwrap(), true);
        assert!((played(&mut chain) - 0.25).abs() < 1e-6);
    }

    #[test]
    fn a_plugin_that_is_not_there_lets_the_sound_through() {
        let spec = ChainSpec {
            links: vec![
                LinkSpec {
                    kind: "vst3".into(),
                    external: Some(PluginRef {
                        format: "vst3".into(),
                        path: "/nowhere/Gone.vst3".into(),
                        class_id: "00".repeat(16),
                        name: "Gone".into(),
                        vendor: String::new(),
                    }),
                    ..Default::default()
                },
                LinkSpec {
                    kind: "gate".into(),
                    bypass: true,
                    ..Default::default()
                },
            ],
            level_db: 0.0,
        };
        let mut chain = Chain::build(&spec, 48_000).unwrap();
        assert_eq!(chain.kinds(), vec!["missing", "gate"]);
        // Scenes still line up with the links.
        assert_eq!(spec.state().unwrap().links.len(), 2);
        let mut left = vec![0.3f32; 32];
        let mut right = vec![0.0f32; 32];
        chain.process(&mut left, &mut right);
        assert!(left.iter().chain(&right).all(|&x| (x - 0.3).abs() < 1e-6));
    }

    #[test]
    fn states_pack_and_unpack() {
        let packed = pack_state(b"abc", b"de");
        assert_eq!(unpack_state(&packed), Some((&b"abc"[..], &b"de"[..])));
        assert_eq!(unpack_state(b"nope"), None);
    }
}
