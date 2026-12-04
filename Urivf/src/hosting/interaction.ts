import type { Disposable } from '../foundation/disposable.ts';
import type {
  SemanticsNode,
  TextEditingValue,
  ViewOwner,
  EditingGeometry,
  TextInputGeometry,
  TextInputCharacterBounds,
  TextInputGeometryStamp,
  TextInputRangeBounds,
  TextInputHitOptions,
  TextInputHitTest,
} from '../ui/types.ts';
import type { Offset } from '../ui/geometry.ts';
import type { SemanticsAction, SemanticsTextAction, SemanticsRangeAction } from '../ui/types.ts';
import type { PointerEvent, InputFocusRequest } from '../ui/input.ts';

export interface EditingCapabilities {
  readonly indexUnit: 'utf16';
  readonly composing: 'observed' | 'unavailable';
  readonly selectionDirection: 'observed' | 'unavailable';
  readonly geometry?: 'observed' | 'unavailable';
}
export type TextInputAction = 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send';
export type EditingSynchronizationRejection = 'stale' | 'composing' | 'retry-limit';
/** Core input availability is independent of visibility in the semantics tree. */
export interface EditingInputState {
  readonly enabled: boolean;
  readonly focusable: boolean;
  readonly label: string;
}
export interface EditingMetadata {
  readonly locale: string | null;
  readonly textDirection: 'ltr' | 'rtl' | null;
  readonly label: string;
}
export type {
  EditingConfiguration,
  EditingConfigurationOptions,
  EditingKeyboardType,
  EditingCapitalization,
} from './editing-configuration.ts';
export { freezeEditingConfiguration, editingConfigurationKey } from './editing-configuration.ts';
/** Omit for Core selection with the host's default menu. 'auto' can delegate selection to the host. */
export type SelectionInteractionMode = 'auto' | 'framework';

interface SelectionInteractionOptions {
  readonly selectionInteractionMode?: SelectionInteractionMode | undefined;
  readonly contextMenuBuilder?: unknown;
  readonly selectionControls?: unknown;
  readonly magnifierConfiguration?: unknown;
}

export function prefersBrowserContextMenu(options?: SelectionInteractionOptions): boolean {
  return (
    options?.selectionInteractionMode !== 'framework' &&
    options?.contextMenuBuilder === undefined &&
    options?.selectionControls == null
  );
}

