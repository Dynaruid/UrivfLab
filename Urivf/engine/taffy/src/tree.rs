// SPDX-License-Identifier: BSD-3-Clause
use crate::urivf_commands::*;
use crate::BackendError;
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet, VecDeque},
};

type Answers = HashMap<u32, Vec<(NodeDemand, NodeMeasurement)>>;
struct PendingTree {
    request: TreeRequest,
    demands: Vec<NodeDemand>,
    answers: Answers,
}

enum Evaluation {
    Invalid(BackendError),
    Missing,
    Dependent,
}
impl From<BackendError> for Evaluation {
    fn from(e: BackendError) -> Self {
        Self::Invalid(e)
    }
}
impl Evaluation {
    fn error(self) -> BackendError {
        match self {
            Self::Invalid(e) => e,
            _ => "unexpected external tree measurement",
        }
    }
}
thread_local! {
    // Each WASM instance owns one tree. The native adapter installs the caller's tree for one command.
    static ACTIVE: RefCell<Tree> = RefCell::new(Tree::default());
}

struct SourceGeometry {
    id: u32,
    measured: Option<BoxGeometry>,
    published: Option<BoxGeometry>,
    alternate: Option<BoxGeometry>,
}
impl SourceGeometry {
    fn current(&self, tree: &Tree) -> bool {
        fn equal(saved: Option<BoxGeometry>, current: Option<&BoxGeometry>) -> bool {
            match (saved, current) {
                (None, None) => true,
                (Some(a), Some(b)) => a.same_bits(*b),
                _ => false,
            }
        }
        equal(self.measured, tree.measured.get(&self.id))
            && equal(self.published, tree.published.get(&self.id))
            && equal(self.alternate, tree.alternate.get(&self.id))
    }
}
struct IssuedProjection {
    root: u32,
    source: Vec<SourceGeometry>,
    forecast: TreeForecast,
    draft: HashMap<u32, BoxGeometry>,
}
#[derive(Default)]
pub struct Tree {
    batch_states: VecDeque<(u32, Vec<SourceGeometry>)>,
    next_batch_state: u32,
    projections: VecDeque<IssuedProjection>,
    next_projection: u32,
    pub(crate) frames: crate::scroll_frame::Frames,
    pub(crate) sections: crate::sections::Sections,
    pub(crate) flex: crate::flex::FlexJobs,
    next_handle: u32,
    pending: HashMap<u32, PendingTree>,
    nodes: HashMap<u32, BoxNode>,
    parents: HashMap<u32, u32>,
    measured: HashMap<u32, BoxGeometry>,
    published: HashMap<u32, BoxGeometry>,
    alternate: HashMap<u32, BoxGeometry>,
    intrinsic: HashMap<u32, HashMap<(TreeQuery, u64), f64>>,
    compute_calls: u32,
    compute_micros: f64,
}

impl Tree {
    pub fn execute(
        &mut self,
        packet: &[u8],
        op: fn(&[u8]) -> Result<Vec<u8>, BackendError>,
    ) -> Result<Vec<u8>, BackendError> {
        #[cfg(not(target_arch = "wasm32"))]
        let started = std::time::Instant::now();
        let result = {
            ACTIVE.with_borrow_mut(|active| std::mem::swap(active, self));
            struct Restore<'a>(&'a mut Tree);
            impl Drop for Restore<'_> {
                fn drop(&mut self) {
                    ACTIVE.with_borrow_mut(|active| std::mem::swap(active, self.0));
                }
            }
            let _restore = Restore(self);
            op(packet)
        };
        // Diagnostic totals for this view. A frame observer reads their difference.
        self.compute_calls = self.compute_calls.wrapping_add(1);
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.compute_micros += started.elapsed().as_secs_f64() * 1e6;
        }
        result
    }
    pub(crate) fn compute_stats(&self) -> ComputeStats {
        ComputeStats {
            calls: self.compute_calls,
            micros: self.compute_micros,
        }
    }
}

pub(crate) fn with_tree<T>(f: impl FnOnce(&mut Tree) -> T) -> T {
    ACTIVE.with_borrow_mut(f)
}

pub(crate) fn layout(mut request: TreeRequest) -> Result<TreeResult, BackendError> {
    ACTIVE.with_borrow_mut(|tree| {
        let mut answers = Answers::new();
        if request.ready.len() > 256 {
            return Err("oversized premeasured tree");
        }
        for ready in std::mem::take(&mut request.ready) {
            if answers.contains_key(&ready.id) {
                return Err("duplicate premeasured node");
            }
            let node = request
                .changed
                .iter()
                .find(|n| n.id == ready.id)
                .or_else(|| tree.nodes.get(&ready.id))
                .ok_or("unknown premeasured node")?;
            if request.query != TreeQuery::Layout
                || node.external_revision.is_none()
                || !ready.bounds.valid(true)
                || !ready.size.width.is_finite()
                || !ready.size.height.is_finite()
                || ready.bounds.constrain(ready.size.width, ready.size.height) != ready.size
            {
                return Err("invalid premeasured box");
            }
            answers.insert(
                ready.id,
                vec![(
                    NodeDemand {
                        id: ready.id,
                        bounds: ready.bounds,
                        kind: TreeQuery::Layout,
                        argument: 0.0,
                    },
                    NodeMeasurement {
                        size: Some(ready.size),
                        scalar: None,
                    },
                )],
            );
        }
        tree.layout(request, answers)
    })
}

impl Bounds {
    fn same_bits(self, b: Self) -> bool {
        self.min_width.to_bits() == b.min_width.to_bits()
            && self.max_width.to_bits() == b.max_width.to_bits()
            && self.min_height.to_bits() == b.min_height.to_bits()
            && self.max_height.to_bits() == b.max_height.to_bits()
    }
    pub(crate) fn valid(self, applied: bool) -> bool {
        self.min_width >= 0.0
            && self.min_width <= self.max_width
            && self.min_height >= 0.0
            && self.min_height <= self.max_height
            && (!applied || self.min_width.is_finite() && self.min_height.is_finite())
    }
    pub(crate) fn constrain(self, width: f64, height: f64) -> Size {
        Size {
            width: width.clamp(self.min_width, self.max_width),
            height: height.clamp(self.min_height, self.max_height),
        }
    }
    pub(crate) fn enforce(self, parent: Self) -> Self {
        let min = parent.constrain(self.min_width, self.min_height);
        let max = parent.constrain(self.max_width, self.max_height);
        Self {
            min_width: min.width,
            max_width: max.width,
            min_height: min.height,
            max_height: max.height,
        }
    }
    fn deflate(self, width: f64, height: f64) -> Self {
        Self {
            min_width: (self.min_width - width).max(0.0),
            min_height: (self.min_height - height).max(0.0),
            max_width: (self.max_width - width).max(0.0),
            max_height: (self.max_height - height).max(0.0),
        }
    }
}

