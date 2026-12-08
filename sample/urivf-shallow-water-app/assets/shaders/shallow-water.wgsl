// SPDX-License-Identifier: BSD-3-Clause
struct Frame {
    input_size: vec2u,
    output_size: vec2u,
    origin: vec2f,
    scale: f32,
    time: f32,
}

@group(0) @binding(0) var input_image: texture_2d<f32>;
@group(0) @binding(1) var input_sampler: sampler;
@group(0) @binding(2) var<uniform> frame: Frame;

struct Beach {
    viewport: vec4f,
    lamp: vec4f,
    packets: array<vec4u, 16>, // pairs of normalized 16-bit values, packed by Beach.parameters()
    dx: vec4f, dy: vec4f, k: vec4f, amp: vec4f, phase: vec4f,
    detailed_foam: u32,
    detailed_reflections: u32,
    refracted_sand_light: u32,
}
@group(1) @binding(0) var<uniform> beach: Beach;

const sun_ray = vec3f(0.44, 0.10, -0.892);
const air_to_water = 1.0 / 1.333;
const view = vec3f(0.12, -0.36, 0.9252);

fn hash(p: vec2f) -> f32 {
    let v = fract(vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973));
    let w = v + dot(v, v.yzx + 33.33);
    return fract((w.x + w.y) * w.z);
}

fn noise(p: vec2f) -> f32 {
    let c = floor(p);
    let v = fract(p);
    let u = v*v*(3.0 - 2.0*v);
    return mix(mix(hash(c), hash(c + vec2f(1, 0)), u.x),
               mix(hash(c + vec2f(0, 1)), hash(c + 1.0), u.x), u.y);
}

// A shoreward swell with a bound second harmonic gives broad troughs and
// elongated crests. The alongshore bend lets different parts of a crest arrive
// in succession. Differentiate that same surface for the viewing ray.
fn waves(p: vec2f) -> vec4f {
    let tangent = vec2f(0.8,-0.6);
    let cross_shore = vec2f(0.6,0.8);
    let bend = 0.014*dot(p,tangent) - 0.28*frame.time;
    let u = p + cross_shore*(17.0*sin(bend));
    let phase = beach.k*(beach.dx*u.x + beach.dy*u.y) + beach.phase;
    let c = cos(phase);
    let steepness = beach.k*beach.amp;
    let heights = beach.amp*(c + 0.5*steepness*(2.0*c*c - 1.0));
    let slopes = -steepness*sin(phase)*(1.0 + 2.0*steepness*c);
    let g = vec2f(dot(slopes,beach.dx),dot(slopes,beach.dy));
    let gradient = g + tangent*(0.238*cos(bend)*dot(g,cross_shore));
    return vec4f(dot(heights,vec4f(1)), gradient, dot(steepness,c));
}

fn normal_at(wave: vec3f) -> vec3f {
    return normalize(vec3f(-wave.yz, 1.0));
}

// Evaluate one damped travelling crest in local (front, side) coordinates.
fn packet_wave(q: f32, side: f32, dq: vec2f, ds: vec2f, amplitude: f32, frequency: f32) -> vec3f {
    if (max(abs(q),abs(side)) >= 3.0) { return vec3f(0); }
    let env = amplitude*exp(-q*q-side*side);
    let h = env*cos(frequency*q);
    return vec3f(h, -(2.0*q*h + frequency*env*sin(frequency*q))*dq - 2.0*side*h*ds);
}

fn disturbance(d: vec2f, pulse: vec2f, shape: vec4f) -> vec3f {
    let r = max(1.0,length(d));
    let axis = d/r;
    let along = dot(axis,shape.xy);
    return packet_wave((r-pulse.x)*shape.w, along-shape.z, shape.w*axis,
                       (shape.xy-along*axis)/r, pulse.y, 3.2);
}

fn disturbances(p: vec2f) -> vec3f {
    var wave = vec3f(0);
    for (var i = 0; i < i32(beach.viewport.z); i++) {
        let packet = beach.packets[i];
        let center = unpack2x16unorm(packet.x)*beach.viewport.xy;
        let pulse = unpack2x16unorm(packet.y)*vec2f(256,8);
        let shape = vec4f(unpack2x16unorm(packet.z)*8.0-4.0,
                          unpack2x16unorm(packet.w)*vec2f(4,0.25));
        wave += disturbance(p-center, pulse, shape);
    }
    return wave;
}

fn ray_offset(ray: vec3f, depth: f32) -> vec2f {
    return ray.xy * (depth / -ray.z);
}

