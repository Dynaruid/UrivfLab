// SPDX-License-Identifier: BSD-3-Clause
use crate::win32_input::monotonic_milliseconds;
use std::{
    ptr::NonNull,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, Weak,
    },
};
use windows::{
    core::{Error, Result, PCWSTR},
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, FILETIME, HANDLE, INVALID_HANDLE_VALUE,
        },
        System::{
            Memory::*,
            Threading::{GetCurrentProcess, GetCurrentProcessId, GetProcessTimes},
        },
    },
};

const HEADER: usize = 16;
const STAGES: usize = 32;
const CAPACITY: usize = 8192;
const WORDS: usize = HEADER + (STAGES + CAPACITY) * 8;

#[repr(usize)]
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    WindowWheel,
    PrecisionState,
    PrecisionInteraction,
    PrecisionTick,
    PrecisionContent,
    PrecisionEmit,
    PrecisionSurfaceDrop,
    NativeInput,
    PayloadWritten,
    WheelSuppressed,
    WheelSurfaceDrop,
    SdkReceived,
    SdkDrop,
    SdkQueued,
    CoreQueued,
    CoreDispatchBegin,
    CoreDispatchEnd,
    CoreDrop,
    FrameRequested,
    ClockReady,
    JsFrameBegin,
    JsFrameEnd,
    UiQueued,
    UiBegin,
    UiEnd,
    FrameSubmitted,
    GpuComplete,
    SurfaceUpdated,
    FrameRetired,
    FrameFailed,
    Focus,
    FrameSuperseded,
}

struct Mapping {
    file: HANDLE,
    address: NonNull<AtomicU64>,
}
// The address is page-aligned, owns WORDS words until Drop, and all shared access is atomic.
unsafe impl Send for Mapping {}
unsafe impl Sync for Mapping {}

impl Mapping {
    fn create() -> Result<Self> {
        let name: Vec<_> = format!("Local\\UrivfInputTrace.v1.{}", unsafe {
            GetCurrentProcessId()
        })
        .encode_utf16()
        .chain([0])
        .collect();
        unsafe {
            let file = CreateFileMappingW(
                INVALID_HANDLE_VALUE,
                None,
                PAGE_READWRITE,
                0,
                (WORDS * 8) as u32,
                PCWSTR(name.as_ptr()),
            )?;
            if GetLastError() == ERROR_ALREADY_EXISTS {
                let error = Error::from_thread();
                let _ = CloseHandle(file);
                return Err(error);
            }
            let mapped = MapViewOfFile(file, FILE_MAP_ALL_ACCESS, 0, 0, 0);
            let Some(address) = NonNull::new(mapped.Value.cast()) else {
                let error = Error::from_thread();
                let _ = CloseHandle(file);
                return Err(error);
            };
            Ok(Self { file, address })
        }
    }

    fn word(&self, index: usize) -> &AtomicU64 {
        assert!(index < WORDS);
        unsafe { &*self.address.as_ptr().add(index) }
    }
    fn publish(&self, index: usize, values: [u64; 8]) {
        self.word(index).store(0, Ordering::SeqCst);
        for (i, v) in values[1..].iter().enumerate() {
            self.word(index + 1 + i).store(*v, Ordering::Relaxed);
        }
        self.word(index).store(values[0], Ordering::SeqCst);
    }
}
impl Drop for Mapping {
    fn drop(&mut self) {
        unsafe {
            let _ = UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS {
                Value: self.address.as_ptr().cast(),
            });
            let _ = CloseHandle(self.file);
        }
    }
}

pub struct InputTrace {
    mapping: Mapping,
    writer: Mutex<()>,
    every: u64,
}

impl InputTrace {
    pub fn open(full: bool) -> Result<Self> {
        let mut creation = FILETIME::default();
        unsafe {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut creation,
                &mut FILETIME::default(),
                &mut FILETIME::default(),
                &mut FILETIME::default(),
            )?;
        }
        let mapping = Mapping::create()?;
        let every = if full { 1 } else { 16 };
        let header = [
            0x5552495646545243,
            1,
            unsafe { GetCurrentProcessId() } as u64,
            (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime),
            64,
            CAPACITY as u64,
            every,
            0,
            0,
            1,
        ];
        for (i, v) in header.into_iter().enumerate() {
            mapping.word(i).store(v, Ordering::Release);
        }
        Ok(Self {
            mapping,
            writer: Mutex::new(()),
            every,
        })
    }

    pub fn configured() -> Option<Arc<Self>> {
        static PROCESS: Mutex<Weak<InputTrace>> = Mutex::new(Weak::new());
        if std::env::var_os("URIVF_WINDOWS_INPUT_TRACE").as_deref() != Some("1".as_ref()) {
            return None;
        }
        let mut weak = PROCESS.lock().ok()?;
        if let Some(trace) = weak.upgrade() {
            return Some(trace);
        }
        let trace = Arc::new(
            Self::open(
                std::env::var_os("URIVF_WINDOWS_INPUT_TRACE_FULL").as_deref() == Some("1".as_ref()),
            )
            .ok()?,
        );
        *weak = Arc::downgrade(&trace);
        Some(trace)
    }

    pub fn record(
        &self,
        stage: Stage,
        view: u64,
        surface: u64,
        input: u64,
        values: [f64; 2],
        important: bool,
    ) {
        let Ok(_lock) = self.writer.lock() else {
            return;
        };
        let Ok(now) = monotonic_milliseconds() else {
            return;
        };
        let m = &self.mapping;
        let start = HEADER + (stage as usize) * 8;
        let count = m.word(start).load(Ordering::Relaxed) + 1;
        let previous = f64::from_bits(m.word(start + 1).load(Ordering::Relaxed));
        let [a, b] = values;
        let mut row = [
            count,
            now.to_bits(),
            stage as u64,
            view,
            surface,
            input,
            a.to_bits(),
            b.to_bits(),
        ];
        m.publish(start, row);
        m.word(8).fetch_add(1, Ordering::Release);
        let delay = (stage == Stage::SdkReceived && a > 0. && now - a >= 200.)
            || (matches!(stage, Stage::CoreDispatchBegin | Stage::CoreDispatchEnd) && b >= 200.)
            || (stage == Stage::JsFrameEnd && b >= 100.);
        if important
            || delay
            || (previous > 0. && now - previous >= 250.)
            || (count - 1).is_multiple_of(self.every)
        {
            let saved = m.word(7).load(Ordering::Relaxed);
            row[0] = saved + 1;
            m.publish(HEADER + (STAGES + (saved as usize % CAPACITY)) * 8, row);
            m.word(7).store(saved + 1, Ordering::Release);
        }
    }
}
impl Drop for InputTrace {
    fn drop(&mut self) {
        self.mapping.word(9).store(2, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn publishes_existing_mapped_abi_without_replacing_a_live_writer() {
        let trace = InputTrace::open(false).unwrap();
        assert!(InputTrace::open(false).is_err());
        for _ in 0..18 {
            trace.record(Stage::PrecisionTick, 1, 2, 3, [0., 0.], false);
        }
        assert_eq!(trace.mapping.word(8).load(Ordering::Acquire), 18);
        let stored = trace.mapping.word(7).load(Ordering::Acquire);
        assert!((2..=18).contains(&stored));
        let last = HEADER + (STAGES + (stored as usize - 1) % CAPACITY) * 8;
        assert_eq!(trace.mapping.word(last).load(Ordering::Acquire), stored);
        assert_eq!(trace.mapping.word(last + 5).load(Ordering::Acquire), 3);
        drop(trace);
        assert!(InputTrace::open(true).is_ok());
    }
}
