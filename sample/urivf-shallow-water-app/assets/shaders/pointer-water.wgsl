// SPDX-License-Identifier: BSD-3-Clause
struct Frame {
    input_size: vec2u, output_size: vec2u, origin: vec2f, scale: f32, time: f32,
}
struct Field {
    grid: vec4f,     // patch origin.xy and sample spacing.xy
    beach: vec4f,    // viewport size, shoreline offset and maximum encoded slope
    slopes: array<vec4u, 137>,
}
@group(0) @binding(0) var water_image: texture_2d<f32>;
@group(0) @binding(1) var water_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> field: Field;

fn gradient(node: vec2i) -> vec2f {
    let n = clamp(node, vec2i(0), vec2i(32));
    let i = n.y*33 + n.x;
    let pair = field.slopes[i/8][(i/2)%4] >> u32(16*(i%2));
    let sx = i32(pair << 24u) >> 24u;
    let sy = i32(pair << 16u) >> 24u;
    return vec2f(f32(sx),f32(sy)) * (field.beach.w/127.0);
}

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let texels = vec2f(frame.input_size);
    let p = frame.origin + vec2f(uv.x, 1.0-uv.y)*texels/frame.scale;
    let g = clamp((p-field.grid.xy)/field.grid.zw, vec2f(0), vec2f(32));
    let node = vec2i(min(floor(g), vec2f(31)));
    let f = g - vec2f(node);
    let dx = vec2i(1,0);
    let dy = vec2i(0,1);
    let a = gradient(node);
    let b = gradient(node+dx);
    let c = gradient(node+dy);
    let d = gradient(node+dx+dy);
    let slope = mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
    let centred = p - 0.5*field.beach.xy;
    let along = dot(centred, vec2f(0.8,-0.6));
    let shore = dot(centred,vec2f(0.6,0.8)) + field.beach.z +
        dot(vec3f(11,7,3.5),sin(along*vec3f(0.013,0.038,0.087) + frame.time*vec3f(-0.38,-1,0.72)));
    let wet = smoothstep(1.5,14.0,shore);
    // Refract the already lit scene through the local disturbance.
    let depth = smoothstep(0.0,85.0,shore);
    let bend = wet*slope*mix(7.0,22.0,depth);
    let offset = bend/sqrt(1.0+dot(bend,bend)/6.25);
    let sample_uv = clamp(uv+vec2f(offset.x,-offset.y)*frame.scale/texels, 0.5/texels, 1.0-0.5/texels);
    let water = textureSample(water_image,water_sampler,sample_uv);
    // Change in reflected sunlight as the local wave tilts toward the same
    // sun and viewer as the main surface. A resting patch adds zero light.
    let half_dir = vec3f(0.12,-0.36,0.9252) - normalize(vec3f(0.44,0.10,-0.892));
    let sun_slope = -half_dir.xy/half_dir.z;
    let delta = slope-sun_slope;
    let response = wet*(exp(-dot(delta,delta)/0.075)-exp(-dot(sun_slope,sun_slope)/0.075));
    let reflected = mix(water.rgb, vec3f(1.0,0.985,0.95)*water.a, max(response,0.0));
    return vec4f(reflected*(1.0+0.40*min(response,0.0)),water.a);
}
