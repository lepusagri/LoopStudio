//! The objects a VST3 host hands to plugins: the host itself, messages and attribute lists
//! (plugins talk between their halves with them), the component handler (the plugin window
//! reports turned knobs), memory streams for states and the parameter changes for the
//! processor.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{Class, ComPtr, ComWrapper, Interface};

fn guid_of(tuid: *const TUID) -> Option<[u8; 16]> {
    if tuid.is_null() {
        return None;
    }
    let mut guid = [0u8; 16];
    for (g, c) in guid.iter_mut().zip(unsafe { &*tuid }.iter()) {
        *g = *c as u8;
    }
    Some(guid)
}

/// Writes `text` into a UTF-16 buffer with a closing zero.
pub fn write_wide(text: &str, out: &mut [TChar]) {
    let mut len = 0;
    for (unit, slot) in text.encode_utf16().zip(out.iter_mut()) {
        *slot = unit as TChar;
        len += 1;
    }
    if let Some(end) = out.get_mut(len.min(out.len().saturating_sub(1))) {
        *end = 0;
    }
}

/// Reads a zero-terminated byte string out of a fixed field.
pub fn read_narrow(field: &[std::ffi::c_char]) -> String {
    let bytes: Vec<u8> = field
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

/// Hands out a new object as the interface `iid` asks for.
unsafe fn hand_out(
    object: Option<ComPtr<FUnknown>>,
    iid: *mut TUID,
    obj: *mut *mut c_void,
) -> tresult {
    let Some(unknown) = object else {
        return kResultFalse;
    };
    let ptr = unknown.as_ptr();
    ((*(*ptr).vtbl).queryInterface)(ptr, iid, obj)
}

pub struct HostApplication;

impl Class for HostApplication {
    type Interfaces = (IHostApplication,);
}

impl IHostApplicationTrait for HostApplication {
    unsafe fn getName(&self, name: *mut String128) -> tresult {
        if name.is_null() {
            return kInvalidArgument;
        }
        write_wide("LoopStudio", &mut *name);
        kResultOk
    }

    unsafe fn createInstance(
        &self,
        cid: *mut TUID,
        iid: *mut TUID,
        obj: *mut *mut c_void,
    ) -> tresult {
        if obj.is_null() {
            return kInvalidArgument;
        }
        *obj = std::ptr::null_mut();
        match guid_of(cid) {
            Some(g) if g == IMessage::IID => {
                hand_out(ComWrapper::new(Message::default()).to_com_ptr(), iid, obj)
            }
            Some(g) if g == IAttributeList::IID => hand_out(
                ComWrapper::new(AttributeList::default()).to_com_ptr(),
                iid,
                obj,
            ),
            _ => kResultFalse,
        }
    }
}

#[derive(Default)]
pub struct Message {
    id: RefCell<CString>,
    attributes: RefCell<Option<ComWrapper<AttributeList>>>,
}

impl Class for Message {
    type Interfaces = (IMessage,);
}

impl IMessageTrait for Message {
    unsafe fn getMessageID(&self) -> FIDString {
        self.id.borrow().as_ptr()
    }

    unsafe fn setMessageID(&self, id: FIDString) {
        if !id.is_null() {
            *self.id.borrow_mut() = CStr::from_ptr(id).to_owned();
        }
    }

    unsafe fn getAttributes(&self) -> *mut IAttributeList {
        let mut attributes = self.attributes.borrow_mut();
        let list = attributes.get_or_insert_with(|| ComWrapper::new(AttributeList::default()));
        // Borrowed, as the SDK's own host does: the message keeps the list alive.
        list.as_com_ref::<IAttributeList>()
            .map_or(std::ptr::null_mut(), |r| r.as_ptr())
    }
}

enum Attribute {
    Int(i64),
    Float(f64),
    Text(Vec<TChar>),
    Binary(Vec<u8>),
}

#[derive(Default)]
pub struct AttributeList {
    values: RefCell<HashMap<Vec<u8>, Attribute>>,
}

impl Class for AttributeList {
    type Interfaces = (IAttributeList,);
}

unsafe fn key(id: IAttributeList_::AttrID) -> Option<Vec<u8>> {
    (!id.is_null()).then(|| CStr::from_ptr(id).to_bytes().to_vec())
}

impl IAttributeListTrait for AttributeList {
    unsafe fn setInt(&self, id: IAttributeList_::AttrID, value: int64) -> tresult {
        let Some(k) = key(id) else {
            return kInvalidArgument;
        };
        self.values.borrow_mut().insert(k, Attribute::Int(value));
        kResultOk
    }

    unsafe fn getInt(&self, id: IAttributeList_::AttrID, value: *mut int64) -> tresult {
        match key(id).and_then(|k| match self.values.borrow().get(&k) {
            Some(Attribute::Int(v)) => Some(*v),
            _ => None,
        }) {
            Some(v) if !value.is_null() => {
                *value = v;
                kResultOk
            }
            _ => kResultFalse,
        }
    }

    unsafe fn setFloat(&self, id: IAttributeList_::AttrID, value: f64) -> tresult {
        let Some(k) = key(id) else {
            return kInvalidArgument;
        };
        self.values.borrow_mut().insert(k, Attribute::Float(value));
        kResultOk
    }

    unsafe fn getFloat(&self, id: IAttributeList_::AttrID, value: *mut f64) -> tresult {
        match key(id).and_then(|k| match self.values.borrow().get(&k) {
            Some(Attribute::Float(v)) => Some(*v),
            _ => None,
        }) {
            Some(v) if !value.is_null() => {
                *value = v;
                kResultOk
            }
            _ => kResultFalse,
        }
    }

    unsafe fn setString(&self, id: IAttributeList_::AttrID, string: *const TChar) -> tresult {
        let Some(k) = key(id) else {
            return kInvalidArgument;
        };
        if string.is_null() {
            return kInvalidArgument;
        }
        let mut text = Vec::new();
        let mut i = 0;
        while *string.add(i) != 0 {
            text.push(*string.add(i));
            i += 1;
        }
        self.values.borrow_mut().insert(k, Attribute::Text(text));
        kResultOk
    }

    unsafe fn getString(
        &self,
        id: IAttributeList_::AttrID,
        string: *mut TChar,
        size_in_bytes: uint32,
    ) -> tresult {
        let Some(k) = key(id) else {
            return kInvalidArgument;
        };
        let values = self.values.borrow();
        let Some(Attribute::Text(text)) = values.get(&k) else {
            return kResultFalse;
        };
        let room = size_in_bytes as usize / std::mem::size_of::<TChar>();
        if string.is_null() || room == 0 {
            return kInvalidArgument;
        }
        let n = text.len().min(room - 1);
        std::ptr::copy_nonoverlapping(text.as_ptr(), string, n);
        *string.add(n) = 0;
        kResultOk
    }

    unsafe fn setBinary(
        &self,
        id: IAttributeList_::AttrID,
        data: *const c_void,
        size_in_bytes: uint32,
    ) -> tresult {
        let Some(k) = key(id) else {
            return kInvalidArgument;
        };
        let bytes = if data.is_null() || size_in_bytes == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(data as *const u8, size_in_bytes as usize).to_vec()
        };
        self.values.borrow_mut().insert(k, Attribute::Binary(bytes));
        kResultOk
    }

    unsafe fn getBinary(
        &self,
        id: IAttributeList_::AttrID,
        data: *mut *const c_void,
        size_in_bytes: *mut uint32,
    ) -> tresult {
        let Some(k) = key(id) else {
            return kInvalidArgument;
        };
        let values = self.values.borrow();
        let Some(Attribute::Binary(bytes)) = values.get(&k) else {
            return kResultFalse;
        };
        if data.is_null() || size_in_bytes.is_null() {
            return kInvalidArgument;
        }
        // The list owns the bytes until it is freed or the value replaced.
        *data = bytes.as_ptr() as *const c_void;
        *size_in_bytes = bytes.len() as uint32;
        kResultOk
    }
}

