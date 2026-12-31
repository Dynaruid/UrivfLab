// SPDX-License-Identifier: BSD-3-Clause
// One axis of a Gaussian blur around `at`, whose own color is `center`: `count` taps to each
// side, `stride` apart, which reach three sigmas. `paired` 1 reads two taps through one bilinear
// fetch. The effect defines `sample_input` and the space `at` and `stride` are in.
fn gaussian_taps(at: vec2f, center: vec4f, stride: vec2f, count: f32, paired: f32) -> vec4f {
    let z = 3.0 / count;
    var ratio = exp(-0.5 * z * z);
    let ratio_step = ratio * ratio;
    var weight = 1.0;
    var total = 1.0;
    var sum = center;
    let pairs = paired > 0.5 && count >= 4.0;
    for (var index = 0; index < 64; index++) {
        let tap = select(f32(index) + 1.0, 2.0 * f32(index) + 1.0, pairs);
        if (tap > count) {
            break;
        }
        weight *= ratio;
        ratio *= ratio_step;
        var combined = weight;
        var position = tap;
        // Linear sampling combines adjacent weights in a single texture read.
        if (pairs && tap + 1.0 <= count) {
            weight *= ratio;
            ratio *= ratio_step;
            combined += weight;
            position += weight / combined;
        }
        let offset = stride * position;
        sum += (sample_input(at + offset) + sample_input(at - offset)) * combined;
        total += 2.0 * combined;
    }
    return sum / total;
}