impl DelegatePolicy {
    /// The number of children its one rule lays out.
    fn slots(self) -> Option<usize> {
        let count = |flags: &[bool]| flags.iter().filter(|v| **v).count();
        let natural = |v: Option<f64>| v.is_none_or(|v| !v.is_nan());
        if !natural(self.width) || !natural(self.height) {
            return None;
        }
        match (self.toolbar, self.tile, self.title, self.scaffold) {
            (Some(t), None, None, None) => Some(count(&[t.leading, t.middle, t.trailing])),
            (None, Some(_), None, None) => Some(2),
            (None, None, Some(_), None) => Some(1),
            (None, None, None, Some(s)) => {
                Some(1 + count(&[s.app_bar, s.bar, s.footer, s.banner, s.scrim]))
            }
            _ => None,
        }
    }
}
impl TextPolicy {
    const MAX_ROWS: usize = 16;
    fn valid(&self) -> bool {
        let measure = |n: f64| n >= 0.0 && n.is_finite();
        self.rows.len() <= Self::MAX_ROWS
            && self
                .min_intrinsic
                .into_iter()
                .chain(self.max_intrinsic)
                .all(measure)
            && self.rows.iter().all(|r| {
                r.from >= 0.0
                    && r.from <= r.up_to
                    && measure(r.height)
                    && measure(r.longest_line)
                    && measure(r.max_intrinsic)
                    && r.alphabetic.is_finite()
                    && r.ideographic.is_finite()
            })
    }
    /// The frontend lays a paragraph out at the maximum width of its demand.
    fn row(&self, bounds: Bounds) -> Option<(ParagraphDemand, &TextRow)> {
        let demand = crate::leaf::paragraph(ParagraphRequest {
            bounds,
            soft_wrap: self.soft_wrap,
            ellipsis: self.ellipsis,
            intrinsic: false,
        })
        .ok()?;
        let width = demand.max_width;
        let row = self
            .rows
            .iter()
            .find(|r| width >= r.from && width <= r.up_to)?;
        Some((demand, row))
    }
    fn size(&self, bounds: Bounds) -> Option<Size> {
        if !bounds.valid(true) {
            return None;
        }
        let (demand, row) = self.row(bounds)?;
        let basis = if self.longest_line {
            row.longest_line
        } else {
            row.max_intrinsic
        };
        let width = demand.max_width.min(demand.min_width.max(basis));
        if !width.is_finite() {
            return None;
        }
        Some(bounds.constrain(width, row.height))
    }
    fn baseline(&self, bounds: Bounds, ideographic: bool) -> Option<f64> {
        let (_, row) = self.row(bounds)?;
        Some(if ideographic {
            row.ideographic
        } else {
            row.alphabetic
        })
    }
    fn intrinsic(&self, kind: TreeQuery, argument: f64) -> Option<f64> {
        match kind {
            TreeQuery::MinWidth => self.min_intrinsic,
            TreeQuery::MaxWidth => self.max_intrinsic,
            TreeQuery::MinHeight | TreeQuery::MaxHeight => {
                let (_, row) = self.row(Bounds {
                    min_width: argument,
                    max_width: argument,
                    min_height: 0.0,
                    max_height: f64::INFINITY,
                })?;
                Some(row.height)
            }
            _ => None,
        }
    }
}

impl RulePolicy {
    fn valid(self) -> bool {
        let set = [self.limit.is_some(), self.aspect.is_some(), self.offstage];
        set.iter().filter(|v| **v).count() == 1
            && self.limit.is_none_or(|m| m.width >= 0.0 && m.height >= 0.0)
            && self.aspect.is_none_or(|r| r > 0.0 && r.is_finite())
    }
}
impl BoxNode {
    fn padding_values(&self) -> Padding {
        self.padding.unwrap_or(Padding {
            left: 0.0,
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
        })
    }
    fn inner(&self, bounds: Bounds) -> Bounds {
        if let Some(policy) = self.wrap {
            return Bounds {
                min_width: 0.0,
                min_height: 0.0,
                max_width: if policy.horizontal {
                    bounds.max_width
                } else {
                    f64::INFINITY
                },
                max_height: if policy.horizontal {
                    f64::INFINITY
                } else {
                    bounds.max_height
                },
            };
        }
        if self.align.is_some() {
            return Bounds {
                min_width: 0.0,
                min_height: 0.0,
                ..bounds
            };
        }
        if let Some(extra) = self.constrained {
            return extra.enforce(bounds);
        }
        let p = self.padding_values();
        bounds.deflate(p.left + p.right, p.top + p.bottom)
    }
    fn validate(&self) -> Result<(), BackendError> {
        if self.id == 0
            || [
                self.external_revision.is_some(),
                self.minimum.is_some(),
                self.align.is_some(),
                self.flex.is_some(),
                self.stack.is_some(),
                self.wrap.is_some(),
                self.padding.is_some(),
                self.constrained.is_some(),
                self.rule.is_some(),
                self.delegate.is_some(),
            ]
            .iter()
            .filter(|v| **v)
            .count()
                > 1
            || self.external_revision.is_some() && !self.children.is_empty()
            || self
                .text
                .as_ref()
                .is_some_and(|text| self.external_revision.is_none() || !text.valid())
            || self.fixed.is_some_and(|fixed| {
                self.external_revision.is_none() || self.text.is_some() || !fixed.valid(false)
            })
            || self.wrap.is_none()
                && self.flex.is_none()
                && self.stack.is_none()
                && self.delegate.is_none()
                && self.children.len() > 1
            || self.flex.as_ref().is_some_and(|p| {
                p.items.len() != self.children.len()
                    || (p.horizontal && p.cross == FlexCross::Baseline)
            })
            || self.stack.as_ref().is_some_and(|p| {
                p.slots.len() != self.children.len() || p.slots.iter().any(|s| s.size.is_some())
            })
            || self.align.is_some_and(|p| {
                !p.x.is_finite()
                    || !p.y.is_finite()
                    || p.width_factor
                        .into_iter()
                        .chain(p.height_factor)
                        .any(|v| !v.is_finite() || v < 0.0)
            })
            || self
                .minimum
                .is_some_and(|v| !(v.width >= 0.0 && v.height >= 0.0))
            || self.constrained.is_some_and(|c| !c.valid(false))
            || self.rule.is_some_and(|rule| !rule.valid())
            || self
                .delegate
                .is_some_and(|p| p.slots() != Some(self.children.len()))
            || self.padding.is_some_and(|p| {
                [p.top, p.left, p.right, p.bottom]
                    .iter()
                    .any(|v| !v.is_finite() || *v < 0.0)
            })
        {
            return Err("invalid Taffy box node");
        }
        Ok(())
    }
}

