//! The render pipelines of the wgpu renderer: which there are, and those made so far.
//!
//! A pipeline is named by its kind and its options, as the pipelines of Impeller's `ContentContext` are. The kind
//! is a step of a draw - what it tests and writes of the stencil, its topology and culling, whether it writes
//! color - and is fixed here: [`PipelineKind::ALL`] lists every one. The options are what the pass and the draw
//! command choose. The draws make no pipeline anywhere else; only the mipmap generator keeps its own.
//!
//! A pipeline is made when a draw first asks for it, and [`made_ahead`] lists those made before any draw does:
//! the default variant of every kind and the variants apps draw with most.

use std::collections::HashMap;

use crate::renderer::Vertex;
use crate::FillRule;

/// A step of a draw. Each kind is one stencil state, topology, culling and use of the color target, whatever is
/// drawn with it: [`stencil`](Self::stencil), [`topology`](Self::topology), [`cull_mode`](Self::cull_mode) and
/// [`writes_color`](Self::writes_color) define them.
///
/// The kinds named `Clipped` draw under an armed clip plane, bit 7 of the stencil, which they test and never
/// write. Two steps that come to the same pipeline are one kind: the winding of a fill under a clip plane and
/// the winding of a path that narrows the plane, or the fringes of a nonzero fill with and without a plane.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub(super) enum PipelineKind {
    /// Triangles that test no stencil: the fan of a convex fill, a quad of glyphs or of an image, the quad of
    /// a filter.
    Triangles,
    /// A strip that tests no stencil: a stroke, the fringe of a convex fill.
    Strip,
    /// The winding of a concave fill, counted in the stencil.
    Winding,
    /// The fringe of a nonzero fill, where its winding left the stencil as it was.
    FringeNonZero,
    /// The cover of a nonzero fill, where its winding is not zero; it zeroes the winding.
    CoverNonZero,
    /// The fringe of an even-odd fill.
    FringeEvenOdd,
    /// The cover of an even-odd fill.
    CoverEvenOdd,
    /// A stroke that overlaps itself, drawn once: its body, counted in the stencil.
    StrokeBase,
    /// The antialiased edge of such a stroke, where the body did not draw.
    StrokeFringe,
    /// Zeroes the stencil under such a stroke.
    StrokeReset,
    /// Two triangles in either winding that test no stencil: the first draw of a backdrop blur, and a clear
    /// in a pass without a stencil.
    Quad,
    /// A clear of a rect, which zeroes the stencil under it.
    Clear,
    /// A clear of a rect that leaves an armed clip plane as it is.
    ClearKeepingClip,
    /// [`Triangles`](Self::Triangles) under a clip plane.
    TrianglesClipped,
    /// [`Strip`](Self::Strip) under a clip plane.
    StripClipped,
    /// [`Winding`](Self::Winding) under a clip plane, and the winding of a path that narrows the plane.
    WindingClipped,
    /// [`FringeEvenOdd`](Self::FringeEvenOdd) under a clip plane.
    FringeEvenOddClipped,
    /// [`CoverNonZero`](Self::CoverNonZero) under a clip plane.
    CoverNonZeroClipped,
    /// [`CoverEvenOdd`](Self::CoverEvenOdd) under a clip plane.
    CoverEvenOddClipped,
    /// [`StrokeBase`](Self::StrokeBase) under a clip plane.
    StrokeBaseClipped,
    /// [`StrokeReset`](Self::StrokeReset) under a clip plane.
    StrokeResetClipped,
    /// Takes out of the clip plane what a nonzero path that narrows it left without winding.
    ClipResolveNonZero,
    /// Takes out of the clip plane what an even-odd path that narrows it left without winding.
    ClipResolveEvenOdd,
    /// Zeroes the winding a path that narrows the clip plane counted.
    ClipClear,
    /// Writes the clip plane over the whole target: armed, or back to none.
    ClipReset,
}

/// Source over destination with premultiplied alpha, which draws blend with unless they ask for another.
const SOURCE_OVER: wgpu::BlendState = wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING;

const fn blend(source: wgpu::BlendFactor, destination: wgpu::BlendFactor) -> wgpu::BlendState {
    let component = wgpu::BlendComponent {
        src_factor: source,
        dst_factor: destination,
        operation: wgpu::BlendOperation::Add,
    };
    wgpu::BlendState {
        color: component,
        alpha: component,
    }
}

/// [`CompositeOperation::DestinationOut`](crate::CompositeOperation::DestinationOut), which takes out of a
/// layer what is drawn, and [`Lighter`](crate::CompositeOperation::Lighter), which adds it as light: the
/// blends of a fading edge and of a highlight.
const DESTINATION_OUT: wgpu::BlendState = blend(wgpu::BlendFactor::Zero, wgpu::BlendFactor::OneMinusSrcAlpha);
const LIGHTER: wgpu::BlendState = blend(wgpu::BlendFactor::One, wgpu::BlendFactor::One);

impl PipelineKind {
    /// Every kind, those the draws of an app use most first.
    pub(super) const ALL: [Self; 25] = [
        Self::Triangles,
        Self::Strip,
        Self::Winding,
        Self::FringeNonZero,
        Self::CoverNonZero,
        Self::FringeEvenOdd,
        Self::CoverEvenOdd,
        Self::StrokeBase,
        Self::StrokeFringe,
        Self::StrokeReset,
        Self::Quad,
        Self::Clear,
        Self::ClearKeepingClip,
        Self::TrianglesClipped,
        Self::StripClipped,
        Self::WindingClipped,
        Self::FringeEvenOddClipped,
        Self::CoverNonZeroClipped,
        Self::CoverEvenOddClipped,
        Self::StrokeBaseClipped,
        Self::StrokeResetClipped,
        Self::ClipResolveNonZero,
        Self::ClipResolveEvenOdd,
        Self::ClipClear,
        Self::ClipReset,
    ];

    pub(super) fn triangles(clipped: bool) -> Self {
        if clipped {
            Self::TrianglesClipped
        } else {
            Self::Triangles
        }
    }

