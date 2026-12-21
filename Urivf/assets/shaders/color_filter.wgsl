// SPDX-License-Identifier: BSD-3-Clause
struct Parameters {
    source: vec4f,
    // 0: source over, 1: linear to sRGB, 2: sRGB to linear.
    operation: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(1) @binding(0) var<uniform> parameters: Parameters;

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let color = textureSampleLevel(input_image, input_sampler, uv, 0.0);
    if (parameters.operation < 0.5) {
        let src = parameters.source;
        return vec4f(src.rgb * src.a, src.a) + color * (1.0 - src.a);
    }
    // Destructive image tints use the wire BlendMode index plus three.
    // The whole texture is covered. The final draw applies its own shape.
    if (parameters.operation >= 3.0) {
        let s = vec4f(parameters.source.rgb * parameters.source.a, parameters.source.a);
        let d = color;
        switch i32(parameters.operation) - 3 {
            case 0: { return vec4f(0.0); }
            case 1: { return s; }
            case 5: { return s * d.a; }
            case 6: { return d * s.a; }
            case 7: { return s * (1.0 - d.a); }
            case 10: { return d * s.a + s * (1.0 - d.a); }
            default: { return s * d; } // Modulate.
        }
    }
    if (color.a == 0.0) {
        return vec4f(0.0);
    }
    let rgb = clamp(color.rgb / color.a, vec3f(0.0), vec3f(1.0));
    var result: vec3f;
    if (parameters.operation < 1.5) {
        result = select(1.055 * pow(rgb, vec3f(1.0 / 2.4)) - 0.055,
                        12.92 * rgb, rgb <= vec3f(0.0031308));
    } else {
        result = select(pow((rgb + 0.055) / 1.055, vec3f(2.4)),
                        rgb / 12.92, rgb <= vec3f(0.04045));
    }
    return vec4f(result * color.a, color.a);
}
