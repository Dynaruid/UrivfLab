#version 300 es
precision highp float;
smooth out vec2 _vs2fs_location0;
void main() {
    vec2 uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    _vs2fs_location0 = uv;
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
