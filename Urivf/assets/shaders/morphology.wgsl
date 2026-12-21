// SPDX-License-Identifier: BSD-3-Clause
// One axis at a time. Integer loads keep coverage exact even at translucent edges.
struct Parameters {
    radius: f32,
    vertical: f32,
    erode: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(1) @binding(0) var<uniform> parameters: Parameters;

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let size = vec2i(textureDimensions(input_image));
    let center = vec2i(uv * vec2f(size));
    let vertical = parameters.vertical > 0.5;
    let axis = select(vec2i(1, 0), vec2i(0, 1), vertical);
    let extent = select(size.x, size.y, vertical);
    let position = select(center.x, center.y, vertical);
    let radius = i32(min(parameters.radius, f32(extent)));
    let erode = parameters.erode > 0.5;
    // Pixels outside the input are transparent black.
    if (erode && (position < radius || position + radius >= extent)) {
        return vec4f(0.0);
    }
    var result = textureLoad(input_image, center, 0);
    for (var i = 1; i <= radius; i++) {
        let delta = axis * i;
        if (position >= i) {
            let a = textureLoad(input_image, center - delta, 0);
            result = select(max(result, a), min(result, a), erode);
        }
        if (position + i < extent) {
            let b = textureLoad(input_image, center + delta, 0);
            result = select(max(result, b), min(result, b), erode);
        }
    }
    return result;
}
