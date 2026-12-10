// SPDX-License-Identifier: BSD-3-Clause
use crate::BackendError;

pub const NAMESPACE: &str = "urivf.taffy";

#[derive(Clone, Copy, PartialEq)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, PartialEq, Default)]
pub struct Offset {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Alignment {
    Start,
    End,
    Center,
    SpaceBetween,
    SpaceAround,
    SpaceEvenly,
}

#[derive(Clone, Copy, PartialEq)]
pub enum CrossAlignment {
    Start,
    End,
    Center,
}

pub struct WrapRequest {
    pub min_width: f64,
    pub max_width: f64,
    pub min_height: f64,
    pub max_height: f64,
    pub horizontal: bool,
    pub flip_main: bool,
    pub flip_cross: bool,
    pub alignment: Alignment,
    pub run_alignment: Alignment,
    pub cross_alignment: CrossAlignment,
    pub spacing: f64,
    pub run_spacing: f64,
    pub children: Vec<Size>,
}

pub struct WrapResult {
    pub size: Size,
    pub overflow: bool,
    pub offsets: Vec<Offset>,
}

#[derive(Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min_width: f64,
    pub max_width: f64,
    pub min_height: f64,
    pub max_height: f64,
}

#[derive(Clone, Copy, PartialEq)]
pub struct Padding {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Copy, PartialEq)]
pub struct WrapPolicy {
    pub horizontal: bool,
    pub flip_main: bool,
    pub flip_cross: bool,
    pub alignment: Alignment,
    pub run_alignment: Alignment,
    pub cross_alignment: CrossAlignment,
    pub spacing: f64,
    pub run_spacing: f64,
}