    pub(super) fn strip(clipped: bool) -> Self {
        if clipped {
            Self::StripClipped
        } else {
            Self::Strip
        }
    }

    pub(super) fn winding(clipped: bool) -> Self {
        if clipped {
            Self::WindingClipped
        } else {
            Self::Winding
        }
    }

    pub(super) fn fringe(fill_rule: FillRule, clipped: bool) -> Self {
        match (fill_rule, clipped) {
            // Where no winding arrived the stencil is 0, or exactly the clip bit: all of it is compared.
            (FillRule::NonZero, _) => Self::FringeNonZero,
            (FillRule::EvenOdd, false) => Self::FringeEvenOdd,
            (FillRule::EvenOdd, true) => Self::FringeEvenOddClipped,
        }
    }

    pub(super) fn cover(fill_rule: FillRule, clipped: bool) -> Self {
        match (fill_rule, clipped) {
            (FillRule::NonZero, false) => Self::CoverNonZero,
            (FillRule::EvenOdd, false) => Self::CoverEvenOdd,
            (FillRule::NonZero, true) => Self::CoverNonZeroClipped,
            (FillRule::EvenOdd, true) => Self::CoverEvenOddClipped,
        }
    }

    pub(super) fn stroke_base(clipped: bool) -> Self {
        if clipped {
            Self::StrokeBaseClipped
        } else {
            Self::StrokeBase
        }
    }

    pub(super) fn stroke_reset(clipped: bool) -> Self {
        if clipped {
            Self::StrokeResetClipped
        } else {
            Self::StrokeReset
        }
    }

    pub(super) fn clear(keep_clip: bool) -> Self {
        if keep_clip {
            Self::ClearKeepingClip
        } else {
            Self::Clear
        }
    }

    pub(super) fn clip_resolve(fill_rule: FillRule) -> Self {
        match fill_rule {
            FillRule::NonZero => Self::ClipResolveNonZero,
            FillRule::EvenOdd => Self::ClipResolveEvenOdd,
        }
    }

    /// What the kind tests and writes of the stencil; none for a kind that does neither, which draws in a pass
    /// with a stencil and in one without.
    ///
    /// Bit 7 is the clip plane and the bits below it count winding. Under a plane the value of a pixel inside
    /// the clip that nothing touched is 0x80, so the kinds there compare with that as their reference and write
    /// only the bits below.
    pub(super) fn stencil(self) -> Option<wgpu::StencilState> {
        use wgpu::CompareFunction::{Always, Equal, Less, NotEqual};
        use wgpu::StencilOperation::{DecrementWrap, IncrementClamp, IncrementWrap, Keep, Replace, Zero};

        // `fail` is the operation where the stencil test fails; there is no depth, so it is also the one
        // where a depth test would.
        let face = |compare, fail, pass| wgpu::StencilFaceState {
            compare,
            fail_op: fail,
            depth_fail_op: fail,
            pass_op: pass,
        };
        let both = |compare, fail, pass, read_mask, write_mask| wgpu::StencilState {
            front: face(compare, fail, pass),
            back: face(compare, fail, pass),
            read_mask,
            write_mask,
        };
        // Front faces count up and back faces down.
        let winding = |compare, read_mask, write_mask| wgpu::StencilState {
            front: face(compare, Keep, IncrementWrap),
            back: face(compare, Keep, DecrementWrap),
            read_mask,
            write_mask,
        };
        Some(match self {
            Self::Triangles | Self::Strip | Self::Quad => return None,
            // Pass only where the clip bit is set; never write.
            Self::TrianglesClipped | Self::StripClipped => both(Equal, Keep, Keep, 0x80, 0),
            Self::Winding => winding(Always, !0, !0),
            // Winding accumulates only inside the clip, and bit 7 stays write-protected.
            Self::WindingClipped => winding(Equal, 0x80, 0x7f),
            Self::FringeNonZero => both(Equal, Keep, Keep, 0xff, 0xff),
            Self::FringeEvenOdd => both(Equal, Keep, Keep, 0x1, 0x1),
            Self::FringeEvenOddClipped => both(Equal, Keep, Keep, 0x81, 0x1),
            // Even-odd reads only the parity bit, but the winding pass wrote the full count (2 in overlaps,
            // 0xff for a wrapped -1): every winding bit is cleared so that nothing leaks into the next fill.
            Self::CoverNonZero => both(NotEqual, Zero, Zero, 0xff, 0xff),
            Self::CoverEvenOdd => both(NotEqual, Zero, Zero, 0x1, 0xff),
            // Under a clip only in-clip pixels can carry winding, and 0x80|w > 0x80 exactly when w != 0, so
            // LESS (reference < stencil) is the whole test; the ZERO ops are masked to the winding bits.
            Self::CoverNonZeroClipped => both(Less, Zero, Zero, 0xff, 0x7f),
            Self::CoverEvenOddClipped => both(Less, Zero, Zero, 0x81, 0x7f),
            Self::StrokeBase => both(Equal, Keep, IncrementClamp, !0, !0),
            // The untouched in-clip value is 0x80 and the stroke counter stays inside the winding bits.
            Self::StrokeBaseClipped => both(Equal, Keep, IncrementClamp, !0, 0x7f),
            Self::StrokeFringe => both(Equal, Keep, Keep, !0, !0),
            Self::StrokeReset => both(Always, Zero, Zero, !0, !0),
            // Clears the stroke counters; the clip bit is write-protected.
            Self::StrokeResetClipped => both(Always, Zero, Zero, !0, 0x7f),
            Self::Clear => both(Always, Zero, Zero, 0xff, 0xff),
            Self::ClearKeepingClip => both(Always, Zero, Zero, 0xff, 0x7f),
            // The clip bit set but no winding: outside the new clip.
            Self::ClipResolveNonZero => both(Equal, Keep, Zero, 0xff, 0x80),
            Self::ClipResolveEvenOdd => both(Equal, Keep, Zero, 0x81, 0x80),
            Self::ClipClear => both(Always, Zero, Zero, 0xff, 0x7f),
            Self::ClipReset => both(Always, Replace, Replace, 0xff, 0xff),
        })
    }

