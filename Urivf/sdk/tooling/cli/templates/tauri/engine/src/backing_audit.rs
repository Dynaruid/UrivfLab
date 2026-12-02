// SPDX-License-Identifier: BSD-3-Clause
//! One audit belongs to one external-device owner. End after the device has drained.
use crate::win32_input::monotonic_milliseconds;
use std::{
    collections::BTreeMap,
    io::{self, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

#[derive(Clone, Copy)]
pub enum Operation {
    Create,
    Reuse,
    Destroy,
}

#[derive(Default)]
pub struct BackingAudit {
    enabled: AtomicBool,
    session: Mutex<Option<Session>>,
}
struct Session {
    owner: u64,
    reuse: bool,
    began: f64,
    initial: [u64; 2],
    peak: [u64; 2],
    counts: [u64; 3],
    bins: BTreeMap<u64, [u64; 3]>,
    overflow: bool,
}

impl BackingAudit {
    pub fn begin(&self, owner: u64, reuse: bool, live: [u64; 2]) -> io::Result<()> {
        let mut session = self.session.lock().unwrap();
        if owner == 0 || owner > crate::MAX_COUNTER || session.is_some() {
            return Err(io::Error::other("invalid backing audit owner"));
        }
        let began = monotonic_milliseconds().map_err(io::Error::other)?;
        *session = Some(Session {
            owner,
            reuse,
            began,
            initial: live,
            peak: live,
            counts: [0; 3],
            bins: BTreeMap::new(),
            overflow: false,
        });
        self.enabled.store(true, Ordering::Release);
        Ok(())
    }

    pub fn record(&self, operation: Operation, live: [u64; 2]) {
        if !self.enabled.load(Ordering::Acquire) {
            return;
        }
        let mut guard = self.session.lock().unwrap();
        let Some(s) = guard.as_mut() else {
            return;
        };
        let Ok(now) = monotonic_milliseconds() else {
            s.overflow = true;
            return;
        };
        let second = (now / 1000.) as u64;
        if s.bins.len() >= 1200 && !s.bins.contains_key(&second) {
            s.overflow = true;
            return;
        }
        s.bins.entry(second).or_default()[operation as usize] += 1;
        s.counts[operation as usize] += 1;
        for (peak, v) in s.peak.iter_mut().zip(live) {
            *peak = (*peak).max(v);
        }
    }

    pub fn end(&self, live: [u64; 2], writer: &mut impl Write) -> io::Result<()> {
        let mut guard = self.session.lock().unwrap();
        let Some(s) = guard.as_ref() else {
            return Ok(());
        };
        let ended = monotonic_milliseconds().map_err(io::Error::other)?;
        let mode = if s.reuse { "backing" } else { "ts" };
        writeln!(writer,concat!("URIVF_WIN32_BACKING_USAGE {{\"schema\":1,\"mode\":\"{}\",\"ownerGeneration\":{},",
            "\"beganQpcMs\":{},\"endedQpcMs\":{},\"created\":{},\"reused\":{},\"destroyed\":{},",
            "\"initialObjects\":{},\"initialBytes\":{},\"liveObjects\":{},\"liveBytes\":{},",
            "\"peakObjects\":{},\"peakBytes\":{},\"overflow\":{},\"closed\":true,\"binCount\":{}}}"),
            mode,s.owner,s.began,ended,s.counts[0],s.counts[1],s.counts[2],s.initial[0],s.initial[1],
            live[0],live[1],s.peak[0],s.peak[1],s.overflow,s.bins.len())?;
        let mut rows = s.bins.iter().peekable();
        let mut index = 0;
        while rows.peek().is_some() {
            write!(
                writer,
                "URIVF_WIN32_BACKING_BINS {{\"schema\":1,\"index\":{index},\"rows\":["
            )?;
            for (i, (second, [a, b, c])) in rows.by_ref().take(16).enumerate() {
                if i != 0 {
                    write!(writer, ",")?;
                }
                write!(writer, "[{second},{a},{b},{c}]")?;
            }
            writeln!(writer, "]}}")?;
            index += 1;
        }
        *guard = None;
        self.enabled.store(false, Ordering::Release);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_real_operations_and_resets_between_sessions() {
        let audit = BackingAudit::default();
        audit.begin(1, true, [0, 0]).unwrap();
        assert!(audit.begin(2, true, [0, 0]).is_err());
        audit.record(Operation::Create, [1, 48]);
        audit.record(Operation::Reuse, [1, 48]);
        audit.record(Operation::Destroy, [0, 0]);
        let mut out = vec![];
        audit.end([0, 0], &mut out).unwrap();
        let out = String::from_utf8(out).unwrap();
        assert!(out.contains("\"created\":1,\"reused\":1,\"destroyed\":1"));
        assert!(out.contains("\"peakObjects\":1,\"peakBytes\":48"));
        assert!(out.contains("URIVF_WIN32_BACKING_BINS"));
        audit.begin(2, false, [0, 0]).unwrap();
        let mut out = vec![];
        audit.end([0, 0], &mut out).unwrap();
        assert!(!String::from_utf8(out).unwrap().contains("BACKING_BINS"));
    }
}