struct Pass<'a> {
    tree: &'a Tree,
    answers: &'a Answers,
    dry: bool,
    demands: Vec<NodeDemand>,
    changed: HashMap<u32, BoxNode>,
    removed: HashSet<u32>,
    dirty: HashSet<u32>,
    draft: HashMap<u32, BoxGeometry>,
    order: Vec<u32>,
    path: HashSet<u32>,
    intrinsic: HashMap<u32, HashMap<(TreeQuery, u64), f64>>,
    visited: u32,
    modeled: u32,
}
impl Pass<'_> {
    // Independent child measurements form one ordered batch. A flex or stack
    // with a dependent second phase must finish before visiting later siblings.
    fn batch(
        &mut self,
        children: impl Iterator<Item = (u32, Bounds)>,
    ) -> Result<Vec<Size>, Evaluation> {
        let mut sizes = Vec::new();
        let mut missing = false;
        for (id, bounds) in children {
            match self.measure(id, bounds) {
                Ok(size) => sizes.push(size),
                Err(Evaluation::Missing) => missing = true,
                Err(error) => return Err(error),
            }
        }
        if missing {
            Err(Evaluation::Missing)
        } else {
            Ok(sizes)
        }
    }
    fn store(&mut self, geometry: BoxGeometry) {
        if self.draft.insert(geometry.id, geometry).is_none() {
            self.order.push(geometry.id);
        }
    }
    fn offset(&mut self, id: u32, offset: Offset) {
        let mut geometry = *self
            .draft
            .get(&id)
            .or_else(|| self.tree.measured.get(&id))
            .expect("measured child");
        if geometry.offset != offset {
            geometry.offset = offset;
            self.store(geometry);
        }
    }
    fn answered(&self, demand: &NodeDemand) -> Option<NodeMeasurement> {
        self.answers
            .get(&demand.id)
            .and_then(|values| values.iter().find(|(d, _)| d == demand))
            .map(|value| value.1)
    }
    /// A frontend measurement of this exact demand wins. Otherwise a paragraph
    /// leaf answers from its measured rows, and only an uncovered width is asked.
    fn ask_leaf(
        &mut self,
        node: &BoxNode,
        demand: NodeDemand,
    ) -> Result<NodeMeasurement, Evaluation> {
        if let Some(value) = self.answered(&demand) {
            return Ok(value);
        }
        if let Some(fixed) = node.fixed {
            use TreeQuery::*;
            let known = match demand.kind {
                Layout | Dry => demand.bounds.valid(true).then(|| NodeMeasurement {
                    size: Some(fixed.enforce(demand.bounds).constrain(0.0, 0.0)),
                    scalar: None,
                }),
                // The content decides its baseline after it is laid out.
                Baseline | DryBaseline => None,
                MinWidth | MaxWidth => Some(NodeMeasurement {
                    size: None,
                    scalar: Some(fixed.min_width),
                }),
                MinHeight | MaxHeight => Some(NodeMeasurement {
                    size: None,
                    scalar: Some(fixed.min_height),
                }),
            };
            if let Some(value) = known {
                self.modeled += 1;
                return Ok(value);
            }
        }
        if let Some(text) = &node.text {
            let known = match demand.kind {
                TreeQuery::Layout | TreeQuery::Dry => {
                    text.size(demand.bounds).map(|size| NodeMeasurement {
                        size: Some(size),
                        scalar: None,
                    })
                }
                TreeQuery::Baseline | TreeQuery::DryBaseline => text
                    .baseline(demand.bounds, demand.argument == 1.0)
                    .map(|scalar| NodeMeasurement {
                        size: None,
                        scalar: Some(scalar),
                    }),
                kind => text
                    .intrinsic(kind, demand.argument)
                    .map(|scalar| NodeMeasurement {
                        size: None,
                        scalar: Some(scalar),
                    }),
            };
            if let Some(value) = known {
                self.modeled += 1;
                return Ok(value);
            }
        }
        self.demands.push(demand);
        Err(Evaluation::Missing)
    }
    fn baseline(
        &mut self,
        id: u32,
        kind: TreeQuery,
        argument: f64,
    ) -> Result<Option<f64>, Evaluation> {
        let node = self
            .changed
            .get(&id)
            .or_else(|| self.tree.nodes.get(&id))
            .ok_or("unknown baseline node")?
            .clone();
        let geometry = *self
            .draft
            .get(&id)
            .or_else(|| self.tree.published.get(&id))
            .ok_or("baseline requires measured geometry")?;
        if node.external_revision.is_some() {
            return Ok(self
                .ask_leaf(
                    &node,
                    NodeDemand {
                        id,
                        kind,
                        argument,
                        bounds: geometry.bounds,
                    },
                )?
                .scalar);
        }
        if node.rule.is_some_and(|rule| rule.offstage)
            || node.delegate.is_some_and(|p| p.title.is_none())
        {
            return Ok(None);
        }
        let mut answer: Option<f64> = None;
        let mut missing = false;
        for child in node.children {
            match self.baseline(child, kind, argument) {
                Ok(Some(value)) => {
                    let g = self
                        .draft
                        .get(&child)
                        .or_else(|| self.tree.published.get(&child))
                        .ok_or("missing baseline child position")?;
                    let positioned = value + g.offset.y;
                    answer = Some(answer.map_or(positioned, |old| old.min(positioned)));
                }
                Ok(None) => (),
                Err(Evaluation::Missing) => missing = true,
                Err(e) => return Err(e),
            }
        }
        if missing {
            Err(Evaluation::Missing)
        } else {
            Ok(answer)
        }
    }
    fn intrinsic_size(
        &mut self,
        id: u32,
        kind: TreeQuery,
        argument: f64,
    ) -> Result<f64, Evaluation> {
        use TreeQuery::*;
        let width = matches!(kind, MinWidth | MaxWidth);
        let min = matches!(kind, MinWidth | MinHeight);
        let key = (kind, argument.to_bits());
        if !self.dirty.contains(&id) {
            if let Some(value) = self
                .tree
                .intrinsic
                .get(&id)
                .and_then(|values| values.get(&key))
            {
                return Ok(*value);
            }
        }
        let node = self
            .changed
            .get(&id)
            .or_else(|| self.tree.nodes.get(&id))
            .ok_or("unknown intrinsic node")?
            .clone();
        if !self.path.insert(id) || self.path.len() > 512 {
            return Err("invalid intrinsic subtree".into());
        }
        self.visited += 1;
        let scalar = if node.external_revision.is_some() {
            let demand = NodeDemand {
                id,
                kind,
                argument,
                bounds: Bounds {
                    min_width: 0.0,
                    min_height: 0.0,
                    max_width: f64::INFINITY,
                    max_height: f64::INFINITY,
                },
            };
            self.ask_leaf(&node, demand)?
                .scalar
                .ok_or("external intrinsic measurement is missing")?
        } else if let Some(policy) = node.wrap {
            if width == policy.horizontal {
                let extents = node
                    .children
                    .into_iter()
                    .map(|child| self.intrinsic_size(child, kind, f64::INFINITY))
                    .collect::<Result<Vec<_>, _>>()?;
                crate::wrap::intrinsic(min, policy.spacing, &extents)
            } else {
                let bounds = Bounds {
                    min_width: 0.0,
                    min_height: 0.0,
                    max_width: if width { f64::INFINITY } else { argument },
                    max_height: if width { argument } else { f64::INFINITY },
                };
                self.path.remove(&id);
                let size = self.measure(id, bounds)?;
                if width {
                    size.width
                } else {
                    size.height
                }
            }
        } else if let Some(m) = node.minimum {
            match node.children.first() {
                Some(child) => self.intrinsic_size(*child, kind, argument)?.max(if width {
                    m.width
                } else {
                    m.height
                }),
                None => 0.0,
            }
        } else if node.rule.is_some_and(|rule| rule.offstage) {
            0.0
        } else if let Some(p) = node.delegate {
            // The delegate's size under the other axis alone, as a custom layout reports it.
            if argument.is_nan() {
                return Err("invalid intrinsic extent".into());
            }
            let (low, high) = if argument.is_finite() {
                (argument, argument)
            } else {
                (0.0, f64::INFINITY)
            };
            let size = p.size(if width {
                Bounds {
                    min_width: 0.0,
                    max_width: f64::INFINITY,
                    min_height: low,
                    max_height: high,
                }
            } else {
                Bounds {
                    min_width: low,
                    max_width: high,
                    min_height: 0.0,
                    max_height: f64::INFINITY,
                }
            })?;
            let extent = if width { size.width } else { size.height };
            if extent.is_finite() {
                extent
            } else {
                0.0
            }
        } else if let Some(ratio) = node.rule.and_then(|rule| rule.aspect) {
            if argument.is_nan() {
                return Err("invalid intrinsic extent".into());
            }
            if argument.is_finite() {
                if width {
                    argument * ratio
                } else {
                    argument / ratio
                }
            } else {
                match node.children.first() {
                    Some(child) => self.intrinsic_size(*child, kind, argument)?,
                    None => 0.0,
                }
            }
        } else if let Some(p) = node.align {
            let child = match node.children.first() {
                Some(child) => self.intrinsic_size(*child, kind, argument)?,
                None => 0.0,
            };
            child
                * (if width {
                    p.width_factor
                } else {
                    p.height_factor
                })
                .unwrap_or(1.0)
        } else {
            let padding = node.padding.unwrap_or(Padding {
                left: 0.0,
                right: 0.0,
                top: 0.0,
                bottom: 0.0,
            });
            let (along, cross) = if width {
                (padding.left + padding.right, padding.top + padding.bottom)
            } else {
                (padding.top + padding.bottom, padding.left + padding.right)
            };
            let (low, high) = node.constrained.map_or((0.0, f64::INFINITY), |b| {
                if width {
                    (b.min_width, b.max_width)
                } else {
                    (b.min_height, b.max_height)
                }
            });
            if low == high && high.is_finite() {
                low
            } else {
                let child = match node.children.first() {
                    None => 0.0,
                    Some(child) => {
                        self.intrinsic_size(*child, kind, (argument - cross).max(0.0))?
                    }
                };
                if low == f64::INFINITY {
                    child + along
                } else {
                    (child + along).clamp(low, high)
                }
            }
        };
        self.path.remove(&id);
        self.intrinsic.entry(id).or_default().insert(key, scalar);
        Ok(scalar)
    }
    fn measure(&mut self, id: u32, bounds: Bounds) -> Result<Size, Evaluation> {
        let result = self.measure_node(id, bounds);
        self.path.remove(&id);
        result
    }
    fn measure_node(&mut self, id: u32, bounds: Bounds) -> Result<Size, Evaluation> {
        if self.removed.contains(&id) || !bounds.valid(true) {
            return Err("invalid Taffy tree input".into());
        }
        if !self.dry && !self.dirty.contains(&id) {
            if let Some(previous) = self.tree.measured.get(&id).filter(|g| g.bounds == bounds) {
                return Ok(previous.size);
            }
        }
        if self.path.len() >= 512 || !self.path.insert(id) {
            return Err("cyclic or excessively deep Taffy subtree".into());
        }
        self.visited += 1;
        let node = self
            .changed
            .get(&id)
            .or_else(|| self.tree.nodes.get(&id))
            .ok_or("unknown Taffy node")?
            .clone();
        let mut overflow_extent = 0.0;
        let (size, overflow) = if node.external_revision.is_some() {
            let kind = if self.dry {
                TreeQuery::Dry
            } else {
                TreeQuery::Layout
            };
            let size = self
                .ask_leaf(
                    &node,
                    NodeDemand {
                        id,
                        bounds,
                        kind,
                        argument: 0.0,
                    },
                )?
                .size
                .ok_or("missing external measurement")?;
            if !size.width.is_finite()
                || !size.height.is_finite()
                || bounds.constrain(size.width, size.height) != size
            {
                return Err("external measurement violates its constraints".into());
            }
            (size, false)
        } else if let Some(policy) = node.wrap {
            let inner = node.inner(bounds);
            let sizes = self.batch(node.children.iter().map(|child| (*child, inner)))?;
            let result = crate::wrap::layout(WrapRequest {
                min_width: bounds.min_width,
                max_width: bounds.max_width,
                min_height: bounds.min_height,
                max_height: bounds.max_height,
                horizontal: policy.horizontal,
                flip_main: policy.flip_main,
                flip_cross: policy.flip_cross,
                alignment: policy.alignment,
                run_alignment: policy.run_alignment,
                cross_alignment: policy.cross_alignment,
                spacing: policy.spacing,
                run_spacing: policy.run_spacing,
                children: sizes,
            })?;
            for (&child, pos) in node.children.iter().zip(result.offsets) {
                self.offset(child, pos);
            }
            (result.size, result.overflow)
        } else if let Some(minimum) = node.minimum {
            if let Some(id) = node.children.first() {
                let child = self.measure(*id, bounds)?;
                let result = crate::controls::button(ButtonBox {
                    bounds,
                    minimum,
                    child,
                })?;
                self.offset(*id, result.offset);
                (result.size, false)
            } else {
                (
                    Size {
                        width: 0.0,
                        height: 0.0,
                    },
                    false,
                )
            }
        } else if let Some(policy) = node.flex {
            let mut job = crate::flex::Job::new(FlexStart {
                bounds,
                policy,
                check_unbounded: true,
            })?;
            loop {
                let requests = job.demands();
                if requests.is_empty() {
                    break;
                }
                let sizes = self
                    .batch(
                        requests
                            .iter()
                            .map(|d| (node.children[d.index as usize], d.bounds)),
                    )
                    .map_err(|e| match e {
                        Evaluation::Missing if job.awaits_another_phase() => Evaluation::Dependent,
                        other => other,
                    })?;
                job.accept(
                    sizes
                        .into_iter()
                        .map(|size| ChildMeasurement {
                            size,
                            baseline: None,
                        })
                        .collect(),
                )?;
            }
            let result = job.finish()?;
            for (child, offset) in node.children.iter().zip(result.offsets) {
                self.offset(*child, offset);
            }
            overflow_extent = result.overflow;
            (result.size, overflow_extent > 1e-10)
        } else if let Some(policy) = node.stack {
            let mut slots = policy.slots;
            loop {
                let step = crate::stack::layout(StackRequest {
                    bounds,
                    fit: policy.fit,
                    alignment: policy.alignment,
                    positions: true,
                    children: slots.clone(),
                })?;
                if step.requests.is_empty() {
                    for (child, offset) in node.children.iter().zip(step.offsets) {
                        self.offset(*child, offset);
                    }
                    break (step.size.ok_or("missing Stack size")?, step.overflow);
                }
                let sizes = self
                    .batch(
                        step.requests
                            .iter()
                            .map(|d| (node.children[d.index as usize], d.bounds)),
                    )
                    .map_err(|e| match e {
                        Evaluation::Missing
                            if slots.iter().filter(|slot| slot.size.is_none()).count()
                                > step.requests.len() =>
                        {
                            Evaluation::Dependent
                        }
                        other => other,
                    })?;
                for (d, size) in step.requests.into_iter().zip(sizes) {
                    slots[d.index as usize].size = Some(size);
                }
            }
        } else if let Some(policy) = node.delegate {
            (self.delegate(&node.children, policy, bounds)?, false)
        } else if let Some(rule) = node.rule {
            let child = node.children.first().copied();
            let origin = Offset { x: 0.0, y: 0.0 };
            if let Some(maximum) = rule.limit {
                let inner = crate::sizing::limit(LimitBox { bounds, maximum })?;
                let natural = match child {
                    Some(child) => {
                        let size = self.measure(child, inner)?;
                        self.offset(child, origin);
                        size
                    }
                    None => inner.constrain(0.0, 0.0),
                };
                (bounds.constrain(natural.width, natural.height), false)
            } else if let Some(ratio) = rule.aspect {
                let size = crate::sizing::aspect(AspectBox { bounds, ratio })?;
                if let Some(child) = child {
                    self.measure(
                        child,
                        Bounds {
                            min_width: size.width,
                            max_width: size.width,
                            min_height: size.height,
                            max_height: size.height,
                        },
                    )?;
                    self.offset(child, origin);
                }
                (size, false)
            } else {
                // An offstage box reports no size of its child, but the child is
                // still laid out. A dry measurement does not visit it.
                if let (Some(child), false) = (child, self.dry) {
                    self.measure(child, bounds)?;
                    self.offset(child, origin);
                }
                (bounds.constrain(0.0, 0.0), false)
            }
        } else if let Some(p) = node.align {
            let child = match node.children.first() {
                Some(child) => self.measure(*child, node.inner(bounds))?,
                None => Size {
                    width: 0.0,
                    height: 0.0,
                },
            };
            let shrink = p.shrink.then_some(1.0);
            let size = crate::sizing::align(AlignBox {
                bounds,
                child,
                width_factor: p.width_factor.or(shrink),
                height_factor: p.height_factor.or(shrink),
            })?;
            if let Some(id) = node.children.first() {
                let half_x = (size.width - child.width) / 2.0;
                let half_y = (size.height - child.height) / 2.0;
                self.offset(
                    *id,
                    Offset {
                        x: half_x + p.x * half_x,
                        y: half_y + p.y * half_y,
                    },
                );
            }
            (size, false)
        } else {
            let p = node.padding_values();
            let w = p.left + p.right;
            let h = p.top + p.bottom;
            let inner = node.inner(bounds);
            let child_size = if let Some(&child) = node.children.first() {
                let size = self.measure(child, inner)?;
                self.offset(
                    child,
                    Offset {
                        x: p.left,
                        y: p.top,
                    },
                );
                size
            } else {
                inner.constrain(0.0, 0.0)
            };
            (
                bounds.constrain(child_size.width + w, child_size.height + h),
                false,
            )
        };
        if !size.width.is_finite() || !size.height.is_finite() {
            return Err("unbounded Taffy box size".into());
        }
        self.path.remove(&id);
        let offset = self
            .tree
            .measured
            .get(&id)
            .map_or_else(Offset::default, |g| g.offset);
        self.store(BoxGeometry {
            id,
            bounds,
            size,
            offset,
            overflow,
            overflow_extent,
        });
        Ok(size)
    }
}
impl DelegatePolicy {
    fn size(self, bounds: Bounds) -> Result<Size, BackendError> {
        delegate_size(MeasuredSize {
            bounds,
            natural: Size {
                width: self.width.unwrap_or(bounds.max_width),
                height: self.height.unwrap_or(bounds.max_height),
            },
        })
    }
}
impl Pass<'_> {
    /// A framework-owned custom layout. Children are measured in the order of
    /// the delegate it replaces. A dry measurement reads only the size.
    fn delegate(
        &mut self,
        children: &[u32],
        p: DelegatePolicy,
        bounds: Bounds,
    ) -> Result<Size, Evaluation> {
        let size = p.size(bounds)?;
        if self.dry {
            return Ok(size);
        }
        if !size.width.is_finite() || !size.height.is_finite() {
            return Err("unbounded Taffy box size".into());
        }
        let Size { width, height } = size;
        let zero = Size {
            width: 0.0,
            height: 0.0,
        };
        let origin = Offset { x: 0.0, y: 0.0 };
        let mut rest = children.iter().copied();
        let mut slot = |present: bool| if present { rest.next() } else { None };
        // Another child is measured after these, with constraints that depend on them.
        let dependent = |e| match e {
            Evaluation::Missing => Evaluation::Dependent,
            other => other,
        };
        if let Some(t) = p.toolbar {
            let (leading, middle, trailing) = (slot(t.leading), slot(t.middle), slot(t.trailing));
            let first = leading
                .map(|id| {
                    let tall = Bounds {
                        min_width: 0.0,
                        max_width: width,
                        min_height: height,
                        max_height: height,
                    };
                    (id, tall)
                })
                .into_iter()
                .chain(trailing.map(|id| {
                    let loose = Bounds {
                        min_width: 0.0,
                        max_width: width,
                        min_height: 0.0,
                        max_height: height,
                    };
                    (id, loose)
                }));
            let mut sizes = self
                .batch(first)
                .map_err(|e| if middle.is_some() { dependent(e) } else { e })?
                .into_iter();
            let leading_size = leading.and_then(|_| sizes.next());
            let trailing_size = trailing.and_then(|_| sizes.next());
            let plan = |leading: f64, trailing: Size, middle: Option<Size>| {
                navigation_toolbar(NavigationToolbar {
                    size,
                    leading,
                    trailing,
                    middle,
                    spacing: t.spacing,
                    center: t.center,
                    rtl: t.rtl,
                })
            };
            if let (Some(id), Some(leading)) = (leading, leading_size) {
                self.offset(id, plan(leading.width, zero, None)?.leading);
            }
            let start = leading_size.map_or(0.0, |s| s.width);
            let end = trailing_size.unwrap_or(zero);
            let placed = plan(start, end, None)?;
            if let Some(id) = trailing {
                self.offset(id, placed.trailing);
            }
            if let Some(id) = middle {
                let middle = self.measure(id, placed.slot)?;
                self.offset(id, plan(start, end, Some(middle))?.middle);
            }
        } else if let Some(visibility) = p.tile {
            let loose = Bounds {
                min_width: 0.0,
                max_width: width,
                min_height: 0.0,
                max_height: height,
            };
            let sizes = self.batch(children.iter().map(|id| (*id, loose)))?;
            let offsets = navigation_tile(NavigationTile {
                size,
                icon: sizes[0],
                label: sizes[1],
                visibility,
            })?;
            self.offset(children[0], offsets.icon);
            self.offset(children[1], offsets.label);
        } else if let Some(t) = p.title {
            let id = children[0];
            let inner = title_bar_bounds(TitleBarBounds {
                bounds,
                height: t.height,
                padding: t.padding,
            })?;
            let child = self.measure(id, inner)?;
            let offset = title_bar_offset(TitleBarOffset {
                size,
                child,
                rtl: t.rtl,
                padding: t.padding,
                maximum: t.maximum,
            })?;
            if !offset.x.is_finite() || !offset.y.is_finite() {
                return Err("invalid title position".into());
            }
            self.offset(id, offset);
        } else if let Some(s) = p.scaffold {
            let (app_bar, bar, footer, banner) =
                (slot(s.app_bar), slot(s.bar), slot(s.footer), slot(s.banner));
            let body = slot(true).ok_or("missing scaffold body")?;
            let scrim = slot(s.scrim);
            let full = |limit: f64| Bounds {
                min_width: width,
                max_width: width,
                min_height: 0.0,
                max_height: limit,
            };
            let mut sizes = self
                .batch(app_bar.into_iter().chain(bar).map(|id| (id, full(height))))
                .map_err(dependent)?
                .into_iter();
            let top = app_bar.and_then(|_| sizes.next()).map_or(0.0, |s| s.height);
            if let Some(id) = app_bar {
                self.offset(id, origin);
            }
            let mut frame = ScaffoldFrame {
                size,
                top,
                bar: bar.and_then(|_| sizes.next()).map_or(0.0, |s| s.height),
                footer: 0.0,
                banner: 0.0,
                inset: s.inset,
                view_padding: s.view_padding,
                behind_app: s.behind_app,
                behind_banner: s.behind_banner,
                extend: s.extend,
                floating: s.floating,
            };
            let mut areas = scaffold_areas(frame)?;
            if let Some(id) = bar {
                self.offset(
                    id,
                    Offset {
                        x: 0.0,
                        y: areas.bar_top,
                    },
                );
            }
            if let Some(id) = footer {
                frame.footer = self
                    .measure(id, full(areas.footer_limit))
                    .map_err(dependent)?
                    .height;
                areas = scaffold_areas(frame)?;
                self.offset(
                    id,
                    Offset {
                        x: 0.0,
                        y: areas.footer_top,
                    },
                );
            }
            if let Some(id) = banner {
                frame.banner = self
                    .measure(id, full(areas.banner_limit))
                    .map_err(dependent)?
                    .height;
                self.offset(id, Offset { x: 0.0, y: top });
                areas = scaffold_areas(frame)?;
            }
            let tight = |height: f64| Bounds {
                min_width: width,
                max_width: width,
                min_height: height,
                max_height: height,
            };
            let rest = [
                Some((body, tight(areas.body_height))),
                scrim.map(|id| (id, tight(areas.content_bottom))),
            ];
            self.batch(rest.into_iter().flatten())?;
            self.offset(
                body,
                Offset {
                    x: 0.0,
                    y: areas.body_top,
                },
            );
            if let Some(id) = scrim {
                self.offset(id, origin);
            }
        }
        Ok(size)
    }
}
impl Tree {
    /// Recompute a previously issued placement from this session's registered
    /// policies and the newly measured external leaves before publishing the frame.
    fn geometry_diff(
        &self,
        order: &[u32],
        draft: &HashMap<u32, BoxGeometry>,
    ) -> (Vec<GeometryChange>, Vec<RestoredGeometry>) {
        let mut updates = Vec::new();
        let mut restored: Vec<RestoredGeometry> = Vec::new();
        for &id in order {
            let geometry = draft[&id];
            let old = self.published.get(&id).copied();
            if old.is_some_and(|g| g.same_bits(geometry)) {
                continue;
            }
            let previous = self.alternate.get(&id).copied();
            if previous.is_some_and(|g| g.same_bits(geometry)) {
                let after = updates.len() as u32;
                if let Some(run) = restored.last_mut() {
                    if run.after == after
                        && ((run.first <= run.last && run.last.checked_add(1) == Some(id))
                            || (run.first >= run.last && id.checked_add(1) == Some(run.last)))
                    {
                        run.last = id;
                        continue;
                    }
                }
                restored.push(RestoredGeometry {
                    after,
                    first: id,
                    last: id,
                });
            } else if let Some(change) = geometry.changes(old) {
                updates.push(change);
            }
        }
        (updates, restored)
    }
    /// Include the original publication order and every bit of a changed
    /// geometry. A parent can keep its size while two children exchange places.
    fn fingerprint(&self, order: &[u32], draft: &HashMap<u32, BoxGeometry>) -> GeometryFingerprint {
        let mut value = 0xcbf29ce484222325u64;
        let mut mix = |bits: u64| {
            value ^= bits;
            value = value.rotate_left(13).wrapping_mul(0x100000001b3);
        };
        for &id in order {
            let g = draft[&id];
            if self.published.get(&id).is_some_and(|old| old.same_bits(g)) {
                continue;
            }
            mix(u64::from(id));
            for n in [
                g.bounds.min_width,
                g.bounds.max_width,
                g.bounds.min_height,
                g.bounds.max_height,
                g.size.width,
                g.size.height,
                g.offset.x,
                g.offset.y,
                g.overflow_extent,
            ] {
                mix(n.to_bits());
            }
            mix(u64::from(g.overflow));
        }
        GeometryFingerprint {
            high: (value >> 32) as u32,
            low: value as u32,
        }
    }
    fn commit_geometry(&mut self, draft: HashMap<u32, BoxGeometry>, retain_alternate: bool) {
        // A subtree can also be laid out as its own root. Its registered parent
        // must revisit it before reusing a measurement made at other constraints.
        for (&id, g) in &draft {
            let Some(parent) = self.parents.get(&id).copied() else {
                continue;
            };
            if draft.contains_key(&parent)
                || self
                    .measured
                    .get(&id)
                    .is_some_and(|old| old.size == g.size && old.bounds == g.bounds)
            {
                continue;
            }
            let mut cursor = Some(parent);
            while let Some(ancestor) = cursor {
                if draft.contains_key(&ancestor) {
                    break;
                }
                self.measured.remove(&ancestor);
                self.intrinsic.remove(&ancestor);
                cursor = self.parents.get(&ancestor).copied();
            }
        }
        for (&id, &g) in &draft {
            let previous = self.published.insert(id, g);
            if retain_alternate {
                if let Some(old) = previous {
                    if !old.same_bits(g) {
                        self.alternate.insert(id, old);
                    }
                }
            } else {
                self.alternate.remove(&id);
            }
        }
        self.measured.extend(draft);
    }
    fn readonly_pass<'a>(&'a self, answers: &'a Answers, dirty: HashSet<u32>) -> Pass<'a> {
        Pass {
            tree: self,
            answers,
            dry: false,
            demands: Vec::new(),
            changed: HashMap::new(),
            removed: HashSet::new(),
            dirty,
            draft: HashMap::new(),
            order: Vec::new(),
            path: HashSet::new(),
            intrinsic: HashMap::new(),
            visited: 0,
            modeled: 0,
        }
    }
    fn measured_ancestors(&self, answers: &Answers) -> HashSet<u32> {
        let mut dirty = HashSet::new();
        for (&id, replies) in answers {
            if !replies.iter().any(|(d, m)| {
                d.kind == TreeQuery::Layout
                    && m.size.is_some_and(|s| {
                        self.measured
                            .get(&id)
                            .is_none_or(|old| old.bounds != d.bounds || old.size != s)
                    })
            }) {
                continue;
            }
            let mut cursor = Some(id);
            while let Some(node) = cursor {
                if !dirty.insert(node) {
                    break;
                }
                cursor = self.parents.get(&node).copied();
            }
        }
        dirty
    }
    fn verify_prepared(
        &mut self,
        q: PreparedBoxTree,
        members: &mut HashSet<u32>,
    ) -> Result<HashMap<u32, BoxGeometry>, BackendError> {
        if let Some(fingerprint) = q.fingerprint {
            if !q.leaves.is_empty() {
                return Err("unexpected leaves with a projection");
            }
            if self.issued_projection(q.root, q.bounds).is_none() {
                // An evicted projection can be issued again from exactly the same registered state.
                self.forecast(q.root, q.bounds)
                    .ok_or("expired prepared projection")?;
            }
            let plan = self
                .issued_projection(q.root, q.bounds)
                .ok_or("incomplete or oversized prepared projection")?;
            let placement = plan
                .forecast
                .placement
                .as_ref()
                .ok_or("incomplete prepared projection")?;
            if placement.fingerprint != fingerprint
                || placement.size.width.to_bits() != q.expected.width.to_bits()
                || placement.size.height.to_bits() != q.expected.height.to_bits()
            {
                return Err("prepared tree geometry differs");
            }
            if plan.source.iter().any(|s| !members.insert(s.id)) {
                return Err("overlapping prepared trees");
            }
            return Ok(plan.draft.clone());
        }
        if q.leaves.len() > 256 {
            return Err("oversized prepared tree");
        }
        let mut supplied = HashMap::new();
        for leaf in q.leaves {
            if supplied.insert(leaf.id, leaf).is_some() {
                return Err("duplicate prepared leaf");
            }
        }
        let mut dirty = HashSet::new();
        let mut answers = Answers::new();
        let limit = 256;
        let mut pending = vec![q.root];
        while let Some(id) = pending.pop() {
            if dirty.len() >= limit || !members.insert(id) {
                return Err("overlapping or oversized prepared tree");
            }
            dirty.insert(id);
            let node = self.nodes.get(&id).ok_or("unregistered prepared node")?;
            if node.external_revision.is_some() {
                let Some(leaf) = supplied.remove(&id) else {
                    return Err("missing prepared leaf");
                };
                let demand = NodeDemand {
                    id,
                    bounds: leaf.bounds,
                    kind: TreeQuery::Layout,
                    argument: 0.0,
                };
                answers.insert(
                    id,
                    vec![(
                        demand,
                        NodeMeasurement {
                            size: Some(leaf.size),
                            scalar: None,
                        },
                    )],
                );
            } else {
                if pending.len() + node.children.len() > limit {
                    return Err("oversized prepared tree");
                }
                pending.extend(node.children.iter().copied());
            }
        }
        if !supplied.is_empty() {
            return Err("unknown prepared leaf");
        }
        let mut pass = self.readonly_pass(&answers, dirty);
        let size = pass.measure(q.root, q.bounds).map_err(|e| e.error())?;
        if size != q.expected {
            return Err("prepared tree geometry differs");
        }
        Ok(pass.draft)
    }