    pub(super) fn topology(self) -> wgpu::PrimitiveTopology {
        match self {
            Self::Triangles
            | Self::TrianglesClipped
            | Self::Winding
            | Self::WindingClipped
            | Self::Quad
            | Self::Clear
            | Self::ClearKeepingClip => wgpu::PrimitiveTopology::TriangleList,
            Self::Strip
            | Self::StripClipped
            | Self::FringeNonZero
            | Self::FringeEvenOdd
            | Self::FringeEvenOddClipped
            | Self::CoverNonZero
            | Self::CoverEvenOdd
            | Self::CoverNonZeroClipped
            | Self::CoverEvenOddClipped
            | Self::StrokeBase
            | Self::StrokeBaseClipped
            | Self::StrokeFringe
            | Self::StrokeReset
            | Self::StrokeResetClipped
            | Self::ClipResolveNonZero
            | Self::ClipResolveEvenOdd
            | Self::ClipClear
            | Self::ClipReset => wgpu::PrimitiveTopology::TriangleStrip,
        }
    }

    /// The faces left out. A winding counts both, and the quads that clear or write the clip plane come in
    /// either winding.
    pub(super) fn cull_mode(self) -> Option<wgpu::Face> {
        match self {
            Self::Winding
            | Self::WindingClipped
            | Self::Quad
            | Self::Clear
            | Self::ClearKeepingClip
            | Self::ClipResolveNonZero
            | Self::ClipResolveEvenOdd
            | Self::ClipClear
            | Self::ClipReset => None,
            Self::Triangles
            | Self::TrianglesClipped
            | Self::Strip
            | Self::StripClipped
            | Self::FringeNonZero
            | Self::FringeEvenOdd
            | Self::FringeEvenOddClipped
            | Self::CoverNonZero
            | Self::CoverEvenOdd
            | Self::CoverNonZeroClipped
            | Self::CoverEvenOddClipped
            | Self::StrokeBase
            | Self::StrokeBaseClipped
            | Self::StrokeFringe
            | Self::StrokeReset
            | Self::StrokeResetClipped => Some(wgpu::Face::Back),
        }
    }

    /// Whether the kind writes the color target. One that does not only changes the stencil.
    pub(super) fn writes_color(self) -> bool {
        !matches!(
            self,
            Self::Winding
                | Self::WindingClipped
                | Self::StrokeReset
                | Self::StrokeResetClipped
                | Self::ClipResolveNonZero
                | Self::ClipResolveEvenOdd
                | Self::ClipClear
                | Self::ClipReset
        )
    }

    /// The default variant of the kind, which is made ahead: on a screen of the format `screen`, blending
    /// source over destination, under no clip shape or coverage mask, in a pass with a stencil only if the kind
    /// needs one.
    pub(super) fn default_options(self, screen: wgpu::TextureFormat) -> PipelineOptions {
        PipelineOptions {
            texture_target: false,
            format: screen,
            stencil: self.stencil().is_some(),
            blend: self.writes_color().then_some(SOURCE_OVER),
            clip_shape: false,
            clip_mask: false,
        }
    }
}

/// What the pass and the draw command choose of a pipeline. Only what [`PipelineSetup::new`] reads belongs
/// here; anything else would split the library for nothing.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub(super) struct PipelineOptions {
    /// The target is an image, whose rows are bottom up, and not the screen.
    pub(super) texture_target: bool,
    /// The format of the color target.
    pub(super) format: wgpu::TextureFormat,
    /// The pass attaches a stencil. A kind that tests or writes one draws only in such a pass.
    pub(super) stencil: bool,
    /// How the draw blends. None for a kind that writes no color, and for no other.
    pub(super) blend: Option<wgpu::BlendState>,
    /// The draw is under a clip shape, which only its fragment entry point evaluates.
    pub(super) clip_shape: bool,
    /// The draw is under a coverage mask, which only its fragment entry point reads.
    pub(super) clip_mask: bool,
}

/// The format of the images the renderer makes, which a draw into an image mostly targets.
const IMAGE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

