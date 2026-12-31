// SPDX-License-Identifier: BSD-3-Clause
// Joins a draw with what lies under it in the blend modes that also change what its shape leaves.
// The brush texture already contains coverage times premultiplied ink. The
// separate white mask recovers the untouched share even for transparent ink.
@group(0) @binding(0) var destination: texture_2d<f32>;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var mask: texture_2d<f32>;
@group(0) @binding(3) var<uniform> params: vec4i;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = vec2i(position.xy);
    let d = textureLoad(destination, at, 0);
    let p = at - params.xy;
    if (any(p < vec2i(0)) || any(p >= vec2i(textureDimensions(mask)))) {
        return d;
    }
    let s = textureLoad(source, p, 0);
    let c = textureLoad(mask, p, 0).a;
    let keep = d * (1.0 - c);
    switch params.z {
        case -1: { return mix(d, s, c); } // Restore through a difference clip.
        case 0: { return keep; }
        case 1: { return keep + s; }
        case 5: { return keep + s * d.a; }
        case 6: { return keep + d * s.a; }
        case 7: { return keep + s * (1.0 - d.a); }
        case 10: { return keep + d * s.a + s * (1.0 - d.a); }
        default: { return keep + s * d; } // Modulate.
    }
}