#[derive(Clone, Copy, PartialEq)]
pub struct AlignPolicy {
    pub width_factor: Option<f64>,
    pub height_factor: Option<f64>,
    pub shrink: bool,
    pub x: f64,
    pub y: f64,
}
/// One measured paragraph layout. It holds for every layout width in `from..=up_to`.
#[derive(Clone, Copy, PartialEq)]
pub struct TextRow {
    pub from: f64,
    pub up_to: f64,
    pub height: f64,
    pub longest_line: f64,
    pub max_intrinsic: f64,
    pub alphabetic: f64,
    pub ideographic: f64,
}
/// Width-independent measurements of an ordinary paragraph leaf. The frontend
/// still owns shaping and line breaking; a width outside `rows` is measured there.
#[derive(Clone, PartialEq)]
pub struct TextPolicy {
    pub soft_wrap: bool,
    pub ellipsis: bool,
    pub longest_line: bool,
    pub min_intrinsic: Option<f64>,
    pub max_intrinsic: Option<f64>,
    pub rows: Vec<TextRow>,
}
/// A single-child box whose size follows one fixed rule. Exactly one rule is set.
#[derive(Clone, Copy, PartialEq)]
pub struct RulePolicy {
    /// LimitedBox: the maximum applied on an unbounded axis.
    pub limit: Option<Size>,
    /// AspectRatio: width divided by height.
    pub aspect: Option<f64>,
    /// Offstage: takes the smallest size and still lays out its child.
    pub offstage: bool,
}
/// A toolbar's leading, middle and trailing children, in that order when present.
#[derive(Clone, Copy, PartialEq)]
pub struct ToolbarSlots {
    pub leading: bool,
    pub middle: bool,
    pub trailing: bool,
    pub spacing: f64,
    pub center: bool,
    pub rtl: bool,
}
/// The only child of a title bar.
#[derive(Clone, Copy, PartialEq)]
pub struct TitleSlot {
    pub height: Option<f64>,
    pub padding: Padding,
    pub rtl: bool,
    pub maximum: f64,
}
/// A scaffold's children in this order when present: app bar, bottom bar,
/// footer, banner, the body, body scrim.
#[derive(Clone, Copy, PartialEq)]
pub struct ScaffoldSlots {
    pub app_bar: bool,
    pub bar: bool,
    pub footer: bool,
    pub banner: bool,
    pub scrim: bool,
    pub inset: f64,
    pub view_padding: f64,
    pub behind_app: bool,
    pub behind_banner: bool,
    pub extend: bool,
    pub floating: bool,
}
/// A custom layout whose delegate the framework owns. Exactly one rule is set.
#[derive(Clone, Copy, PartialEq)]
pub struct DelegatePolicy {
    /// The delegate's own size. An absent axis takes the incoming maximum.
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub toolbar: Option<ToolbarSlots>,
    /// A navigation tile's icon and label, with the visibility of the label.
    pub tile: Option<f64>,
    pub title: Option<TitleSlot>,
    pub scaffold: Option<ScaffoldSlots>,
}
#[derive(Clone, PartialEq)]
pub struct BoxNode {
    pub delegate: Option<DelegatePolicy>,
    pub text: Option<TextPolicy>,
    /// A leaf whose size is these constraints enforced by the incoming ones,
    /// whatever it draws. The frontend lays its content out after the placement.
    pub fixed: Option<Bounds>,
    pub rule: Option<RulePolicy>,
    pub minimum: Option<Size>,
    pub flex: Option<FlexPolicy>,
    pub stack: Option<StackPolicy>,
    pub align: Option<AlignPolicy>,
    pub id: u32,
    pub external_revision: Option<u32>,
    pub children: Vec<u32>,
    pub wrap: Option<WrapPolicy>,
    pub padding: Option<Padding>,
    pub constrained: Option<Bounds>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum TreeQuery {
    Layout,
    Dry,
    MinWidth,
    MaxWidth,
    MinHeight,
    MaxHeight,
    DryBaseline,
    Baseline,
}

pub struct ReadyBox {
    pub id: u32,
    pub bounds: Bounds,
    pub size: Size,
}
pub struct TreeRequest {
    pub request_forecast: bool,
    pub ready: Vec<ReadyBox>,
    pub root: u32,
    pub bounds: Bounds,
    pub query: TreeQuery,
    pub argument: f64,
    pub changed: Vec<BoxNode>,
    pub removed: Vec<u32>,
}

#[derive(Clone, Copy, PartialEq)]
pub struct BoxGeometry {
    pub overflow_extent: f64,
    pub id: u32,
    pub bounds: Bounds,
    pub size: Size,
    pub offset: Offset,
    pub overflow: bool,
}

#[derive(Clone)]
pub enum GeometryField {
    MinWidth,
    MaxWidth,
    MinHeight,
    MaxHeight,
    Width,
    Height,
    X,
    Y,
    Overflow,
    OverflowExtent,
}
#[derive(Clone)]
pub struct GeometryValue {
    pub field: GeometryField,
    pub value: f64,
}
#[derive(Clone)]
pub struct GeometryChange {
    pub id: u32,
    pub whole: Option<BoxGeometry>,
    pub fields: Vec<GeometryValue>,
}

#[derive(Clone)]
pub struct RestoredGeometry {
    pub after: u32,
    pub first: u32,
    pub last: u32,
}
#[derive(Clone, PartialEq)]
pub struct ConfirmedBox {
    pub id: u32,
    pub alternate: bool,
}
#[derive(Clone)]
pub struct ForecastWave {
    pub leaves: Vec<ConfirmedBox>,
}
#[derive(Clone, Copy, PartialEq)]
pub struct GeometryFingerprint {
    pub high: u32,
    pub low: u32,
}
#[derive(Clone)]
pub struct ForecastPlacement {
    pub fingerprint: GeometryFingerprint,
    pub size: Size,
    pub changed: Vec<GeometryChange>,
    pub restored: Vec<RestoredGeometry>,
}
#[derive(Clone)]
pub struct TreeForecast {
    pub ticket: u32,
    pub waves: Vec<ForecastWave>,
    pub placement: Option<ForecastPlacement>,
    pub bounds: Bounds,
    pub demands: Vec<NodeDemand>,
}
pub struct RootForecast {
    pub root: u32,
    pub ticket: u32,
    pub forecast: Option<TreeForecast>,
}
pub struct RestoreTransition {
    pub before: u32,
    pub after: u32,
}
pub fn restore_box_transition(q: RestoreTransition) -> Result<bool, BackendError> {
    crate::tree::with_tree(|tree| tree.restore_transition(q))
}
pub struct BatchTransition {
    pub before: u32,
    pub after: u32,
    pub receipt: PreparedReceipt,
}
pub fn publish_box_transition(
    items: Vec<PreparedBoxTree>,
) -> Result<BatchTransition, BackendError> {
    crate::tree::with_tree(|tree| tree.commit_batch(items, true))
}
pub struct PreparedReceipt {
    pub count: u32,
    pub forecasts: Vec<RootForecast>,
}
pub struct TreeResult {
    pub prepared_forecasts: Vec<RootForecast>,
    pub forecast: Option<TreeForecast>,
    pub handle: u32,
    pub demands: Vec<NodeDemand>,
    pub size: Size,
    pub scalar: Option<f64>,
    pub changed: Vec<GeometryChange>,
    pub restored: Vec<RestoredGeometry>,
    pub visited: u32,
    /// Paragraph leaf queries answered from measured rows without a frontend callback.
    pub modeled: u32,
}

#[derive(Clone, Copy, PartialEq)]
pub struct NodeDemand {
    pub kind: TreeQuery,
    pub argument: f64,
    pub id: u32,
    pub bounds: Bounds,
}
#[derive(Clone, Copy)]
pub struct NodeMeasurement {
    pub size: Option<Size>,
    pub scalar: Option<f64>,
}
pub struct TreeResume {
    pub handle: u32,
    pub measured: Vec<NodeMeasurement>,
    pub cancel: bool,
}
pub struct ComputeStats {
    pub calls: u32,
    pub micros: f64,
}
/// Diagnostic totals of the native host's time inside the engine for this view.
/// The WASM transport is synchronous and reports zero; its round trip is the computation.
pub fn compute_stats(version: u32) -> Result<ComputeStats, BackendError> {
    if version != 1 {
        return Err("unsupported compute statistics version");
    }
    Ok(crate::tree::with_tree(|tree| tree.compute_stats()))
}
pub fn resume_tree(input: TreeResume) -> Result<TreeResult, BackendError> {
    crate::tree::with_tree(|tree| tree.resume(input))
}

pub fn layout_tree(input: TreeRequest) -> Result<TreeResult, BackendError> {
    crate::tree::layout(input)
}

pub fn layout_wrap(input: WrapRequest) -> Result<WrapResult, BackendError> {
    crate::wrap::layout(input)
}

#[derive(Clone, Copy, PartialEq)]
pub enum FlexCross {
    Start,
    End,
    Center,
    Stretch,
    Baseline,
}

#[derive(Clone, Copy, PartialEq)]
pub struct FlexItem {
    pub flex: f64,
    pub tight: bool,
}

#[derive(Clone, PartialEq)]
pub struct FlexPolicy {
    pub horizontal: bool,
    pub maximize: bool,
    pub alignment: Alignment,
    pub cross: FlexCross,
    pub flip_main: bool,
    pub flip_cross: bool,
    pub spacing: f64,
    pub items: Vec<FlexItem>,
}

pub struct FlexStart {
    pub bounds: Bounds,
    pub policy: FlexPolicy,
    pub check_unbounded: bool,
}

pub struct FlexRequest {
    pub handle: u32,
    pub start: Option<FlexStart>,
    pub measured: Vec<ChildMeasurement>,
    pub cancel: bool,
}

#[derive(Clone, Copy)]
pub struct ChildMeasurement {
    pub size: Size,
    pub baseline: Option<f64>,
}

pub struct ChildDemand {
    pub index: u32,
    pub bounds: Bounds,
    pub baseline: bool,
}

pub struct FlexPlacement {
    pub size: Size,
    pub used: f64,
    pub overflow: f64,
    pub baseline: Option<f64>,
    pub offsets: Vec<Offset>,
}

pub struct FlexStep {
    pub handle: u32,
    pub requests: Vec<ChildDemand>,
    pub result: Option<FlexPlacement>,
}

pub fn layout_flex(input: FlexRequest) -> Result<FlexStep, BackendError> {
    crate::tree::with_tree(|tree| tree.flex.step(input))
}

pub struct FlexIntrinsic {
    pub items: Vec<FlexItem>,
    pub spacing: f64,
    pub extents: Vec<f64>,
}

pub fn flex_intrinsic(input: FlexIntrinsic) -> Result<f64, BackendError> {
    crate::flex::intrinsic(input)
}

pub struct TableColumn {
    pub minimum: f64,
    pub maximum: f64,
    pub flex: Option<f64>,
}
pub struct TableColumns {
    pub bounds: Bounds,
    pub rtl: bool,
    pub columns: Vec<TableColumn>,
}
pub struct ColumnSizes {
    pub widths: Vec<f64>,
    pub positions: Vec<f64>,
    pub total: f64,
}
pub fn table_columns(input: TableColumns) -> Result<ColumnSizes, BackendError> {
    crate::table::columns(input)
}

#[derive(Clone, Copy)]
pub enum CellAlignment {
    Top,
    Middle,
    Bottom,
    Baseline,
    Fill,
    IntrinsicHeight,
}
pub struct TableCell {
    pub align: CellAlignment,
    pub height: f64,
    pub baseline: Option<f64>,
}
pub struct TableRowInput {
    pub cells: Vec<TableCell>,
    pub top: f64,
}
pub struct RowSize {
    pub end: f64,
    pub height: f64,
    pub baseline: Option<f64>,
    pub offsets: Vec<f64>,
}
pub fn table_row(input: TableRowInput) -> Result<RowSize, BackendError> {
    crate::table::row(input.cells, input.top)
}

#[derive(Clone, Copy, PartialEq)]
pub enum StackFit {
    Loose,
    Expand,
    Passthrough,
}
#[derive(Clone, Copy, PartialEq)]
pub struct StackSlot {
    pub positioned: bool,
    pub left: Option<f64>,
    pub top: Option<f64>,
    pub right: Option<f64>,
    pub bottom: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub size: Option<Size>,
}
pub struct StackRequest {
    pub bounds: Bounds,
    pub fit: StackFit,
    pub alignment: Offset,
    pub positions: bool,
    pub children: Vec<StackSlot>,
}
pub struct StackStep {
    pub size: Option<Size>,
    pub requests: Vec<ChildDemand>,
    pub offsets: Vec<Offset>,
    pub overflow: bool,
}
pub fn layout_stack(input: StackRequest) -> Result<StackStep, BackendError> {
    crate::stack::layout(input)
}

pub struct StackChild {
    pub parent: Size,
    pub bounds: Bounds,
    pub fit: StackFit,
    pub alignment: Offset,
    pub child: StackSlot,
}
pub struct StackChildGeometry {
    pub bounds: Bounds,
    pub offset: Offset,
}
pub fn stack_child(input: StackChild) -> Result<StackChildGeometry, BackendError> {
    crate::stack::child(input)
}

pub fn stack_intrinsic(extents: Vec<f64>) -> Result<f64, BackendError> {
    if extents.iter().any(|n| !(n >= &0.0)) {
        return Err("invalid Stack intrinsic extent");
    }
    Ok(extents.into_iter().fold(0.0, f64::max))
}

pub struct SingleBox {
    pub bounds: Bounds,
    pub padding: Option<Padding>,
    pub constrained: Option<Bounds>,
    pub child: Option<Size>,
}
pub struct SinglePlacement {
    pub forward_child_size: bool,
    pub inner: Bounds,
    pub size: Size,
    pub offset: Offset,
}
pub fn layout_single(input: SingleBox) -> Result<SinglePlacement, BackendError> {
    crate::tree::single(input)
}

pub struct ParagraphRequest {
    pub bounds: Bounds,
    pub soft_wrap: bool,
    pub ellipsis: bool,
    pub intrinsic: bool,
}
pub enum ParagraphWidthSource {
    Minimum,
    Maximum,
    Unbounded,
}
pub struct ParagraphProjection {
    pub inline: ParagraphWidthSource,
    pub min: ParagraphWidthSource,
    pub max: ParagraphWidthSource,
    pub allow_natural: bool,
}
pub struct ParagraphDemand {
    pub accept_natural_width: bool,
    pub accept_natural_height: bool,
    pub inline_width: f64,
    pub min_width: f64,
    pub max_width: f64,
}
pub fn prepare_paragraph(input: ParagraphRequest) -> Result<ParagraphDemand, BackendError> {
    crate::leaf::paragraph(input)
}

pub struct MeasuredSize {
    pub bounds: Bounds,
    pub natural: Size,
}
pub fn measured_size(input: MeasuredSize) -> Result<Size, BackendError> {
    crate::leaf::measured(input)
}

pub struct ImageRequest {
    pub bounds: Bounds,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub pixels: Option<Size>,
    pub scale: f64,
}
pub fn layout_image(input: ImageRequest) -> Result<Size, BackendError> {
    crate::leaf::image(input)
}

pub struct EditorWidth {
    pub bounds: Bounds,
    pub force_line: bool,
    pub intrinsic: f64,
    pub cursor: f64,
}
pub fn editor_width(input: EditorWidth) -> Result<f64, BackendError> {
    crate::leaf::editor_width(input)
}
pub struct EditorHeight {
    pub width: f64,
    pub minimum: f64,
    pub line_height: f64,
    pub min_lines: Option<u32>,
    pub max_lines: Option<u32>,
    pub text: bool,
    pub natural: Option<f64>,
}
pub enum TextMeasure {
    Complete,
    Paragraph,
    HardLines,
}
pub struct EditorDemand {
    pub measure: TextMeasure,
    pub height: f64,
}
pub fn editor_height(input: EditorHeight) -> Result<EditorDemand, BackendError> {
    crate::leaf::editor_height(input)
}

#[derive(Clone, Copy)]
pub struct GridPolicy {
    pub cross_extent: f64,
    pub fixed_count: Option<u32>,
    pub maximum: Option<f64>,
    pub main_spacing: f64,
    pub cross_spacing: f64,
    pub ratio: f64,
    pub main_extent: Option<f64>,
    pub reverse: bool,
}
#[derive(Clone, Copy)]
pub struct TileMetrics {
    pub count: u32,
    pub main_stride: f64,
    pub cross_stride: f64,
    pub main: f64,
    pub cross: f64,
    pub reverse: bool,
}
pub fn grid_metrics(input: GridPolicy) -> Result<TileMetrics, BackendError> {
    crate::grid::metrics(input)
}

pub struct GridRequest {
    pub tile: TileMetrics,
    pub from: f64,
    pub end: Option<f64>,
    pub child_count: Option<f64>,
    pub page_start: Option<f64>,
    pub page_length: u32,
}
pub struct GridPage {
    pub first: f64,
    pub last: Option<f64>,
    pub total: f64,
    pub page_start: f64,
    pub offsets: Vec<Offset>,
}
pub fn grid_page(input: GridRequest) -> Result<GridPage, BackendError> {
    crate::grid::page(input)
}

pub struct ButtonBox {
    pub bounds: Bounds,
    pub minimum: Size,
    pub child: Size,
}
pub struct ChildPlacement {
    pub size: Size,
    pub offset: Offset,
}
pub fn button_padding(input: ButtonBox) -> Result<ChildPlacement, BackendError> {
    crate::controls::button(input)
}
pub struct EditorStack {
    pub bounds: Bounds,
    pub editor: ChildMeasurement,
    pub hint: Option<ChildMeasurement>,
    pub vertical: f64,
}
pub struct EditorPlacement {
    pub size: Size,
    pub editor_y: f64,
    pub hint_y: f64,
}
pub fn editor_stack(input: EditorStack) -> Result<EditorPlacement, BackendError> {
    crate::controls::editor(input)
}
pub struct DividerPolicy {
    pub bounds: Bounds,
    pub vertical: bool,
    pub extent: f64,
    pub thickness: f64,
    pub padding: Padding,
}
pub struct DividerGeometry {
    pub size: Size,
    pub line: Size,
    pub offset: Offset,
    pub intrinsic: Size,
}
pub fn layout_divider(input: DividerPolicy) -> Result<DividerGeometry, BackendError> {
    crate::controls::divider(input)
}

pub struct ExtentRequest {
    pub extent: f64,
    pub from: f64,
    pub end: Option<f64>,
    pub paint_end: Option<f64>,
    pub page_start: Option<f64>,
    pub length: u32,
}
pub struct ExtentPage {
    pub first: f64,
    pub last: Option<f64>,
    pub paint_last: Option<f64>,
    pub start: f64,
    pub offsets: Vec<f64>,
}
pub fn extent_page(input: ExtentRequest) -> Result<ExtentPage, BackendError> {
    crate::grid::extent_page(input)
}

pub struct AlignBox {
    pub bounds: Bounds,
    pub child: Size,
    pub width_factor: Option<f64>,
    pub height_factor: Option<f64>,
}
pub fn align_size(input: AlignBox) -> Result<Size, BackendError> {
    crate::sizing::align(input)
}
pub struct AspectBox {
    pub bounds: Bounds,
    pub ratio: f64,
}
pub fn aspect_size(input: AspectBox) -> Result<Size, BackendError> {
    crate::sizing::aspect(input)
}
pub struct LimitBox {
    pub bounds: Bounds,
    pub maximum: Size,
}
pub fn limit_bounds(input: LimitBox) -> Result<Bounds, BackendError> {
    crate::sizing::limit(input)
}
pub struct IntrinsicStep {
    pub input: f64,
    pub step: Option<f64>,
}
pub fn intrinsic_step(input: IntrinsicStep) -> Result<f64, BackendError> {
    crate::sizing::step(input)
}
pub struct ScaledExtent {
    pub value: f64,
    pub scale: f64,
    pub divide: bool,
}
pub fn scale_extent(input: ScaledExtent) -> Result<f64, BackendError> {
    if input.value.is_nan() || input.scale.is_nan() {
        return Err("invalid intrinsic extent");
    }
    Ok(if input.divide {
        input.value / input.scale
    } else {
        input.value * input.scale
    })
}

#[derive(Clone, PartialEq)]
pub struct StackPolicy {
    pub alignment: Offset,
    pub fit: StackFit,
    pub slots: Vec<StackSlot>,
}

pub struct SliverRange {
    pub scroll: f64,
    pub paint_extent: f64,
    pub cache_origin: f64,
    pub cache_extent: f64,
    pub from: f64,
    pub to: f64,
}
#[derive(Clone, Copy)]
pub struct ClippedRange {
    pub paint: f64,
    pub cache: f64,
}
pub fn sliver_range(q: SliverRange) -> Result<ClippedRange, BackendError> {
    if !q.scroll.is_finite()
        || !q.cache_origin.is_finite()
        || q.from > q.to
        || q.paint_extent < 0.0
        || q.cache_extent < 0.0
        || q.cache_origin > q.cache_extent
    {
        return Err("invalid sliver range");
    }
    let clip = |start: f64, end: f64, limit: f64| {
        (q.to.clamp(start, end) - q.from.clamp(start, end)).clamp(0.0, limit)
    };
    Ok(ClippedRange {
        paint: clip(q.scroll, q.scroll + q.paint_extent, q.paint_extent),
        cache: clip(
            q.scroll + q.cache_origin,
            q.scroll + q.cache_extent,
            q.cache_extent,
        ),
    })
}
pub struct FittedSize {
    pub bounds: Bounds,
    pub child: Size,
    pub scale_down: bool,
}
pub fn fitted_size(input: FittedSize) -> Result<Size, BackendError> {
    crate::leaf::fitted(input)
}
pub struct IconBox {
    pub bounds: Bounds,
    pub preferred: Bounds,
    pub glyph: Option<Size>,
}
pub struct IconGeometry {
    pub size: Size,
    pub measure: Bounds,
    pub offset: Offset,
}
pub fn icon_box(input: IconBox) -> Result<IconGeometry, BackendError> {
    crate::leaf::icon(input)
}
pub struct PlatformSize {
    pub size: Option<Size>,
}
pub fn platform_size(bounds: Bounds) -> Result<PlatformSize, BackendError> {
    if !bounds.valid(true) {
        return Err("invalid platform view bounds");
    }
    Ok(PlatformSize {
        size: (bounds.max_width.is_finite() && bounds.max_height.is_finite()).then_some(Size {
            width: bounds.max_width,
            height: bounds.max_height,
        }),
    })
}

#[derive(Clone, Copy)]
pub struct SequenceStart {
    pub scroll: f64,
    pub overlap: f64,
    pub layout: f64,
    pub paint: f64,
    pub cache: f64,
    pub origin: f64,
}
#[derive(Clone, Copy)]
pub struct ViewportPlan {
    pub main: f64,
    pub anchor: f64,
    pub offset: f64,
    pub cache: f64,
    pub reverse: bool,
    pub shrink: bool,
}
pub struct ViewportSequences {
    pub reverse: Option<SequenceStart>,
    pub forward: SequenceStart,
}
pub fn viewport_plan(q: ViewportPlan) -> Result<ViewportSequences, BackendError> {
    crate::viewport::plan(q)
}
#[derive(Clone, Copy)]
pub struct SequenceCursor {
    pub shrink: f64,
    pub obstruction: f64,
    pub scroll: f64,
    pub initial: f64,
    pub layout: f64,
    pub max_paint: f64,
    pub preceding: f64,
    pub paint: f64,
    pub cache: f64,
    pub origin: f64,
}
#[derive(Clone, Copy)]
pub struct PaintAxis {
    pub main: f64,
    pub horizontal: bool,
    pub reverse: bool,
}
pub struct ViewportOffsetInput {
    pub axis: PaintAxis,
    pub layout: f64,
    pub paint: f64,
}
pub fn viewport_offset(q: ViewportOffsetInput) -> Result<Offset, BackendError> {
    Ok(crate::viewport::offset(q.axis, q.layout, q.paint))
}
pub struct SliverResponse {
    pub maximum: f64,
    pub obstruction: f64,
    pub axis: Option<PaintAxis>,
    pub correction: Option<f64>,
    pub paint_origin: f64,
    pub paint: f64,
    pub scroll: f64,
    pub layout: f64,
    pub cache: f64,
    pub visible: bool,
}
pub struct SequenceInput {
    pub start: Option<SequenceStart>,
    pub cursor: Option<SequenceCursor>,
    pub geometry: Option<SliverResponse>,
}
#[derive(Clone, Copy)]
pub struct SliverDemand {
    pub scroll: f64,
    pub preceding: f64,
    pub overlap: f64,
    pub paint: f64,
    pub cache: f64,
    pub origin: f64,
}
pub struct SequenceResult {
    pub physical: Option<Offset>,
    pub cursor: SequenceCursor,
    pub child: SliverDemand,
    pub offset: Option<f64>,
    pub correction: Option<f64>,
}
pub fn viewport_step(q: SequenceInput) -> Result<SequenceResult, BackendError> {
    crate::viewport::step(q)
}

pub struct ScrollPlanRequest {
    pub plan: ViewportPlan,
    pub carousel: Option<FixedCarouselConfig>,
    pub extent: Option<f64>,
    pub axis: PaintAxis,
    pub cross: f64,
    pub direction: u32,
    pub cross_direction: u32,
    pub debug: bool,
}
pub struct ScrollPlanResult {
    pub plan: ViewportSequences,
    pub carousel: Option<CarouselPlan>,
    pub begin: SequenceResult,
    pub record: SliverRecord,
    pub valid_users: Vec<bool>,
    pub placement: Option<BoxScrollPlacement>,
}
pub struct BoxScrollPlacement {
    pub shape: SliverShape,
    pub end: SequenceResult,
}
pub fn scroll_plan(q: ScrollPlanRequest) -> Result<ScrollPlanResult, BackendError> {
    crate::viewport::scroll_plan(q)
}

#[derive(Clone, Copy)]
pub struct ScrollInsets {
    pub before: f64,
    pub main: f64,
    pub cross: f64,
}
pub struct PaddedScrollRequest {
    pub scroll: ScrollPlanRequest,
    pub insets: ScrollInsets,
    pub fixed: Option<FixedListHint>,
    pub measured: Option<MeasuredListHint>,
}
pub struct MeasuredListHint {
    pub children: Vec<ChildSpan>,
    pub from: f64,
    pub to: f64,
    pub extent: f64,
}
pub struct FixedListHint {
    pub extent: f64,
    pub count: f64,
}
pub struct PaddedFixedList {
    pub extent: f64,
    pub page: ExtentPage,
    pub finish: PaddedListResult,
}
pub struct PaddedScrollStart {
    pub scroll: ScrollPlanResult,
    pub padding: PaddedSliverPlan,
    pub record: SliverRecord,
    pub valid_users: Vec<bool>,
    pub fixed: Option<PaddedFixedList>,
    pub measured: Option<PaddedListResult>,
}
pub fn padded_scroll_start(q: PaddedScrollRequest) -> Result<PaddedScrollStart, BackendError> {
    crate::viewport::padded_start(q)
}
pub struct PaddedListRequest {
    pub list: ListGeometry,
    pub view: SliverMetrics,
    pub insets: ScrollInsets,
    pub leading: ClippedRange,
    pub axis: PaintAxis,
    pub cursor: SequenceCursor,
}
pub struct PaddedListResult {
    pub list: ListPlacement,
    pub placement: BoxScrollPlacement,
    pub offset: f64,
}
pub fn padded_list_finish(q: PaddedListRequest) -> Result<PaddedListResult, BackendError> {
    crate::viewport::padded_finish(q)
}

#[derive(Clone, Copy)]
pub enum TileAlignment {
    ThreeLine,
    TitleHeight,
    Top,
    Center,
    Bottom,
}
#[derive(Clone, Copy)]
pub struct TileStyle {
    pub dense: bool,
    pub three_lines: bool,
    pub subtitle: bool,
    pub ltr: bool,
    pub align: TileAlignment,
    pub min_leading: f64,
    pub gap: f64,
    pub density_x: f64,
    pub density_y: f64,
    pub density_height: f64,
    pub padding: f64,
    pub minimum: Option<f64>,
}
pub struct TilePlanInput {
    pub bounds: Bounds,
    pub style: TileStyle,
    pub leading: Option<Size>,
    pub trailing: Option<Size>,
}
pub struct TilePlan {
    pub icons: Bounds,
    pub text: Bounds,
    pub start: f64,
    pub end: f64,
    pub target: f64,
}
pub fn tile_plan(q: TilePlanInput) -> Result<TilePlan, BackendError> {
    crate::tile::plan(q)
}
pub struct TileLayout {
    pub bounds: Bounds,
    pub style: TileStyle,
    pub plan: TilePlan,
    pub leading: Option<Size>,
    pub trailing: Option<Size>,
    pub title: ChildMeasurement,
    pub subtitle: Option<ChildMeasurement>,
}
pub struct TilePlacement {
    pub size: Size,
    pub title_y: f64,
    pub offsets: Vec<Option<Offset>>,
}
pub fn layout_tile(q: TileLayout) -> Result<TilePlacement, BackendError> {
    crate::tile::layout(q)
}
pub struct TileIntrinsic {
    pub width: bool,
    pub style: TileStyle,
    pub leading: Option<f64>,
    pub title: f64,
    pub subtitle: f64,
    pub trailing: f64,
}
pub fn tile_intrinsic(q: TileIntrinsic) -> Result<f64, BackendError> {
    crate::tile::intrinsic(q)
}
pub struct PrioritySections {
    pub top: f64,
    pub bottom: f64,
    pub limit: f64,
    pub reserve: f64,
}
pub struct SectionHeights {
    pub top: f64,
    pub bottom: f64,
}
pub fn dialog_sections(q: PrioritySections) -> Result<SectionHeights, BackendError> {
    if q.top + q.bottom <= q.limit {
        return Ok(SectionHeights {
            top: q.top,
            bottom: q.bottom,
        });
    }
    let top = q.top.min((q.limit - q.reserve.min(q.bottom)).max(0.0));
    Ok(SectionHeights {
        top,
        bottom: q.bottom.min(q.limit - top),
    })
}

pub struct DialogSlots {
    pub width: f64,
    pub divider: f64,
    pub count: u32,
    pub rtl: bool,
    pub first: Option<f64>,
    pub last: Option<f64>,
}
pub struct DialogRow {
    pub request: Option<u32>,
    pub horizontal: bool,
    pub slot: f64,
    pub widths: Vec<f64>,
    pub offsets: Vec<f64>,
}
pub fn dialog_slots(q: DialogSlots) -> Result<DialogRow, BackendError> {
    crate::controls::slots(q)
}
pub struct DialogHeights {
    pub heights: Vec<f64>,
    pub horizontal: bool,
}
pub struct DialogOffsets {
    pub offsets: Vec<f64>,
    pub height: f64,
}
pub fn dialog_offsets(q: DialogHeights) -> Result<DialogOffsets, BackendError> {
    let mut height: f64 = 0.0;
    let mut offsets = Vec::with_capacity(q.heights.len());
    for value in q.heights {
        offsets.push(if q.horizontal { 0.0 } else { height });
        height = if q.horizontal {
            height.max(value)
        } else {
            height + value
        };
    }
    Ok(DialogOffsets { offsets, height })
}

pub struct ListItem {
    pub index: u32,
    pub start: f64,
    pub extent: f64,
    pub from: f64,
    pub to: f64,
}
pub struct ListDemand {
    pub end: f64,
    pub next: Option<u32>,
    pub retire: bool,
}
pub fn list_advance(q: ListItem) -> Result<ListDemand, BackendError> {
    if !q.start.is_finite() || !q.extent.is_finite() || q.extent < 0.0 || q.to < q.from {
        return Err("invalid sliver list range");
    }
    let end = q.start + q.extent;
    let next = if end < q.to {
        Some(q.index.checked_add(1).ok_or("sliver list index overflow")?)
    } else {
        None
    };
    Ok(ListDemand {
        end,
        next,
        retire: end < q.from,
    })
}
pub struct LeadingItem {
    pub previous: f64,
    pub extent: f64,
}
pub struct ListAnchor {
    pub offset: f64,
    pub correction: Option<f64>,
}
pub fn list_prepend(q: LeadingItem) -> Result<ListAnchor, BackendError> {
    let offset = q.previous - q.extent;
    Ok(ListAnchor {
        offset,
        correction: (offset < -1e-10).then_some(-offset),
    })
}

pub struct SectionSeed {
    pub extents: Vec<f64>,
}
pub struct SectionState {
    pub handle: u32,
    pub prefixes: Vec<f64>,
}
pub struct SectionChange {
    pub handle: u32,
    pub index: u32,
    pub extent: f64,
}
pub struct SectionRanks {
    pub handle: u32,
    pub count: u32,
    pub estimate: f64,
    pub offsets: Vec<f64>,
}
pub fn section_open(input: SectionSeed) -> Result<SectionState, BackendError> {
    crate::tree::with_tree(|t| t.sections.open(input))
}
pub fn section_change(input: SectionChange) -> Result<Vec<f64>, BackendError> {
    crate::tree::with_tree(|t| t.sections.change(input))
}
pub fn section_ranks(input: SectionRanks) -> Result<Vec<u32>, BackendError> {
    crate::tree::with_tree(|t| t.sections.ranks(input))
}
pub struct SectionScrollRequest {
    pub handle: u32,
    pub view: SectionWindowInput,
}
pub struct SectionScrollPlan {
    pub window: SectionWindow,
    pub anchor: u32,
    pub start: u32,
    pub before: u32,
    pub after: u32,
    pub prefix: f64,
    pub inside: f64,
    pub correction: Option<f64>,
}
pub fn section_scroll(input: SectionScrollRequest) -> Result<SectionScrollPlan, BackendError> {
    crate::tree::with_tree(|t| t.sections.scroll(input))
}
pub fn section_close(handle: u32) -> Result<bool, BackendError> {
    crate::tree::with_tree(|t| Ok(t.sections.close(handle)))
}

pub struct SegmentMeasure {
    pub bounds: Bounds,
    pub widths: Vec<f64>,
}
pub fn segment_width(q: SegmentMeasure) -> Result<f64, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid segment constraints");
    }
    if q.widths.is_empty() {
        return Ok(0.0);
    }
    let count = q.widths.len() as f64;
    Ok(q.widths
        .into_iter()
        .fold(q.bounds.min_width / count, f64::max)
        .min(q.bounds.max_width / count))
}
pub struct SegmentMetrics {
    pub horizontal: bool,
    pub measured: Vec<f64>,
}
pub fn segment_intrinsic(q: SegmentMetrics) -> Result<f64, BackendError> {
    let count = q.measured.len() as f64;
    let extent = q.measured.into_iter().fold(0.0, f64::max);
    Ok(if q.horizontal { extent * count } else { extent })
}
pub struct SegmentStrip {
    pub bounds: Bounds,
    pub width: f64,
    pub heights: Vec<f64>,
    pub rtl: bool,
}
pub struct SegmentPlacement {
    pub size: Size,
    pub slot: Size,
    pub offsets: Vec<f64>,
}
pub fn segment_strip(q: SegmentStrip) -> Result<SegmentPlacement, BackendError> {
    if !q.bounds.valid(true) || !q.width.is_finite() || q.width < 0.0 {
        return Err("invalid segment strip");
    }
    let count = q.heights.len();
    let height = q.heights.into_iter().fold(28.0, f64::max);
    let offsets = (0..count)
        .map(|i| (if q.rtl { count - 1 - i } else { i }) as f64 * q.width)
        .collect();
    Ok(SegmentPlacement {
        size: q.bounds.constrain(q.width * count as f64, height),
        slot: Size {
            width: q.width,
            height,
        },
        offsets,
    })
}
pub fn highest_baseline(values: Vec<Option<f64>>) -> Result<Option<f64>, BackendError> {
    Ok(values.into_iter().flatten().reduce(f64::min))
}