/// The pipelines made ahead for a screen of the format `screen`, those an app draws with first first.
///
/// They are the default variant of every kind ([`PipelineKind::default_options`]) and chosen others: the
/// variants that draw into an image, those under a coverage mask or a clip shape of the kinds drawn most, and
/// quads that blend as a fading edge and a highlight do. The forty at the head are what the first screen of an
/// app draws with: eighteen in passes without a stencil, and what is drawn under no clip in passes with one. A
/// frame may be held until those are compiled, so nothing rarer goes among them. A variant that is not here -
/// another blend, both clips in a pass with a stencil - is made where it is first drawn.
pub(super) fn made_ahead(screen: wgpu::TextureFormat) -> Vec<(PipelineKind, PipelineOptions)> {
    use PipelineKind as Kind;

    // A clip shape and a coverage mask, as the options name them.
    const NONE: (bool, bool) = (false, false);
    const MASK: (bool, bool) = (false, true);
    const SHAPE: (bool, bool) = (true, false);
    const BOTH: (bool, bool) = (true, true);
    const FILLS: [Kind; 4] = [
        Kind::FringeNonZero,
        Kind::CoverNonZero,
        Kind::FringeEvenOdd,
        Kind::CoverEvenOdd,
    ];
    const STROKES: [Kind; 3] = [Kind::StrokeBase, Kind::StrokeFringe, Kind::StrokeReset];

    let targets = [(false, screen), (true, IMAGE_FORMAT)];
    // `stencil` is for a kind that tests none: whether it draws beside those that do.
    let variant = |kind: Kind, (texture_target, format), stencil: bool, (clip_shape, clip_mask)| {
        (
            kind,
            PipelineOptions {
                texture_target,
                format,
                stencil: stencil || kind.stencil().is_some(),
                blend: kind.writes_color().then_some(SOURCE_OVER),
                clip_shape,
                clip_mask,
            },
        )
    };
    let mut list = Vec::new();
    let mut add = |variant| {
        if !list.contains(&variant) {
            list.push(variant);
        }
    };

    // Glyphs, images, convex fills and strokes, under every clip: a frame of text and boxes draws with no
    // other.
    for clip in [NONE, MASK, BOTH, SHAPE] {
        for target in targets {
            for kind in [Kind::Triangles, Kind::Strip] {
                add(variant(kind, target, false, clip));
            }
        }
    }
    // An image or a layer drawn to the screen with another blend.
    let with = |kind: Kind, target, blend: wgpu::BlendState, stencil: bool, clip| {
        let (kind, options) = variant(kind, target, stencil, clip);
        (
            kind,
            PipelineOptions {
                blend: Some(blend),
                ..options
            },
        )
    };
    let blended = |stencil: bool, clip| {
        [DESTINATION_OUT, LIGHTER].map(|blend| with(Kind::Triangles, targets[0], blend, stencil, clip))
    };
    blended(false, NONE).into_iter().for_each(&mut add);
    // Concave fills and strokes that overlap themselves, and what is drawn in the same pass.
    for target in targets {
        for kind in [Kind::Triangles, Kind::Strip, Kind::Winding] {
            add(variant(kind, target, true, NONE));
        }
        for kind in FILLS.into_iter().chain(STROKES) {
            add(variant(kind, target, true, NONE));
        }
        if target == targets[0] {
            blended(true, NONE).into_iter().for_each(&mut add);
        }
    }
    // The same under a coverage mask or a clip shape. A winding is drawn under neither.
    for target in targets {
        for clip in [MASK, SHAPE] {
            for kind in [Kind::Triangles, Kind::Strip].into_iter().chain(FILLS) {
                add(variant(kind, target, true, clip));
            }
        }
        for kind in STROKES {
            add(variant(kind, target, true, MASK));
        }
    }
    blended(false, MASK).into_iter().for_each(&mut add);
    // A backdrop mixed with the content under a mask, as an opening menu's: a quad takes its share of the
    // content out, and a convex fill adds the backdrop's.
    for stencil in [false, true] {
        add(with(Kind::Triangles, targets[0], DESTINATION_OUT, stencil, MASK));
        add(with(Kind::Strip, targets[0], LIGHTER, stencil, MASK));
    }
    // Glyphs added to what is under them in a texture, as the dark subtitle of a menu item is.
    for stencil in [false, true] {
        add(with(Kind::Triangles, targets[1], LIGHTER, stencil, NONE));
    }
    // The default variant of every kind left: a clear, the first draw of a backdrop blur, the clip plane.
    for kind in Kind::ALL {
        add((kind, kind.default_options(screen)));
    }
    list
}

/// What a pipeline is made with, apart from its layout and shader module.
#[derive(Clone, Debug, PartialEq)]
struct PipelineSetup {
    vertex_entry_point: &'static str,
    fragment_entry_point: &'static str,
    color_target: wgpu::ColorTargetState,
    primitive: wgpu::PrimitiveState,
    depth_stencil: Option<wgpu::DepthStencilState>,
}

impl PipelineSetup {
    #[deny(unused_variables)]
    fn new(kind: PipelineKind, options: PipelineOptions) -> Self {
        // Exhaustively bind the options so adding a field or leaving one unused here is a compile error.
        let PipelineOptions {
            texture_target,
            format,
            stencil,
            blend,
            clip_shape,
            clip_mask,
        } = options;
        // A kind that tests no stencil keeps away from the one its pass attaches for other draws.
        let stencil_state = stencil.then(|| {
            kind.stencil().unwrap_or(wgpu::StencilState {
                front: wgpu::StencilFaceState::IGNORE,
                back: wgpu::StencilFaceState::IGNORE,
                read_mask: !0,
                write_mask: !0,
            })
        });
        Self {
            vertex_entry_point: if texture_target { "vs_main_texture" } else { "vs_main" },
            fragment_entry_point: match (clip_shape, clip_mask) {
                (false, false) => "fs_main",
                (true, false) => "fs_main_clip",
                (false, true) => "fs_main_mask",
                (true, true) => "fs_main_clip_mask",
            },
            color_target: wgpu::ColorTargetState {
                format,
                blend,
                write_mask: if kind.writes_color() {
                    wgpu::ColorWrites::ALL
                } else {
                    wgpu::ColorWrites::empty()
                },
            },
            primitive: wgpu::PrimitiveState {
                topology: kind.topology(),
                front_face: if texture_target {
                    wgpu::FrontFace::Cw
                } else {
                    wgpu::FrontFace::Ccw
                },
                cull_mode: kind.cull_mode(),
                ..Default::default()
            },
            depth_stencil: stencil_state.map(|stencil| wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Stencil8,
                depth_write_enabled: Some(false),
                depth_compare: Some(wgpu::CompareFunction::Always),
                stencil,
                bias: Default::default(),
            }),
        }
    }

    fn materialize(
        &self,
        device: &wgpu::Device,
        pipeline_layout: &wgpu::PipelineLayout,
        shader_module: &wgpu::ShaderModule,
    ) -> wgpu::RenderPipeline {
        device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(pipeline_layout),
            vertex: wgpu::VertexState {
                module: shader_module,
                entry_point: Some(self.vertex_entry_point),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: std::mem::size_of::<Vertex>() as wgpu::BufferAddress,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2],
                })],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: shader_module,
                entry_point: Some(self.fragment_entry_point),
                compilation_options: Default::default(),
                targets: &[Some(self.color_target.clone())],
            }),
            primitive: self.primitive,
            depth_stencil: self.depth_stencil.clone(),
            multisample: wgpu::MultisampleState::default(),
            multiview_mask: None,
            cache: None,
        })
    }
}

