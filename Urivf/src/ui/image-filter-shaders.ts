// SPDX-License-Identifier: BSD-3-Clause
// Recording an ImageFilter only needs these two sources, independently of the renderer.
import boundedBlur from '../../assets/shaders/bounded_blur.sksl';
import identity from '../../assets/shaders/passthrough.sksl';

export const boundedBlurSource = boundedBlur;
export const passthrough = identity;