// Short crossing ripples tilt the sky and lamp reflections at the surface.
fn capillary_slope(p: vec2f, h: f32) -> vec2f {
    let phase = beach.k.x * vec2f(dot(p,vec2f(5.9,7.2)), dot(p,vec2f(-5.2,3.2)))
        + frame.time*vec2f(1.24,-0.95) + h*vec2f(0.045,-0.036);
    let bend = sin(vec2f(dot(p,vec2f(0.021,-0.016)), dot(p,vec2f(0.016,0.022)))
        + frame.time*vec2f(0.31,-0.24));
    let c = cos(phase + bend) * (vec2f(0.78,0.74) + vec2f(0.22,-0.26)*bend.yx);
    return vec2f(0.038,0.047)*c.x + vec2f(-0.048,0.030)*c.y;
}

const shore_amplitude = vec3f(11.0,7.0,3.5);
fn shore_phases(along: f32) -> vec3f {
    return along*vec3f(0.013,0.038,0.087) + frame.time*vec3f(-0.38,-1.0,0.72);
}
fn shore_at(centered: vec2f, phase: vec3f) -> f32 {
    return dot(centered,vec2f(0.6,0.8)) + beach.viewport.w + dot(shore_amplitude,sin(phase));
}
fn bed_depth(p: vec2f, shore: f32) -> f32 {
    let offshore = max(shore,0.0);
    return (23.0*(1.0-exp(-offshore/42.0)) + 42.0*(1.0-exp(-offshore/320.0)))
        * (0.82+0.28*noise(p*0.007));
}

struct Surface { wave: vec3f, shoal: f32, pinch: f32 }
fn surface_at(p: vec2f, shore: f32, along: f32) -> Surface {
    let shoal_k = 3.7 * beach.k.x;
    let shoal_phase = shore*shoal_k + frame.time*0.86 + 1.65*sin(along*0.012);
    let shoal_band = smoothstep(2.0,14.0,shore)*(1.0-smoothstep(25.0,88.0,shore));
    let shoal = max(sin(shoal_phase),0.0);
    let height = 3.8*shoal_band*shoal*shoal;
    let slope = 7.6*shoal_k*shoal_band*shoal*cos(shoal_phase);
    let swell = waves(p);
    let wake = disturbances(p);
    let wave = swell.xyz + wake + vec3f(height,vec2f(0.6,0.8)*slope);
    let pinch = swell.w + 0.20*shoal_band*shoal + 0.35*length(wake.yz)*smoothstep(0.0,2.0,wake.x);
    return Surface(wave,shoal,pinch);
}

fn optical_slope(p: vec2f, wave: vec3f) -> vec2f {
    return -wave.yz - capillary_slope(p,wave.x);
}

// Return the landing point on the receiving bed plane and the projected area
// exposed to the incident beam. Both passes evaluate the same moving surface.
fn sun_beam(p: vec2f, depth: f32) -> vec3f {
    let centered = p - 0.5*beach.viewport.xy;
    let along = dot(centered,vec2f(0.8,-0.6));
    let shore = shore_at(centered,shore_phases(along));
    let wave = surface_at(p,shore,along).wave;
    let normal_xy = optical_slope(p,wave);
    let ray = refract(normalize(sun_ray),normalize(vec3f(normal_xy,1.0)),air_to_water);
    let height = smoothstep(0.0,12.0,depth)*wave.x;
    let area = max(0.0,1.0-dot(sun_ray.xy/(-sun_ray.z),normal_xy));
    return vec3f(p+ray_offset(ray,max(0.0,depth+height)),area*smoothstep(0.0,5.0,shore));
}

@fragment
fn illuminate_sand(@location(0) uv: vec2f) -> @location(0) vec4f {
    let sand = textureSample(input_image,input_sampler,uv);
    let p = frame.origin + vec2f(uv.x,1.0-uv.y)*vec2f(frame.input_size)/frame.scale;
    let centered = p - 0.5*beach.viewport.xy;
    let shore = shore_at(centered,shore_phases(dot(centered,vec2f(0.8,-0.6))));
    if (shore <= 0.0 || beach.lamp.w <= 0.0) { return sand; }
    let depth = bed_depth(p,shore);
    let flat_ray = refract(normalize(sun_ray),vec3f(0,0,1),air_to_water);
    let flat_entry = p - ray_offset(flat_ray,depth);
    let entry = flat_entry + 0.85*(p-sun_beam(flat_entry,depth).xy);
    // Gather nine finite light bundles around the estimated entry. Overlapping
    // footprints add energy; a flat surface gives unit irradiance at every depth.
    let pitch = 4.0 + 0.075*depth;
    let sigma = 0.70*pitch;
    var flux = 0.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let beam = sun_beam(entry + pitch*vec2f(f32(x),f32(y)),depth);
            let miss = (beam.xy-p)/sigma;
            flux += beam.z*exp(-0.5*dot(miss,miss));
        }
    }
    let row = 1.0+2.0*exp(-0.5/(0.70*0.70));
    let gain = clamp(flux/(row*row)-1.0,-0.65,2.5);
    let direct = beach.lamp.w * smoothstep(1.5,17.0,depth) * exp(-0.004*depth);
    let irradiance = vec3f(1.0) + direct*gain*vec3f(1.0,0.96,0.86);
    return vec4f(min(vec3f(sand.a),sand.rgb*sqrt(irradiance)),sand.a);
}

