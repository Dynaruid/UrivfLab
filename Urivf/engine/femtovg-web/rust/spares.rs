// SPDX-License-Identifier: BSD-3-Clause
//! Things one frame lets go of and a later one takes again, by what they were made as.

use std::collections::HashMap;
use std::hash::Hash;

/// Items kept for a few frames after their last use.
pub struct Spares<K, T> {
    /// Under each key the items with the frame they were given back in, the oldest first.
    items: HashMap<K, Vec<(u64, T)>>,
    frame: u64,
}

impl<K, T> Default for Spares<K, T> {
    fn default() -> Self {
        Self {
            items: HashMap::new(),
            frame: 0,
        }
    }
}

impl<K: Eq + Hash, T> Spares<K, T> {
    pub fn give(&mut self, key: K, item: T) {
        self.items.entry(key).or_default().push((self.frame, item));
    }

    /// The item given back last, so that the ones a frame has no use for grow old.
    pub fn take(&mut self, key: &K) -> Option<T> {
        self.items.get_mut(key)?.pop().map(|(_, item)| item)
    }

    /// Ends a frame and returns the items that `keep` frames in a row did without.
    pub fn end_frame(&mut self, keep: u64) -> Vec<T> {
        self.frame += 1;
        let frame = self.frame;
        let mut idle = Vec::new();
        self.items.retain(|_, items| {
            let old = items.partition_point(|(given, _)| given + keep < frame);
            idle.extend(items.drain(..old).map(|(_, item)| item));
            !items.is_empty()
        });
        idle
    }

    /// Everything kept.
    pub fn clear(&mut self) -> Vec<T> {
        let items = std::mem::take(&mut self.items);
        items.into_values().flatten().map(|(_, item)| item).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_item_comes_back_under_its_own_key() {
        let mut spares = Spares::default();
        spares.give((64, 64), 'a');
        spares.give((64, 128), 'b');
        assert_eq!(spares.take(&(128, 64)), None);
        assert_eq!(spares.take(&(64, 128)), Some('b'));
        assert_eq!(spares.take(&(64, 128)), None);
        assert_eq!(spares.take(&(64, 64)), Some('a'));
    }

    #[test]
    fn an_item_nobody_takes_goes_after_the_frames_it_is_kept_for() {
        let mut spares = Spares::default();
        spares.give(1, 'a');
        assert!(spares.end_frame(2).is_empty());
        assert!(spares.end_frame(2).is_empty());
        assert_eq!(spares.end_frame(2), ['a']);
        assert_eq!(spares.take(&1), None);
    }

    #[test]
    fn frames_that_need_fewer_items_let_the_rest_go() {
        let mut spares = Spares::default();
        spares.give(1, 'a');
        spares.give(1, 'b');
        // One item a frame serves these, and it is the same one each time.
        let mut gone = Vec::new();
        for _ in 0..4 {
            gone.extend(spares.end_frame(2));
            let item = spares.take(&1).unwrap();
            assert_eq!(item, 'b');
            spares.give(1, item);
        }
        assert_eq!(gone, ['a']);
        assert_eq!(spares.clear(), ['b']);
    }
}
