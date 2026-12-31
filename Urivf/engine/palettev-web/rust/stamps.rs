// SPDX-License-Identifier: BSD-3-Clause
//! Pictures a surface keeps of the small blurred shapes its frames draw again and again.
//!
//! A blurred shape is a layer, and palettev blurs a layer in several passes of its own. The
//! thumb of a slider casts the same shadow in every frame, so the surface keeps the blurred
//! picture and a later frame only puts it in place. What tells two shapes apart is the key
//! (`draws::Stamp`); this is the count of what is kept, and it knows nothing of the GPU.
//!
//! A shape is drawn the long way the first time it is seen. A picture is made when the same
//! shape comes again in a later frame: one that moves by parts of a pixel is another shape in
//! every frame, and a picture of it would only be made and thrown away.
//!
//! Nothing is destroyed while a frame may still draw with it. A picture that makes room for
//! another, or that was made in a frame the GPU never received, is handed back when the frame
//! ends, after its last commands were submitted.

use std::collections::HashMap;
use std::hash::Hash;

/// Frames a shape is remembered for after it was last seen without a picture.
const SEEN_FRAMES: u64 = 8;

struct Kept<T> {
    item: T,
    bytes: usize,
    /// The frame that drew with it last.
    used: u64,
    /// Made in the frame that has not ended yet.
    fresh: bool,
}

/// Pictures by what they show, within a number of them and of bytes.
pub struct Stamps<K, T> {
    kept: HashMap<K, Kept<T>>,
    /// Shapes drawn without a picture, with the frame that did so last.
    seen: HashMap<K, u64>,
    /// Pictures no longer kept, which the frame being drawn may still use.
    gone: Vec<T>,
    frame: u64,
    bytes: usize,
    most: usize,
    most_bytes: usize,
    /// Frames a picture stays without being drawn.
    idle: u64,
    /// Shapes drawn from a picture, pictures made, and shapes blurred anew although their
    /// layer could have been kept, since the surface was opened.
    pub counts: [u64; 3],
}

impl<K: Copy + Eq + Hash, T> Stamps<K, T> {
    pub fn new(most: usize, most_bytes: usize, idle: u64) -> Self {
        Self {
            kept: HashMap::new(),
            seen: HashMap::new(),
            gone: Vec::new(),
            frame: 0,
            bytes: 0,
            most,
            most_bytes,
            idle,
            counts: [0; 3],
        }
    }

    /// The picture of a shape, which this frame now draws with.
    pub fn find(&mut self, key: &K) -> Option<&T> {
        let kept = self.kept.get_mut(key)?;
        kept.used = self.frame;
        self.counts[0] += 1;
        Some(&kept.item)
    }

    /// Notes a shape that has no picture. Returns whether one of `bytes` is to be made now and
    /// given to `keep`: an earlier frame drew the shape too, and there is room, or the pictures
    /// drawn longest ago, which this frame does without, make it.
    pub fn admit(&mut self, key: K, bytes: usize) -> bool {
        let again = self
            .seen
            .insert(key, self.frame)
            .is_some_and(|seen| seen < self.frame);
        if !again || bytes > self.most_bytes || self.most == 0 {
            self.counts[2] += 1;
            return false;
        }
        let mut idle: Vec<_> = self
            .kept
            .iter()
            .filter(|(_, kept)| kept.used < self.frame)
            .map(|(key, kept)| (kept.used, kept.bytes, *key))
            .collect();
        idle.sort_unstable_by_key(|&(used, bytes, _)| (std::cmp::Reverse(used), bytes));
        let (mut count, mut total) = (self.kept.len(), self.bytes);
        let mut leave = Vec::new();
        while count >= self.most || total + bytes > self.most_bytes {
            let Some((_, bytes, key)) = idle.pop() else {
                self.counts[2] += 1;
                return false;
            };
            count -= 1;
            total -= bytes;
            leave.push(key);
        }
        for key in leave {
            if let Some(kept) = self.kept.remove(&key) {
                self.bytes -= kept.bytes;
                self.gone.push(kept.item);
            }
        }
        true
    }

    /// Keeps the picture made for a shape `admit` let in.
    pub fn keep(&mut self, key: K, item: T, bytes: usize) {
        self.seen.remove(&key);
        self.counts[1] += 1;
        self.bytes += bytes;
        let kept = Kept {
            item,
            bytes,
            used: self.frame,
            fresh: true,
        };
        if let Some(before) = self.kept.insert(key, kept) {
            self.bytes -= before.bytes;
            self.gone.push(before.item);
        }
    }

    /// Ends a frame and returns the pictures to destroy: those that made room, those no
    /// recent frame drew, and, unless the GPU received the frame, those made in it.
    pub fn end_frame(&mut self, drawn: bool) -> Vec<T> {
        self.frame += 1;
        let (frame, idle) = (self.frame, self.idle);
        let mut gone = std::mem::take(&mut self.gone);
        let leaving = |_: &K, kept: &mut Kept<T>| {
            let leaves = (kept.fresh && !drawn) || kept.used + idle < frame;
            kept.fresh = false;
            leaves
        };
        for (_, kept) in self.kept.extract_if(leaving) {
            self.bytes -= kept.bytes;
            gone.push(kept.item);
        }
        self.seen.retain(|_, seen| *seen + SEEN_FRAMES >= frame);
        gone
    }

    /// Everything kept, to destroy. A frame must not be under way.
    pub fn clear(&mut self) -> Vec<T> {
        self.bytes = 0;
        self.seen.clear();
        let kept = std::mem::take(&mut self.kept);
        let mut gone = std::mem::take(&mut self.gone);
        gone.extend(kept.into_values().map(|kept| kept.item));
        gone
    }

