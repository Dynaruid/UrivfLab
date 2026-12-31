// SPDX-License-Identifier: BSD-3-Clause
// The oyster and the bubble valve on the seabed, a paint. Skia starts at `seabed_local`; the
// pass takes the local point of each output pixel from the frame block.
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

struct Parameters {
    item: vec3f, // diameter in logical pixels, valve flag, open flag
}

@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;

fn local_point(uv: vec2f) -> vec2f {
    return frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale;
}

fn disc(p: vec2f, radius: f32) -> f32 {
    return 1.0 - smoothstep(radius - 0.018, radius + 0.018, length(p));
}

fn oyster(at: vec2f) -> vec4f {
    let p = vec2f(0.97*at.x + 0.24*at.y, -0.24*at.x + 0.97*at.y);
    let q = (p - vec2f(0.0, 0.08)) / vec2f(0.83, 0.66);
    let angle = atan2(q.x, 1.28 - q.y);
    let fan = cos(32.0 * angle);
    let shell = disc(q, 0.95 + 0.044 * fan);
    let rim = 0.5 + 0.5 * cos(32.0 * angle + 0.65);
    let bands = sin(48.0 * length(q - vec2f(0.0, 1.18)));
    var stone = mix(vec3f(0.53, 0.29, 0.21), vec3f(0.98, 0.79, 0.58), rim);
    stone += 0.032 * bands - 0.10 * q.y;
    var col = stone;
    if (parameters.item.z > 0.5) {
        let inner = disc(q + vec2f(0.0, 0.025), 0.80);
        let sheen = sin(4.0 * q.x + 5.3 * q.y);
        let nacre = mix(vec3f(0.48, 0.29, 0.35), vec3f(0.98, 0.82, 0.76),
                        0.54 + 0.27 * sheen - 0.15 * q.y);
        col = mix(stone, nacre, inner);
        let gem = (p - vec2f(0.04, 0.09)) / 0.26;
        col *= 1.0 - 0.36 * disc(gem - vec2f(0.24, 0.28), 1.04);
        let z = sqrt(max(0.0, 1.0 - dot(gem, gem)));
        let lighting = max(0.0, dot(vec3f(gem, z), vec3f(-0.42, -0.58, 0.69)));
        var pearl = mix(vec3f(0.53, 0.56, 0.65), vec3f(1.0, 0.98, 0.87), lighting);
        pearl += 0.26 * disc(gem + vec2f(0.28, 0.38), 0.20);
        col = mix(col, pearl, disc(gem, 1.0));
    }
    let shadow = 0.29 * disc(q - vec2f(0.09, 0.14), 0.99);
    return vec4f(col * shell + vec3f(0.22, 0.17, 0.12) * shadow * (1.0 - shell),
                 shell + shadow * (1.0 - shell));
}

fn valve(p: vec2f) -> vec4f {
    let r = length(p);
    let a = atan2(p.y, p.x);
    let foot = disc(p - vec2f(0.02, 0.05), 0.77 + 0.07*sin(3.0*a) + 0.035*sin(7.0*a));
    let grain = fract(sin(dot(floor(p*68.0), vec2f(42.1, 15.9))) * 421.7);
    var col = vec3f(0.40, 0.43, 0.36) - p.y*0.12 + 0.055*grain;
    col = mix(col, vec3f(0.17, 0.22, 0.18), disc(p, 0.58));
    let angle = a + parameters.item.z * 0.85;
    let spokes = (1.0 - smoothstep(0.045, 0.082, r*abs(sin(3.0*angle)))) * disc(p, 0.49);
    let ring = 1.0 - smoothstep(0.073, 0.105, abs(r - 0.48));
    let bevel = 0.60 + 0.32*cos(a + 2.0) + 0.14*cos(29.0*(r - 0.46));
    col = mix(col, vec3f(0.86, 0.52, 0.25) * bevel, max(ring, spokes));
    col = mix(col, vec3f(0.86, 0.71, 0.43) - p.y*0.37, disc(p, 0.165));
    col = mix(col, vec3f(0.16, 0.19, 0.16), disc(p, 0.085));
    return vec4f(col * foot, foot);
}

fn seabed_local(pos: vec2f) -> vec4f {
    let p = 2.0 * pos / parameters.item.x - 1.0;
    if (parameters.item.y > 0.5) {
        return valve(p);
    }
    return oyster(p);
}

@fragment
fn seabed(@location(0) uv: vec2f) -> @location(0) vec4f {
    return seabed_local(local_point(uv));
}