pub struct IntrinsicRun {
    pub minimum: bool,
    pub spacing: f64,
    pub extents: Vec<f64>,
}
pub fn wrap_intrinsic(q: IntrinsicRun) -> Result<f64, BackendError> {
    Ok(crate::wrap::intrinsic(q.minimum, q.spacing, &q.extents))
}
pub struct BaselineSlot {
    pub offset: f64,
    pub baseline: Option<f64>,
}
pub fn positioned_baseline(slots: Vec<BaselineSlot>) -> Result<Option<f64>, BackendError> {
    Ok(slots
        .into_iter()
        .filter_map(|s| s.baseline.map(|v| v + s.offset))
        .reduce(f64::min))
}

pub struct ListBodyInput {
    pub bounds: Bounds,
    pub horizontal: bool,
    pub reverse: bool,
    pub children: Vec<Size>,
}
pub struct ListBodyResult {
    pub inner: Bounds,
    pub size: Size,
    pub offsets: Vec<Offset>,
}
pub fn list_body(q: ListBodyInput) -> Result<ListBodyResult, BackendError> {
    let b = q.bounds;
    let h = q.horizontal;
    if !b.valid(true)
        || (if h {
            b.max_width.is_finite() || !b.max_height.is_finite()
        } else {
            b.max_height.is_finite() || !b.max_width.is_finite()
        })
    {
        return Err("invalid list body constraints");
    }
    let inner = if h {
        Bounds {
            min_width: 0.0,
            min_height: b.max_height,
            ..b
        }
    } else {
        Bounds {
            min_width: b.max_width,
            min_height: 0.0,
            ..b
        }
    };
    let lengths = q
        .children
        .iter()
        .map(|child| if h { child.width } else { child.height });
    let extent = lengths.clone().sum::<f64>();
    let mut cursor = 0.0;
    let offsets = lengths
        .map(|length| {
            let position = if q.reverse {
                extent - cursor - length
            } else {
                cursor
            };
            cursor += length;
            if h {
                Offset {
                    x: position,
                    y: 0.0,
                }
            } else {
                Offset {
                    x: 0.0,
                    y: position,
                }
            }
        })
        .collect();
    let size = if h {
        b.constrain(extent, b.max_height)
    } else {
        b.constrain(b.max_width, extent)
    };
    Ok(ListBodyResult {
        inner,
        size,
        offsets,
    })
}
pub struct ListIntrinsic {
    pub sum: bool,
    pub extents: Vec<f64>,
}
pub fn list_intrinsic(q: ListIntrinsic) -> Result<f64, BackendError> {
    Ok(if q.sum {
        q.extents.into_iter().sum()
    } else {
        q.extents.into_iter().fold(0.0, f64::max)
    })
}
pub struct RotatedBox {
    pub turns: f64,
    pub bounds: Bounds,
    pub child: Option<Size>,
}
pub struct Rotation {
    pub vertical: bool,
    pub inner: Bounds,
    pub size: Size,
    pub radians: f64,
}
pub fn rotated_box(q: RotatedBox) -> Result<Rotation, BackendError> {
    if !q.bounds.valid(true)
        || !q.turns.is_finite()
        || q.turns.fract() != 0.0
        || q.turns.abs() > 9007199254740991.0
    {
        return Err("invalid rotated box");
    }
    let turns = q.turns.rem_euclid(4.0);
    let vertical = turns == 1.0 || turns == 3.0;
    let b = q.bounds;
    let inner = if vertical {
        Bounds {
            min_width: b.min_height,
            max_width: b.max_height,
            min_height: b.min_width,
            max_height: b.max_width,
        }
    } else {
        b
    };
    let size = match q.child {
        Some(s) if vertical => Size {
            width: s.height,
            height: s.width,
        },
        Some(s) => s,
        None => Size {
            width: b.min_width,
            height: b.min_height,
        },
    };
    Ok(Rotation {
        vertical,
        inner,
        size,
        radians: std::f64::consts::FRAC_PI_2 * turns,
    })
}

#[derive(Clone, Copy)]
pub struct SliverMetrics {
    pub scroll: f64,
    pub paint: f64,
    pub cache: f64,
    pub cache_origin: f64,
    pub preceding: f64,
    pub overlap: f64,
    pub viewport: f64,
}
#[derive(Clone, Copy)]
pub struct SliverShape {
    pub scroll: f64,
    pub paint: f64,
    pub origin: f64,
    pub layout: f64,
    pub maximum: f64,
    pub obstruction: f64,
    pub hit: f64,
    pub cache: f64,
    pub overflow: bool,
}
pub struct FillInput {
    pub view: SliverMetrics,
    pub scroll_body: bool,
    pub overscroll: bool,
    pub intrinsic: f64,
    pub upright: bool,
}
pub struct FillLayout {
    pub extent: f64,
    pub position: f64,
    pub geometry: SliverShape,
}
pub fn fill_remaining(q: FillInput) -> Result<FillLayout, BackendError> {
    crate::sliver::fill(q)
}
pub struct HeaderInput {
    pub view: SliverMetrics,
    pub minimum: f64,
    pub maximum: f64,
    pub pinned: bool,
    pub floating: bool,
    pub stretch: bool,
    pub previous: Option<f64>,
    pub effective: f64,
    pub upright: bool,
}
pub struct HeaderLayout {
    pub effective: f64,
    pub shrink: f64,
    pub extent: f64,
    pub stretch: f64,
    pub overlaps: bool,
    pub logical: f64,
    pub physical: f64,
    pub geometry: SliverShape,
}
pub fn persistent_header(q: HeaderInput) -> Result<HeaderLayout, BackendError> {
    crate::sliver::header(q)
}
pub struct SliverObstruction {
    pub scroll: f64,
    pub paint: f64,
    pub obstruction: f64,
}
pub struct AbsorbedSpace {
    pub scroll: f64,
    pub layout: f64,
}
pub fn absorb_overlap(q: SliverObstruction) -> Result<AbsorbedSpace, BackendError> {
    if q.obstruction > q.scroll || q.obstruction < 0.0 {
        return Err("invalid overlap obstruction");
    }
    Ok(AbsorbedSpace {
        scroll: q.scroll - q.obstruction,
        layout: (q.paint - q.obstruction).max(0.0),
    })
}
pub struct InjectorInput {
    pub view: SliverMetrics,
    pub scroll: f64,
    pub layout: f64,
}
pub fn inject_overlap(q: InjectorInput) -> Result<SliverShape, BackendError> {
    crate::sliver::inject(q)
}