    pub fn len(&self) -> usize {
        self.kept.len()
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Draws `key` in the frame under way as a surface does: from its picture, or the long
    /// way, making the picture when it is let in. Returns the picture drawn with.
    fn draw(stamps: &mut Stamps<u32, char>, key: u32, picture: char, bytes: usize) -> Option<char> {
        if let Some(kept) = stamps.find(&key) {
            return Some(*kept);
        }
        if !stamps.admit(key, bytes) {
            return None;
        }
        stamps.keep(key, picture, bytes);
        Some(picture)
    }

    #[test]
    fn a_shape_gets_a_picture_the_second_frame_that_draws_it() {
        let mut stamps = Stamps::new(4, 100, 10);
        // Twice in its first frame is still the first time.
        assert_eq!(draw(&mut stamps, 1, 'a', 10), None);
        assert_eq!(draw(&mut stamps, 1, 'a', 10), None);
        assert!(stamps.end_frame(true).is_empty());
        assert_eq!(draw(&mut stamps, 1, 'a', 10), Some('a'));
        // The frame that makes the picture already draws every such shape with it.
        assert_eq!(draw(&mut stamps, 1, 'b', 10), Some('a'));
        assert!(stamps.end_frame(true).is_empty());
        assert_eq!(draw(&mut stamps, 1, 'c', 10), Some('a'));
        assert_eq!((stamps.len(), stamps.bytes()), (1, 10));
        assert_eq!(stamps.counts, [2, 1, 2]);
    }

    #[test]
    fn a_shape_that_is_another_in_every_frame_gets_none() {
        let mut stamps = Stamps::new(4, 100, 10);
        for key in 0..40 {
            assert_eq!(draw(&mut stamps, key, 'a', 10), None);
            assert!(stamps.end_frame(true).is_empty());
        }
        assert_eq!(stamps.len(), 0);
        // Nor is each of them remembered for good.
        assert!(stamps.seen.len() <= SEEN_FRAMES as usize + 1);
        // One seen too long ago is new again.
        assert_eq!(draw(&mut stamps, 0, 'a', 10), None);
    }

    #[test]
    fn the_picture_drawn_longest_ago_makes_room_and_goes_when_the_frame_ends() {
        let mut stamps = Stamps::new(2, 100, 10);
        for key in [1, 2, 3] {
            draw(&mut stamps, key, 'x', 10);
        }
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 1, 'a', 10), Some('a'));
        assert_eq!(draw(&mut stamps, 2, 'b', 10), Some('b'));
        // Both were drawn in this frame, so neither makes room for a third.
        assert_eq!(draw(&mut stamps, 3, 'c', 10), None);
        assert!(stamps.end_frame(true).is_empty());
        assert_eq!(draw(&mut stamps, 2, 'b', 10), Some('b'));
        assert_eq!(draw(&mut stamps, 3, 'c', 10), Some('c'));
        // The frame that took its place may still hold draws with it.
        assert_eq!(stamps.len(), 2);
        assert_eq!(stamps.end_frame(true), ['a']);
        assert_eq!(draw(&mut stamps, 1, 'd', 10), None);
    }

    #[test]
    fn pictures_stay_within_their_bytes_and_one_too_large_is_never_made() {
        let mut stamps = Stamps::new(8, 100, 10);
        for key in [1, 2, 3] {
            draw(&mut stamps, key, 'x', 60);
        }
        draw(&mut stamps, 4, 'x', 101);
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 4, 'x', 101), None);
        assert_eq!(draw(&mut stamps, 1, 'a', 60), Some('a'));
        // 120 bytes are more than 100, and the first is in use.
        assert_eq!(draw(&mut stamps, 2, 'b', 60), None);
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 2, 'b', 60), Some('b'));
        assert_eq!((stamps.len(), stamps.bytes()), (1, 60));
        assert_eq!(stamps.end_frame(true), ['a']);
        // A smaller one fits beside it.
        draw(&mut stamps, 5, 'e', 40);
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 5, 'e', 40), Some('e'));
        assert_eq!((stamps.len(), stamps.bytes()), (2, 100));
    }

    #[test]
    fn a_picture_of_a_frame_the_gpu_never_got_is_not_kept() {
        let mut stamps = Stamps::new(4, 100, 10);
        draw(&mut stamps, 1, 'a', 10);
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 1, 'a', 10), Some('a'));
        assert_eq!(stamps.end_frame(false), ['a']);
        assert_eq!((stamps.len(), stamps.bytes()), (0, 0));
        // The shape starts over, and the picture made then stays through a failed frame.
        assert_eq!(draw(&mut stamps, 1, 'b', 10), None);
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 1, 'b', 10), Some('b'));
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 1, 'c', 10), Some('b'));
        assert!(stamps.end_frame(false).is_empty());
        assert_eq!(stamps.len(), 1);
    }

    #[test]
    fn a_picture_no_frame_draws_goes_and_clearing_returns_each_once() {
        let mut stamps = Stamps::new(4, 100, 2);
        for key in [1, 2] {
            draw(&mut stamps, key, 'x', 10);
        }
        stamps.end_frame(true);
        assert_eq!(draw(&mut stamps, 1, 'a', 10), Some('a'));
        assert_eq!(draw(&mut stamps, 2, 'b', 10), Some('b'));
        let mut gone = Vec::new();
        for _ in 0..4 {
            gone.extend(stamps.end_frame(true));
            assert_eq!(draw(&mut stamps, 2, 'x', 10), Some('b'));
        }
        assert_eq!(gone, ['a']);
        assert_eq!(stamps.clear(), ['b']);
        assert_eq!((stamps.len(), stamps.bytes()), (0, 0));
        assert!(stamps.clear().is_empty());
        assert!(stamps.end_frame(true).is_empty());
    }
}