// Average a specular lobe over the distribution of unresolved slopes in a pixel.
fn glimmer(slope: vec2f, half_vector: vec3f, variance: vec2f, footprint: vec2f) -> f32 {
    let error = slope - half_vector.xy / half_vector.z;
    let width = variance + footprint;
    return sqrt((variance.x * variance.y) / (width.x * width.y))
        * exp(-0.5 * dot(error, error / width));
}

// Difference between the two nearest sites outlines the walls between foam cells.
fn bubble_wall(p: vec2f) -> f32 {
    let cell = floor(p);
    let uv = fract(p);
    var near = vec2f(8.0);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let tile = vec2f(f32(x), f32(y));
            let id = cell + tile;
            let site = tile + 0.10 + 0.80 * vec2f(hash(id), hash(id + 36.7)) - uv;
            let d = dot(site, site);
            near = vec2f(min(near.x, d), min(near.y, max(near.x, d)));
        }
    }
    let film = 1.0 - smoothstep(0.055, 0.36, near.y - near.x);
    return smoothstep(0.045, 0.29, near.x) * (0.36 + 0.64*film);
}

fn beach_foam(distance: f32, along: f32, advance: f32, shoal: f32, pixel: f32) -> f32 {
    if (distance < -16.0 - pixel || distance > 156.0) { return 0.0; }
    let t = frame.time;
    let density = noise(vec2f(along * 0.018 - 0.13*t, distance * 0.029));
    let drift = vec2f(along * 0.052 - 0.15*t, distance * 0.071 + 0.23*t);
    let grain = noise(2.7*drift);
    var wall = grain;
    if (beach.detailed_foam != 0u) {
        wall = bubble_wall(drift + vec2f(1.8*density, 0.62*sin(drift.x*0.61 + t*0.3) + 0.22*grain));
    }
    // Air piles up at the leading edge. Farther back, holes open in the draining sheet.
    let front = distance + 3.0 + 7.0*advance + 7.0*(density - 0.5) + 2.5*(wall - 0.5);
    let edge = smoothstep(-0.45*pixel, 0.55*pixel, front);
    let core = 14.0 + 14.0*density + 12.0*advance;
    let head = 1.0 - smoothstep(core*0.16, core + 4.0, front);
    let width = core + 55.0 + 32.0*density + 28.0*advance;
    let sheet = 1.0 - smoothstep(core*0.7, width, distance);
    let holes = smoothstep(0.24, 0.74, density+0.44*wall+0.25*(grain-0.5))
        * (0.17 + 0.69*wall + 0.12*grain);
    let breaker = smoothstep(0.70, 0.97, shoal) * smoothstep(0.34, 0.69, density)
        * (1.0 - smoothstep(72.0, 150.0, distance));
    return edge * max(mix(sheet * holes, 0.69 + 0.14*grain + 0.16*wall, head), breaker * wall * 0.72);
}