    pub(crate) fn publish_prepared(
        &mut self,
        items: Vec<PreparedBoxTree>,
    ) -> Result<PreparedReceipt, BackendError> {
        Ok(self.commit_batch(items, false)?.receipt)
    }

    // A token identifies an exact snapshot in this view, including the
    // alternates that determine what the next geometry diff will restore.
    fn batch_state(&mut self, members: &HashSet<u32>) -> u32 {
        if let Some((token, _)) = self.batch_states.iter().find(|(_, state)| {
            state.len() == members.len()
                && state
                    .iter()
                    .all(|g| members.contains(&g.id) && g.current(self))
        }) {
            return *token;
        }
        let Some(token) = self.next_batch_state.checked_add(1) else {
            return 0;
        };
        let mut snapshot: Vec<SourceGeometry> = members
            .iter()
            .map(|id| SourceGeometry {
                id: *id,
                measured: self.measured.get(id).copied(),
                published: self.published.get(id).copied(),
                alternate: self.alternate.get(id).copied(),
            })
            .collect();
        snapshot.sort_unstable_by_key(|entry| entry.id);
        let mut nodes = members.len()
            + self
                .batch_states
                .iter()
                .map(|(_, s)| s.len())
                .sum::<usize>();
        while self.batch_states.len() >= 4 || nodes > 4096 {
            let Some((_, old)) = self.batch_states.pop_front() else {
                break;
            };
            nodes -= old.len();
        }
        self.batch_states.push_back((token, snapshot));
        self.next_batch_state = token;
        token
    }

