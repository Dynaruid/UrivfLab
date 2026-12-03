// SPDX-License-Identifier: BSD-3-Clause
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ScrollEdgeEffect {
    #[default]
    Hidden,
    Automatic,
    Soft,
    Hard,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct ScrollEdgeEffects {
    pub top: ScrollEdgeEffect,
    pub right: ScrollEdgeEffect,
    pub bottom: ScrollEdgeEffect,
    pub left: ScrollEdgeEffect,
}

#[cfg(target_os = "ios")]
#[path = "../ios/scroll_edge_effects.rs"]
pub(crate) mod ios;
