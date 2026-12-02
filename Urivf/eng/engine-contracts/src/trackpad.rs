// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2013 The Flutter Authors. All rights reserved.
// See FlutterEngine-LICENSE.md for the reference-derived protocol.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Origin {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub generation: u64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gesture {
    Start,
    Update {
        pan: [f64; 2],
        delta: [f64; 2],
        scale: f64,
    },
    End,
    Cancel,
    InertiaCancel,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event {
    pub origin: Origin,
    pub gesture: Gesture,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Status {
    #[default]
    Other,
    Running,
    Inertia,
    Ready,
}

/// DirectManipulation provides absolute translation in physical pixels.
#[derive(Clone, Copy, Debug, Default)]
pub struct Transform {
    pub x: f32,
    pub y: f32,
    pub scale: f32,
}

#[derive(Default)]
pub struct Trackpad {
    origin: Option<Origin>,
    initial: Transform,
    pan: [f64; 2],
    delta: [f64; 2],
    running: bool,
    inertia: bool,
    interacting: bool,
    resetting: bool,
    reset_serial: u64,
}

impl Trackpad {
    /// Current view generation and gesture flags for input tracing.
    pub fn diagnostic_state(&self) -> (u64, u32) {
        let flags = ((self.running as u32) << 1)
            | ((self.inertia as u32) << 2)
            | ((self.interacting as u32) << 3)
            | ((self.resetting as u32) << 4)
            | ((self.origin.is_some() as u32) << 6);
        (self.origin.map_or(0, |p| p.generation), flags)
    }
    fn emit(&self, gesture: Gesture) -> Option<Event> {
        Some(Event {
            origin: self.origin?,
            gesture,
        })
    }
    pub fn owns_wheel(&self) -> bool {
        self.origin.is_some() && (self.running || self.inertia)
    }
    pub fn needs_poll(&self) -> bool {
        self.interacting || self.running || self.inertia || self.resetting
    }
    pub fn resetting(&self) -> bool {
        self.resetting
    }
    pub fn reset_serial(&self) -> u64 {
        self.reset_serial
    }

    pub fn interaction(&mut self, active: bool) {
        if !active || !self.resetting {
            self.interacting = active;
        }
    }

    pub fn status(
        &mut self,
        next: Status,
        previous: Status,
        origin: Option<Origin>,
        transform: Transform,
    ) -> Vec<Event> {
        let mut events = Vec::new();
        if self.resetting {
            return events;
        }
        if next == Status::Running && !self.running {
            if self.inertia {
                events.extend(self.emit(Gesture::InertiaCancel));
            }
            self.initial = transform;
            self.pan = [0.0; 2];
            self.delta = [0.0; 2];
            self.origin = origin.filter(|p| p.scale.is_finite() && p.scale > 0.0);
            self.running = self.origin.is_some();
            events.extend(self.emit(Gesture::Start));
        } else if previous == Status::Running {
            if self.running {
                events.extend(self.emit(Gesture::End));
            }
            self.running = false;
            self.delta = [0.0; 2];
        }
        self.inertia = next == Status::Inertia;
        if next == Status::Ready && matches!(previous, Status::Running | Status::Inertia) {
            if previous == Status::Inertia && self.delta.iter().any(|v| v.abs() > 0.01) {
                events.extend(self.emit(Gesture::InertiaCancel));
            }
            self.begin_reset();
        }
        events
    }

    pub fn content(&mut self, t: Transform) -> Option<Event> {
        let origin = self.origin?;
        if self.resetting || !self.initial.scale.is_finite() || self.initial.scale <= 0.0 {
            return None;
        }
        let pan = [
            f64::from(t.x - self.initial.x) / origin.scale,
            f64::from(t.y - self.initial.y) / origin.scale,
        ];
        let delta = [pan[0] - self.pan[0], pan[1] - self.pan[1]];
        self.pan = pan;
        self.delta = delta;
        if self.running && !self.inertia {
            self.emit(Gesture::Update {
                pan,
                delta,
                scale: f64::from(t.scale) / f64::from(self.initial.scale),
            })
        } else {
            None
        }
    }

    fn begin_reset(&mut self) {
        self.origin = None;
        self.resetting = true;
        self.reset_serial += 1;
    }

    /// An Update may itself start another reset. Only drain the observed reset.
    pub fn updated(&mut self, previous_serial: u64, status: Status) {
        if self.reset_serial == previous_serial && status == Status::Ready {
            self.resetting = false;
        }
    }

    pub fn cancel(&mut self) -> Vec<Event> {
        let mut events = Vec::new();
        if self.running {
            events.extend(self.emit(Gesture::Cancel));
        }
        if self.inertia {
            events.extend(self.emit(Gesture::InertiaCancel));
        }
        if self.needs_poll() {
            self.begin_reset();
        }
        self.running = false;
        self.inertia = false;
        self.interacting = false;
        events
    }
}