pub struct PaddingSliver {
    pub view: SliverMetrics,
    pub cross_extent: f64,
    pub before: f64,
    pub main: f64,
    pub cross: f64,
    pub empty: bool,
    pub before_paint: Option<f64>,
    pub child_paint: Option<f64>,
    pub child_cache: Option<f64>,
}
pub struct PaddedSliverPlan {
    pub child: SliverMetrics,
    pub cross: f64,
    pub before: ClippedRange,
    pub empty: Option<SliverShape>,
}
pub fn padded_sliver_plan(q: PaddingSliver) -> Result<PaddedSliverPlan, BackendError> {
    crate::sliver::padding_plan(q)
}
pub struct PaddingChild {
    pub view: SliverMetrics,
    pub before: f64,
    pub main: f64,
    pub leading: ClippedRange,
    pub child: SliverShape,
    pub custom_cache: Option<f64>,
    pub custom_paint: Option<f64>,
}
pub fn padded_sliver(q: PaddingChild) -> Result<SliverShape, BackendError> {
    crate::sliver::padded(q)
}

pub struct GridAxes {
    pub viewport: Size,
    pub cell: Size,
    pub rows: f64,
    pub columns: f64,
}
pub fn grid_dimensions(q: GridAxes) -> Result<Size, BackendError> {
    crate::grid::dimensions(&q)
}
pub struct GridWindow {
    pub axes: GridAxes,
    pub pixels: Offset,
    pub cache: f64,
}
pub struct GridCoordinates {
    pub first_row: f64,
    pub first_column: f64,
    pub xs: Vec<f64>,
    pub ys: Vec<f64>,
    pub oversize: bool,
}
pub fn grid_window(q: GridWindow) -> Result<GridCoordinates, BackendError> {
    crate::grid::window(q)
}
pub struct WheelUnit {
    pub value: f64,
    pub item: f64,
}
pub fn wheel_index(q: WheelUnit) -> Result<f64, BackendError> {
    if !q.value.is_finite() || !q.item.is_finite() || q.item <= 0.0 {
        return Err("invalid wheel position");
    }
    Ok((q.value / q.item).floor())
}
pub fn wheel_offset(q: WheelUnit) -> Result<f64, BackendError> {
    if q.value.fract() != 0.0 || !q.item.is_finite() || q.item <= 0.0 {
        return Err("invalid wheel index");
    }
    Ok(q.value * q.item)
}
pub struct WheelDimensions {
    pub count: Option<f64>,
    pub item: f64,
}
pub struct WheelExtent {
    pub intrinsic: f64,
    pub minimum: f64,
    pub maximum: f64,
}
pub fn wheel_extent(q: WheelDimensions) -> Result<WheelExtent, BackendError> {
    if !(q.item.is_finite() && q.item > 0.0) {
        return Err("invalid wheel item extent");
    }
    if q.count
        .is_some_and(|n| !n.is_finite() || n < 0.0 || n.fract() != 0.0)
    {
        return Err("invalid wheel child count");
    }
    Ok(match q.count {
        Some(count) => WheelExtent {
            intrinsic: count * q.item,
            minimum: 0.0,
            maximum: (count - 1.0).max(0.0) * q.item,
        },
        None => WheelExtent {
            intrinsic: 0.0,
            minimum: f64::NEG_INFINITY,
            maximum: f64::INFINITY,
        },
    })
}
pub struct WheelWindow {
    pub height: f64,
    pub squeeze: f64,
    pub outside: bool,
    pub pixels: f64,
    pub item: f64,
}
pub struct WheelRange {
    pub from: f64,
    pub to: f64,
    pub first: f64,
    pub last: f64,
}
pub fn wheel_window(q: WheelWindow) -> Result<WheelRange, BackendError> {
    if !(q.height >= 0.0
        && q.squeeze > 0.0
        && q.item > 0.0
        && q.item.is_finite()
        && q.pixels.is_finite())
    {
        return Err("invalid wheel dimensions");
    }
    let visible = q.height * q.squeeze * if q.outside { 2.0 } else { 1.0 };
    let from = q.pixels + q.item / 2.0 - visible / 2.0;
    let to = from + visible;
    let first = (from / q.item).floor();
    let end = (to / q.item).floor();
    Ok(WheelRange {
        from,
        to,
        first,
        last: if end * q.item == to { end - 1.0 } else { end },
    })
}
pub struct WheelChild {
    pub width: f64,
    pub child_width: f64,
    pub item: f64,
    pub index: f64,
    pub scroll: Option<f64>,
}
pub fn wheel_child(q: WheelChild) -> Result<Offset, BackendError> {
    Ok(Offset {
        x: q.width / 2.0 - q.child_width / 2.0,
        y: q.scroll.unwrap_or(q.index * q.item),
    })
}

pub struct DecorationStyle {
    pub padding: Padding,
    pub rtl: bool,
    pub floating_height: f64,
    pub progress: f64,
    pub alignment: f64,
    pub outline: bool,
    pub stroke_offset: f64,
    pub label: bool,
    pub inline_label: bool,
    pub inline_hint: bool,
    pub collapsed: bool,
    pub compact: bool,
    pub align_hint: bool,
    pub density: f64,
    pub gap: f64,
    pub expands: bool,
    pub vertical: Option<f64>,
}
pub struct DecorationInput {
    pub bounds: Bounds,
    pub style: DecorationStyle,
    pub present: Vec<bool>,
    pub measured: Vec<Option<ChildMeasurement>>,
}
pub struct DecorationGeometry {
    pub size: Size,
    pub offsets: Vec<Offset>,
    pub baseline: f64,
    pub scale: f64,
    pub gap_start: Option<f64>,
    pub gap_extent: f64,
}
pub struct DecorationStep {
    pub demands: Vec<ChildDemand>,
    pub result: Option<DecorationGeometry>,
}
pub fn input_decoration(q: DecorationInput) -> Result<DecorationStep, BackendError> {
    crate::decoration::layout(q)
}

pub struct ChipStyle {
    pub padding: Padding,
    pub label_padding: Padding,
    pub density: f64,
    pub avatar: bool,
    pub checkmark: bool,
    pub delete: bool,
    pub body: bool,
    pub rtl: bool,
    pub avatar_progress: f64,
    pub delete_progress: f64,
}
pub struct ChipInput {
    pub bounds: Bounds,
    pub style: ChipStyle,
    pub raw: Size,
    pub avatar: Option<Size>,
    pub delete: Option<Size>,
    pub label: Option<Size>,
}
pub struct ChipRect {
    pub x: f64,
    pub width: f64,
    pub height: f64,
}
pub struct ChipGeometry {
    pub size: Size,
    pub avatar: Offset,
    pub label: Offset,
    pub delete: Offset,
    pub dry_label_y: f64,
    pub press: ChipRect,
    pub remove: ChipRect,
}
pub struct ChipStep {
    pub icon_extent: f64,
    pub label_bounds: Option<Bounds>,
    pub placement: Option<ChipGeometry>,
}
pub fn layout_chip(q: ChipInput) -> Result<ChipStep, BackendError> {
    crate::chip::layout(q)
}
pub struct ChipIntrinsic {
    pub horizontal: bool,
    pub padding: f64,
    pub label_padding: f64,
    pub extents: Vec<f64>,
}
pub fn chip_intrinsic(q: ChipIntrinsic) -> Result<f64, BackendError> {
    let total = q
        .extents
        .into_iter()
        .fold(q.padding + q.label_padding, |sum, v| sum + v);
    Ok(if q.horizontal { total } else { total.max(32.0) })
}

pub struct BoxAlignment {
    pub parent: Size,
    pub child: Size,
    pub x: f64,
    pub y: f64,
}
pub fn aligned_offset(q: BoxAlignment) -> Result<Offset, BackendError> {
    let dx = (q.parent.width - q.child.width) / 2.0;
    let dy = (q.parent.height - q.child.height) / 2.0;
    Ok(Offset {
        x: dx + q.x * dx,
        y: dy + q.y * dy,
    })
}
pub struct OverflowLimits {
    pub bounds: Bounds,
    pub min_width: Option<f64>,
    pub max_width: Option<f64>,
    pub min_height: Option<f64>,
    pub max_height: Option<f64>,
    pub width_factor: Option<f64>,
    pub height_factor: Option<f64>,
}
pub fn overflow_bounds(q: OverflowLimits) -> Result<Bounds, BackendError> {
    let b = q.bounds;
    let w = q.width_factor.map(|n| b.max_width * n);
    let h = q.height_factor.map(|n| b.max_height * n);
    let result = Bounds {
        min_width: w.or(q.min_width).unwrap_or(b.min_width),
        max_width: w.or(q.max_width).unwrap_or(b.max_width),
        min_height: h.or(q.min_height).unwrap_or(b.min_height),
        max_height: h.or(q.max_height).unwrap_or(b.max_height),
    };
    if !result.valid(false) {
        return Err("invalid overflow limits");
    }
    Ok(result)
}
pub struct BoxOverflow {
    pub parent: Size,
    pub child: Size,
    pub offset: Offset,
}
pub fn box_overflow(q: BoxOverflow) -> Result<bool, BackendError> {
    let o = q.offset;
    Ok(o.x < 0.0
        || o.y < 0.0
        || q.parent.width < o.x + q.child.width
        || q.parent.height < o.y + q.child.height)
}
pub struct AnimatedMeasure {
    pub bounds: Bounds,
    pub begin: Option<Size>,
    pub end: Option<Size>,
    pub current: Size,
    pub progress: f64,
    pub child: Option<Size>,
    pub state: u32,
    pub complete: bool,
    pub dry: bool,
}
pub struct AnimatedResult {
    pub size: Size,
    pub overflow: bool,
}
pub fn animated_size(q: AnimatedMeasure) -> Result<AnimatedResult, BackendError> {
    if !q.bounds.valid(true) || q.state > 3 {
        return Err("invalid animated size");
    }
    let b = q.bounds;
    let size = if let Some(child) = q
        .child
        .filter(|_| !(b.min_width == b.max_width && b.min_height == b.max_height))
    {
        let target = if q.dry
            && (q.state == 0
                || (q.state == 1 && q.end == Some(child) && q.complete)
                || (q.state >= 2 && q.end != Some(child)))
        {
            child
        } else if q.dry && q.state == 1 && q.end != Some(child) {
            q.current
        } else {
            let begin = q.begin.ok_or("missing animation start")?;
            let end = q.end.ok_or("missing animation end")?;
            let t = q.progress;
            Size {
                width: begin.width * (1.0 - t) + end.width * t,
                height: begin.height * (1.0 - t) + end.height * t,
            }
        };
        b.constrain(target.width, target.height)
    } else {
        Size {
            width: b.min_width,
            height: b.min_height,
        }
    };
    Ok(AnimatedResult {
        size,
        overflow: q
            .end
            .is_some_and(|end| size.width < end.width || size.height < end.height),
    })
}

pub struct RowIntrinsic {
    pub cells: Vec<f64>,
}
pub fn table_intrinsic_height(rows: Vec<RowIntrinsic>) -> Result<f64, BackendError> {
    Ok(rows
        .into_iter()
        .map(|row| row.cells.into_iter().fold(0.0, f64::max))
        .sum())
}

pub struct PickerColumns {
    pub width: f64,
    pub maximum: f64,
    pub padding: f64,
    pub rtl: bool,
    pub widths: Vec<f64>,
}
pub struct PickerSlot {
    pub index: u32,
    pub x: f64,
    pub width: f64,
}
pub fn picker_columns(q: PickerColumns) -> Result<Vec<PickerSlot>, BackendError> {
    crate::controls::picker(q)
}
#[derive(Clone, Copy)]
pub struct ScaffoldFrame {
    pub size: Size,
    pub top: f64,
    pub bar: f64,
    pub footer: f64,
    pub banner: f64,
    pub inset: f64,
    pub view_padding: f64,
    pub behind_app: bool,
    pub behind_banner: bool,
    pub extend: bool,
    pub floating: bool,
}
pub struct ScaffoldAreas {
    pub bar_top: f64,
    pub footer_top: f64,
    pub footer_limit: f64,
    pub banner_limit: f64,
    pub content_bottom: f64,
    pub body_top: f64,
    pub body_height: f64,
    pub extended: f64,
    pub top_padding: f64,
    pub snack_limit: f64,
    pub snack_bottom: f64,
    pub sheet_limit: f64,
}
pub fn scaffold_areas(q: ScaffoldFrame) -> Result<ScaffoldAreas, BackendError> {
    crate::controls::scaffold(q)
}
pub struct ScaffoldOverlay {
    pub size: Size,
    pub top: f64,
    pub content: f64,
    pub snack_bottom: f64,
    pub sheet: Size,
    pub button: Size,
    pub offset: Offset,
    pub clamp_button: bool,
    pub snack_above_button: bool,
    pub snack_height: f64,
}
pub struct OverlayPositions {
    pub sheet: Offset,
    pub button: Offset,
    pub snack_y: f64,
    pub snack_limit: f64,
    pub snack_bottom: f64,
}
pub fn scaffold_overlay(q: ScaffoldOverlay) -> Result<OverlayPositions, BackendError> {
    crate::controls::overlay(q)
}
pub struct BadgeInput {
    pub base: Offset,
    pub alignment: Offset,
    pub height: f64,
    pub label: bool,
}
pub fn badge_offset(q: BadgeInput) -> Result<Offset, BackendError> {
    Ok(Offset {
        x: q.base.x + q.alignment.x,
        y: q.base.y + q.alignment.y - if q.label { q.height / 2.0 } else { 0.0 },
    })
}
pub struct StadiumInput {
    pub bounds: Bounds,
    pub minimum: f64,
    pub height: f64,
    pub width: f64,
}
pub fn stadium_bounds(q: StadiumInput) -> Result<Bounds, BackendError> {
    let h = q.minimum.max(q.height);
    let size = q.bounds.constrain(q.width.max(h), h);
    Ok(Bounds {
        min_width: size.width,
        max_width: size.width,
        min_height: size.height,
        max_height: size.height,
    })
}
pub fn stadium_size(size: Size) -> Result<Size, BackendError> {
    Ok(Size {
        width: size.width.max(size.height),
        ..size
    })
}