/// Pipelines kept between flushes. Above this, a flush evicts the least recently used. Large enough to keep the
/// pipelines of views that are not being drawn.
const PIPELINE_CACHE_CAPACITY: usize = 512;

/// Flushes a pipeline stays protected after its last use, even above `PIPELINE_CACHE_CAPACITY`. A frame is several
/// flushes when the app draws layers, so this keeps a whole frame's pipelines, and views that alternate within a
/// few frames.
const PIPELINE_RECENT_FLUSHES: u64 = 64;

#[derive(Debug)]
struct CachedPipeline {
    pipeline: wgpu::RenderPipeline,
    last_used: u64,
}

/// Evicts the entries whose `last_used` flush is oldest until at most `capacity` remain, but none used within the
/// last `recent_flushes` flushes: a frame that binds more states than that keeps them all.
pub(super) fn evict_least_recently_used<K: Clone + Eq + std::hash::Hash, V>(
    cache: &mut HashMap<K, V>,
    flush: u64,
    capacity: usize,
    recent_flushes: u64,
    last_used: impl Fn(&V) -> u64,
) {
    if cache.len() <= capacity {
        return;
    }
    let excess = cache.len() - capacity;
    let mut unused: Vec<(u64, K)> = cache
        .iter()
        .filter(|(_, value)| flush.saturating_sub(last_used(value)) > recent_flushes)
        .map(|(key, value)| (last_used(value), key.clone()))
        .collect();
    unused.sort_unstable_by_key(|&(stamp, _)| stamp);
    for (_, key) in unused.into_iter().take(excess) {
        cache.remove(&key);
    }
}

/// The pipelines a renderer made, by kind and options.
#[derive(Debug)]
pub(super) struct PipelineLibrary {
    device: wgpu::Device,
    shader_module: wgpu::ShaderModule,
    /// The layouts of the draws without and with a coverage mask.
    layouts: [wgpu::PipelineLayout; 2],
    pipelines: HashMap<(PipelineKind, PipelineOptions), CachedPipeline>,
}

impl PipelineLibrary {
    pub(super) fn new(
        device: wgpu::Device,
        shader_module: wgpu::ShaderModule,
        layouts: [wgpu::PipelineLayout; 2],
    ) -> Self {
        Self {
            device,
            shader_module,
            layouts,
            pipelines: HashMap::new(),
        }
    }

    fn materialize(&self, kind: PipelineKind, options: PipelineOptions) -> wgpu::RenderPipeline {
        debug_assert_eq!(
            options.blend.is_some(),
            kind.writes_color(),
            "{kind:?} blends exactly if it writes color"
        );
        let layout = &self.layouts[usize::from(options.clip_mask)];
        PipelineSetup::new(kind, options).materialize(&self.device, layout, &self.shader_module)
    }

    /// The pipeline of a kind with the options, which is made now unless a draw used it before. It counts as
    /// used in the flush `flush`.
    pub(super) fn get(&mut self, kind: PipelineKind, options: PipelineOptions, flush: u64) -> &wgpu::RenderPipeline {
        if !self.pipelines.contains_key(&(kind, options)) {
            let pipeline = self.materialize(kind, options);
            self.pipelines.insert(
                (kind, options),
                CachedPipeline {
                    pipeline,
                    last_used: flush,
                },
            );
        }
        let cached = self.pipelines.get_mut(&(kind, options)).expect("made above");
        cached.last_used = flush;
        &cached.pipeline
    }

    /// Asks the device for the pipelines of [`made_ahead`] that the library has not, and drops each: see
    /// [`WGPURenderer::warm`](super::WGPURenderer::warm).
    pub(super) fn warm(&self, screen: wgpu::TextureFormat) {
        for (kind, options) in made_ahead(screen) {
            if !self.pipelines.contains_key(&(kind, options)) {
                drop(self.materialize(kind, options));
            }
        }
    }

    /// Leaves the pipelines not used for the longest once there are more than the library keeps.
    pub(super) fn evict(&mut self, flush: u64) {
        evict_least_recently_used(
            &mut self.pipelines,
            flush,
            PIPELINE_CACHE_CAPACITY,
            PIPELINE_RECENT_FLUSHES,
            |cached_pipeline| cached_pipeline.last_used,
        );
    }
}

#[cfg(test)]
mod pipeline_eviction_tests {
    use super::{evict_least_recently_used, PIPELINE_CACHE_CAPACITY, PIPELINE_RECENT_FLUSHES};
    use std::collections::HashMap;

    /// Up to capacity a flush evicts nothing, one past it evicts the pipeline used longest ago, and a flush never
    /// evicts a pipeline used within the last `PIPELINE_RECENT_FLUSHES` flushes.
    #[test]
    fn pipelines_are_evicted_only_past_capacity_least_recently_used_first() {
        for len in PIPELINE_CACHE_CAPACITY - 1..=PIPELINE_CACHE_CAPACITY + 1 {
            // Pipeline `i` was last bound in flush `i`; the current flush, a lone clear, rebinds only pipeline 0.
            let flush = len as u64;
            let mut cache: HashMap<usize, u64> = (0..len).map(|i| (i, i as u64)).collect();
            cache.insert(0, flush);
            evict_least_recently_used(
                &mut cache,
                flush,
                PIPELINE_CACHE_CAPACITY,
                PIPELINE_RECENT_FLUSHES,
                |&last_used| last_used,
            );
            assert_eq!(cache.len(), len.min(PIPELINE_CACHE_CAPACITY), "pipelines kept of {len}");
            if len > PIPELINE_CACHE_CAPACITY {
                assert!(!cache.contains_key(&1), "pipeline 1, used longest ago, was kept");
            }
        }

        let len = PIPELINE_CACHE_CAPACITY + 1;
        let mut cache: HashMap<usize, u64> = (0..len).map(|i| (i, 1)).collect();
        evict_least_recently_used(
            &mut cache,
            1,
            PIPELINE_CACHE_CAPACITY,
            PIPELINE_RECENT_FLUSHES,
            |&last_used| last_used,
        );
        assert_eq!(cache.len(), len, "a flush binding {len} states evicted some of them");

        // Past capacity, the oldest pipeline is kept while its last use is within PIPELINE_RECENT_FLUSHES flushes,
        // and evicted once it is one flush older than that.
        let flush = PIPELINE_RECENT_FLUSHES + 2;
        let mut cache: HashMap<usize, u64> = (0..len).map(|i| (i, flush - 1)).collect();
        cache.insert(1, flush - PIPELINE_RECENT_FLUSHES);
        evict_least_recently_used(
            &mut cache,
            flush,
            PIPELINE_CACHE_CAPACITY,
            PIPELINE_RECENT_FLUSHES,
            |&last_used| last_used,
        );
        assert_eq!(
            cache.len(),
            len,
            "pipeline 1, used {PIPELINE_RECENT_FLUSHES} flushes ago, was evicted"
        );
        cache.insert(1, flush - PIPELINE_RECENT_FLUSHES - 1);
        evict_least_recently_used(
            &mut cache,
            flush,
            PIPELINE_CACHE_CAPACITY,
            PIPELINE_RECENT_FLUSHES,
            |&last_used| last_used,
        );
        assert!(
            !cache.contains_key(&1),
            "pipeline 1, used {} flushes ago, was kept",
            PIPELINE_RECENT_FLUSHES + 1
        );
    }
}