    /// The same request can be retried if the response was lost after commit.
    pub(crate) fn restore_transition(
        &mut self,
        q: RestoreTransition,
    ) -> Result<bool, BackendError> {
        let state = |token| {
            self.batch_states
                .iter()
                .find(|(id, _)| *id == token)
                .map(|(_, nodes)| nodes)
        };
        let before = state(q.before).ok_or("expired Taffy batch source")?;
        let after = state(q.after).ok_or("expired Taffy batch destination")?;
        if before.len() != after.len() || !before.iter().zip(after).all(|(a, b)| a.id == b.id) {
            return Err("different Taffy batch scopes");
        }
        if after.iter().all(|g| g.current(self)) {
            return Ok(true);
        }
        if !before.iter().all(|g| g.current(self)) {
            return Err("stale Taffy batch source");
        }
        fn restore(entries: &mut HashMap<u32, BoxGeometry>, id: u32, value: Option<BoxGeometry>) {
            if let Some(value) = value {
                entries.insert(id, value);
            } else {
                entries.remove(&id);
            }
        }
        for g in after {
            restore(&mut self.measured, g.id, g.measured);
            restore(&mut self.published, g.id, g.published);
            restore(&mut self.alternate, g.id, g.alternate);
        }
        Ok(true)
    }
    pub(crate) fn commit_batch(
        &mut self,
        items: Vec<PreparedBoxTree>,
        certify: bool,
    ) -> Result<BatchTransition, BackendError> {
        if items.len() > 64 {
            return Err("oversized prepared tree batch");
        }
        // A standalone root cannot invalidate an ancestor outside the snapshot.
        let independent = certify
            && !items.is_empty()
            && items
                .iter()
                .all(|item| item.revisions.is_empty() && !self.parents.contains_key(&item.root));
        let count = items.len() as u32;
        let mut members = HashSet::new();
        let mut verified = Vec::with_capacity(items.len());
        for mut item in items {
            let revisions = std::mem::take(&mut item.revisions);
            if !revisions.is_empty() {
                if item.fingerprint.is_some() || revisions.len() > item.leaves.len() {
                    return Err("invalid prepared revisions");
                }
                let leaves: HashSet<_> = item.leaves.iter().map(|leaf| leaf.id).collect();
                let mut seen = HashSet::new();
                for update in &revisions {
                    if !seen.insert(update.id)
                        || !leaves.contains(&update.id)
                        || self
                            .nodes
                            .get(&update.id)
                            .is_none_or(|node| node.external_revision.is_none())
                        || update.text.as_ref().is_some_and(|text| !text.valid())
                    {
                        return Err("invalid prepared external revision");
                    }
                }
            }
            let root = item.root;
            let known = item.known_return;
            let observed = item.fingerprint.is_some();
            let previous = if observed {
                self.measured
                    .get(&root)
                    .map(|g| g.bounds)
                    .filter(|b| *b != item.bounds)
            } else {
                None
            };
            let draft = self.verify_prepared(item, &mut members)?;
            verified.push((root, observed, previous, draft, revisions, known));
        }
        let certify = independent
            && members.len() <= 2048
            && verified.iter().all(|(_, _, _, draft, _, _)| {
                draft.iter().all(|(id, g)| {
                    self.parents
                        .get(id)
                        .is_none_or(|parent| draft.contains_key(parent))
                        || self
                            .measured
                            .get(id)
                            .is_some_and(|old| old.size == g.size && old.bounds == g.bounds)
                })
            });
        let before = if certify {
            self.batch_state(&members)
        } else {
            self.batch_states.clear();
            0
        };
        let mut next = Vec::new();
        for (root, observed, previous, draft, revisions, known) in verified {
            for update in revisions {
                self.projections
                    .retain(|p| !p.source.iter().any(|s| s.id == update.id));
                let node = self.nodes.get_mut(&update.id).unwrap();
                node.external_revision = Some(update.revision);
                node.text = update.text;
                let mut cursor = Some(update.id);
                while let Some(id) = cursor {
                    self.intrinsic.remove(&id);
                    if !draft.contains_key(&id) {
                        self.measured.remove(&id);
                    }
                    cursor = self.parents.get(&id).copied();
                }
            }
            self.commit_geometry(draft, observed);
            if let Some(bounds) = previous {
                next.push((root, bounds, known));
            }
        }
        let forecasts = next
            .into_iter()
            .filter_map(|(root, bounds, known)| {
                if known != 0
                    && self
                        .issued_projection(root, bounds)
                        .is_some_and(|p| p.forecast.ticket == known)
                {
                    return Some(RootForecast {
                        root,
                        ticket: known,
                        forecast: None,
                    });
                }
                let forecast = self.forecast(root, bounds)?;
                Some(RootForecast {
                    root,
                    ticket: forecast.ticket,
                    forecast: Some(forecast),
                })
            })
            .collect();
        let after = if certify {
            self.batch_state(&members)
        } else {
            0
        };
        Ok(BatchTransition {
            before,
            after,
            receipt: PreparedReceipt { count, forecasts },
        })
    }