pub struct CarouselInput {
    pub viewport: f64,
    pub paint: f64,
    pub scroll: f64,
    pub item: Option<f64>,
    pub weights: Vec<f64>,
    pub consume: bool,
    pub shrink: f64,
    pub window: Option<CarouselWindow>,
}
pub struct CarouselWindow {
    pub count: f64,
    pub cross: f64,
    pub horizontal: bool,
}
pub struct FixedCarouselConfig {
    pub count: f64,
    pub item: f64,
    pub shrink: f64,
}
pub struct CarouselRow {
    pub offset: f64,
    pub extent: f64,
    pub bounds: Bounds,
}
pub struct CarouselPage {
    pub rows: Vec<CarouselRow>,
    pub trailing: f64,
    pub placement: ListPlacement,
}
pub struct CarouselSlot {
    pub index: f64,
    pub extent: f64,
    pub offset: f64,
}
pub struct CarouselPlan {
    pub weighted: bool,
    pub viewport: f64,
    pub first: f64,
    pub last: f64,
    pub step: f64,
    pub before: f64,
    pub after: f64,
    pub tail: f64,
    pub reserved: f64,
    pub terminal: f64,
    pub last_weight: f64,
    pub slots: Vec<CarouselSlot>,
    pub page: Option<CarouselPage>,
}
pub fn carousel_plan(q: CarouselInput) -> Result<CarouselPlan, BackendError> {
    crate::carousel::plan(q)
}
pub enum CarouselQuery {
    Offset,
    Minimum,
    Maximum,
    Trailing,
    Total,
}
pub struct CarouselLookup {
    pub plan: CarouselPlan,
    pub kind: CarouselQuery,
    pub value: f64,
    pub exhausted: bool,
}
pub fn carousel_lookup(q: CarouselLookup) -> Result<f64, BackendError> {
    crate::carousel::lookup(q)
}

pub enum ToolbarAnchor {
    Selection,
    Desktop,
    Spelling,
    Midpoint,
}
pub struct ToolbarPlacement {
    pub kind: ToolbarAnchor,
    pub size: Size,
    pub child: Size,
    pub above: Offset,
    pub below: Offset,
    pub fits_above: Option<bool>,
}
pub fn toolbar_position(q: ToolbarPlacement) -> Result<Offset, BackendError> {
    crate::toolbar::position(q)
}

pub struct MaterialToolbarMetrics {
    pub bounds: Bounds,
    pub count: u32,
    pub children: Vec<Size>,
    pub open: bool,
    pub above: bool,
    pub rtl: bool,
}
pub struct ToolbarItemPlacement {
    pub index: u32,
    pub offset: Offset,
}
pub struct MaterialToolbarPlan {
    pub size: Size,
    pub visible: Vec<u32>,
    pub positions: Vec<ToolbarItemPlacement>,
    pub stretch: Option<Bounds>,
}
pub fn material_toolbar(q: MaterialToolbarMetrics) -> Result<MaterialToolbarPlan, BackendError> {
    crate::toolbar::material(q)
}
pub struct ToolbarWidth {
    pub previous: f64,
    pub child: f64,
    pub maximum: f64,
}
pub struct ToolbarFit {
    pub width: f64,
    pub fits: bool,
}
pub fn toolbar_fit(q: ToolbarWidth) -> Result<ToolbarFit, BackendError> {
    let width = q.previous + q.child;
    Ok(ToolbarFit {
        width,
        fits: width <= q.maximum,
    })
}
pub struct ToolbarHeight {
    pub bounds: Bounds,
    pub heights: Vec<f64>,
}
pub fn toolbar_row(q: ToolbarHeight) -> Result<Bounds, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid toolbar constraints");
    }
    let height = q
        .bounds
        .constrain(0.0, q.heights.into_iter().fold(0.0, f64::max))
        .height;
    Ok(Bounds {
        min_width: 0.0,
        max_width: q.bounds.max_width,
        min_height: height,
        max_height: height,
    })
}
pub struct ToolbarPageCursor {
    pub index: u32,
    pub first: u32,
    pub page: u32,
    pub x: f64,
    pub repeat: bool,
}
pub struct ToolbarPageInput {
    pub bounds: Bounds,
    pub row: Bounds,
    pub back: f64,
    pub next: f64,
    pub divider: f64,
    pub count: u32,
    pub requested: u32,
    pub measured: Option<f64>,
    pub cursor: ToolbarPageCursor,
}
pub struct ToolbarPageStep {
    pub cursor: ToolbarPageCursor,
    pub position: Option<Offset>,
    pub slot: Option<Bounds>,
    pub has_next: bool,
    pub size: Size,
}
pub fn toolbar_page(q: ToolbarPageInput) -> Result<ToolbarPageStep, BackendError> {
    crate::toolbar::page(q)
}

pub struct ToolbarItemBounds {
    pub bounds: Bounds,
    pub height: Option<f64>,
}
pub fn toolbar_item_bounds(q: ToolbarItemBounds) -> Result<Bounds, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid toolbar constraints");
    }
    Ok(Bounds {
        min_width: 0.0,
        min_height: 0.0,
        max_width: q.bounds.max_width,
        max_height: q.bounds.max_height.min(q.height.unwrap_or(f64::INFINITY)),
    })
}
pub struct TrailingToolbar {
    pub bounds: Bounds,
    pub child: Size,
    pub closed_width: f64,
    pub rtl: bool,
}
pub struct TrailingToolbarResult {
    pub size: Size,
    pub offset: Offset,
}
pub fn trailing_toolbar(q: TrailingToolbar) -> Result<TrailingToolbarResult, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid toolbar constraints");
    }
    let size = q
        .bounds
        .constrain(q.closed_width.max(q.child.width), q.child.height);
    Ok(TrailingToolbarResult {
        size,
        offset: Offset {
            x: if q.rtl {
                0.0
            } else {
                size.width - q.child.width
            },
            y: 0.0,
        },
    })
}

pub struct ExternalRevision {
    pub id: u32,
    pub revision: u32,
    /// The leaf's current paragraph rows. They replace the registered ones.
    pub text: Option<TextPolicy>,
}
pub struct PreparedBoxTree {
    pub known_return: u32,
    pub revisions: Vec<ExternalRevision>,
    pub fingerprint: Option<GeometryFingerprint>,
    pub root: u32,
    pub bounds: Bounds,
    pub leaves: Vec<ReadyBox>,
    pub expected: Size,
}
pub fn publish_prepared_trees(
    items: Vec<PreparedBoxTree>,
) -> Result<PreparedReceipt, BackendError> {
    crate::tree::with_tree(|tree| tree.publish_prepared(items))
}

pub struct VariedExtentInput {
    pub start: u32,
    pub position: f64,
    pub target: Option<f64>,
    pub extents: Vec<f64>,
}
pub struct VariedExtentProgress {
    pub position: f64,
    pub index: u32,
    pub rank: f64,
    pub needs_more: bool,
}
pub fn varied_extent(q: VariedExtentInput) -> Result<VariedExtentProgress, BackendError> {
    let mut position = q.position;
    let mut index = q.start;
    let needs_more = |position: f64| q.target.is_none_or(|target| position < target);
    for extent in q.extents {
        if !needs_more(position) {
            break;
        }
        position += extent;
        index = index.checked_add(1).ok_or("varied extent index overflow")?;
    }
    Ok(VariedExtentProgress {
        position,
        index,
        needs_more: needs_more(position),
        rank: if q.target == Some(0.0) {
            0.0
        } else {
            f64::from(index) - 1.0
        },
    })
}
pub struct SegmentAxis {
    pub bounds: Bounds,
    pub count: u32,
    pub horizontal: bool,
    pub expanded: bool,
    pub lengths: Vec<f64>,
}
pub struct SegmentMain {
    pub measure: bool,
    pub main: f64,
}
pub fn segment_main(q: SegmentAxis) -> Result<SegmentMain, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid segment constraints");
    }
    if q.count == 0 {
        return Ok(SegmentMain {
            measure: false,
            main: 0.0,
        });
    }
    let count = f64::from(q.count);
    let (min, max) = if q.horizontal {
        (q.bounds.min_width, q.bounds.max_width)
    } else {
        (q.bounds.min_height, q.bounds.max_height)
    };
    let limit = max / count;
    let expand = q.expanded && limit.is_finite();
    Ok(SegmentMain {
        measure: !expand && q.lengths.is_empty(),
        main: if expand {
            limit
        } else {
            q.lengths.into_iter().fold(min / count, f64::max).min(limit)
        },
    })
}
pub struct SegmentGroup {
    pub bounds: Bounds,
    pub main: f64,
    pub cross: Vec<f64>,
    pub horizontal: bool,
    pub rtl: bool,
}
pub struct SegmentGroupResult {
    pub size: Size,
    pub segment: Size,
    pub offsets: Vec<Offset>,
}
pub fn segment_group(q: SegmentGroup) -> Result<SegmentGroupResult, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid segment constraints");
    }
    let count = q.cross.len();
    let cross = q.cross.into_iter().fold(0.0, f64::max);
    let main = q.main * count as f64;
    let size = if q.horizontal {
        q.bounds.constrain(main, cross)
    } else {
        q.bounds.constrain(cross, main)
    };
    let segment = if count == 0 {
        Size {
            width: 0.0,
            height: 0.0,
        }
    } else if q.horizontal {
        Size {
            width: size.width / count as f64,
            height: size.height,
        }
    } else {
        Size {
            width: size.width,
            height: size.height / count as f64,
        }
    };
    let offsets = (0..count)
        .map(|i| {
            let index = (if q.rtl { count - 1 - i } else { i }) as f64;
            if q.horizontal {
                Offset {
                    x: index * segment.width,
                    y: 0.0,
                }
            } else {
                Offset {
                    x: 0.0,
                    y: index * segment.height,
                }
            }
        })
        .collect();
    Ok(SegmentGroupResult {
        size,
        segment,
        offsets,
    })
}

pub struct PreparedTreeLayout {
    pub prepared: Vec<PreparedBoxTree>,
    pub request: TreeRequest,
}
pub fn layout_prepared_tree(q: PreparedTreeLayout) -> Result<TreeResult, BackendError> {
    let receipt = publish_prepared_trees(q.prepared)?;
    let mut result = layout_tree(q.request)?;
    result.prepared_forecasts = receipt.forecasts;
    Ok(result)
}
pub struct PreparedTreeResume {
    pub prepared: Vec<PreparedBoxTree>,
    pub request: TreeResume,
}
pub fn resume_prepared_tree(q: PreparedTreeResume) -> Result<TreeResult, BackendError> {
    let receipt = publish_prepared_trees(q.prepared)?;
    let mut result = resume_tree(q.request)?;
    result.prepared_forecasts = receipt.forecasts;
    Ok(result)
}

pub struct ViewportTile {
    pub offset: Offset,
    pub size: Size,
}
pub struct ViewportTiles {
    pub viewport: Size,
    pub reverse_x: bool,
    pub reverse_y: bool,
    pub children: Vec<ViewportTile>,
}
pub struct TilePainting {
    pub extent: Size,
    pub offset: Offset,
}
pub fn viewport_tiles(q: ViewportTiles) -> Result<Vec<TilePainting>, BackendError> {
    crate::grid::paint_tiles(q)
}

#[derive(Clone, Copy)]
pub struct LayoutRect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}
pub enum MenuDistance {
    Edge,
    SquaredEdge,
    Center,
}
pub struct MenuRegion {
    pub area: LayoutRect,
    pub obstacles: Vec<LayoutRect>,
    pub anchor: Offset,
    pub distance: MenuDistance,
    pub normalize: bool,
}
pub fn menu_region(q: MenuRegion) -> Result<LayoutRect, BackendError> {
    crate::menu::region(q)
}
pub struct MenuPanelInput {
    pub region: LayoutRect,
    pub anchor: LayoutRect,
    pub position: Option<Offset>,
    pub preferred: Offset,
    pub adjustment: Offset,
    pub child: Size,
    pub factor: f64,
    pub rtl: bool,
    pub directional: bool,
    pub nested: bool,
}
pub fn menu_panel_position(q: MenuPanelInput) -> Result<Offset, BackendError> {
    crate::menu::panel(q)
}
pub struct MenuPanelBounds {
    pub region: LayoutRect,
    pub limits: Bounds,
    pub width: Option<f64>,
}
pub fn menu_panel_bounds(q: MenuPanelBounds) -> Result<Bounds, BackendError> {
    crate::menu::panel_bounds(q)
}
pub struct PopupPlacement {
    pub screen: LayoutRect,
    pub position: Padding,
    pub size: Size,
    pub child: Size,
    pub rtl: bool,
}
pub fn popup_position(q: PopupPlacement) -> Result<Offset, BackendError> {
    crate::menu::popup(q)
}
pub struct MenuHeight {
    pub available: f64,
    pub child: f64,
    pub factor: f64,
}
pub fn menu_height(q: MenuHeight) -> Result<f64, BackendError> {
    Ok(q.available.min(q.child / q.factor.max(0.01)))
}
pub struct CupertinoMenuBounds {
    pub bounds: Bounds,
    pub region: LayoutRect,
    pub horizontal: f64,
    pub vertical: f64,
    pub limited: bool,
}
pub fn cupertino_menu_bounds(q: CupertinoMenuBounds) -> Result<Bounds, BackendError> {
    crate::menu::cupertino_bounds(q)
}
pub struct CupertinoMenuPosition {
    pub region: LayoutRect,
    pub anchor: LayoutRect,
    pub padding: Padding,
    pub size: Size,
    pub origin: Offset,
    pub attachment: Offset,
    pub full_height: f64,
    pub factor: f64,
    pub rtl: bool,
}
pub fn cupertino_menu_position(q: CupertinoMenuPosition) -> Result<Offset, BackendError> {
    crate::menu::cupertino(q)
}

pub enum ColumnOperation {
    Fraction,
    Minimum,
    Maximum,
}
pub struct ColumnOperands {
    pub op: ColumnOperation,
    pub left: f64,
    pub right: f64,
}
pub fn column_value(q: ColumnOperands) -> Result<f64, BackendError> {
    Ok(match q.op {
        ColumnOperation::Fraction => {
            if q.right.is_finite() {
                q.left * q.right
            } else {
                0.0
            }
        }
        ColumnOperation::Minimum => q.left.min(q.right),
        ColumnOperation::Maximum => q.left.max(q.right),
    })
}

pub fn delegate_size(q: MeasuredSize) -> Result<Size, BackendError> {
    if !q.bounds.valid(false) || q.natural.width.is_nan() || q.natural.height.is_nan() {
        return Err("invalid custom layout dimensions");
    }
    Ok(q.bounds.constrain(q.natural.width, q.natural.height))
}

pub struct TooltipPlacement {
    pub size: Size,
    pub child: Size,
    pub target: Offset,
    pub prefer_below: bool,
    pub vertical_offset: f64,
    pub margin: f64,
}
pub fn tooltip_position(q: TooltipPlacement) -> Result<Offset, BackendError> {
    let below = q.target.y + q.vertical_offset + q.child.height <= q.size.height - q.margin;
    let above = q.target.y - q.vertical_offset - q.child.height >= q.margin;
    let y = if if above == below {
        q.prefer_below
    } else {
        below
    } {
        (q.target.y + q.vertical_offset).min(q.size.height - q.margin)
    } else {
        (q.target.y - q.vertical_offset - q.child.height).max(q.margin)
    };
    let room = q.size.width - q.child.width;
    let x = if room <= 2.0 * q.margin {
        room / 2.0
    } else {
        (q.target.x - q.child.width / 2.0)
            .max(q.margin)
            .min(room - q.margin)
    };
    Ok(Offset { x, y })
}