@fragment
fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
    let texels = vec2f(frame.input_size);
    let output_scale = frame.scale * vec2f(frame.output_size) / texels;
    let capture_size = texels / frame.scale;
    let local = vec2f(uv.x, 1.0 - uv.y) * capture_size;
    let size = beach.viewport.xy;
    let p = frame.origin + local;
    let centered = p - 0.5 * size;
    let along = dot(centered, vec2f(0.80, -0.60));
    let shore_phase = shore_phases(along);
    let shore = shore_at(centered,shore_phase);
    let shore_slopes = shore_amplitude * cos(shore_phase);
    let tangent_slope = dot(shore_slopes, vec3f(0.013, 0.038, 0.087));
    let shore_distance = shore * inverseSqrt(1.0 + tangent_slope*tangent_slope);
    let tide_speed = min(38.0, 0.10 * min(size.x, size.y)) * 0.52 * cos(frame.time * 0.52) - 3.64 * sin(frame.time * 0.52);
    let advance = smoothstep(-16.0, 16.0, tide_speed + dot(shore_slopes, vec3f(-0.38, -1.0, 0.72)));
    let wet = smoothstep(0.0, 3.0, shore);
    let depth = bed_depth(p,shore);
    let surface = surface_at(p,shore,along);
    let wave = surface.wave;
    let normal = normal_at(wave);
    let view_ray = refract(-view, normal, air_to_water);
    let column = max(0.0, depth + smoothstep(0.0,12.0,depth)*wave.x);
    // The flat-water image is registered to the actual hit targets. Only the
    // displacement relative to that plane shifts the sampled widgets.
    let offset = ray_offset(view_ray, column) - ray_offset(refract(-view, vec3f(0,0,1), air_to_water), depth);
    let edges = min(local, capture_size - local);
    let edge_fade = smoothstep(0.0, 3.0, min(edges.x, edges.y));
    let shift = offset * (4.5 / sqrt(20.25 + dot(offset, offset))) * edge_fade * wet;
    let sample_uv = clamp(uv + vec2f(shift.x, -shift.y) * frame.scale / texels,
                          0.5 / texels, 1.0 - 0.5 / texels);
    let source = textureSample(input_image, input_sampler, uv);
    let bed = textureSample(input_image, input_sampler, sample_uv);

    let submerged = smoothstep(0.0, 34.0, depth);
    var sand = bed.rgb / max(bed.a, 1e-6);
    if (beach.refracted_sand_light == 0u && beach.lamp.w > 0.0) {
        // Estimate how the wave curvature focuses sunlight on the bed, using
        // the slopes this pass already has. Logical Y runs opposite to GL Y.
        let curvature = dpdx(wave.y)*output_scale.x - dpdy(wave.z)*output_scale.y;
        let area = clamp(1.0 + (1.0-air_to_water)*depth*curvature, 0.45, 1.7);
        let gain = beach.lamp.w * submerged * (1.0/area - 1.0);
        sand *= sqrt(vec3f(1.0) + gain*vec3f(1.0,0.96,0.86));
    }
    let transmission = exp(-column * 0.0068);
    let water = mix(vec3f(0.37,0.37,0.35), sand, transmission);
    var surface_slope = -wave.yz;
    if (beach.detailed_reflections != 0u) {
        surface_slope = optical_slope(p,wave);
    }
    let surface_normal = normalize(vec3f(surface_slope, 1.0));
    let dx = dpdx(surface_slope);
    let dy = dpdy(surface_slope);
    let footprint = (dx*dx + dy*dy) / 12.0;
    let view_reflection = reflect(-view, surface_normal);
    let fresnel = 0.0204 + 0.9796 * pow(1.0 - clamp(dot(view,surface_normal),0.0,1.0), 5.0);
    let sky = mix(vec3f(0.54, 0.54, 0.51), vec3f(0.92, 0.91, 0.87),
                  smoothstep(-0.35, 0.64, view_reflection.y));
    let halfway = normalize(view - normalize(sun_ray));
    // The large wave face sets the sunlit area. Fine slopes vary the glints
    // within that area, including where a passing float tips the surface.
    let sun_face = glimmer(-wave.yz, halfway, vec2f(0.016,0.012), footprint);
    let glint = glimmer(surface_slope, halfway, vec2f(0.0048,0.0034), footprint);
    let sunlight = submerged * sun_face * (0.23 + 0.77*glint);
    let lamp_ray = vec3f(beach.lamp.xy - p, 54.0);
    let attenuation = beach.lamp.z * 1900.0 / dot(lamp_ray, lamp_ray);
    let lamp_half = normalize(normalize(lamp_ray) + view);
    let reflection = attenuation * glimmer(surface_slope, lamp_half, vec2f(0.027), footprint);
    let sunlit = mix(mix(water,sky,fresnel), vec3f(1.0,0.985,0.95), 0.78*sunlight);
    let rgb = clamp(sunlit + vec3f(0.80,0.54,0.23)*reflection, vec3f(0.0), vec3f(1.0));
    let flecks = noise(vec2f(along*0.030,shore*0.135 + frame.time*1.05));
    let froth = smoothstep(0.39,0.63,surface.pinch) * smoothstep(0.32,0.72,flecks);
    let foam = max(0.38*froth*submerged, beach_foam(shore_distance, along, advance, surface.shoal, 1.0 / min(output_scale.x,output_scale.y)));
    let damp = smoothstep(-32.0, -3.0, shore) * (1.0 - wet);
    let background = mix(source.rgb * (1.0 - 0.18 * damp), rgb * source.a, wet);
    return vec4f(mix(background, vec3f(0.97, 0.985, 0.96) * source.a, foam), source.a);
}
