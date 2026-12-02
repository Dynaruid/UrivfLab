// SPDX-License-Identifier: BSD-3-Clause
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

pub const MAX_WAIT: Duration = Duration::from_secs(5);
pub const LIMIT: usize = 3;

#[derive(Default)]
struct State {
    closing: bool,
    outstanding: usize,
}

#[derive(Default)]
pub struct FrameLeaseGate {
    state: Mutex<State>,
    retired: Condvar,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LeaseError {
    Closed,
    Full,
    Deadline,
}

#[must_use = "the frame owns its lease until the native resource retires"]
pub struct FrameLease(Arc<FrameLeaseGate>);

impl FrameLeaseGate {
    pub fn acquire(self: &Arc<Self>) -> Result<FrameLease, LeaseError> {
        let mut state = self.state.lock().unwrap();
        if state.closing {
            return Err(LeaseError::Closed);
        }
        if state.outstanding == LIMIT {
            return Err(LeaseError::Full);
        }
        state.outstanding += 1;
        Ok(FrameLease(Arc::clone(self)))
    }

    pub fn outstanding(&self) -> usize {
        self.state.lock().unwrap().outstanding
    }
    pub fn is_closing(&self) -> bool {
        self.state.lock().unwrap().closing
    }
    pub fn accepting(&self) -> bool {
        let state = self.state.lock().unwrap();
        !state.closing && state.outstanding < LIMIT
    }

    pub fn close_and_wait(&self, timeout: Duration) -> Result<bool, LeaseError> {
        if timeout > MAX_WAIT {
            return Err(LeaseError::Deadline);
        }
        let began = std::time::Instant::now();
        let mut state = self.state.lock().unwrap();
        state.closing = true;
        let (state, _) = self
            .retired
            .wait_timeout_while(state, timeout.saturating_sub(began.elapsed()), |s| {
                s.outstanding != 0
            })
            .unwrap();
        Ok(state.outstanding == 0)
    }
}

impl Drop for FrameLease {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().outstanding -= 1;
        self.0.retired.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_timeout_retire_and_retry() {
        let gate = Arc::new(FrameLeaseGate::default());
        assert_eq!(
            gate.close_and_wait(MAX_WAIT + Duration::from_millis(1)),
            Err(LeaseError::Deadline)
        );
        let leases: Vec<_> = (0..LIMIT).map(|_| gate.acquire().unwrap()).collect();
        assert_eq!(gate.acquire().err(), Some(LeaseError::Full));
        assert!(!gate.accepting());
        assert_eq!(gate.close_and_wait(Duration::ZERO), Ok(false));
        assert_eq!(gate.acquire().err(), Some(LeaseError::Closed));
        assert_eq!(gate.outstanding(), LIMIT);
        let closing = Arc::clone(&gate);
        let waiter = std::thread::spawn(move || closing.close_and_wait(MAX_WAIT));
        drop(leases);
        assert_eq!(waiter.join().unwrap(), Ok(true));
        assert_eq!(gate.close_and_wait(Duration::ZERO), Ok(true));
        assert!(gate.is_closing());
    }
}