    pub(crate) fn resume(&mut self, reply: TreeResume) -> Result<TreeResult, BackendError> {
        let PendingTree {
            request,
            demands,
            mut answers,
        } = self
            .pending
            .remove(&reply.handle)
            .ok_or("invalid Taffy tree resume handle")?;
        if reply.cancel {
            return Ok(TreeResult::pending(0, Vec::new()));
        }
        if demands.len() != reply.measured.len() {
            return Err("invalid Taffy tree resume count");
        }
        for (d, s) in demands.into_iter().zip(reply.measured) {
            answers.entry(d.id).or_default().push((d, s));
        }
        self.layout(request, answers)
    }

    /// An alternate viewport can reuse this first demand batch only while the
    /// registered subtree is unchanged. This pass never commits or runs a leaf.
    fn issued_projection(&self, root: u32, bounds: Bounds) -> Option<&IssuedProjection> {
        self.projections.iter().rev().find(|p| {
            p.root == root
                && p.forecast.bounds.same_bits(bounds)
                && p.source.iter().all(|g| g.current(self))
        })
    }
    fn remember_projection(
        &mut self,
        root: u32,
        forecast: &mut TreeForecast,
        draft: HashMap<u32, BoxGeometry>,
    ) {
        let mut pending = vec![root];
        let mut source = Vec::new();
        while let Some(id) = pending.pop() {
            let Some(n) = self.nodes.get(&id) else { return };
            if source.len() + pending.len() + n.children.len() >= 2048 {
                return;
            }
            pending.extend(n.children.iter().copied());
            source.push(SourceGeometry {
                id,
                measured: self.measured.get(&id).copied(),
                published: self.published.get(&id).copied(),
                alternate: self.alternate.get(&id).copied(),
            });
        }
        self.projections
            .retain(|p| p.root != root || !p.forecast.bounds.same_bits(forecast.bounds));
        let mut weight = source.len()
            + self
                .projections
                .iter()
                .map(|p| p.source.len())
                .sum::<usize>();
        while weight > 4096 || self.projections.len() >= 32 {
            let Some(old) = self.projections.pop_front() else {
                break;
            };
            weight -= old.source.len();
        }
        if let Some(ticket) = self.next_projection.checked_add(1) {
            self.next_projection = ticket;
            forecast.ticket = ticket;
        }
        self.projections.push_back(IssuedProjection {
            root,
            source,
            forecast: forecast.clone(),
            draft,
        });
    }
    fn forecast(&mut self, root: u32, bounds: Bounds) -> Option<TreeForecast> {
        if let Some(plan) = self.issued_projection(root, bounds) {
            return Some(plan.forecast.clone());
        }

        let mut answers = Answers::new();
        let mut waves = Vec::new();
        // A bounded read-only pass can follow dependent constraints using prior
        // actual leaf sizes. The view must confirm each complete wave in order.
        for _ in 0..16 {
            let mut pass = self.readonly_pass(&answers, self.measured_ancestors(&answers));
            match pass.measure(root, bounds) {
                Ok(size) if pass.visited <= 2048 => {
                    let (changed, restored) = self.geometry_diff(&pass.order, &pass.draft);
                    let mut forecast = TreeForecast {
                        ticket: 0,
                        bounds,
                        waves,
                        demands: Vec::new(),
                        placement: Some(ForecastPlacement {
                            fingerprint: self.fingerprint(&pass.order, &pass.draft),
                            size,
                            changed,
                            restored,
                        }),
                    };
                    let draft = pass.draft;
                    self.remember_projection(root, &mut forecast, draft);
                    return Some(forecast);
                }
                Err(Evaluation::Missing | Evaluation::Dependent)
                    if !pass.demands.is_empty()
                        && pass.demands.len() + answers.len() <= 256
                        && pass.demands.iter().all(|d| d.kind == TreeQuery::Layout) =>
                {
                    let demands = pass.demands;
                    let mut leaves = Vec::new();
                    let mut seen = HashSet::new();
                    if demands
                        .iter()
                        .any(|d| answers.contains_key(&d.id) || !seen.insert(d.id))
                    {
                        break;
                    }
                    let mut measurements = Vec::with_capacity(demands.len());
                    for d in &demands {
                        let known = [
                            (false, self.published.get(&d.id)),
                            (true, self.alternate.get(&d.id)),
                        ]
                        .into_iter()
                        .find_map(|(alternate, g)| {
                            let g = g?;
                            let b = g.bounds;
                            (b.min_width.to_bits() == d.bounds.min_width.to_bits()
                                && b.max_width.to_bits() == d.bounds.max_width.to_bits()
                                && b.min_height.to_bits() == d.bounds.min_height.to_bits()
                                && b.max_height.to_bits() == d.bounds.max_height.to_bits())
                            .then_some((alternate, g))
                        });
                        let Some((alternate, g)) = known else {
                            return Some(TreeForecast {
                                ticket: 0,
                                bounds,
                                waves,
                                demands,
                                placement: None,
                            });
                        };
                        leaves.push(ConfirmedBox {
                            id: d.id,
                            alternate,
                        });
                        measurements.push(g.size);
                    }
                    for (d, size) in demands.into_iter().zip(measurements) {
                        answers.insert(
                            d.id,
                            vec![(
                                d,
                                NodeMeasurement {
                                    size: Some(size),
                                    scalar: None,
                                },
                            )],
                        );
                    }
                    waves.push(ForecastWave { leaves });
                }
                _ => break,
            }
        }
        if waves.is_empty() {
            None
        } else {
            Some(TreeForecast {
                ticket: 0,
                bounds,
                waves,
                demands: Vec::new(),
                placement: None,
            })
        }
    }
    fn layout(&mut self, q: TreeRequest, answers: Answers) -> Result<TreeResult, BackendError> {
        self.batch_states.clear();
        let previous = if q.request_forecast && q.query == TreeQuery::Layout {
            self.measured
                .get(&q.root)
                .map(|g| g.bounds)
                .filter(|bounds| *bounds != q.bounds)
        } else {
            None
        };
        let mut changed = HashMap::new();
        let removed: HashSet<_> = q.removed.into_iter().collect();
        for node in q.changed {
            node.validate()?;
            if removed.contains(&node.id) || changed.insert(node.id, node).is_some() {
                return Err("duplicate Taffy update");
            }
        }
        let mut dirty = self.measured_ancestors(&answers);
        for &id in changed.keys().chain(removed.iter()) {
            let mut cursor = Some(id);
            while let Some(node) = cursor {
                if !dirty.insert(node) {
                    break;
                }
                cursor = self.parents.get(&node).copied();
            }
        }
        let mut attached = HashMap::new();
        for (&id, node) in &changed {
            for &child in &node.children {
                if removed.contains(&child)
                    || !changed.contains_key(&child) && !self.nodes.contains_key(&child)
                    || attached.insert(child, id).is_some()
                    || self.parents.get(&child).is_some_and(|old| {
                        *old != id && !changed.contains_key(old) && !removed.contains(old)
                    })
                {
                    return Err("invalid Taffy child ownership");
                }
            }
        }
        // Validate the prospective parent links even for updates outside this query root.
        for &id in changed.keys() {
            let mut current = Some(id);
            for depth in 0..=512 {
                let Some(node) = current else {
                    break;
                };
                if depth == 512 {
                    return Err("cyclic or excessively deep Taffy tree");
                }
                current = attached
                    .get(&node)
                    .or_else(|| {
                        self.parents
                            .get(&node)
                            .filter(|p| !changed.contains_key(*p) && !removed.contains(*p))
                    })
                    .copied();
            }
        }
        let mut pass = Pass {
            tree: self,
            answers: &answers,
            dry: q.query != TreeQuery::Layout,
            demands: Vec::new(),
            changed,
            removed,
            dirty,
            draft: HashMap::new(),
            order: Vec::new(),
            path: HashSet::new(),
            intrinsic: HashMap::new(),
            visited: 0,
            modeled: 0,
        };
        if !(q.argument >= 0.0) {
            return Err("invalid intrinsic dimension");
        }
        let zero = Size {
            width: 0.0,
            height: 0.0,
        };
        let computed: Result<(Size, Option<f64>), Evaluation> = (|| match q.query {
            TreeQuery::Layout | TreeQuery::Dry => Ok((pass.measure(q.root, q.bounds)?, None)),
            TreeQuery::DryBaseline => {
                let size = pass.measure(q.root, q.bounds)?;
                Ok((size, pass.baseline(q.root, q.query, q.argument)?))
            }
            TreeQuery::Baseline => Ok((zero, pass.baseline(q.root, q.query, q.argument)?)),
            kind => Ok((zero, Some(pass.intrinsic_size(q.root, kind, q.argument)?))),
        })();
        let (size, scalar) = match computed {
            Ok(value) => value,
            Err(Evaluation::Missing | Evaluation::Dependent) if !pass.demands.is_empty() => {
                let request = TreeRequest {
                    changed: pass.changed.into_values().collect(),
                    removed: pass.removed.into_iter().collect(),
                    ..q
                };
                let demands = pass.demands;
                self.next_handle = self
                    .next_handle
                    .checked_add(1)
                    .ok_or("Taffy tree handles exhausted")?;
                self.pending.insert(
                    self.next_handle,
                    PendingTree {
                        request,
                        demands: demands.clone(),
                        answers,
                    },
                );
                return Ok(TreeResult::pending(self.next_handle, demands));
            }
            Err(e) => return Err(e.error()),
        };
        let Pass {
            changed,
            removed,
            dirty,
            draft,
            order,
            intrinsic,
            visited,
            modeled,
            ..
        } = pass;
        // All fallible validation and computation precedes mutation of the live session.
        if !changed.is_empty() || !removed.is_empty() {
            self.projections.retain(|p| {
                !p.source
                    .iter()
                    .any(|s| changed.contains_key(&s.id) || removed.contains(&s.id))
            });
        }
        for id in removed.iter().chain(changed.keys()) {
            if let Some(old) = self.nodes.remove(id) {
                for child in old.children {
                    self.parents.remove(&child);
                }
            }
        }
        for id in removed {
            self.parents.remove(&id);
            self.published.remove(&id);
            self.alternate.remove(&id);
        }
        for id in dirty {
            self.measured.remove(&id);
            self.intrinsic.remove(&id);
        }
        for (id, values) in intrinsic {
            let cached = self.intrinsic.entry(id).or_default();
            if cached.len() + values.len() > 64 {
                cached.clear();
            }
            cached.extend(values);
        }
        self.nodes.extend(changed);
        self.parents.extend(attached);
        let (updates, restored) = if q.query == TreeQuery::Layout {
            let changes = self.geometry_diff(&order, &draft);
            self.commit_geometry(draft, true);
            changes
        } else {
            (Vec::new(), Vec::new())
        };
        Ok(TreeResult {
            prepared_forecasts: Vec::new(),
            forecast: previous.and_then(|b| self.forecast(q.root, b)),
            handle: 0,
            demands: Vec::new(),
            size,
            scalar,
            changed: updates,
            restored,
            visited,
            modeled,
        })
    }
}

