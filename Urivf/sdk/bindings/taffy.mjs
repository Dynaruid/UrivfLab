// SPDX-License-Identifier: BSD-3-Clause
import { createHash } from 'node:crypto';

// Emit direct field accesses so packing a Vec<Size> doesn't interpret a schema per child.
export function renderTaffy(contract, { declarations, file, rustType, tsName, tsType }) {
  const { types, commands } = contract;
  const valueType = (t) =>
    Array.isArray(t)
      ? t[0] === 'Vec'
        ? 'Array<' + valueType(t[1]) + '>'
        : valueType(t[1]) + ' | null'
      : t.ref
        ? 'wire.' + tsType(t)
        : tsType(t);
  const version = createHash('sha256')
    .update('urivf-le-v1/frame-word-table-v1\n' + JSON.stringify(contract))
    .digest()
    .readUInt32LE(0);
  const rust = [
    'use crate::wire::{dispatch, Wire};',
    'use crate::BackendError;',
    '',
    `pub const VERSION: u32 = ${version};`,
    '',
  ];
  const client = [
    "import { PacketReader, PacketWriter, expandFramePacket } from './taffy-packet.ts';",
    "export { PurePacketCache } from './taffy-packet.ts';",
    '',
    ...declarations(types),
    `export const taffyVersion = ${version};`,
    '',
  ];
  const native = [];
  const wasmAdapter = [
    "import * as wire from './taffy.generated.ts';",
    '',
    '/** An engine that answers each call before it returns: a WASM instance or a blocking host bridge. */',
    'export interface TaffyEngine {',
    '  call(operation: string, packet: Uint8Array): Uint8Array;',
    '}',
    '',
    'export function engineCommands(instance: TaffyEngine, cacheRequest = 512, cacheBudget = 512 * 1024) {',
    '  const cached = new wire.PurePacketCache(cacheRequest, cacheBudget);',
    '  return {',
  ];
  const pureOperations = new Set([
    'overflow_bar_width',
    'overflow_bar',
    'overflow_bar_height',
    'overflow_bar_baseline',
    'section_anchor',
    'section_window',
    'list_geometry',
    'compare_box',
    'compare_sliver',
    'content_extents',
    'shrink_viewport',
    'viewport_cross',
    'viewport_offset',
    'lazy_extent',
    'lazy_window',
    'lazy_items',
    'page_box',
    'baseline_box',
    'baseline_projection',
    'finite_preference',
    'calendar_grid',
    'navigation_toolbar',
    'widget_box',
    'arrow_toolbar',
    'dropdown_field',
    'navigation_tile',
    'account_header',
    'account_labels',
    'context_menu_plan',
    'context_menu_place',
    'sliding_widths',
    'sliding_slots',
    'sliding_intrinsic',
    'refresh_step',
    'refresh_layout',
    'title_bar_bounds',
    'title_bar_offset',
    'padded_extent',
    'large_title',
    'transformed_baseline',
    'range_slider_size',
    'range_thumbs',
    'search_panel',
    'dropdown_panel',
    'tree_clip_edges',
    'tree_index',
    'tree_row_offset',
    'tree_rank_step',
    'tree_distance_step',
    'tree_distances',
    'layout_order',
    'editor_viewport',
    'editor_baseline',
    'paragraph_inline',
    'paragraph_placement',
    'tooltip_position',
    'delegate_size',
    'column_value',
    'menu_region',
    'menu_panel_position',
    'menu_panel_bounds',
    'popup_position',
    'menu_height',
    'cupertino_menu_position',
    'cupertino_menu_bounds',
    'viewport_tiles',
    'varied_extent',
    'segment_main',
    'segment_group',
    'toolbar_position',
    'material_toolbar',
    'toolbar_fit',
    'toolbar_row',
    'toolbar_page',
    'toolbar_item_bounds',
    'trailing_toolbar',
    'carousel_plan',
    'carousel_lookup',
    'picker_columns',
    'scaffold_areas',
    'scaffold_overlay',
    'badge_offset',
    'stadium_bounds',
    'stadium_size',
    'aligned_offset',
    'overflow_bounds',
    'box_overflow',
    'animated_size',
    'layout_chip',
    'chip_intrinsic',
    'input_decoration',
    'grid_dimensions',
    'grid_window',
    'wheel_offset',
    'wheel_index',
    'wheel_extent',
    'wheel_window',
    'wheel_child',
    'padded_sliver',
    'padded_sliver_plan',
    'fill_remaining',
    'persistent_header',
    'absorb_overlap',
    'inject_overlap',
    'rotated_box',
    'list_body',
    'list_intrinsic',
    'segment_width',
    'segment_strip',
    'segment_intrinsic',
    'highest_baseline',
    'lowest_baseline',
    'positioned_baseline',
    'wrap_intrinsic',
    'list_advance',
    'list_prepend',
    'layout_single',
    'prepare_paragraph',
    'measured_size',
    'layout_image',
    'editor_width',
    'editor_height',
    'grid_metrics',
    'grid_page',
    'button_padding',
    'editor_stack',
    'layout_divider',
    'extent_page',
    'align_size',
    'aspect_size',
    'limit_bounds',
    'intrinsic_step',
    'scale_extent',
    'sliver_range',
    'fitted_size',
    'icon_box',
    'platform_size',
    'viewport_plan',
    'viewport_step',
    'tile_plan',
    'layout_tile',
    'tile_intrinsic',
    'dialog_slots',
    'dialog_offsets',
    'dialog_sections',
    'table_intrinsic_height',
    'table_columns',
    'table_row',
    'layout_stack',
    'stack_child',
    'stack_intrinsic',
    'flex_intrinsic',
    'layout_wrap',
  ]);
  const nativeAdapter = [
    "import * as wire from '@urivf/core/hosting/taffy.generated';",
    "import { responseBytes, cachedGeometry } from '../taffy-bytes.ts';",
    '',
    'export function tauriCommands(send: (command: string, packet: Uint8Array) => Promise<unknown>) {',
    '  const cached=cachedGeometry(send);',
    '  return {',
  ];

  const minimum = (t) => {
    if (Array.isArray(t)) return 4;
    if (!t.ref) {
      if (!['f64', 'u32', 'bool'].includes(t)) throw new Error('Unsupported Taffy scalar: ' + t);
      return t === 'f64' ? 8 : 4;
    }
    const d = types[t.ref];
    return d.values ? 4 : d.fields.reduce((n, f) => n + minimum(f.type), 0);
  };
  const encode = (t, v) =>
    t.ref
      ? `write${tsName(t.ref)}(w, ${v})`
      : Array.isArray(t)
        ? `w.${t[0] === 'Vec' ? 'list' : 'optional'}(${v}, (w, item) => ${encode(t[1], 'item')})`
        : `w.${t}(${v})`;
  const decode = (t) =>
    t.ref
      ? `read${tsName(t.ref)}(r)`
      : Array.isArray(t)
        ? t[0] === 'Vec'
          ? `r.list(${minimum(t[1])}, (r) => ${decode(t[1])})`
          : `r.optional((r) => ${decode(t[1])})`
        : `r.${t}()`;
  function reachable(roots) {
    const seen = new Set();
    function visit(t) {
      if (Array.isArray(t)) {
        if (!['Vec', 'Option'].includes(t[0]))
          throw new Error('Unsupported Taffy container: ' + t[0]);
        visit(t[1]);
      } else if (t.ref && !seen.has(t.ref)) {
        seen.add(t.ref);
        for (const field of types[t.ref].fields ?? []) visit(field.type);
      }
    }
    roots.forEach(visit);
    return seen;
  }
  const inputs = reachable(commands.map((c) => c.input));
  const outputs = reachable(commands.map((c) => c.output));
  for (const [name, d] of Object.entries(types)) {
    const n = tsName(name);
    const min = minimum({ ref: name });
    if (!min) throw new Error('Empty Taffy packet type: ' + name);
    const values = JSON.stringify(d.values);
    rust.push(
      `impl Wire for ${d.path} {`,
      `    const MIN: usize = ${min};`,
      '    fn read(bytes: &mut &[u8]) -> Result<Self, BackendError> {',
    );
    if (d.values) {
      rust.push(
        '        match u32::read(bytes)? {',
        ...d.values.map((v, i) => `            ${i} => Ok(Self::${v}),`),
        '            _ => Err("invalid Taffy enum"),',
        '        }',
      );
    } else {
      rust.push(
        '        Ok(Self {',
        ...d.fields.map((f) => `            ${f.rust}: Wire::read(bytes)?,`),
        '        })',
      );
    }
    rust.push('    }', '    fn write(&self, bytes: &mut Vec<u8>) {');
    if (d.values)
      rust.push(
        '        let tag: u32 = match self {',
        ...d.values.map((v, i) => `            Self::${v} => ${i},`),
        '        };',
        '        tag.write(bytes);',
      );
    else rust.push(...d.fields.map((f) => `        self.${f.rust}.write(bytes);`));
    rust.push('    }', '}', '');
    if (inputs.has(name))
      client.push(
        `function write${n}(w: PacketWriter, value: ${n}): void {`,
        ...(d.values
          ? [`  w.u32(${values}.indexOf(value));`]
          : d.fields.map((f) => `  ${encode(f.type, 'value[' + JSON.stringify(f.name) + ']')};`)),
        '}',
        '',
      );
    if (outputs.has(name))
      client.push(
        `function read${n}(r: PacketReader): ${n} {`,
        ...(d.values
          ? [`  return r.enumeration(${values} as const);`]
          : [
              '  return {',
              ...d.fields.map((f) => `    ${JSON.stringify(f.name)}: ${decode(f.type)},`),
              '  };',
            ]),
        '}',
        '',
      );
  }
  for (const { name, input, output } of commands) {
    const command = 'taffy_' + name;
    const compactFrame = [
      'scroll_frame',
      'resume_scroll_frame',
      'finish_prepared_scroll_list',
    ].includes(name);
    rust.push(
      `pub fn ${name}(packet: &[u8]) -> Result<Vec<u8>, BackendError> {`,
      `    dispatch::<${rustType(input, types)}, ${rustType(output, types)}>(packet, crate::urivf_commands::${name})${compactFrame ? '.and_then(crate::wire::pack_frame)' : ''}`,
      '}',
      '',
      '#[cfg(target_arch = "wasm32")]',
      `#[export_name = "${name}"]`,
      `pub extern "C" fn wasm_${name}() -> usize { crate::wasm::dispatch(${name}) }`,
      '',
    );
    client.push(
      `export function encode_${name}(input: ${tsType(input)}, generation: number): Uint8Array {`,
      '  const w = new PacketWriter(taffyVersion, generation);',
      `  ${encode(input, 'input')};`,
      '  return w.finish();',
      '}',
      '',
      `export function decode_${name}(bytes: Uint8Array, generation: number): ${tsType(output)} {`,
      `  const r = new PacketReader(${compactFrame ? 'expandFramePacket(bytes)' : 'bytes'}, taffyVersion, generation);`,
      `  const result = ${decode(output)};`,
      '  r.finish();',
      '  return result;',
      '}',
      '',
    );
    // No handler queries the WebView, so each one answers on the thread that receives the call.
    native.push(
      '#[tauri::command]',
      `pub(crate) fn ${command}<R: tauri::Runtime>(webview: tauri::Webview<R>, request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {`,
      `    super::taffy_session::dispatch(&webview, request, c"urivf.taffy.${name}", urivf_taffy::packet::${name})`,
      '}',
      '',
    );
    wasmAdapter.push(
      `    ${name}(input: ${valueType(input)}, generation: number) {`,
      `      const packet = wire.encode_${name}(input, generation);`,
      ...(pureOperations.has(name)
        ? [
            `      return cached.execute("${name}",packet,generation,wire.decode_${name},()=>instance.call("${name}",packet));`,
          ]
        : [
            `      const bytes = instance.call("${name}",packet);`,
            `      return wire.decode_${name}(bytes, generation);`,
          ]),
      '    },',
    );
    if (pureOperations.has(name)) {
      nativeAdapter.push(
        `    ${name}(input: ${valueType(input)}, generation: number) {`,
        `      return cached("plugin:urivf-platform|${command}",wire.encode_${name}(input,generation),generation,wire.decode_${name});`,
        '    },',
      );
    } else
      nativeAdapter.push(
        `    async ${name}(input: ${valueType(input)}, generation: number) {`,
        `      const bytes = await send("plugin:urivf-platform|${command}", wire.encode_${name}(input, generation));`,
        `      return wire.decode_${name}(responseBytes(bytes), generation);`,
        '    },',
      );
  }
  const session = [
    "import type * as wire from './taffy.generated.ts';",
    '',
    'type Reply<A extends boolean, T> = A extends true ? T | Promise<T> : T;',
    'export interface Commands<A extends boolean> {',
  ];
  const methods = [];
  const implementation = [];
  for (const { name, input, output } of commands) {
    const method = name.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const reply = 'Reply<A, ' + valueType(output) + '>';
    session.push(
      '  ' + name + '(input: ' + valueType(input) + ', generation: number): ' + reply + ';',
    );
    methods.push('  ' + method + '(input: ' + valueType(input) + '): ' + reply + ';');
    implementation.push(
      '    ' + method + ': input => call(generation => commands.' + name + '(input, generation)),',
    );
  }
  session.push(
    '}',
    '',
    '/** How a session reaches its engine. */',
    'export interface TaffyTransport {',
    '  /** A reply can arrive after its call returns, so a box can be without a size between frames. */',
    '  readonly deferred: boolean;',
    '  /** Every call leaves the WebView. The framework combines requests where the engine has a combined command. */',
    '  readonly remote: boolean;',
    '}',
    '',
    'export interface TaffySession<A extends boolean = boolean> extends TaffyTransport {',
    '  readonly closed: boolean;',
    '  measureHost?(): { finish(): { calls:number; requestBytes:number; responseBytes:number; roundTripMs:number; failures:number; commands:Record<string,{calls:number;requestBytes:number;responseBytes:number;roundTripMs:number;failures:number}> } };',
    ...methods,
    '  close(): void | Promise<void>;',
    '}',
    '',
    'export function bindSession(',
    '  transport: TaffyTransport, commands: Commands<boolean>,',
    '  call: <T>(operation: (generation: number) => T | Promise<T>) => T | Promise<T>,',
    '  isClosed: () => boolean,',
    '  close: () => void | Promise<void>,',
    '): TaffySession {',
    '  return {',
    '    deferred: transport.deferred, remote: transport.remote, get closed() { return isClosed(); }, close,',
    ...implementation,
    '  };',
    '}',
  );
  const endpoints = ['taffy_open', 'taffy_close', ...commands.map(({ name }) => 'taffy_' + name)];
  const handlerPaths = endpoints.map(
    (name, index) => (index < 2 ? 'taffy_session::' : 'taffy_generated::') + name,
  );
  native.push(
    '/// The synchronous bridge names its operation in the request.',
    "pub(crate) fn operation(name: &str) -> Option<(&'static std::ffi::CStr, super::taffy_session::Operation)> {",
    '    Some(match name {',
    ...commands.map(
      ({ name }) => `        "${name}" => (c"urivf.taffy.${name}", urivf_taffy::packet::${name}),`,
    ),
    '        _ => return None,',
    '    })',
    '}',
    '',
    'macro_rules! handlers {',
    '    ($($other:path),* $(,)?) => {',
    '        tauri::generate_handler![$($other,)*',
    ...handlerPaths.map((name) => '            ' + name + ','),
    '        ]',
    '    };',
    '}',
    'pub(crate) use handlers;',
  );
  return {
    session: file(session),
    permissions: file(['&[' + endpoints.map((name) => JSON.stringify(name)).join(', ') + ']']),
    capabilities: file([
      'export const taffyPermissions = [',
      ...endpoints.map(
        (name) => '  "' + 'urivf-platform:allow-' + name.replaceAll('_', '-') + '",',
      ),
      '];',
    ]),
    rust: file(rust),
    client: file(client),
    native: file(native),
    wasmAdapter: file([...wasmAdapter, '  };', '}']),
    nativeAdapter: file([...nativeAdapter, '  };', '}']),
  };
}