/// A state in memory, as plugins read and write it.
#[derive(Default)]
pub struct MemoryStream {
    data: RefCell<Vec<u8>>,
    pos: Cell<usize>,
}

impl Class for MemoryStream {
    type Interfaces = (IBStream,);
}

impl MemoryStream {
    pub fn with(data: Vec<u8>) -> ComWrapper<MemoryStream> {
        ComWrapper::new(MemoryStream {
            data: RefCell::new(data),
            pos: Cell::new(0),
        })
    }

    pub fn empty() -> ComWrapper<MemoryStream> {
        Self::with(Vec::new())
    }

    pub fn take(&self) -> Vec<u8> {
        std::mem::take(&mut *self.data.borrow_mut())
    }

    pub fn rewind(&self) {
        self.pos.set(0);
    }
}

impl IBStreamTrait for MemoryStream {
    unsafe fn read(&self, buffer: *mut c_void, bytes: int32, read: *mut int32) -> tresult {
        let data = self.data.borrow();
        let pos = self.pos.get().min(data.len());
        let n = (bytes.max(0) as usize).min(data.len() - pos);
        if n > 0 {
            if buffer.is_null() {
                return kInvalidArgument;
            }
            std::ptr::copy_nonoverlapping(data[pos..].as_ptr(), buffer as *mut u8, n);
        }
        self.pos.set(pos + n);
        if !read.is_null() {
            *read = n as int32;
        }
        kResultOk
    }