impl BoxGeometry {
    fn same_bits(self, other: Self) -> bool {
        self.bounds.min_width.to_bits() == other.bounds.min_width.to_bits()
            && self.bounds.max_width.to_bits() == other.bounds.max_width.to_bits()
            && self.bounds.min_height.to_bits() == other.bounds.min_height.to_bits()
            && self.bounds.max_height.to_bits() == other.bounds.max_height.to_bits()
            && self.size.width.to_bits() == other.size.width.to_bits()
            && self.size.height.to_bits() == other.size.height.to_bits()
            && self.offset.x.to_bits() == other.offset.x.to_bits()
            && self.offset.y.to_bits() == other.offset.y.to_bits()
            && self.overflow == other.overflow
            && self.overflow_extent.to_bits() == other.overflow_extent.to_bits()
    }
    fn changes(self, previous: Option<Self>) -> Option<GeometryChange> {
        let whole = || GeometryChange {
            id: self.id,
            whole: Some(self),
            fields: Vec::new(),
        };
        let Some(old) = previous else {
            return Some(whole());
        };
        let mut fields = Vec::new();
        use GeometryField::*;
        for (field, before, value) in [
            (MinWidth, old.bounds.min_width, self.bounds.min_width),
            (MaxWidth, old.bounds.max_width, self.bounds.max_width),
            (MinHeight, old.bounds.min_height, self.bounds.min_height),
            (MaxHeight, old.bounds.max_height, self.bounds.max_height),
            (Width, old.size.width, self.size.width),
            (Height, old.size.height, self.size.height),
            (X, old.offset.x, self.offset.x),
            (Y, old.offset.y, self.offset.y),
            (
                Overflow,
                f64::from(u8::from(old.overflow)),
                f64::from(u8::from(self.overflow)),
            ),
            (OverflowExtent, old.overflow_extent, self.overflow_extent),
        ] {
            if before.to_bits() != value.to_bits() {
                fields.push(GeometryValue { field, value });
                if fields.len() > 6 {
                    return Some(whole());
                }
            }
        }
        if fields.is_empty() {
            None
        } else {
            Some(GeometryChange {
                id: self.id,
                whole: None,
                fields,
            })
        }
    }
}