#[cfg(test)]
mod pipeline_kind_tests {
    use super::{
        made_ahead, PipelineKind, PipelineOptions, PipelineSetup, DESTINATION_OUT, IMAGE_FORMAT, LIGHTER, SOURCE_OVER,
    };
    use crate::FillRule;
    use wgpu::CompareFunction::{Always, Equal, Less, NotEqual};
    use wgpu::PrimitiveTopology::{TriangleList, TriangleStrip};
    use wgpu::StencilOperation::{DecrementWrap, IncrementClamp, IncrementWrap, Keep, Replace, Zero};

    const SCREEN: wgpu::TextureFormat = wgpu::TextureFormat::Bgra8Unorm;

    /// What a kind tests and writes of the stencil: the comparison, the operation where it fails, the
    /// operations where a front and a back face pass, and the masks it reads and writes with.
    type Stencil = (
        wgpu::CompareFunction,
        wgpu::StencilOperation,
        [wgpu::StencilOperation; 2],
        u32,
        u32,
    );

    /// Every kind with its topology, whether back faces are culled, whether color is written, and its stencil
    /// state: the pipelines of femtovg 0.29.1, written out from its draw functions.
    #[rustfmt::skip]
    const KINDS: [(PipelineKind, wgpu::PrimitiveTopology, bool, bool, Option<Stencil>); 25] = [
        (PipelineKind::Triangles, TriangleList, true, true, None),
        (PipelineKind::Strip, TriangleStrip, true, true, None),
        (PipelineKind::Winding, TriangleList, false, false, Some((Always, Keep, [IncrementWrap, DecrementWrap], !0, !0))),
        (PipelineKind::FringeNonZero, TriangleStrip, true, true, Some((Equal, Keep, [Keep, Keep], 0xff, 0xff))),
        (PipelineKind::CoverNonZero, TriangleStrip, true, true, Some((NotEqual, Zero, [Zero, Zero], 0xff, 0xff))),
        (PipelineKind::FringeEvenOdd, TriangleStrip, true, true, Some((Equal, Keep, [Keep, Keep], 0x1, 0x1))),
        (PipelineKind::CoverEvenOdd, TriangleStrip, true, true, Some((NotEqual, Zero, [Zero, Zero], 0x1, 0xff))),
        (PipelineKind::StrokeBase, TriangleStrip, true, true, Some((Equal, Keep, [IncrementClamp, IncrementClamp], !0, !0))),
        (PipelineKind::StrokeFringe, TriangleStrip, true, true, Some((Equal, Keep, [Keep, Keep], !0, !0))),
        (PipelineKind::StrokeReset, TriangleStrip, true, false, Some((Always, Zero, [Zero, Zero], !0, !0))),
        (PipelineKind::Quad, TriangleList, false, true, None),
        (PipelineKind::Clear, TriangleList, false, true, Some((Always, Zero, [Zero, Zero], 0xff, 0xff))),
        (PipelineKind::ClearKeepingClip, TriangleList, false, true, Some((Always, Zero, [Zero, Zero], 0xff, 0x7f))),
        (PipelineKind::TrianglesClipped, TriangleList, true, true, Some((Equal, Keep, [Keep, Keep], 0x80, 0))),
        (PipelineKind::StripClipped, TriangleStrip, true, true, Some((Equal, Keep, [Keep, Keep], 0x80, 0))),
        (PipelineKind::WindingClipped, TriangleList, false, false, Some((Equal, Keep, [IncrementWrap, DecrementWrap], 0x80, 0x7f))),
        (PipelineKind::FringeEvenOddClipped, TriangleStrip, true, true, Some((Equal, Keep, [Keep, Keep], 0x81, 0x1))),
        (PipelineKind::CoverNonZeroClipped, TriangleStrip, true, true, Some((Less, Zero, [Zero, Zero], 0xff, 0x7f))),
        (PipelineKind::CoverEvenOddClipped, TriangleStrip, true, true, Some((Less, Zero, [Zero, Zero], 0x81, 0x7f))),
        (PipelineKind::StrokeBaseClipped, TriangleStrip, true, true, Some((Equal, Keep, [IncrementClamp, IncrementClamp], !0, 0x7f))),
        (PipelineKind::StrokeResetClipped, TriangleStrip, true, false, Some((Always, Zero, [Zero, Zero], !0, 0x7f))),
        (PipelineKind::ClipResolveNonZero, TriangleStrip, false, false, Some((Equal, Keep, [Zero, Zero], 0xff, 0x80))),
        (PipelineKind::ClipResolveEvenOdd, TriangleStrip, false, false, Some((Equal, Keep, [Zero, Zero], 0x81, 0x80))),
        (PipelineKind::ClipClear, TriangleStrip, false, false, Some((Always, Zero, [Zero, Zero], 0xff, 0x7f))),
        (PipelineKind::ClipReset, TriangleStrip, false, false, Some((Always, Replace, [Replace, Replace], 0xff, 0xff))),
    ];