    unsafe fn write(&self, buffer: *mut c_void, bytes: int32, written: *mut int32) -> tresult {
        let n = bytes.max(0) as usize;
        if n > 0 && buffer.is_null() {
            return kInvalidArgument;
        }
        let mut data = self.data.borrow_mut();
        let pos = self.pos.get();
        if data.len() < pos + n {
            data.resize(pos + n, 0);
        }
        if n > 0 {
            std::ptr::copy_nonoverlapping(buffer as *const u8, data[pos..].as_mut_ptr(), n);
        }
        self.pos.set(pos + n);
        if !written.is_null() {
            *written = n as int32;
        }
        kResultOk
    }

    unsafe fn seek(&self, pos: int64, mode: int32, result: *mut int64) -> tresult {
        let len = self.data.borrow().len() as i64;
        let base = match mode as IBStream_::IStreamSeekMode {
            IBStream_::IStreamSeekMode_::kIBSeekSet => 0,
            IBStream_::IStreamSeekMode_::kIBSeekCur => self.pos.get() as i64,
            IBStream_::IStreamSeekMode_::kIBSeekEnd => len,
            _ => return kInvalidArgument,
        };
        let to = base + pos;
        if to < 0 {
            return kResultFalse;
        }
        self.pos.set(to as usize);
        if !result.is_null() {
            *result = to;
        }
        kResultOk
    }

    unsafe fn tell(&self, pos: *mut int64) -> tresult {
        if pos.is_null() {
            return kInvalidArgument;
        }
        *pos = self.pos.get() as int64;
        kResultOk
    }
}

/// What the plugin window changed, for the processor and for saving.
pub struct ComponentHandler {
    pub edits: Mutex<rtrb::Producer<(ParamID, ParamValue)>>,
    /// Something was changed since the last look at the state.
    pub dirty: AtomicBool,
    /// The parameters turned in the window since the last look, with their last values (for
    /// scenes, which keep single parameters instead of a state).
    pub touched: Mutex<Vec<(ParamID, ParamValue)>>,
}

impl Class for ComponentHandler {
    type Interfaces = (IComponentHandler,);
}

impl IComponentHandlerTrait for ComponentHandler {
    unsafe fn beginEdit(&self, _id: ParamID) -> tresult {
        kResultOk
    }

    unsafe fn performEdit(&self, id: ParamID, value: ParamValue) -> tresult {
        self.dirty.store(true, Ordering::Relaxed);
        if let Ok(mut touched) = self.touched.lock() {
            match touched.iter_mut().find(|(i, _)| *i == id) {
                Some(entry) => entry.1 = value,
                None => touched.push((id, value)),
            }
        }
        if let Ok(mut edits) = self.edits.lock() {
            // A full queue drops the edit; the next one of the same knob carries its value.
            let _ = edits.push((id, value));
        }
        kResultOk
    }

    unsafe fn endEdit(&self, _id: ParamID) -> tresult {
        kResultOk
    }

    unsafe fn restartComponent(&self, _flags: int32) -> tresult {
        self.dirty.store(true, Ordering::Relaxed);
        kResultOk
    }
}

/// Most parameters changed in one block.
pub const MAX_CHANGES: usize = 128;