impl TreeResult {
    fn pending(handle: u32, demands: Vec<NodeDemand>) -> Self {
        Self {
            prepared_forecasts: Vec::new(),
            forecast: None,
            handle,
            demands,
            size: Size {
                width: 0.0,
                height: 0.0,
            },
            scalar: None,
            changed: Vec::new(),
            restored: Vec::new(),
            visited: 0,
            modeled: 0,
        }
    }
}

pub(crate) fn single(q: SingleBox) -> Result<SinglePlacement, BackendError> {
    let node = BoxNode {
        id: 1,
        minimum: None,
        flex: None,
        stack: None,
        align: None,
        children: Vec::new(),
        external_revision: None,
        text: None,
        fixed: None,
        delegate: None,
        rule: None,
        wrap: None,
        padding: q.padding,
        constrained: q.constrained,
    };
    node.validate()?;
    if !q.bounds.valid(true) {
        return Err("invalid single box bounds");
    }
    let inner = node.inner(q.bounds);
    let size = q.child.unwrap_or_else(|| inner.constrain(0.0, 0.0));
    if q.child.is_some() && inner.constrain(size.width, size.height) != size {
        return Err("invalid measured single box child");
    }
    let p = node.padding_values();
    let size = q.bounds.constrain(
        (p.left + p.right) + size.width,
        (p.top + p.bottom) + size.height,
    );
    Ok(SinglePlacement {
        forward_child_size: p.left == 0.0 && p.top == 0.0 && p.right == 0.0 && p.bottom == 0.0,
        inner,
        size,
        offset: Offset {
            x: p.left,
            y: p.top,
        },
    })
}