pub enum InlineAlignment {
    Baseline,
    AboveBaseline,
    BelowBaseline,
    Top,
    Bottom,
    Middle,
}
pub struct ParagraphInline {
    pub width: f64,
    pub children: Vec<Option<InlineAlignment>>,
}
pub enum InlineTask {
    Empty,
    Size,
    SizeAndBaseline,
}
pub struct InlineMeasurePlan {
    pub child_bounds: Bounds,
    pub tasks: Vec<InlineTask>,
}
pub fn paragraph_inline(q: ParagraphInline) -> Result<InlineMeasurePlan, BackendError> {
    if !(q.width >= 0.0) {
        return Err("invalid inline width");
    }
    Ok(InlineMeasurePlan {
        child_bounds: Bounds {
            min_width: 0.0,
            max_width: q.width,
            min_height: 0.0,
            max_height: f64::INFINITY,
        },
        tasks: q
            .children
            .into_iter()
            .map(|value| match value {
                None => InlineTask::Empty,
                Some(InlineAlignment::Baseline) => InlineTask::SizeAndBaseline,
                Some(_) => InlineTask::Size,
            })
            .collect(),
    })
}
pub struct ParagraphPlacement {
    pub bounds: Bounds,
    pub natural: Size,
    pub children: u32,
    pub placeholders: Vec<LayoutRect>,
}
pub struct InlinePlacement {
    pub size: Size,
    pub positions: Vec<Offset>,
}
pub fn paragraph_placement(q: ParagraphPlacement) -> Result<InlinePlacement, BackendError> {
    let size = measured_size(MeasuredSize {
        bounds: q.bounds,
        natural: q.natural,
    })?;
    let positions = q
        .placeholders
        .into_iter()
        .take(q.children as usize)
        .map(|r| Offset {
            x: r.left,
            y: r.top,
        })
        .collect();
    Ok(InlinePlacement { size, positions })
}

pub struct EditorViewport {
    pub size: Size,
    pub multiline: bool,
    pub paragraph_height: Option<f64>,
    pub intrinsic: f64,
    pub cursor: f64,
}
pub struct EditorScroll {
    pub extent: f64,
    pub maximum: f64,
    pub top: f64,
}
pub fn editor_viewport(q: EditorViewport) -> Result<EditorScroll, BackendError> {
    let extent = if q.multiline {
        q.size.height
    } else {
        q.size.width
    };
    let maximum = q.paragraph_height.map_or(0.0, |height| {
        (if q.multiline {
            height - q.size.height
        } else {
            q.intrinsic + q.cursor - q.size.width
        })
        .max(0.0)
    });
    let top = if q.multiline {
        0.0
    } else {
        ((q.size.height - q.paragraph_height.unwrap_or(0.0)) / 2.0).max(0.0)
    };
    Ok(EditorScroll {
        extent,
        maximum,
        top,
    })
}
pub struct EditorBaseline {
    pub height: f64,
    pub line_height: f64,
    pub distance: f64,
    pub center: bool,
}
pub fn editor_baseline(q: EditorBaseline) -> Result<f64, BackendError> {
    let top = if q.center {
        (q.height - q.line_height) / 2.0
    } else {
        0.0
    };
    Ok((top + q.distance).min(q.height).max(0.0))
}

pub fn layout_order(depths: Vec<u32>) -> Result<Vec<u32>, BackendError> {
    let mut order: Vec<u32> =
        (0..u32::try_from(depths.len()).map_err(|_| "layout batch too large")?).collect();
    order.sort_by_key(|index| depths[*index as usize]);
    Ok(order)
}

pub enum TreeIndexKind {
    Offset,
    First,
    Last,
}
pub struct TreeIndex {
    pub kind: TreeIndexKind,
    pub extent: f64,
    pub count: u32,
    pub value: f64,
    pub tolerance: f64,
}
pub fn tree_index(q: TreeIndex) -> Result<f64, BackendError> {
    crate::tree_rows::index(q)
}
pub struct AnimatedRow {
    pub extent: f64,
    pub distance: f64,
    pub value: f64,
}
pub struct TreeOffsetInput {
    pub position: f64,
    pub collapsed: f64,
    pub rows: Vec<AnimatedRow>,
}
pub struct TreeOffsetProgress {
    pub position: f64,
    pub collapsed: f64,
    pub offset: f64,
}
pub fn tree_row_offset(q: TreeOffsetInput) -> Result<TreeOffsetProgress, BackendError> {
    crate::tree_rows::offset(q)
}
pub struct TreeRankInput {
    pub position: f64,
    pub collapsed: f64,
    pub target: f64,
    pub row: AnimatedRow,
    pub source: bool,
}
pub struct TreeRankProgress {
    pub position: f64,
    pub collapsed: f64,
    pub more: bool,
}
pub fn tree_rank_step(q: TreeRankInput) -> Result<TreeRankProgress, BackendError> {
    crate::tree_rows::rank(q)
}
pub struct TreeDistanceInput {
    pub position: f64,
    pub total: f64,
    pub extent: f64,
    pub scroll: f64,
    pub cache: f64,
}
pub struct TreeDistanceProgress {
    pub position: f64,
    pub total: f64,
    pub more: bool,
}
pub fn tree_distance_step(q: TreeDistanceInput) -> Result<TreeDistanceProgress, BackendError> {
    let position = q.position + q.extent;
    Ok(TreeDistanceProgress {
        position,
        total: q.total + q.extent,
        more: position < q.scroll + q.cache,
    })
}
pub struct TreeAnimationRange {
    pub from: u32,
    pub to: u32,
    pub value: f64,
    pub prefix: Vec<f64>,
}
pub fn tree_distances(ranges: Vec<TreeAnimationRange>) -> Result<Vec<f64>, BackendError> {
    crate::tree_rows::distances(ranges)
}

pub struct TreeClipRow {
    pub index: u32,
    pub offset: f64,
    pub extent: f64,
}
pub struct TreeClipRange {
    pub from: u32,
    pub to: u32,
}
pub struct TreeClipInput {
    pub rows: Vec<TreeClipRow>,
    pub ranges: Vec<TreeClipRange>,
}
pub struct TreeClipEdge {
    pub index: u32,
    pub end: f64,
    pub leading: f64,
}
pub fn tree_clip_edges(q: TreeClipInput) -> Result<Vec<TreeClipEdge>, BackendError> {
    let ends: std::collections::HashMap<_, _> = q
        .rows
        .iter()
        .map(|r| (r.index, r.offset + r.extent))
        .collect();
    Ok(q.rows
        .into_iter()
        .map(|r| {
            let end = ends[&r.index];
            let mut leading = end;
            for range in &q.ranges {
                if range.from <= r.index && r.index <= range.to {
                    if let Some(value) = range.from.checked_sub(1).and_then(|id| ends.get(&id)) {
                        leading = leading.max(*value);
                    }
                }
            }
            TreeClipEdge {
                index: r.index,
                end,
                leading,
            }
        })
        .collect())
}

pub struct NavigationTile {
    pub size: Size,
    pub icon: Size,
    pub label: Size,
    pub visibility: f64,
}
pub struct NavigationTileOffsets {
    pub icon: Offset,
    pub label: Offset,
}
pub fn navigation_tile(q: NavigationTile) -> Result<NavigationTileOffsets, BackendError> {
    let top = (q.size.height - q.icon.height - q.label.height * q.visibility) / 2.0;
    Ok(NavigationTileOffsets {
        icon: Offset {
            x: (q.size.width - q.icon.width) / 2.0,
            y: top,
        },
        label: Offset {
            x: (q.size.width - q.label.width) / 2.0,
            y: top + q.icon.height,
        },
    })
}
pub struct AccountHeader {
    pub size: Size,
    pub arrow: Option<Size>,
    pub reserved: f64,
    pub rtl: bool,
}
pub struct AccountHeaderPlan {
    pub arrow: Offset,
    pub labels: Bounds,
    pub reserved: f64,
}
pub fn account_header(q: AccountHeader) -> Result<AccountHeaderPlan, BackendError> {
    let width = q.arrow.map_or(0.0, |s| s.width);
    let reserved = q.arrow.map_or(q.reserved, |s| s.height);
    Ok(AccountHeaderPlan {
        arrow: Offset {
            x: if q.rtl { 0.0 } else { q.size.width - width },
            y: q.size.height - reserved,
        },
        labels: Bounds {
            min_width: 0.0,
            max_width: q.size.width - width,
            min_height: 0.0,
            max_height: q.size.height,
        },
        reserved,
    })
}
pub struct AccountLabels {
    pub size: Size,
    pub reserved: f64,
    pub bottom: Size,
    pub name: Option<Size>,
    pub rtl: bool,
}
pub struct AccountLabelOffsets {
    pub bottom: Offset,
    pub name: Option<Offset>,
}
pub fn account_labels(q: AccountLabels) -> Result<AccountLabelOffsets, BackendError> {
    let x = |s: Size| if q.rtl { q.size.width - s.width } else { 0.0 };
    let y = q.size.height - (q.reserved + q.bottom.height) / 2.0;
    Ok(AccountLabelOffsets {
        bottom: Offset { x: x(q.bottom), y },
        name: q.name.map(|s| Offset {
            x: x(s),
            y: y - s.height,
        }),
    })
}
pub struct ContextMenuViewport {
    pub size: Size,
    pub padding: Padding,
    pub spacing: f64,
    pub action_width: f64,
}
pub struct ContextMenuPlan {
    pub safe: LayoutRect,
    pub landscape: bool,
    pub sheet: Bounds,
}
pub fn context_menu_plan(q: ContextMenuViewport) -> Result<ContextMenuPlan, BackendError> {
    Ok(crate::menu::context_plan(q))
}
pub struct ContextMenuInput {
    pub safe: LayoutRect,
    pub landscape: bool,
    pub anchor: LayoutRect,
    pub original: Size,
    pub location: CrossAlignment,
    pub sheet: Size,
    pub spacing: f64,
    pub progress: f64,
    pub drag: Offset,
    pub scale: f64,
}
pub struct ContextMenuOutput {
    pub preview: ChildPlacement,
    pub sheet: Offset,
}
pub fn context_menu_place(q: ContextMenuInput) -> Result<ContextMenuOutput, BackendError> {
    Ok(crate::menu::context_place(q))
}

pub struct SlidingSegments {
    pub bounds: Bounds,
    pub widths: Vec<f64>,
    pub proportional: bool,
    pub separator: f64,
}
pub struct SlidingWidths {
    pub available: f64,
    pub gap: f64,
    pub widths: Vec<f64>,
}
pub fn sliding_widths(q: SlidingSegments) -> Result<SlidingWidths, BackendError> {
    if !q.bounds.valid(false) {
        return Err("invalid sliding segment constraints");
    }
    Ok(crate::controls::sliding_widths(q))
}
pub struct SlidingSlots {
    pub bounds: Bounds,
    pub plan: SlidingWidths,
    pub heights: Vec<f64>,
    pub padding: Padding,
    pub rtl: bool,
}
pub struct SlidingPlacement {
    pub size: Size,
    pub height: f64,
    pub offsets: Vec<Offset>,
}
pub fn sliding_slots(q: SlidingSlots) -> Result<SlidingPlacement, BackendError> {
    if !q.bounds.valid(false) {
        return Err("invalid sliding slot constraints");
    }
    Ok(crate::controls::sliding_slots(q))
}
pub struct SlidingIntrinsic {
    pub widths: Vec<f64>,
    pub proportional: bool,
    pub separator: f64,
    pub padding: f64,
}
pub fn sliding_intrinsic(q: SlidingIntrinsic) -> Result<f64, BackendError> {
    let n = q.widths.len();
    let width = if q.proportional {
        q.widths.iter().sum()
    } else {
        q.widths.into_iter().fold(0.0, f64::max) * n as f64
    };
    Ok(width + n.saturating_sub(1) as f64 * q.separator + q.padding)
}
pub struct RefreshStep {
    pub retained: f64,
    pub compensated: f64,
    pub overlap: f64,
}
pub struct RefreshDemand {
    pub correction: f64,
    pub maximum: f64,
    pub overscroll: f64,
}
pub fn refresh_step(q: RefreshStep) -> Result<RefreshDemand, BackendError> {
    let overscroll = (-q.overlap).max(0.0);
    Ok(RefreshDemand {
        correction: q.retained - q.compensated,
        maximum: q.retained + overscroll,
        overscroll,
    })
}
pub struct RefreshLayout {
    pub retained: f64,
    pub overscroll: f64,
    pub child: f64,
    pub scroll: f64,
    pub paint: f64,
}
pub fn refresh_layout(q: RefreshLayout) -> Result<SliverShape, BackendError> {
    let origin = -q.overscroll - q.scroll;
    let maximum = (q.child.max(q.retained) - q.scroll).max(0.0);
    let available = q.paint - origin;
    let layout = (q.retained - q.scroll).max(0.0).min(q.paint);
    Ok(SliverShape {
        scroll: q.retained,
        origin,
        paint: maximum.min(available),
        layout,
        maximum,
        obstruction: 0.0,
        hit: 0.0,
        cache: layout,
        overflow: q.scroll > 0.0 || maximum > available,
    })
}