/// One parameter's change in a block: a single point at the block's start.
#[derive(Default)]
pub struct ParamQueue {
    id: Cell<ParamID>,
    value: Cell<ParamValue>,
    points: Cell<i32>,
}

impl Class for ParamQueue {
    type Interfaces = (IParamValueQueue,);
}

impl IParamValueQueueTrait for ParamQueue {
    unsafe fn getParameterId(&self) -> ParamID {
        self.id.get()
    }

    unsafe fn getPointCount(&self) -> int32 {
        self.points.get()
    }

    unsafe fn getPoint(&self, index: int32, offset: *mut int32, value: *mut ParamValue) -> tresult {
        if index != 0 || self.points.get() == 0 || offset.is_null() || value.is_null() {
            return kInvalidArgument;
        }
        *offset = 0;
        *value = self.value.get();
        kResultOk
    }

    unsafe fn addPoint(&self, _offset: int32, value: ParamValue, index: *mut int32) -> tresult {
        self.value.set(value);
        self.points.set(1);
        if !index.is_null() {
            *index = 0;
        }
        kResultOk
    }
}

/// The parameter changes for one block, without allocating in the callback.
pub struct ParamChanges {
    queues: Vec<ComWrapper<ParamQueue>>,
    pointers: Vec<*mut IParamValueQueue>,
    used: Cell<usize>,
}

impl Class for ParamChanges {
    type Interfaces = (IParameterChanges,);
}

impl ParamChanges {
    pub fn new() -> ComWrapper<ParamChanges> {
        let queues: Vec<_> = (0..MAX_CHANGES)
            .map(|_| ComWrapper::new(ParamQueue::default()))
            .collect();
        let pointers = queues
            .iter()
            .map(|q| {
                q.as_com_ref::<IParamValueQueue>()
                    .map_or(std::ptr::null_mut(), |r| r.as_ptr())
            })
            .collect();
        ComWrapper::new(ParamChanges {
            queues,
            pointers,
            used: Cell::new(0),
        })
    }

    pub fn clear(&self) {
        self.used.set(0);
    }

    /// Sets `id` to `value` for this block (the last value of a knob wins).
    pub fn set(&self, id: ParamID, value: ParamValue) {
        let used = self.used.get();
        if let Some(q) = self.queues[..used].iter().find(|q| q.id.get() == id) {
            q.value.set(value);
            return;
        }
        if let Some(q) = self.queues.get(used) {
            q.id.set(id);
            q.value.set(value);
            q.points.set(1);
            self.used.set(used + 1);
        }
    }
}

impl IParameterChangesTrait for ParamChanges {
    unsafe fn getParameterCount(&self) -> int32 {
        self.used.get() as int32
    }

    unsafe fn getParameterData(&self, index: int32) -> *mut IParamValueQueue {
        if index < 0 || index as usize >= self.used.get() {
            return std::ptr::null_mut();
        }
        self.pointers[index as usize]
    }

    unsafe fn addParameterData(
        &self,
        id: *const ParamID,
        index: *mut int32,
    ) -> *mut IParamValueQueue {
        if id.is_null() {
            return std::ptr::null_mut();
        }
        let used = self.used.get();
        let at = match self.queues[..used].iter().position(|q| q.id.get() == *id) {
            Some(at) => at,
            None if used < self.queues.len() => {
                self.queues[used].id.set(*id);
                self.queues[used].points.set(0);
                self.used.set(used + 1);
                used
            }
            None => return std::ptr::null_mut(),
        };
        if !index.is_null() {
            *index = at as int32;
        }
        self.pointers[at]
    }
}

/// A COM pointer moved between threads. VST3 objects are not tied to a thread by COM; the
/// host keeps to the SDK's rules about which call happens where.
pub struct Shared<T>(pub T);
unsafe impl<T> Send for Shared<T> {}
unsafe impl<T> Sync for Shared<T> {}

impl<T> std::ops::Deref for Shared<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0
    }
}

/// The raw pointer of a wrapped object as interface `I`, borrowed (the wrapper keeps it).
pub fn raw<C: Class, I: Interface>(object: &ComWrapper<C>) -> *mut I {
    object
        .as_com_ref::<I>()
        .map_or(std::ptr::null_mut(), |r| r.as_ptr())
}