    fn stencil_state((compare, fail, [front, back], read_mask, write_mask): Stencil) -> wgpu::StencilState {
        let face = |pass_op| wgpu::StencilFaceState {
            compare,
            fail_op: fail,
            depth_fail_op: fail,
            pass_op,
        };
        wgpu::StencilState {
            front: face(front),
            back: face(back),
            read_mask,
            write_mask,
        }
    }

    fn depth_stencil(stencil: wgpu::StencilState) -> wgpu::DepthStencilState {
        wgpu::DepthStencilState {
            format: wgpu::TextureFormat::Stencil8,
            depth_write_enabled: Some(false),
            depth_compare: Some(Always),
            stencil,
            bias: Default::default(),
        }
    }

    #[test]
    fn every_kind_is_listed_once() {
        // `ClipReset` is the last kind declared.
        assert_eq!(PipelineKind::ALL.len(), PipelineKind::ClipReset as usize + 1);
        assert_eq!(PipelineKind::ALL, KINDS.map(|(kind, ..)| kind));
        for (index, kind) in PipelineKind::ALL.iter().enumerate() {
            assert!(!PipelineKind::ALL[..index].contains(kind), "{kind:?} is listed twice");
        }
    }

    /// The pipeline each kind is made ahead with: on the screen, source over destination, under no clip, with a
    /// stencil only where the kind tests or writes one.
    #[test]
    fn the_default_variant_of_every_kind() {
        for (kind, topology, culled, color, stencil) in KINDS {
            let options = kind.default_options(SCREEN);
            assert_eq!(
                options,
                PipelineOptions {
                    texture_target: false,
                    format: SCREEN,
                    stencil: stencil.is_some(),
                    blend: color.then_some(SOURCE_OVER),
                    clip_shape: false,
                    clip_mask: false,
                },
                "{kind:?}"
            );
            assert_eq!(
                PipelineSetup::new(kind, options),
                PipelineSetup {
                    vertex_entry_point: "vs_main",
                    fragment_entry_point: "fs_main",
                    color_target: wgpu::ColorTargetState {
                        format: SCREEN,
                        blend: color.then_some(wgpu::BlendState {
                            color: wgpu::BlendComponent {
                                src_factor: wgpu::BlendFactor::One,
                                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                                operation: wgpu::BlendOperation::Add,
                            },
                            alpha: wgpu::BlendComponent {
                                src_factor: wgpu::BlendFactor::One,
                                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                                operation: wgpu::BlendOperation::Add,
                            },
                        }),
                        write_mask: if color {
                            wgpu::ColorWrites::ALL
                        } else {
                            wgpu::ColorWrites::empty()
                        },
                    },
                    primitive: wgpu::PrimitiveState {
                        topology,
                        front_face: wgpu::FrontFace::Ccw,
                        cull_mode: culled.then_some(wgpu::Face::Back),
                        ..Default::default()
                    },
                    depth_stencil: stencil.map(|stencil| depth_stencil(stencil_state(stencil))),
                },
                "{kind:?}"
            );
        }
    }

    /// What is made ahead: the default variant of every kind, no pipeline twice, and first what a frame of text
    /// and boxes draws with.
    #[test]
    fn the_pipelines_made_ahead() {
        let list = made_ahead(SCREEN);
        assert_eq!(list.len(), 92);
        for (index, variant) in list.iter().enumerate() {
            assert!(!list[..index].contains(variant), "{variant:?} is made twice");
        }
        for kind in PipelineKind::ALL {
            assert!(list.contains(&(kind, kind.default_options(SCREEN))), "{kind:?}");
        }
        let blended: Vec<_> = list
            .iter()
            .filter(|(kind, options)| options.blend != kind.writes_color().then_some(SOURCE_OVER))
            .map(|&(kind, options)| {
                assert!(!options.clip_shape);
                (
                    kind,
                    options.texture_target,
                    options.stencil,
                    options.clip_mask,
                    options.blend,
                )
            })
            .collect();
        // On the screen: in a pass without a stencil, in one with, and under a coverage mask.
        let quads = |stencil, clip_mask| {
            [DESTINATION_OUT, LIGHTER].map(|blend| (PipelineKind::Triangles, false, stencil, clip_mask, Some(blend)))
        };
        // And a backdrop under a mask, whose picture is a convex fill. In a texture: glyphs.
        let mixed = [
            (PipelineKind::Strip, false, false, true, Some(LIGHTER)),
            (PipelineKind::Triangles, false, true, true, Some(DESTINATION_OUT)),
            (PipelineKind::Strip, false, true, true, Some(LIGHTER)),
            (PipelineKind::Triangles, true, false, false, Some(LIGHTER)),
            (PipelineKind::Triangles, true, true, false, Some(LIGHTER)),
        ];
        assert_eq!(
            blended,
            [
                &quads(false, false)[..],
                &quads(true, false),
                &quads(false, true),
                &mixed
            ]
            .concat()
        );
        // The two a first frame draws with come with what else it draws with.
        assert_eq!(
            [list[16].1.blend, list[17].1.blend],
            [Some(DESTINATION_OUT), Some(LIGHTER)]
        );
        for &(kind, options) in &list {
            assert!(options.stencil || kind.stencil().is_none(), "{kind:?} needs a stencil");
            assert_eq!(
                options.format,
                if options.texture_target { IMAGE_FORMAT } else { SCREEN },
                "{kind:?}"
            );
        }
        for (kind, options) in &list[..16] {
            assert!(matches!(kind, PipelineKind::Triangles | PipelineKind::Strip));
            assert!(!options.stencil);
        }
        // Every clip on both targets for those two.
        let mut first: Vec<_> = list[..16]
            .iter()
            .map(|(kind, options)| (*kind, options.texture_target, options.clip_shape, options.clip_mask))
            .collect();
        first.dedup();
        assert_eq!(first.len(), 16);
        // The rest of what a first screen draws with, in a pass with a stencil and under no clip.
        let clipped = |options: &PipelineOptions| options.clip_shape || options.clip_mask;
        for (kind, options) in &list[18..40] {
            assert!(options.stencil && !clipped(options), "{kind:?} {options:?}");
        }
        assert!(clipped(&list[40].1));
        // Another screen is another list of as many.
        let other = made_ahead(wgpu::TextureFormat::Rgba8Unorm);
        assert_eq!(other.len(), list.len());
    }