pub struct TitleBarBounds {
    pub bounds: Bounds,
    pub height: Option<f64>,
    pub padding: Padding,
}
pub fn title_bar_bounds(q: TitleBarBounds) -> Result<Bounds, BackendError> {
    let b = q.bounds;
    if !b.valid(false) {
        return Err("invalid title constraints");
    }
    if let Some(height) = q.height {
        let h = height.clamp(b.min_height, b.max_height);
        return Ok(Bounds {
            min_height: h,
            max_height: h,
            ..b
        });
    }
    let horizontal = q.padding.left + q.padding.right;
    let min_width = (b.min_width - horizontal).max(0.0);
    Ok(Bounds {
        min_width,
        max_width: (b.max_width - horizontal).max(min_width),
        min_height: 0.0,
        max_height: f64::INFINITY,
    })
}
pub struct TitleBarOffset {
    pub size: Size,
    pub child: Size,
    pub rtl: bool,
    pub padding: Padding,
    pub maximum: f64,
}
pub fn title_bar_offset(q: TitleBarOffset) -> Result<Offset, BackendError> {
    let p = q.padding;
    let adjust = p
        .bottom
        .min((q.child.height + p.bottom - q.maximum).max(0.0));
    Ok(Offset {
        x: if q.rtl {
            q.size.width - q.child.width - p.right
        } else {
            p.left
        },
        y: q.size.height - q.child.height - p.bottom + adjust,
    })
}
pub struct PaddedExtent {
    pub extent: f64,
    pub padding: f64,
    pub deflate: bool,
}
pub fn padded_extent(q: PaddedExtent) -> Result<f64, BackendError> {
    Ok(if q.deflate {
        (q.extent - q.padding).max(0.0)
    } else {
        q.extent + q.padding
    })
}
pub struct LargeTitle {
    pub bounds: Bounds,
    pub child: Size,
    pub height: f64,
    pub bottom: f64,
}
pub struct LargeTitleResult {
    pub size: Size,
    pub factor: f64,
    pub free: Size,
}
pub fn large_title(q: LargeTitle) -> Result<LargeTitleResult, BackendError> {
    let size = Size {
        width: if q.bounds.max_width.is_finite() {
            q.bounds.max_width
        } else {
            q.child.width
        },
        height: if q.bounds.max_height.is_finite() {
            q.bounds.max_height
        } else {
            q.child.height
        },
    };
    let height = (q.height - q.bottom).max(1.0);
    let width_limit = if q.child.width > 0.0 {
        (size.width / q.child.width).max(1.0)
    } else {
        1.1
    };
    let stretch = 1.0 + (0.03 * (size.height - height)) / height;
    let factor = stretch.min(width_limit).clamp(1.0, 1.1);
    Ok(LargeTitleResult {
        size,
        factor,
        free: Size {
            width: size.width - q.child.width * factor,
            height: size.height - q.child.height * factor,
        },
    })
}
pub struct TransformedBaseline {
    pub distance: f64,
    pub scale: f64,
    pub offset: f64,
}
pub fn transformed_baseline(q: TransformedBaseline) -> Result<f64, BackendError> {
    Ok(q.distance * q.scale + q.offset)
}
pub struct RangeThumbRequest {
    pub track: LayoutRect,
    pub rounded: bool,
    pub thumb_width: f64,
    pub start: f64,
    pub end: f64,
    pub rtl: bool,
    pub discrete: bool,
    pub extent: f64,
    pub debug: bool,
}
pub struct RangeThumbGeometry {
    pub centers: Vec<Offset>,
    pub offsets: Vec<Offset>,
}
pub fn range_thumbs(q: RangeThumbRequest) -> Result<RangeThumbGeometry, BackendError> {
    let r = q.track;
    let height = r.bottom - r.top;
    let width = r.right - r.left;
    let padding = if q.rounded { height } else { 0.0 };
    let inset = if padding > q.thumb_width / 2.0 {
        padding / 2.0
    } else {
        0.0
    };
    let lo = r.left + inset;
    let hi = r.right - inset;
    if q.debug && !(lo <= hi) {
        return Err("invalid range thumb clamp");
    }
    let centers: Vec<_> = [q.start, q.end]
        .into_iter()
        .map(|value| {
            let visual = if q.rtl { 1.0 - value } else { value };
            let x = if q.discrete {
                r.left + visual * (width - padding) + padding / 2.0
            } else {
                r.left + visual * width
            };
            Offset {
                x: if x < lo {
                    lo
                } else if x > hi || x.is_nan() {
                    hi
                } else {
                    x
                },
                y: r.top + height / 2.0,
            }
        })
        .collect();
    let offsets = centers
        .iter()
        .map(|p| Offset {
            x: p.x - q.extent / 2.0,
            y: p.y - q.extent / 2.0,
        })
        .collect();
    Ok(RangeThumbGeometry { centers, offsets })
}
pub struct RangeSliderSize {
    pub thumb: Size,
    pub overlay: Size,
    pub tick: Size,
    pub track: f64,
    pub padded: bool,
    pub bounds: Option<Bounds>,
}
pub fn range_slider_size(q: RangeSliderSize) -> Result<Size, BackendError> {
    if q.bounds.is_some_and(|b| !b.valid(false)) {
        return Err("invalid slider constraints");
    }
    let width = 144.0 + q.thumb.width.max(q.overlay.width).max(q.tick.width);
    let height = q
        .track
        .max(q.thumb.height)
        .max(if q.padded {
            q.thumb.height
        } else {
            q.overlay.height
        })
        .max(q.tick.height);
    Ok(match q.bounds {
        None => Size { width, height },
        Some(b) => b.constrain(
            if b.max_width.is_finite() {
                b.max_width
            } else {
                width
            },
            if b.max_height.is_finite() {
                b.max_height
            } else {
                height
            },
        ),
    })
}

pub struct SearchPanel {
    pub screen: Size,
    pub anchor: LayoutRect,
    pub insets: Padding,
    pub limits: Bounds,
    pub shrink: bool,
    pub full: bool,
    pub rtl: bool,
    pub progress: f64,
    pub child_height: f64,
    pub content_padding: f64,
}
pub struct SearchPanelResult {
    pub slot: Bounds,
    pub offset: Offset,
    pub content_width: f64,
}
pub fn search_panel(q: SearchPanel) -> Result<SearchPanelResult, BackendError> {
    Ok(crate::menu::search(q))
}
pub struct DropdownPanel {
    pub screen: Size,
    pub anchor: LayoutRect,
    pub heights: Vec<f64>,
    pub selected: u32,
    pub index: u32,
    pub minimum: f64,
    pub padding: Padding,
    pub rtl: bool,
    pub max_height: Option<f64>,
    pub menu_width: Option<f64>,
    pub child: Option<Size>,
}
pub struct DropdownGeometry {
    pub slot: Bounds,
    pub offset: Offset,
    pub scroll: f64,
    pub selected_offset: f64,
}
pub fn dropdown_panel(q: DropdownPanel) -> Result<DropdownGeometry, BackendError> {
    crate::menu::dropdown(q)
}

pub struct ArrowToolbar {
    pub bounds: Bounds,
    pub minimum: f64,
    pub arrow: f64,
    pub anchor: f64,
    pub child: Option<Size>,
    pub baseline: Option<f64>,
}
pub struct ArrowToolbarGeometry {
    pub bounds: Bounds,
    pub size: Size,
    pub offset: Offset,
    pub above: bool,
    pub baseline: Option<f64>,
}
pub fn arrow_toolbar(q: ArrowToolbar) -> Result<ArrowToolbarGeometry, BackendError> {
    let b = q.bounds;
    if !b.valid(false) {
        return Err("invalid arrow toolbar bounds");
    }
    let bounds = Bounds {
        min_width: q.minimum.clamp(0.0, b.max_width),
        max_width: b.max_width,
        min_height: 0.0,
        max_height: b.max_height,
    };
    let child = q.child.unwrap_or(Size {
        width: 0.0,
        height: 0.0,
    });
    let above = q.anchor >= child.height - q.arrow;
    let y = if above { -q.arrow } else { 0.0 };
    Ok(ArrowToolbarGeometry {
        bounds,
        size: b.constrain(child.width, (child.height - q.arrow).max(0.0)),
        offset: Offset { x: 0.0, y },
        above,
        baseline: q.baseline.map(|v| v + y),
    })
}
pub struct DropdownField {
    pub minimum: f64,
    pub item: f64,
    pub label: f64,
    pub accessories: f64,
}
pub fn dropdown_field(q: DropdownField) -> Result<f64, BackendError> {
    Ok(q.minimum.max(q.item.max(q.label) + q.accessories))
}

pub struct WidgetBox {
    pub bounds: Bounds,
    pub child: Size,
    pub scale: Size,
    pub expand: bool,
}
pub fn widget_box(q: WidgetBox) -> Result<Size, BackendError> {
    let b = q.bounds;
    if !b.valid(false) {
        return Err("invalid widget bounds");
    }
    Ok(b.constrain(
        if q.expand && b.max_width.is_finite() {
            b.max_width
        } else {
            q.child.width * q.scale.width
        },
        if q.expand && b.max_height.is_finite() {
            b.max_height
        } else {
            q.child.height * q.scale.height
        },
    ))
}
pub struct NavigationToolbar {
    pub size: Size,
    pub leading: f64,
    pub trailing: Size,
    pub middle: Option<Size>,
    pub spacing: f64,
    pub center: bool,
    pub rtl: bool,
}
pub struct NavigationToolbarResult {
    pub leading: Offset,
    pub trailing: Offset,
    pub slot: Bounds,
    pub middle: Offset,
}
pub fn navigation_toolbar(q: NavigationToolbar) -> Result<NavigationToolbarResult, BackendError> {
    let w = q.size.width;
    let h = q.size.height;
    let t = q.trailing.width;
    let m = q.middle.unwrap_or(Size {
        width: 0.0,
        height: 0.0,
    });
    let margin = q.leading + q.spacing;
    let centered = (w - m.width) / 2.0;
    let start = if !q.center {
        margin
    } else if centered + m.width > w - t {
        w - t - m.width - q.spacing
    } else {
        centered.max(margin)
    };
    Ok(NavigationToolbarResult {
        leading: Offset {
            x: if q.rtl { w - q.leading } else { 0.0 },
            y: 0.0,
        },
        trailing: Offset {
            x: if q.rtl { 0.0 } else { w - t },
            y: (h - q.trailing.height) / 2.0,
        },
        slot: Bounds {
            min_width: 0.0,
            max_width: (w - q.leading - t - 2.0 * q.spacing).max(0.0),
            min_height: 0.0,
            max_height: h,
        },
        middle: Offset {
            x: if q.rtl { w - m.width - start } else { start },
            y: (h - m.height) / 2.0,
        },
    })
}

pub struct OverflowBarWidth {
    pub widths: Vec<f64>,
    pub spacing: f64,
    pub available: f64,
}
pub struct OverflowBarRun {
    pub total: f64,
    pub width: f64,
    pub overflow: bool,
}
pub fn overflow_bar_width(q: OverflowBarWidth) -> Result<OverflowBarRun, BackendError> {
    let total = q.widths.iter().sum::<f64>();
    let width = total + q.spacing * q.widths.len().saturating_sub(1) as f64;
    Ok(OverflowBarRun {
        total,
        width,
        overflow: width > q.available,
    })
}
pub struct OverflowBarInput {
    pub bounds: Bounds,
    pub run: OverflowBarRun,
    pub sizes: Vec<Size>,
    pub expand: bool,
    pub rtl: bool,
    pub reverse: bool,
    pub alignment: Alignment,
    pub cross: CrossAlignment,
    pub spacing: f64,
    pub vertical_spacing: f64,
}
pub struct OverflowBarResult {
    pub size: Size,
    pub offsets: Vec<Offset>,
}
pub fn overflow_bar(q: OverflowBarInput) -> Result<OverflowBarResult, BackendError> {
    crate::toolbar::overflow_bar(q)
}
pub struct OverflowBarHeight {
    pub heights: Vec<f64>,
    pub overflow: bool,
    pub spacing: f64,
}
pub fn overflow_bar_height(q: OverflowBarHeight) -> Result<f64, BackendError> {
    Ok(if q.overflow {
        q.heights.iter().sum::<f64>() + q.spacing * q.heights.len().saturating_sub(1) as f64
    } else {
        q.heights.into_iter().fold(0.0, f64::max)
    })
}
pub struct OverflowBarBaseline {
    pub sizes: Vec<f64>,
    pub baselines: Vec<Option<f64>>,
    pub overflow: bool,
    pub spacing: f64,
}
pub fn overflow_bar_baseline(q: OverflowBarBaseline) -> Result<Option<f64>, BackendError> {
    if q.sizes.len() != q.baselines.len() {
        return Err("overflow bar baseline count mismatch");
    }
    let mut tallest = 0.0;
    let mut y = 0.0;
    let mut horizontal = None;
    let mut vertical = None;
    for (h, baseline) in q.sizes.into_iter().zip(q.baselines) {
        let difference = h - tallest;
        if difference > 0.0 {
            horizontal = horizontal.map(|v: f64| v + difference / 2.0);
            tallest = h;
        }
        if let Some(b) = baseline {
            vertical.get_or_insert(b + y);
            horizontal = Some(horizontal.unwrap_or(f64::INFINITY).min(b + tallest - h));
        }
        y += h + q.spacing;
    }
    Ok(if q.overflow { vertical } else { horizontal })
}

pub struct LazyExtent {
    pub count: f64,
    pub extent: f64,
    pub height: f64,
}
pub fn lazy_extent(q: LazyExtent) -> Result<f64, BackendError> {
    Ok(q.count * q.extent - q.height)
}
pub struct LazyWindow {
    pub count: f64,
    pub extent: f64,
    pub height: f64,
    pub offset: f64,
    pub cache: f64,
}
pub struct LazyIndices {
    pub first: f64,
    pub last: f64,
}
pub fn lazy_window(q: LazyWindow) -> Result<LazyIndices, BackendError> {
    if !q.extent.is_finite() || q.extent <= 0.0 || !q.offset.is_finite() {
        return Err("invalid lazy list window");
    }
    let first = ((q.offset - q.cache) / q.extent)
        .floor()
        .max(0.0)
        .min(q.count);
    let last = ((q.offset + q.height + q.cache) / q.extent)
        .ceil()
        .min(q.count)
        .max(first);
    Ok(LazyIndices { first, last })
}
pub struct LazyItems {
    pub bounds: Bounds,
    pub extent: f64,
    pub height: f64,
    pub offset: f64,
    pub indices: Vec<f64>,
}
pub struct LazyPlacement {
    pub size: Size,
    pub child: Size,
    pub positions: Vec<f64>,
}
pub fn lazy_items(q: LazyItems) -> Result<LazyPlacement, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid list bounds");
    }
    Ok(LazyPlacement {
        size: q.bounds.constrain(q.bounds.max_width, q.height),
        child: Size {
            width: q.bounds.max_width,
            height: q.extent,
        },
        positions: q
            .indices
            .into_iter()
            .map(|i| i * q.extent - q.offset)
            .collect(),
    })
}
pub struct PageBox {
    pub bounds: Bounds,
    pub child: Size,
}
pub struct PageBoxResult {
    pub size: Size,
    pub maximum: f64,
}
pub fn page_box(q: PageBox) -> Result<PageBoxResult, BackendError> {
    if !q.bounds.valid(true) {
        return Err("invalid page constraints");
    }
    let size = q.bounds.constrain(q.child.width, q.bounds.max_height);
    Ok(PageBoxResult {
        size,
        maximum: q.child.height - size.height,
    })
}

pub struct CalendarGrid {
    pub day: bool,
    pub font: f64,
    pub reference: f64,
    pub row: f64,
    pub columns: u32,
    pub rows: u32,
    pub spacing: f64,
    pub cross: f64,
    pub viewport: f64,
    pub reverse: bool,
}
pub fn calendar_grid(q: CalendarGrid) -> Result<TileMetrics, BackendError> {
    let scale = q.font / q.reference;
    let count = if !q.day && scale > 1.65 {
        q.columns.saturating_sub(1)
    } else {
        q.columns
    };
    if count == 0 || !scale.is_finite() {
        return Err("invalid calendar grid");
    }
    let cross = if q.day {
        q.cross / count as f64
    } else {
        ((q.cross - (count - 1) as f64 * q.spacing) / count as f64).max(0.0)
    };
    let main = if q.day {
        (if scale > 1.3 {
            (scale - 1.0) * 30.0 + q.row
        } else {
            q.row
        })
        .min(q.viewport / (q.rows as f64 + 1.0))
    } else if scale > 1.0 {
        q.row + (scale - 1.0) * 9.0
    } else {
        q.row
    };
    Ok(TileMetrics {
        count,
        main,
        cross,
        main_stride: main,
        cross_stride: if q.day { cross } else { cross + q.spacing },
        reverse: q.reverse,
    })
}