export function prefersDomSelection(options?: SelectionInteractionOptions): boolean {
  return (
    options?.selectionInteractionMode === 'auto' &&
    prefersBrowserContextMenu(options) &&
    options.magnifierConfiguration == null
  );
}
export interface DomEditorPresentation {
  readonly bounds: import('../ui/types.ts').Rect;
  readonly visible: import('../ui/types.ts').Rect;
  readonly width: number;
  readonly height: number;
  readonly scroll: Offset;
  readonly textTop: number;
  readonly lines?:
    | readonly Pick<import('../ui/types.ts').TextLine, 'baseline' | 'end'>[]
    | undefined;
  readonly style?: import('./editor-style.ts').EditorStyle | undefined;
}
export interface EditingOptions {
  /** The range whose glyphs the visible host control is painting. */
  readonly setDomPaintedSelection?: (range: DomSelectionRange | null) => void;
  readonly preferDomSelection?: boolean;
  /** Allow the ordinary web browser menu while Core owns the selection. */
  readonly preferBrowserContextMenu?: boolean;
  readonly readPresentation?: () => DomEditorPresentation | null;
  readonly scrollChanged?: (offset: Offset) => void;
  readonly selectionPolicyChanged?: () => void;
  /** Live Core availability; hosts must recheck before input/query admission. */
  readonly readInputState?: () => EditingInputState;
  /** The owning Core document; this is distinct from the OS input buffer. */
  readonly readValue?: () => Pick<TextEditingValue, 'text' | 'selection' | 'composing'>;
  /** Null defers an IME bounds request until the next current Core layout. */
  readonly readCharacterBounds?: (
    start: number,
    end: number,
    expected?: TextInputGeometryStamp,
  ) => TextInputCharacterBounds | null;
  readonly readRangeBounds?: (
    start: number,
    end: number,
    expected?: TextInputGeometryStamp,
  ) => TextInputRangeBounds | null;
  readonly readTextPosition?: (
    point: Offset,
    options: TextInputHitOptions,
    expected?: TextInputGeometryStamp,
  ) => TextInputHitTest | null;
  /** An observed negative acknowledgement for one connection-local request.
   * This is transport completion, not a new Core editing value. */
  readonly synchronizationRejected?: (
    request: number,
    reason: EditingSynchronizationRejection,
  ) => void;
  readonly configuration?: import('./editing-configuration.ts').EditingConfigurationOptions;
  readonly id: string;
  readonly focusChanged?: (focused: boolean) => void;
  /** Prepare the Core selection before a native text menu. Null denotes a keyboard invocation. */
  readonly prepareContextMenu?: (position: Offset | null) => boolean;
  /** Check the live widget hit before letting a DOM editor handle a touch. */
  readonly canStartNativeTouchSelection?: (position: Offset) => boolean;
  readonly action?: TextInputAction;
  readonly onAction?: (value: TextEditingValue) => void;
  readonly onUndo?: () => boolean;
  readonly onRedo?: () => boolean;
}
export interface EditingBinding extends Disposable {
  /** Composition activity may be observable even when its exact range is unavailable. */
  readonly isComposing?: boolean;
  /** The focused DOM editor can handle the browser's context-menu key. */
  readonly nativeContextMenuEnabled?: boolean;
  /** The host owns the current touch selection, including its handles and menu. */
  readonly nativeTouchSelectionActive?: boolean;
  read(): TextEditingValue;
  replace(value: TextEditingValue, request?: number): void;
  /** Cancel native composition and replace its value atomically. The host must
   * acknowledge the actual value before Core changes its controller. */
  replaceComposing?(value: TextEditingValue, request?: number): void;
  /** Apply a formatter's correction against this exact observed revision.
   * The editor publishes its next native value with the resulting composing range. */
  applyCompositionLimit?(
    value: Pick<TextEditingValue, 'text' | 'selection' | 'composing'>,
    revision: number,
  ): boolean;
  focus(request?: InputFocusRequest): void;
  blur(): void;
  readGeometry?(): EditingGeometry;
  revealCaret?(): void;
  /** Changes the host editor's language and accessible name in the existing session. */
  updateMetadata?(metadata: EditingMetadata): void;
  /** Core -> OS; null withdraws unavailable coordinates without acknowledging editing content. */
  updateGeometry?(geometry: TextInputGeometry | null): void;
  /** The host may read committed Core geometry on demand, including when its editor gains focus. */
  updateGeometryFrom?(read: () => TextInputGeometry | null): void;
}
export interface EditingHost extends Disposable {
  readonly capabilities: EditingCapabilities;
  /** The host requests caret and selection geometry only for its focused editor. */
  readonly focusedGeometryOnly?: boolean;
  bind(
    owner: ViewOwner,
    initial: TextEditingValue,
    changed: (value: TextEditingValue) => void,
    options?: EditingOptions,
  ): EditingBinding;
}
export interface SemanticsRevision {
  readonly owner: ViewOwner;
  readonly sequence: number;
}
export interface SemanticsGeometryUpdate extends SemanticsRevision {
  readonly baseSequence: number;
  readonly nodes: readonly SemanticsNode[];
}
export interface SemanticsBinding extends Disposable {
  /** May return the number of geometry style writes. */
  update?(nodes: readonly SemanticsNode[], revision?: SemanticsRevision): void | number;
  /** Number of geometry style writes, or false when a full tree is required. */
  updateGeometry?(update: SemanticsGeometryUpdate): number | false;
}
/** Host actions and real control pointer observations reach the owning View's
 * global routes without re-running canvas hit testing. */
export interface SemanticsInputObserver {
  dispatchAction(id: string, action: SemanticsAction, perform: () => void): void;
  dispatchTextAction?(id: string, action: SemanticsTextAction, perform: () => void): void;
  dispatchRangeAction?(id: string, action: SemanticsRangeAction, perform: () => void): void;
  observePointer?(event: Omit<PointerEvent, 'viewportGeneration'>): void;
}
export interface SemanticsHost extends Disposable {
  readonly capability: 'native-controls' | 'dom' | 'unavailable';
  /** Text range and paragraph data is included unless the transport opts out. */
  readonly captureTextGeometry?: boolean;
  bind(
    nodes: readonly SemanticsNode[],
    observer?: SemanticsInputObserver,
    revision?: SemanticsRevision,
  ): SemanticsBinding;
}