    /// Two kinds that came to one pipeline would be made twice: with the same options no two kinds do.
    #[test]
    fn no_two_kinds_are_the_same_pipeline() {
        let setup = |kind: PipelineKind| {
            PipelineSetup::new(
                kind,
                PipelineOptions {
                    stencil: true,
                    ..kind.default_options(SCREEN)
                },
            )
        };
        for (index, &kind) in PipelineKind::ALL.iter().enumerate() {
            for &earlier in &PipelineKind::ALL[..index] {
                assert_ne!(setup(kind), setup(earlier), "{kind:?} and {earlier:?}");
            }
        }
    }

    #[test]
    fn the_options_choose_the_entry_points_the_winding_and_the_stencil() {
        let screen = PipelineKind::Triangles.default_options(SCREEN);
        let on_screen = PipelineSetup::new(PipelineKind::Triangles, screen);
        assert_eq!(on_screen.depth_stencil, None, "a pass without a stencil");

        let texture = PipelineOptions {
            texture_target: true,
            format: wgpu::TextureFormat::Rgba8Unorm,
            ..screen
        };
        let on_texture = PipelineSetup::new(PipelineKind::Triangles, texture);
        assert_eq!(on_texture.vertex_entry_point, "vs_main_texture");
        assert_eq!(on_texture.primitive.front_face, wgpu::FrontFace::Cw, "rows bottom up");
        assert_eq!(on_texture.color_target.format, wgpu::TextureFormat::Rgba8Unorm);

        for (clip_shape, clip_mask, entry_point) in [
            (false, false, "fs_main"),
            (true, false, "fs_main_clip"),
            (false, true, "fs_main_mask"),
            (true, true, "fs_main_clip_mask"),
        ] {
            let clipped = PipelineOptions {
                clip_shape,
                clip_mask,
                ..screen
            };
            assert_eq!(
                PipelineSetup::new(PipelineKind::Strip, clipped).fragment_entry_point,
                entry_point
            );
        }

        // A kind that tests no stencil, in a pass that attaches one for other draws.
        let beside_a_stencil = PipelineSetup::new(
            PipelineKind::Triangles,
            PipelineOptions {
                stencil: true,
                ..screen
            },
        );
        assert_eq!(
            beside_a_stencil.depth_stencil,
            Some(depth_stencil(wgpu::StencilState {
                front: wgpu::StencilFaceState::IGNORE,
                back: wgpu::StencilFaceState::IGNORE,
                read_mask: !0,
                write_mask: !0,
            }))
        );

        let lighter = wgpu::BlendState {
            color: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::One,
                dst_factor: wgpu::BlendFactor::One,
                operation: wgpu::BlendOperation::Add,
            },
            alpha: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::One,
                dst_factor: wgpu::BlendFactor::One,
                operation: wgpu::BlendOperation::Add,
            },
        };
        let blended = PipelineSetup::new(
            PipelineKind::Triangles,
            PipelineOptions {
                blend: Some(lighter),
                ..screen
            },
        );
        assert_eq!(blended.color_target.blend, Some(lighter));
    }

    /// The draw functions name a kind by what the command says; steps that are one pipeline are one kind.
    #[test]
    fn a_command_names_its_kinds() {
        use FillRule::{EvenOdd, NonZero};
        use PipelineKind as Kind;

        assert_eq!(
            [Kind::triangles(false), Kind::triangles(true)],
            [Kind::Triangles, Kind::TrianglesClipped]
        );
        assert_eq!(
            [Kind::strip(false), Kind::strip(true)],
            [Kind::Strip, Kind::StripClipped]
        );
        assert_eq!(
            [Kind::winding(false), Kind::winding(true)],
            [Kind::Winding, Kind::WindingClipped]
        );
        assert_eq!(
            [
                Kind::fringe(NonZero, false),
                Kind::fringe(NonZero, true),
                Kind::fringe(EvenOdd, false),
                Kind::fringe(EvenOdd, true)
            ],
            [
                Kind::FringeNonZero,
                Kind::FringeNonZero,
                Kind::FringeEvenOdd,
                Kind::FringeEvenOddClipped
            ]
        );
        assert_eq!(
            [
                Kind::cover(NonZero, false),
                Kind::cover(NonZero, true),
                Kind::cover(EvenOdd, false),
                Kind::cover(EvenOdd, true)
            ],
            [
                Kind::CoverNonZero,
                Kind::CoverNonZeroClipped,
                Kind::CoverEvenOdd,
                Kind::CoverEvenOddClipped
            ]
        );
        assert_eq!(
            [Kind::stroke_base(false), Kind::stroke_base(true)],
            [Kind::StrokeBase, Kind::StrokeBaseClipped]
        );
        assert_eq!(
            [Kind::stroke_reset(false), Kind::stroke_reset(true)],
            [Kind::StrokeReset, Kind::StrokeResetClipped]
        );
        assert_eq!(
            [Kind::clear(false), Kind::clear(true)],
            [Kind::Clear, Kind::ClearKeepingClip]
        );
        assert_eq!(
            [Kind::clip_resolve(NonZero), Kind::clip_resolve(EvenOdd)],
            [Kind::ClipResolveNonZero, Kind::ClipResolveEvenOdd]
        );
    }
}