pub enum DirtyRoute {
    Parent,
    Queue,
    Stop,
}
pub struct PipelineRules {
    pub paragraphs: Vec<ParagraphProjection>,
    pub boundary: Vec<bool>,
    pub invalidate: Vec<DirtyRoute>,
}
/// Compile layout routing once per view. Synchronous invalidation can then use
/// the engine's answer even while the WebView is waiting on another batch.
pub fn pipeline_rules(version: u32) -> Result<PipelineRules, BackendError> {
    if version != 1 {
        return Err("unsupported layout policy inputs");
    }
    let boundary = (0..16)
        .map(|bits| {
            let uses_size = bits & 8 != 0;
            let sized_by_parent = bits & 4 != 0;
            let tight = bits & 2 != 0;
            let has_parent = bits & 1 != 0;
            !uses_size || sized_by_parent || tight || !has_parent
        })
        .collect();
    let invalidate = (0..32)
        .map(|bits| {
            let parent = bits & 16 != 0;
            let boundary = bits & 8 != 0;
            let already_dirty = bits & 4 != 0;
            let in_layout = bits & 2 != 0;
            let parent_dirty = bits & 1 != 0;
            if !parent || boundary {
                DirtyRoute::Queue
            } else if !already_dirty || in_layout || !parent_dirty {
                DirtyRoute::Parent
            } else {
                DirtyRoute::Stop
            }
        })
        .collect();
    let paragraphs = (0..8)
        .map(|flags| {
            crate::leaf::paragraph_projection(flags & 4 != 0, flags & 2 != 0, flags & 1 != 0)
        })
        .collect();
    Ok(PipelineRules {
        paragraphs,
        boundary,
        invalidate,
    })
}

pub struct BaselineBox {
    pub bounds: Bounds,
    pub child: Size,
    pub target: f64,
    pub baseline: f64,
}
pub fn baseline_box(q: BaselineBox) -> Result<ChildPlacement, BackendError> {
    if !q.bounds.valid(false) {
        return Err("invalid baseline constraints");
    }
    let top = q.target - q.baseline;
    Ok(ChildPlacement {
        size: q.bounds.constrain(q.child.width, top + q.child.height),
        offset: Offset { x: 0.0, y: top },
    })
}
pub struct BaselineProjection {
    pub target: f64,
    pub requested: f64,
    pub reference: f64,
}
pub fn baseline_projection(q: BaselineProjection) -> Result<f64, BackendError> {
    Ok(q.target + q.requested - q.reference)
}
pub fn finite_preference(value: f64) -> Result<f64, BackendError> {
    Ok(if value.is_finite() { value } else { 0.0 })
}

pub fn lowest_baseline(values: Vec<f64>) -> Result<Option<f64>, BackendError> {
    Ok(values.into_iter().reduce(f64::max))
}

pub enum ListOverflow {
    List,
    BoxAdapter,
    Grid,
    Fixed,
}
pub struct ChildSpan {
    pub offset: f64,
    pub extent: f64,
}
pub struct ProjectedSpan {
    pub main: f64,
    pub reverse: f64,
    pub visible: bool,
}
pub struct ListPlacement {
    pub shape: SliverShape,
    pub positions: Vec<ProjectedSpan>,
}
pub struct ListGeometry {
    pub children: Vec<ChildSpan>,
    pub range: SliverRange,
    pub extent: f64,
    pub clipped: Option<ClippedRange>,
    pub policy: ListOverflow,
    pub overlap: f64,
    pub last_index: f64,
    pub paint_last: Option<f64>,
}
pub fn list_geometry(q: ListGeometry) -> Result<ListPlacement, BackendError> {
    let scroll = q.range.scroll;
    let to = q.range.to;
    let paint_extent = q.range.paint_extent;
    let r = match q.clipped {
        Some(r) => r,
        None => {
            // A grid paints the gap before its leading tile, while its cache starts at the tile.
            let mut clipped = sliver_range(SliverRange { ..q.range })?;
            if matches!(q.policy, ListOverflow::Grid) && q.range.from > scroll {
                clipped.paint = (to - scroll).clamp(0.0, paint_extent);
            }
            clipped
        }
    };
    let overflow = scroll > 0.0
        || match q.policy {
            ListOverflow::List => to > scroll + paint_extent,
            ListOverflow::BoxAdapter => to > paint_extent,
            ListOverflow::Grid => q.extent > r.paint || q.overlap != 0.0,
            ListOverflow::Fixed => q.paint_last.is_some_and(|last| q.last_index >= last),
        };
    let positions = q
        .children
        .into_iter()
        .map(|child| {
            let main = child.offset - scroll;
            ProjectedSpan {
                main,
                reverse: r.paint - child.extent - main,
                visible: main < paint_extent && main + child.extent > 0.0,
            }
        })
        .collect();
    Ok(ListPlacement {
        positions,
        shape: SliverShape {
            scroll: q.extent,
            paint: r.paint,
            origin: 0.0,
            layout: r.paint,
            maximum: q.extent,
            obstruction: 0.0,
            hit: r.paint,
            cache: r.cache,
            overflow,
        },
    })
}
pub struct SectionWindowInput {
    pub scroll: f64,
    pub origin: f64,
    pub cache: f64,
    pub paint: f64,
    pub viewport: f64,
}
pub struct SectionWindow {
    pub edge: f64,
    pub start: f64,
    pub end: f64,
    pub paint_end: f64,
    pub before: f64,
    pub after: f64,
}
pub fn section_window(q: SectionWindowInput) -> Result<SectionWindow, BackendError> {
    let edge = q.scroll + q.origin;
    let end = edge + q.cache;
    if !end.is_finite() || end < 0.0 {
        return Err("invalid section cache range");
    }
    let paint_end = q.scroll + q.paint;
    Ok(SectionWindow {
        edge,
        start: edge.max(0.0),
        end,
        paint_end,
        before: (q.scroll - q.viewport).max(0.0),
        after: paint_end + q.viewport,
    })
}
pub struct SectionAnchorInput {
    pub scroll: f64,
    pub prefix: f64,
    pub within: Option<f64>,
}
pub struct SectionAnchorResult {
    pub inside: f64,
    pub correction: Option<f64>,
}
pub fn section_anchor(q: SectionAnchorInput) -> Result<SectionAnchorResult, BackendError> {
    let inside = q.scroll - q.prefix;
    let correction = q
        .within
        .map(|offset| q.prefix + offset - q.scroll)
        .filter(|n| n.abs() > 0.001);
    Ok(SectionAnchorResult { inside, correction })
}
pub struct ConstraintVerdict {
    pub valid: bool,
    pub same: bool,
}
pub struct BoxComparison {
    pub current: Bounds,
    pub previous: Option<Bounds>,
}
pub fn compare_box(q: BoxComparison) -> Result<ConstraintVerdict, BackendError> {
    Ok(ConstraintVerdict {
        valid: q.current.valid(true),
        same: q.previous == Some(q.current),
    })
}
#[derive(Clone, Copy, PartialEq)]
pub struct SliverRecord {
    pub direction: u32,
    pub growth: u32,
    pub user: u32,
    pub cross_direction: u32,
    pub scroll: f64,
    pub preceding: f64,
    pub overlap: f64,
    pub paint: f64,
    pub cross: f64,
    pub viewport: f64,
    pub cache: f64,
    pub origin: f64,
}
pub struct SliverComparison {
    pub current: SliverRecord,
    pub previous: Option<SliverRecord>,
    pub debug: bool,
}
pub fn compare_sliver(q: SliverComparison) -> Result<ConstraintVerdict, BackendError> {
    let c = q.current;
    let valid = !q.debug
        || c.direction < 4
            && c.cross_direction < 4
            && c.direction % 2 != c.cross_direction % 2
            && c.growth < 2
            && c.user < 3
            && c.scroll >= 0.0
            && c.preceding >= 0.0
            && c.cross >= 0.0
            && c.paint >= 0.0
            && c.viewport >= 0.0
            && c.cache >= 0.0
            && c.origin <= 0.0
            && !c.overlap.is_nan();
    Ok(ConstraintVerdict {
        valid,
        same: q.previous == Some(c),
    })
}
pub struct ContentExtents {
    pub minimum: f64,
    pub maximum: f64,
    pub viewport: f64,
    pub anchor: f64,
}
pub struct ScrollLimits {
    pub minimum: f64,
    pub maximum: f64,
}
pub fn content_extents(q: ContentExtents) -> Result<ScrollLimits, BackendError> {
    Ok(ScrollLimits {
        minimum: (q.minimum + q.viewport * q.anchor).min(0.0),
        maximum: (q.maximum - q.viewport * (1.0 - q.anchor)).max(0.0),
    })
}
pub struct ShrinkViewport {
    pub children: Vec<ChildSpan>,
    pub reverse: bool,
    pub bounds: Bounds,
    pub vertical: bool,
    pub extent: f64,
    pub maximum: f64,
    pub cross: f64,
}
pub struct ShrinkGeometry {
    pub offsets: Vec<Offset>,
    pub size: Size,
    pub viewport: f64,
    pub maximum: f64,
}
pub fn shrink_viewport(q: ShrinkViewport) -> Result<ShrinkGeometry, BackendError> {
    if !q.bounds.valid(false) {
        return Err("invalid shrink viewport bounds");
    }
    let size = if q.vertical {
        q.bounds.constrain(q.cross, q.extent)
    } else {
        q.bounds.constrain(q.extent, q.cross)
    };
    let viewport = if q.vertical { size.height } else { size.width };
    let axis = PaintAxis {
        main: viewport,
        horizontal: !q.vertical,
        reverse: q.reverse,
    };
    Ok(ShrinkGeometry {
        offsets: q
            .children
            .into_iter()
            .map(|s| crate::viewport::offset(axis, s.offset, s.extent))
            .collect(),
        size,
        viewport,
        maximum: (q.maximum - viewport).max(0.0),
    })
}

pub struct ViewportCross {
    pub bounds: Bounds,
    pub vertical: bool,
    pub intrinsic: f64,
}
pub fn viewport_cross(q: ViewportCross) -> Result<Bounds, BackendError> {
    let b = q.bounds;
    if !b.valid(false) {
        return Err("invalid viewport cross-axis constraints");
    }
    Ok(if q.vertical {
        let w = q.intrinsic.clamp(b.min_width, b.max_width);
        Bounds {
            min_width: w,
            max_width: w,
            ..b
        }
    } else {
        let h = q.intrinsic.clamp(b.min_height, b.max_height);
        Bounds {
            min_height: h,
            max_height: h,
            ..b
        }
    })
}

#[derive(Clone, Copy)]
pub struct FrameGrid {
    pub policy: GridPolicy,
    pub insets: ScrollInsets,
    pub children: u32,
}
#[derive(Clone, Copy)]
pub struct FrameSliver {
    pub extent: Option<f64>,
    pub grid: Option<FrameGrid>,
}
#[derive(Clone, Copy)]
pub struct FrameViewport {
    pub owner: u32,
    pub plan: ViewportPlan,
    pub cross: f64,
    pub axis: PaintAxis,
    pub direction: u32,
    pub cross_direction: u32,
    pub user: u32,
    pub debug: bool,
}
pub struct ScrollFrameRequest {
    pub viewport: FrameViewport,
    pub revision: u32,
    pub basis: u32,
    pub slivers: Vec<FrameSliver>,
    pub prepared: Vec<PreparedBoxTree>,
}
pub struct ScrollFrameResume {
    pub handle: u32,
    pub measured: Option<SliverShape>,
    pub box_extent: Option<f64>,
    pub prepared: Vec<PreparedBoxTree>,
}
pub struct FrameAdvance {
    pub mask: u32,
    pub values: Vec<f64>,
    pub offset: f64,
    pub physical: f64,
}
pub struct FrameGridPlacement {
    pub padding: PaddedSliverPlan,
    pub tile: TileMetrics,
    pub page: GridPage,
    pub inner: SliverShape,
    pub rows: Vec<ProjectedSpan>,
    pub padding_offset: f64,
}
pub struct FramePlacement {
    pub shape: SliverShape,
    pub advance: FrameAdvance,
    pub grid: Option<FrameGridPlacement>,
}
pub struct ScrollFrameResult {
    pub revision: u32,
    pub basis: u32,
    pub handle: u32,
    pub start: Option<SequenceStart>,
    pub begin: Option<SequenceResult>,
    pub items: Vec<FramePlacement>,
    pub measure: bool,
    pub pending: Option<FramePlacement>,
    pub limits: Option<ScrollLimits>,
    pub forecasts: Vec<RootForecast>,
}
pub fn scroll_frame(q: ScrollFrameRequest) -> Result<ScrollFrameResult, BackendError> {
    crate::tree::with_tree(|tree| {
        let mut result = tree
            .frames
            .start(q.viewport, q.revision, q.basis, q.slivers)?;
        if !q.prepared.is_empty() {
            match tree.publish_prepared(q.prepared) {
                Ok(receipt) => result.forecasts = receipt.forecasts,
                Err(error) => {
                    tree.frames.cancel(result.handle);
                    return Err(error);
                }
            }
        }
        Ok(result)
    })
}
pub fn resume_scroll_frame(q: ScrollFrameResume) -> Result<ScrollFrameResult, BackendError> {
    crate::tree::with_tree(|tree| {
        let mut result = tree.frames.resume(q.handle, q.measured, q.box_extent)?;
        if !q.prepared.is_empty() {
            match tree.publish_prepared(q.prepared) {
                Ok(receipt) => result.forecasts = receipt.forecasts,
                Err(error) => {
                    tree.frames.cancel(result.handle);
                    return Err(error);
                }
            }
        }
        Ok(result)
    })
}
pub fn cancel_scroll_frame(handle: u32) -> Result<bool, BackendError> {
    crate::tree::with_tree(|tree| Ok(tree.frames.cancel(handle)))
}

pub struct PreparedScrollList {
    pub request: PaddedListRequest,
    pub prepared: Vec<PreparedBoxTree>,
}
pub struct ScrollListReceipt {
    pub placement: PaddedListResult,
    pub forecasts: Vec<RootForecast>,
}
pub fn finish_prepared_scroll_list(
    q: PreparedScrollList,
) -> Result<ScrollListReceipt, BackendError> {
    let placement = padded_list_finish(q.request)?;
    let receipt = publish_prepared_trees(q.prepared)?;
    Ok(ScrollListReceipt {
        placement,
        forecasts: receipt.forecasts,
    })
}