/** Synchronous DOM-owner capability. A worker cannot substitute an async reply. */
export interface NativeSelectionContextMenuGeometry {
  readonly width: number;
  readonly height: number;
  readonly transform: readonly number[];
  readonly paintOrder: readonly number[];
}
export interface NativeSelectionContextMenuBinding extends Disposable {
  update(): void;
}
/** DOM objects stay opaque to the platform-independent Core. */
export type RegisterSelectionViewFactory = (
  viewType: string,
  factory: (viewId: number) => object,
  options?: { readonly isVisible?: boolean },
) => void;
export interface NativeSelectionContextMenuRegistration {
  readonly generation: number;
  readonly registerOverride: RegisterSelectionViewFactory | null;
  readonly selectWord: (localOffset: { readonly x: number; readonly y: number }) => string | null;
}
export interface NativeSelectionMenuItem {
  readonly type?: string;
  readonly label: string;
  readonly onPressed: (() => void) | null;
}
export interface NativeSelectionMenu extends Disposable {
  update(
    above: Offset,
    below: Offset,
    items: readonly NativeSelectionMenuItem[],
    selectedText?: string,
  ): void;
}
export interface NativeTextSelectionUi extends Disposable {
  readonly systemMenu?: boolean;
  /** Use the system menu for the standard button-item toolbar on this host. */
  readonly prefersSystemMenu?: boolean;
  readonly processText?: import('../services/process-text.ts').ProcessTextService;
  readonly textActions?: {
    readonly share: boolean;
    hasDefinition(text: string): Promise<boolean>;
    perform(action: 'lookUp' | 'share', text: string, anchor: Offset): Promise<void>;
  };
  createMenu(
    onDismiss: () => void,
    onUnavailable?: () => void,
    isCurrent?: () => boolean,
  ): NativeSelectionMenu;
  createMagnifier?(): Disposable & { update(point: Offset): void };
}

export interface DomSelectionRun {
  readonly clusters: readonly { start: number; end: number; left: number; right: number }[];
  readonly start: number;
  readonly end: number;
  readonly left: number;
  readonly width: number;
  readonly baseline: number;
  readonly height: number;
  readonly direction: 'ltr' | 'rtl';
  readonly style: import('../ui/text-styles.ts').TextRunStyle;
}
export interface DomSelectionParagraph {
  readonly setDomPaintedSelection?: (range: DomSelectionRange | null) => void;
  readonly selectionColor: number | null;
  readonly id: string;
  readonly text: string;
  readonly runs: readonly DomSelectionRun[];
  readonly width: number;
  readonly height: number;
  readonly transform: readonly number[];
  readonly clip: import('../ui/types.ts').Rect;
  readonly offset: Offset;
}
export interface DomSelectionRange {
  readonly anchor: number;
  readonly focus: number;
}
export interface DomSelectionClient {
  readParagraphs(): readonly DomSelectionParagraph[] | null;
  hit(id: string, position: Offset): boolean;
  focus(): void;
  tap?(): void;
  readSelection?(): DomSelectionRange | null;
  readRegionSelection?(): {
    anchor: { id: string; offset: number };
    focus: { id: string; offset: number };
  } | null;
  hasFocus?(): boolean;
  change(ranges: ReadonlyMap<string, DomSelectionRange>, text: string, backward: boolean): void;
}
export interface NativeSelectionContextMenuHost extends Disposable {
  bindReadOnly?(owner: ViewOwner, client: DomSelectionClient): Disposable;
  readonly textSelectionUi?: NativeTextSelectionUi | undefined;
  /** Whether a bound DOM selection region can show the browser's menu. */
  readonly nativeMenuEnabled?: boolean;
  readonly domSelectionEnabled?: boolean;
  observeMenuPolicy?(listener: () => void): Disposable;
  /** Synchronously reject new bindings and callbacks before asynchronous View drain. */
  stop(): void;
  /** Register once per DOM document/generation, when the widget first builds. */
  registerViewFactory?(registration: NativeSelectionContextMenuRegistration): void;
  bind(
    owner: ViewOwner,
    callbacks: {
      readonly readGeometry: () => NativeSelectionContextMenuGeometry | null;
      /** Null means no active/visible client; empty text is a valid selection result. */
      readonly selectWord: (localOffset: {
        readonly x: number;
        readonly y: number;
      }) => string | null;
    },
  ): NativeSelectionContextMenuBinding;
}
