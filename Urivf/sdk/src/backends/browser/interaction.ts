// SPDX-License-Identifier: BSD-3-Clause
import { cssColor, installSelectionStyle, setSelectionColors } from './selection-css.ts';
import { EditorBaseline } from './editor-baseline.ts';
import { supportsNativeBrowserContextMenu } from './selection-context-menu.ts';
import { freezeEditingConfiguration } from '@urivf/core/hosting/interaction';
import { finite } from '@urivf/core/foundation/numbers';
import type {
  EditingHost,
  EditingBinding,
  SemanticsHost,
  EditingConfiguration,
  EditingMetadata,
  EditingOptions,
  SemanticsGeometryUpdate,
  SemanticsRevision,
} from '@urivf/core/hosting/interaction';
import type { SemanticsInputObserver } from '@urivf/core/hosting/interaction';
import type { SemanticsAction } from '@urivf/core/ui/types';
import type { TextEditingValue, SemanticsNode, Rect } from '@urivf/core/ui/types';
import { editingLimits, freezeEditing } from '@urivf/core/ui/editing';
import { sameOwner } from '@urivf/core/ui/frame';
import { freezeSemantics, flattenSemantics } from '@urivf/core/framework/semantics/semantics';
import { LocaleStringAttribute, SpellOutStringAttribute } from '@urivf/core/ui/string-attribute';
import { SemanticsRole } from '@urivf/core/ui/semantics';
import type { BrowserMouseCursor } from './mouse-cursor.ts';
import { createBrowserEditContext, hasBrowserEditContext } from './edit-context.ts';
import type { BrowserInputViewport } from './edit-context.ts';
import { isArrowKey, isContextMenuClick } from './input.ts';
import { getFrontendHost } from './platform.ts';
interface Editor {
  element: HTMLElement;
  configuration?: EditingConfiguration;
  binding?: EditingBinding;
  metadata?: EditingMetadata;
  value?: TextEditingValue;
  changed?: (value: TextEditingValue) => void;
  refresh?: () => void;
  composing: boolean;
  used: boolean;
}
const sourceDomRoles = new Map<SemanticsRole, string>([
  [SemanticsRole.dialog, 'dialog'],
  [SemanticsRole.alertDialog, 'alertdialog'],
  [SemanticsRole.progressBar, 'progressbar'],
  [SemanticsRole.loadingSpinner, 'progressbar'],
  [SemanticsRole.table, 'table'],
  [SemanticsRole.row, 'row'],
  [SemanticsRole.cell, 'cell'],
  [SemanticsRole.columnHeader, 'columnheader'],
  [SemanticsRole.tabBar, 'tablist'],
  [SemanticsRole.tabPanel, 'tabpanel'],
  [SemanticsRole.tab, 'tab'],
  [SemanticsRole.menu, 'menu'],
  [SemanticsRole.menuBar, 'menubar'],
  [SemanticsRole.menuItem, 'menuitem'],
  [SemanticsRole.menuItemCheckbox, 'menuitemcheckbox'],
  [SemanticsRole.menuItemRadio, 'menuitemradio'],
]);
const passiveDomRoles: Partial<Record<SemanticsNode['role'], string>> = {
  text: 'note',
  image: 'img',
  list: 'list',
};
/** The DOM properties and focus state updated during a full publication. */
function sameContent(previous: SemanticsNode, node: SemanticsNode): boolean {
  const attributes = node.nameAttributes,
    oldAttributes = previous.nameAttributes;
  return (
    previous === node ||
    (previous.role === node.role &&
      previous.platformViewId === node.platformViewId &&
      previous.name === node.name &&
      previous.locale === node.locale &&
      previous.textDirection === node.textDirection &&
      previous.tooltip === node.tooltip &&
      previous.semanticsIdentifier === node.semanticsIdentifier &&
      previous.sourceRole === node.sourceRole &&
      previous.isLink === node.isLink &&
      previous.checkable === node.checkable &&
      previous.checked === node.checked &&
      previous.checkedMixed === node.checkedMixed &&
      previous.selected === node.selected &&
      previous.enabled === node.enabled &&
      previous.focusable === node.focusable &&
      previous.focused === node.focused &&
      previous.isSlider === node.isSlider &&
      previous.value === node.value &&
      previous.minValue === node.minValue &&
      previous.maxValue === node.maxValue &&
      previous.numericRange?.min === node.numericRange?.min &&
      previous.numericRange?.max === node.numericRange?.max &&
      previous.numericRange?.value === node.numericRange?.value &&
      !!previous.actions?.focus === !!node.actions?.focus &&
      (attributes === oldAttributes ||
        (attributes?.length === oldAttributes?.length &&
          attributes?.every((attribute, index) => attribute === oldAttributes?.[index]) === true)))
  );
}
function applyLanguage(
  element: HTMLElement,
  locale: string | null | undefined,
  direction: 'ltr' | 'rtl' | null | undefined,
): void {
  if (locale) {
    if (element.lang !== locale) element.lang = locale;
  } else element.removeAttribute('lang');
  if (direction) {
    if (element.dir !== direction) element.dir = direction;
  } else element.removeAttribute('dir');
}
const inputCarrierStyle = {
  pointerEvents: 'none',
  opacity: '0',
  color: 'transparent',
  caretColor: 'transparent',
  background: 'transparent',
  border: '0',
  outline: 'none',
  boxShadow: 'none',
  resize: 'none',
  appearance: 'none',
  overflow: 'hidden',
  forcedColorAdjust: 'none',
  fontSize: '16px',
  boxSizing: 'border-box',
};
/* oxlint-disable no-control-regex -- Control code points are deliberately matched for input validation or normalization. */
const hasLineBreak = (text: string) => /[\r\n\u0085\u000b\u000c\u2028\u2029]/.test(text);
/* oxlint-enable no-control-regex */
/** Stable DOM controls per editor; native composition ranges remain unavailable. */
export function createDomInteraction(
  input: HTMLInputElement,
  button: HTMLButtonElement,
  cursor?: BrowserMouseCursor,
  readViewport?: () => BrowserInputViewport,
  accessibilityEnabled = true,
  nativeContextMenuEnabled?: () => boolean,
  platformViews?: import('./platform-views.ts').DomPlatformViews,
) {
  const document = input.ownerDocument;
  const window = document.defaultView!;
  const {
    HTMLElement,
    HTMLCanvasElement,
    HTMLInputElement,
    HTMLTextAreaElement,
    HTMLButtonElement,
    MouseEvent,
  } = window;
  const { os } = getFrontendHost(window);
  const isIOS = os === 'iOS';
  const browserMenuHost = supportsNativeBrowserContextMenu(window);
  let fontRevision = 0;
  const fontsChanged = () => {
    fontRevision++;
  };
  document.fonts?.addEventListener('loadingdone', fontsChanged);
  let closed = false,
    bound = false,
    moving = false;
  let pendingTabOrigin: HTMLElement | undefined;
  let semanticActivator: string | undefined;
  const dialogs: { id: string; returnTo: string | undefined }[] = [];
  const parent = input.parentElement,
    buttonParent = button.parentElement;
  if (!parent || !buttonParent) throw new Error('DOM interaction requires attached controls');
  const inputSibling = input.nextSibling,
    buttonSibling = button.nextSibling;
  // React retains these placeholder nodes across surface effects. Return them
  // to their owning parents before removing our temporary semantics groups.
  const restore = (element: HTMLElement, container: HTMLElement, sibling: ChildNode | null) => {
    element.style.display = 'none';
    if (element.parentElement !== container)
      container.insertBefore(element, sibling?.parentNode === container ? sibling : null);
  };
  let publishedNodes = new Map<string, SemanticsNode>(),
    publishedElements = new Set<HTMLElement>(),
    publishedTree: readonly SemanticsNode[] | undefined,
    publishedRevision: SemanticsRevision | undefined,
    editorPublicationDirty = false,
    inputObserver: SemanticsInputObserver | undefined;
  const ownsSemanticEvent = (element: HTMLElement, event: Event): boolean => {
    let target = event.target instanceof HTMLElement ? event.target : null;
    while (target && !publishedElements.has(target)) target = target.parentElement;
    return target === element;
  };
  const attributedLabels = new WeakMap<HTMLElement, HTMLElement>();
  function label(node: SemanticsNode, element: HTMLElement): void {
    if (node.tooltip) element.setAttribute('aria-description', node.tooltip);
    else element.removeAttribute('aria-description');
    if (node.semanticsIdentifier !== undefined)
      element.dataset.semanticsIdentifier = node.semanticsIdentifier;
    else delete element.dataset.semanticsIdentifier;
    if (node.role === 'button') {
      const sourceRole =
        node.sourceRole === undefined ? undefined : sourceDomRoles.get(node.sourceRole);
      if (node.isLink) element.setAttribute('role', 'link');
      else if (sourceRole?.startsWith('menuitem')) element.setAttribute('role', sourceRole);
      else if (node.checkable) element.setAttribute('role', node.checkable);
      else if (sourceRole) element.setAttribute('role', sourceRole);
      else element.removeAttribute('role');
    }
    if (
      !node.nameAttributes?.length ||
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    ) {
      attributedLabels.get(element)?.remove();
      element.setAttribute('aria-label', node.name);
      return;
    }
    // A flat aria-label would hide descendant language changes from readers.
    // Native spelling support depends on the browser's CSS Speech implementation.
    element.removeAttribute('aria-label');
    let container = attributedLabels.get(element);
    if (!container) {
      container = document.createElement('span');
      container.style.color = 'transparent';
      attributedLabels.set(element, container);
    }
    container.replaceChildren();
    if (container.parentNode !== element) element.prepend(container);
    if (element instanceof HTMLButtonElement)
      for (const child of Array.from(element.childNodes)) if (child !== container) child.remove();
    const cuts = [
      ...new Set([
        0,
        node.name.length,
        ...node.nameAttributes.flatMap((attribute) => [attribute.range.start, attribute.range.end]),
      ]),
    ].sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i++) {
      const start = cuts[i]!,
        end = cuts[i + 1]!,
        span = document.createElement('span');
      span.textContent = node.name.slice(start, end);
      for (const attribute of node.nameAttributes)
        if (attribute.range.start <= start && attribute.range.end >= end) {
          if (attribute instanceof LocaleStringAttribute)
            span.lang = attribute.locale.toLanguageTag();
          else if (attribute instanceof SpellOutStringAttribute) {
            span.style.setProperty('speak-as', 'spell-out');
            span.dataset.urivfSpellOut = 'true';
          }
        }
      container.appendChild(span);
    }
  }
  const performAction = (node: SemanticsNode, action: SemanticsAction, perform: () => void) => {
    const current = () => !closed && bound && publishedNodes.get(node.id) === node && node.enabled;
    if (!current()) return;
    const guarded = () => {
      if (current()) perform();
    };
    if (inputObserver) inputObserver.dispatchAction(node.id, action, guarded);
    else guarded();
  };
  const fields = new Map<string, Editor>(),
    buttons = new Map<string, HTMLButtonElement>(),
    passive = new Map<string, HTMLDivElement>(),
    semanticsAdjustmentTargets = new WeakSet<HTMLElement>();
  const controlIds = new WeakMap<HTMLElement, string>();
  const nativeSelectionObservers = new WeakMap<Element, () => void>();
  const nativeContextMenuTargets = new WeakMap<HTMLElement, () => boolean>();
  const touchSelectionEditors = new WeakMap<HTMLElement, EditingOptions>();
  let touchSelectionEditor: HTMLElement | null = null;
  function setTouchSelectionEditor(next: HTMLElement | null): void {
    if (next === touchSelectionEditor) return;
    touchSelectionEditor = next;
  }
  const selectionChanged = (event: Event) => {
    const active = document.activeElement;
    if (active && (event.target === active || event.target === document))
      nativeSelectionObservers.get(active)?.();
  };
  let inputUsed = false,
    buttonUsed = false;
  const localBounds = new WeakMap<HTMLElement, Rect>();
  const originOf = (element: HTMLElement) => {
    let x = 0,
      y = 0;
    for (
      let current: HTMLElement | null = element;
      current && current !== parent;
      current = current.parentElement
    ) {
      const local = localBounds.get(current);
      if (local) {
        x += local.x;
        y += local.y;
      }
    }
    return { x, y };
  };
  const containsComposition = (element: HTMLElement) =>
    [...fields.values()].some(
      (editor) =>
        editor.composing && (editor.element === element || element.contains(editor.element)),
    );
  // Source semantic groups can appear/disappear while an editor is focused.
  // Retain old composing ancestry on older browsers until the commit snapshot.
  function place(
    element: HTMLElement,
    container: HTMLElement,
    before: Node | null = null,
  ): boolean {
    if (element.parentElement === container && element.nextSibling === before) return true;
    const stateful = container as HTMLElement & {
      moveBefore?: (node: Node, before: Node | null) => void;
    };
    if (element.isConnected && container.isConnected && typeof stateful.moveBefore === 'function') {
      stateful.moveBefore(element, before);
      return true;
    }
    if (containsComposition(element)) return false;
    const focused = document.activeElement,
      restore =
        focused instanceof HTMLElement && (element === focused || element.contains(focused));
    const selection =
      restore && (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
        ? {
            start: focused.selectionStart,
            end: focused.selectionEnd,
            direction: focused.selectionDirection,
          }
        : undefined;
    moving = true;
    try {
      container.insertBefore(element, before);
      if (restore) {
        focused.focus({ preventScroll: true });
        if (
          selection &&
          selection.start !== null &&
          selection.end !== null &&
          (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
        )
          focused.setSelectionRange(
            selection.start,
            selection.end,
            selection.direction ?? undefined,
          );
      }
    } finally {
      moving = false;
    }
    return true;
  }
  function field(id: string): Editor {
    let editor = fields.get(id);
    if (!editor) {
      const element = inputUsed ? document.createElement('input') : input;
      inputUsed = true;
      if (element !== input) parent!.appendChild(element);
      element.style.cssText =
        'position:absolute;display:none;pointer-events:none;opacity:0;color:transparent;caret-color:transparent;background:transparent;border:0;outline:none;box-shadow:none;resize:none;appearance:none;overflow:hidden;forced-color-adjust:none;font-size:16px;box-sizing:border-box';
      editor = { element, composing: false, used: false };
      fields.set(id, editor);
    }
    return editor;
  }
  function applyEditingMetadata(editor: Editor, metadata: EditingMetadata): void {
    editor.metadata = metadata;
    const element = editor.element;
    const node = currentNode(element);
    applyLanguage(
      element,
      node?.locale ?? metadata.locale,
      node?.textDirection ?? metadata.textDirection,
    );
    if (!node) {
      if (metadata.label) element.setAttribute('aria-label', metadata.label);
      else element.removeAttribute('aria-label');
    }
  }
  const editing: EditingHost = {
    focusedGeometryOnly: true,
    capabilities: {
      indexUnit: 'utf16',
      composing: 'unavailable',
      selectionDirection: 'observed',
      geometry: 'unavailable',
    },
    bind(owner, initial, changed, options) {
      if (closed || !sameOwner(owner, initial.session))
        throw new Error('DOM editing owner/session mismatch');
      const configuration = freezeEditingConfiguration(options?.configuration);
      const prepareContextMenu = options?.prepareContextMenu;
      const domSelection = options?.preferDomSelection === true;
      const browserMenu =
        browserMenuHost &&
        options?.preferBrowserContextMenu === true &&
        prepareContextMenu !== undefined;
      const nativeTextMenu = !!(
        nativeContextMenuEnabled &&
        readViewport &&
        (browserMenu ||
          (domSelection && (prepareContextMenu || options?.canStartNativeTouchSelection)))
      );
      const policyAllowsSelection = () =>
        options?.preferDomSelection === true && nativeContextMenuEnabled?.() === true;
      const policyAllowsBrowserMenu = () =>
        browserMenu &&
        options?.preferBrowserContextMenu === true &&
        nativeContextMenuEnabled?.() === true;
      const canStartTouchSelection =
        nativeTextMenu && domSelection ? options?.canStartNativeTouchSelection : undefined;
      const allowsNativeMenu = () =>
        nativeTextMenu && (policyAllowsSelection() || policyAllowsBrowserMenu());
      if (configuration.obscureText && /[\r\n]/.test(initial.text))
        throw new Error('Browser password editors cannot represent CR/LF');
      const editor = field(options?.id ?? 'editor');
      if (editor.binding) throw new Error('DOM editing session already bound');
      editorPublicationDirty = true;
      // Android keyboards can move the caret while a word is still composing.
      // Keep that edit and the caret in the same native text control.
      if (
        os !== 'android' &&
        (accessibilityEnabled || !options?.readPresentation) &&
        !nativeTextMenu &&
        readViewport &&
        hasBrowserEditContext(window) &&
        !configuration.obscureText &&
        !configuration.autofillHints?.length
      ) {
        const previous = editor.element;
        cursor?.remove(previous);
        const connection = createBrowserEditContext({
          document,
          owner,
          initial,
          options: { ...options, id: options?.id ?? 'editor', configuration },
          viewport: readViewport,
          accessibilityEnabled,
          moving: () => moving,
          changed: (value) => {
            editor.composing = connection.composing;
            editor.value = value;
            changed(value);
          },
        });
        const element = connection.element;
        if (!accessibilityEnabled) element.setAttribute('aria-hidden', 'true');
        parent!.appendChild(element);
        if (previous !== input) previous.remove();
        else previous.style.display = 'none';
        editor.element = element;
        editor.used = true;
        editor.configuration = configuration;
        editor.value = initial;
        const port = connection.binding,
          binding: EditingBinding = {
            get isComposing() {
              return connection.composing;
            },
            read: () => port.read(),
            replace: (value) => port.replace(value),
            replaceComposing: (value) => port.replaceComposing!(value),
            updateGeometry: (geometry) => port.updateGeometry!(geometry),
            updateGeometryFrom: (read) => port.updateGeometryFrom!(read),
            updateMetadata(metadata) {
              if (editor.binding === binding) applyEditingMetadata(editor, metadata);
            },
            focus: () => port.focus(),
            blur: () => port.blur(),
            dispose() {
              if (editor.binding !== binding) return;
              port.dispose();
              editorPublicationDirty = true;
              delete editor.binding;
              delete editor.metadata;
              delete editor.value;
              editor.composing = false;
            },
          };
        editor.binding = binding;
        return binding;
      }
      const textarea =
        configuration.multiline || (!configuration.obscureText && hasLineBreak(initial.text));
      if (editor.used || textarea !== editor.element instanceof HTMLTextAreaElement) {
        const previous = editor.element;
        cursor?.remove(previous);
        const next = textarea
          ? document.createElement('textarea')
          : document.createElement('input');
        next.style.cssText = previous.style.cssText;
        next.style.display = 'none';
        parent!.appendChild(next);
        if (previous !== input) previous.remove();
        else previous.style.display = 'none';
        editor.element = next;
      }
      editor.used = true;
      editor.configuration = configuration;
      editor.element.dataset.urivfInputCarrier = 'true';
      const control = editor.element;
      if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement))
        throw new Error('Native input carrier is unavailable');
      let element: HTMLInputElement | HTMLTextAreaElement = control;
      Object.assign(element.style, inputCarrierStyle);
      if (nativeTextMenu) element.style.pointerEvents = 'auto';
      // Needed in every selection mode: the keyboard moves the caret through this control.
      const nativeCaretHitTest = isIOS && !configuration.readOnly;
      let previousPolicy = policyAllowsSelection();
      const updateUserSelect = (allowDomSelection: boolean) => {
        // WebKit paints the focused read-only control's range even at opacity zero.
        const userSelect =
          isIOS && configuration.readOnly && !(canStartTouchSelection && allowDomSelection)
            ? 'none'
            : 'text';
        element.style.setProperty('user-select', userSelect);
        element.style.setProperty('-webkit-user-select', userSelect);
      };
      updateUserSelect(previousPolicy);
      element.style.setProperty(
        '-webkit-touch-callout',
        nativeCaretHitTest && !canStartTouchSelection ? 'none' : 'default',
      );
      if (canStartTouchSelection) {
        // WebKit checks visibility before sending the first touch to the page.
        // Keep the text transparent, but give the native control a visible box.
        element.style.opacity = '1';
        element.style.padding = '0';
        element.style.margin = '0';
        element.style.caretColor = 'Highlight';
      }
      if (nativeCaretHitTest || nativeTextMenu) {
        element.style.touchAction = canStartTouchSelection ? 'manipulation' : 'none';
        element.style.setProperty('-webkit-tap-highlight-color', 'transparent');
      }
      if (!accessibilityEnabled) element.setAttribute('aria-hidden', 'true');
      else element.removeAttribute('aria-hidden');
      editor.value = freezeEditing(initial);
      editor.changed = changed;
      if (element instanceof HTMLInputElement)
        element.type = configuration.obscureText ? 'password' : 'text';
      else element.wrap = configuration.multiline ? 'soft' : 'off';
      element.readOnly = configuration.readOnly;
      element.maxLength = editingLimits.units;
      element.inputMode = (
        {
          text: 'text',
          number: 'numeric',
          decimal: 'decimal',
          phone: 'tel',
          email: 'email',
          url: 'url',
          datetime: 'text',
        } as const
      )[configuration.keyboardType];
      element.autocapitalize = configuration.capitalization;
      element.spellcheck = configuration.enableSuggestions && configuration.autocorrect;
      element.setAttribute('autocorrect', configuration.autocorrect ? 'on' : 'off');
      element.setAttribute(
        'autocomplete',
        !configuration.readOnly && configuration.autofillHints
          ? (configuration.autofillSection
              ? 'section-' + configuration.autofillSection + ' '
              : '') + configuration.autofillHints[0]!
          : 'off',
      );
      // Changing the carrier's type can reset selection. Initialize it once
      // after the input attributes have been applied.
      element.value = initial.text;
      setSelection(element, initial);
      element.enterKeyHint = options?.action ?? (configuration.multiline ? 'enter' : 'done');
      let alive = true,
        canceling = false,
        pendingReplacement: TextEditingValue | undefined,
        restoreAfterCancellation = false;
      const current = () => {
        if (!alive || closed || !editor.value) throw new Error('DOM editor session closed');
        return editor.value;
      };
      const admitsInput = () =>
        alive && !closed && options?.readInputState?.().enabled !== false && alive && !closed;
      const syncPaintedSelection = () => {
        if (!canStartTouchSelection || !options?.setDomPaintedSelection) return;
        const start = element.selectionStart,
          end = element.selectionEnd;
        const visible =
          document.activeElement === element &&
          policyAllowsSelection() &&
          element.style.display !== 'none' &&
          element.style.opacity === '1';
        options.setDomPaintedSelection(
          visible && start !== null && end !== null && start !== end
            ? { anchor: start, focus: end }
            : null,
        );
      };
      const observe = (force = false) => {
        if (!alive || closed || (!canceling && !admitsInput())) return;
        const value = current();
        if (configuration.readOnly && element.value !== value.text) {
          element.value = value.text;
          setSelection(element, value);
          return;
        }
        const start = element.selectionStart ?? 0,
          end = element.selectionEnd ?? start,
          selection =
            element.selectionDirection === 'backward'
              ? { anchor: end, focus: start }
              : { anchor: start, focus: end };
        syncPaintedSelection();
        if (
          !force &&
          element.value === value.text &&
          selection.anchor === value.selection.anchor &&
          selection.focus === value.selection.focus
        )
          return;
        editor.value = freezeEditing({
          ...value,
          text: element.value,
          selection,
          composing: editor.composing ? { status: 'unavailable' } : { status: 'none' },
          revision: value.revision + 1,
          source: 'native',
        });
        if (!canceling) editor.changed?.(editor.value);
      };
      const start = () => {
          if (!admitsInput()) return;
          editor.composing = true;
          element.dataset.urivfComposing = 'true';
          observe(true);
        },
        end = () => {
          editor.composing = false;
          delete element.dataset.urivfComposing;
          observe(true);
          if (pendingReplacement)
            queueMicrotask(() => {
              if (!alive || closed || !canceling || editor.composing) return;
              const pending = pendingReplacement,
                restore = restoreAfterCancellation;
              pendingReplacement = undefined;
              restoreAfterCancellation = false;
              canceling = false;
              if (pending) replace({ ...pending, revision: current().revision });
              if (restore && admitsInput()) element.focus({ preventScroll: true });
            });
        };
      const submit: EventListener = (event) => {
        const key = event as KeyboardEvent;
        if (!admitsInput() || event.defaultPrevented || key.isComposing || editor.composing) return;
        if ((key.ctrlKey || key.metaKey) && !key.altKey) {
          const letter = key.key.toLowerCase(),
            command =
              letter === 'z'
                ? key.shiftKey
                  ? options?.onRedo
                  : options?.onUndo
                : letter === 'y'
                  ? options?.onRedo
                  : undefined;
          if (command) {
            event.preventDefault();
            command();
            return;
          }
        }
        if (key.key === 'Enter' && !key.repeat) {
          if (
            configuration.multiline &&
            (options?.action ?? 'enter') === 'enter' &&
            !key.ctrlKey &&
            !key.metaKey
          )
            return;
          observe();
          if (!admitsInput()) return;
          event.preventDefault();
          options?.onAction?.(current());
        }
      };
      const contextMenu: EventListener = (event) => {
        if (event.defaultPrevented) return;
        if (canStartTouchSelection) {
          if (!policyAllowsSelection() || !admitsInput()) event.preventDefault();
          return;
        }
        if (
          !allowsNativeMenu() ||
          !admitsInput() ||
          editor.composing ||
          !(event instanceof MouseEvent) ||
          ('pointerType' in event && event.pointerType === 'touch')
        ) {
          event.preventDefault();
          return;
        }
        let position: { x: number; y: number } | null = null;
        if (isContextMenuClick(event, os === 'macOS')) {
          const { bounds, width, height } = readViewport!();
          if (!bounds.width || !bounds.height) {
            event.preventDefault();
            return;
          }
          position = {
            x: ((event.clientX - bounds.x) * width) / bounds.width,
            y: ((event.clientY - bounds.y) * height) / bounds.height,
          };
        }
        if (!prepareContextMenu?.(position) || !admitsInput()) {
          event.preventDefault();
          return;
        }
        const value = options?.readValue?.();
        if (value && value.text !== element.value) {
          event.preventDefault();
          return;
        }
        element.focus({ preventScroll: true });
        if (value) setSelection(element, value);
      };
      const listeners: [string, EventListener, AddEventListenerOptions?][] = [
        ['input', () => observe()],
        ['select', () => observe()],
        [
          'scroll',
          () => {
            if (nativeTextMenu && policyAllowsSelection() && document.activeElement === element)
              options?.scrollChanged?.({ x: element.scrollLeft, y: element.scrollTop });
          },
        ],
        ['keydown', submit],
        ['keyup', () => observe()],
        ['mouseup', () => observe()],
        ['compositionstart', start],
        ['compositionend', end],
        [
          'focus',
          () => {
            // WebKit locates the floating cursor by hit-testing the focused control.
            if (nativeCaretHitTest) element.style.pointerEvents = 'auto';
            if (canStartTouchSelection && policyAllowsSelection()) setTouchSelectionEditor(element);
            syncPaintedSelection();
            if (!moving && !canceling && admitsInput()) options?.focusChanged?.(true);
          },
        ],
        [
          'blur',
          () => {
            if (element === touchSelectionEditor) setTouchSelectionEditor(null);
            if (canStartTouchSelection) options?.setDomPaintedSelection?.(null);
            if (canStartTouchSelection) element.style.opacity = '1';
            if (nativeCaretHitTest && !nativeTextMenu) {
              element.style.pointerEvents = 'none';
              // Safari zooms the page when a control with smaller text gains focus.
              element.style.fontSize = inputCarrierStyle.fontSize;
            }
            if (!moving && !canceling) options?.focusChanged?.(false);
          },
        ],
      ];
      // Only a live hit on an eligible iOS editor gets WebKit's default touch behavior.
      if (nativeCaretHitTest || nativeTextMenu)
        listeners.push([
          'touchstart',
          (event) => {
            if (!policyAllowsSelection() || element !== touchSelectionEditor)
              event.preventDefault();
          },
          { passive: false },
        ]);
      if (canStartTouchSelection) touchSelectionEditors.set(element, options!);
      if (nativeTextMenu) {
        listeners.push(['contextmenu', contextMenu]);
        nativeContextMenuTargets.set(element, allowsNativeMenu);
      }
      for (const [name, listener, options] of listeners)
        element.addEventListener(name, listener, options);
      // WebKit can report caret-only motion on the control or on its document.
      const observeSelection = () => observe();
      nativeSelectionObservers.set(element, observeSelection);
      function admitText(text: string): boolean {
        if (!hasLineBreak(text)) return false;
        if (configuration.obscureText) {
          if (/[\r\n]/.test(text))
            throw new Error('Browser password editors cannot represent CR/LF');
          return false;
        }
        if (element instanceof HTMLTextAreaElement) return false;
        const previous = element,
          next = document.createElement('textarea'),
          focused = document.activeElement === previous;
        for (const attribute of Array.from(previous.attributes))
          if (attribute.name !== 'type') next.setAttribute(attribute.name, attribute.value);
        next.wrap = 'off';
        next.style.pointerEvents = nativeTextMenu ? 'auto' : 'none';
        Object.assign(next, {
          onkeydown: previous.onkeydown,
          onpointerdown: previous.onpointerdown,
          onpointermove: previous.onpointermove,
          onpointerup: previous.onpointerup,
          onpointercancel: previous.onpointercancel,
          onpointerleave: previous.onpointerleave,
        });
        for (const [name, listener] of listeners) previous.removeEventListener(name, listener);
        nativeSelectionObservers.delete(previous);
        if (canStartTouchSelection) {
          touchSelectionEditors.delete(previous);
          touchSelectionEditors.set(next, options!);
          if (touchSelectionEditor === previous) setTouchSelectionEditor(next);
        }
        if (nativeContextMenuTargets.delete(previous))
          nativeContextMenuTargets.set(next, allowsNativeMenu);
        cursor?.remove(previous);
        previous.parentElement!.insertBefore(next, previous);
        if (previous !== input) previous.remove();
        else previous.style.display = 'none';
        element = next;
        editor.element = next;
        // The textarea inherits the published attributes and event properties
        // above. Transfer their lookup while the editor keeps its session.
        if (publishedElements.delete(previous)) {
          publishedElements.add(next);
          controlIds.set(next, options?.id ?? 'editor');
          const bounds = localBounds.get(previous);
          if (bounds) localBounds.set(next, bounds);
          cursor?.add(next);
        }
        for (const [name, listener, options] of listeners)
          next.addEventListener(name, listener, options);
        nativeSelectionObservers.set(next, observeSelection);
        return focused;
      }
      function replace(next: TextEditingValue): void {
        const value = current(),
          snapshot = freezeEditing(next);
        if (!sameOwner(snapshot.session, owner) || snapshot.revision !== value.revision)
          throw new Error('Stale DOM editing revision');
        if (editor.composing) {
          if (
            canceling ||
            snapshot.text !== value.text ||
            JSON.stringify(snapshot.composing) !== JSON.stringify(value.composing)
          )
            throw new Error('Native composition active;replacement rejected');
          setSelection(element, snapshot);
          editor.value = freezeEditing({
            ...snapshot,
            revision: value.revision + 1,
            source: 'programmatic',
          });
          editor.changed?.(editor.value);
          return;
        }
        const focused = admitText(snapshot.text);
        if (element.value !== snapshot.text) element.value = snapshot.text;
        setSelection(element, snapshot);
        if (focused && admitsInput()) {
          moving = true;
          try {
            element.focus({ preventScroll: true });
          } finally {
            moving = false;
          }
        }
        editor.value = freezeEditing({
          ...snapshot,
          revision: value.revision + 1,
          source: 'programmatic',
        });
        editor.changed?.(editor.value);
      }
      const baseline = new EditorBaseline();
      const refresh = () => {
        if (!alive || !options?.readPresentation) return;
        const enabled = policyAllowsSelection();
        if (previousPolicy !== enabled) {
          previousPolicy = enabled;
          updateUserSelect(enabled);
          if (!enabled && touchSelectionEditor === element) setTouchSelectionEditor(null);
          options.selectionPolicyChanged?.();
        }
        const presentation = options.readPresentation();
        const interactive = !!(presentation && canStartTouchSelection && enabled);
        // The floating cursor also needs the painted text's metrics to find a position.
        const floatingCursor =
          !!presentation && nativeCaretHitTest && document.activeElement === element;
        const acceptsPointer = interactive || policyAllowsBrowserMenu() || floatingCursor;
        element.style.pointerEvents = acceptsPointer ? 'auto' : 'none';
        element.style.opacity = interactive ? '1' : '0';
        if (!element.isConnected && parent!.isConnected) place(element, parent!);
        if (!presentation || !element.parentElement) {
          element.style.display = 'none';
          syncPaintedSelection();
          return;
        }
        const { bounds, visible, width, height, style, scroll, textTop, lines } = presentation;
        if (visible.width <= 0 || visible.height <= 0 || width <= 0 || height <= 0) {
          element.style.pointerEvents = 'none';
          element.style.clipPath = 'inset(100%)';
          if (canStartTouchSelection) options?.setDomPaintedSelection?.(null);
          return;
        }
        const scaleX = bounds.width / width,
          scaleY = bounds.height / height;
        let editorBounds = bounds;
        if (style && acceptsPointer) {
          const multiline = element instanceof HTMLTextAreaElement;
          const firstLine = lines?.[0];
          // A textarea has one CSS line height. Fit the advance of the shaped
          // paragraph so a metric difference cannot accumulate on every line.
          const lineHeight =
            multiline && lines && lines.length > 1
              ? (lines.at(-1)!.baseline - lines[0]!.baseline) / (lines.length - 1)
              : style.lineHeight;
          setSelectionColors(element, style.selectionColor, style.color);
          Object.assign(element.style, {
            fontFamily: [
              ...style.fontFamilies.map((f) => window.CSS.escape(f)),
              'var(--urivf-selection-fallback, sans-serif)',
            ].join(', '),
            fontSize: style.fontSize + 'px',
            fontWeight: String(style.fontWeight),
            fontSynthesis: 'none',
            fontVariationSettings: (style.fontVariations?.some((v) => v.axis === 'wght')
              ? []
              : ['"wght" ' + style.fontWeight]
            )
              .concat((style.fontVariations ?? []).map((v) => '"' + v.axis + '" ' + v.value))
              .join(','),
            fontFeatureSettings:
              style.fontFeatures?.map((f) => '"' + f.name + '" ' + f.value).join(',') || 'normal',
            fontStyle: style.fontStyle,
            letterSpacing: style.letterSpacing + 'px',
            wordSpacing: style.wordSpacing + 'px',
            lineHeight: lineHeight + 'px',
            textAlign: style.textAlign,
            direction: style.textDirection,
            caretColor: cssColor(style.cursorColor),
          });
          const shift = firstLine
            ? textTop +
              firstLine.baseline -
              baseline.read(element, firstLine.end, height, fontRevision)
            : multiline
              ? textTop
              : 0;
          // A single-line control centers its content between its two paddings.
          element.style.paddingTop = Math.max(0, multiline ? shift : 2 * shift) + 'px';
          element.style.paddingBottom = (multiline ? 0 : Math.max(0, -2 * shift)) + 'px';
          if (multiline && shift < 0)
            editorBounds = {
              ...bounds,
              y: bounds.y + shift * scaleY,
              height: bounds.height - shift * scaleY,
            };
        }
        applyGeometry(
          {
            role: 'text-field',
            bounds: visible,
            editorGeometry: { bounds: editorBounds, scaleX, scaleY },
          } as SemanticsNode,
          element,
          true,
        );
        if (style && acceptsPointer) {
          if (Math.abs(element.scrollLeft - scroll.x) > 1) element.scrollLeft = scroll.x;
          if (Math.abs(element.scrollTop - scroll.y) > 1) element.scrollTop = scroll.y;
        }
        syncPaintedSelection();
      };
      editor.refresh = refresh;
      const binding: EditingBinding = {
        get isComposing() {
          return editor.composing;
        },
        get nativeContextMenuEnabled() {
          return allowsNativeMenu();
        },
        get nativeTouchSelectionActive() {
          return !!canStartTouchSelection && policyAllowsSelection();
        },
        read: current,
        replace,
        replaceComposing(next) {
          const value = current(),
            snapshot = freezeEditing(next);
          if (
            !sameOwner(snapshot.session, owner) ||
            snapshot.revision !== value.revision ||
            snapshot.composing.status !== 'none'
          )
            throw new Error('Stale/invalid DOM composition replacement');
          if (canceling) {
            pendingReplacement = snapshot;
            return;
          }
          if (!editor.composing) {
            replace(snapshot);
            return;
          }
          pendingReplacement = snapshot;
          canceling = true;
          restoreAfterCancellation = document.activeElement === element;
          element.blur();
        },
        focus() {
          current();
          if (
            admitsInput() &&
            (element !== touchSelectionEditor || document.activeElement !== element)
          )
            element.focus({ preventScroll: true });
        },
        blur() {
          current();
          element.blur();
        },
        updateMetadata(metadata) {
          if (alive) applyEditingMetadata(editor, metadata);
        },
        dispose() {
          if (!alive) return;
          if (canStartTouchSelection) options?.setDomPaintedSelection?.(null);
          alive = false;
          canceling = false;
          pendingReplacement = undefined;
          restoreAfterCancellation = false;
          for (const [name, listener] of listeners) element.removeEventListener(name, listener);
          nativeSelectionObservers.delete(element);
          touchSelectionEditors.delete(element);
          if (element === touchSelectionEditor) setTouchSelectionEditor(null);
          nativeContextMenuTargets.delete(element);
          delete editor.binding;
          delete editor.refresh;
          delete editor.metadata;
          delete editor.value;
          delete editor.changed;
          editor.composing = false;
          delete element.dataset.urivfComposing;
          element.style.pointerEvents = 'none';
          element.value = '';
          element.style.display = 'none';
          if (element !== input) element.remove();
          if (fields.get(options?.id ?? 'editor') === editor)
            fields.delete(options?.id ?? 'editor');
          editorPublicationDirty = true;
        },
      };
      editor.binding = binding;
      return binding;
    },
    dispose() {
      for (const editor of fields.values()) editor.binding?.dispose();
    },
  };
  function applyGeometry(node: SemanticsNode, element: HTMLElement, retained: boolean) {
    const origin = originOf(element.parentElement!),
      x = finite(node.bounds.x - origin.x, 'text x'),
      y = finite(node.bounds.y - origin.y, 'text y'),
      { width, height } = node.bounds,
      previous = retained ? localBounds.get(element) : undefined,
      style = element.style;
    let writes = 0;
    const set = (
      key:
        | 'position'
        | 'display'
        | 'left'
        | 'top'
        | 'width'
        | 'height'
        | 'transformOrigin'
        | 'transform'
        | 'clipPath',
      value: string,
    ) => {
      if (style[key] !== value) {
        style[key] = value;
        writes++;
      }
    };
    // The editing service may hide a control when it closes its own session.
    if (!previous || node.role === 'text-field') {
      set('position', 'absolute');
      set('display', 'block');
    }
    const nativeEditor =
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
    if (node.editorGeometry && nativeEditor) {
      const { bounds: full, scaleX, scaleY } = node.editorGeometry;
      const fullX = full.x - origin.x,
        fullY = full.y - origin.y,
        top = Math.max(0, y - fullY) / scaleY,
        left = Math.max(0, x - fullX) / scaleX,
        right = Math.max(0, fullX + full.width - x - width) / scaleX,
        bottom = Math.max(0, fullY + full.height - y - height) / scaleY;
      set('left', fullX + 'px');
      set('top', fullY + 'px');
      set('width', full.width / scaleX + 'px');
      set('height', full.height / scaleY + 'px');
      set('transformOrigin', '0px 0px');
      set('transform', `scale(${scaleX}, ${scaleY})`);
      set('clipPath', `inset(${top}px ${right}px ${bottom}px ${left}px)`);
    } else {
      if (nativeEditor || previous?.x !== x) set('left', x + 'px');
      if (nativeEditor || previous?.y !== y) set('top', y + 'px');
      if (nativeEditor || previous?.width !== width) set('width', width + 'px');
      if (nativeEditor || previous?.height !== height) set('height', height + 'px');
      if (nativeEditor) {
        set('transform', '');
        set('transformOrigin', '');
        set('clipPath', '');
      }
    }
    if (
      previous?.x !== x ||
      previous?.y !== y ||
      previous?.width !== width ||
      previous?.height !== height
    )
      localBounds.set(element, { x, y, width, height });
    return writes;
  }

  function applyContent(node: SemanticsNode, element: HTMLElement) {
    const editContext = element.dataset.urivfEditContext === 'true',
      nativeEditor = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
    if (node.platformViewId !== undefined) {
      element.setAttribute('role', 'group');
      element.removeAttribute('tabindex');
      if (!platformViews) element.setAttribute('aria-hidden', 'true');
    } else if (node.role !== 'text-field' && node.role !== 'button') {
      element.setAttribute(
        'role',
        node.isSlider
          ? 'slider'
          : ((node.sourceRole === undefined ? undefined : sourceDomRoles.get(node.sourceRole)) ??
              node.checkable ??
              passiveDomRoles[node.role] ??
              'group'),
      );
      element.tabIndex = node.focusable === true || node.role === 'list' ? 0 : -1;
      element.removeAttribute('aria-owns');
      element.removeAttribute('aria-hidden');
    }
    const metadata = node.role === 'text-field' ? fields.get(node.id)?.metadata : undefined;
    applyLanguage(
      element,
      node.locale ?? metadata?.locale,
      node.textDirection ?? metadata?.textDirection,
    );
    label(node, element);
    if (nativeEditor || element instanceof HTMLButtonElement) element.disabled = !node.enabled;
    if (editContext || nativeEditor) {
      element.tabIndex = node.focusable === false ? -1 : 0;
      if (node.focusable === false && document.activeElement === element) element.blur();
    }
    if (node.selected !== undefined) element.setAttribute('aria-selected', String(node.selected));
    else element.removeAttribute('aria-selected');
    if (node.checkedMixed === true) element.setAttribute('aria-checked', 'mixed');
    else if (node.checked !== undefined) element.setAttribute('aria-checked', String(node.checked));
    else element.removeAttribute('aria-checked');
    if (!node.obscured && node.value !== undefined)
      element.setAttribute('aria-valuetext', node.value);
    else element.removeAttribute('aria-valuetext');
    if (node.isSlider || node.checkable || node.sourceRole === SemanticsRole.tab || editContext)
      element.setAttribute('aria-disabled', String(!node.enabled));
    else element.removeAttribute('aria-disabled');
    const progress = node.sourceRole === SemanticsRole.progressBar,
      loading = node.sourceRole === SemanticsRole.loadingSpinner;
    for (const [attribute, value] of [
      ['aria-valuemin', node.minValue],
      ['aria-valuemax', node.maxValue],
      ['aria-valuenow', node.value],
    ] as const) {
      if (progress && value !== undefined && value.trim() !== '' && Number.isFinite(Number(value)))
        element.setAttribute(attribute, value);
      else element.removeAttribute(attribute);
    }
    if (node.isSlider && node.numericRange) {
      element.setAttribute('aria-valuemin', String(node.numericRange.min));
      element.setAttribute('aria-valuemax', String(node.numericRange.max));
      element.setAttribute('aria-valuenow', String(node.numericRange.value));
    }
    if (loading) element.setAttribute('aria-busy', 'true');
    else element.removeAttribute('aria-busy');
    // Some adjustable nodes have DOM focus without a corresponding Core focus action.
    if (node.isSlider && node.enabled && !node.actions?.focus)
      semanticsAdjustmentTargets.add(element);
    else semanticsAdjustmentTargets.delete(element);
  }

  function currentNode(element: HTMLElement): SemanticsNode | undefined {
    if (closed || !bound || !publishedElements.has(element)) return;
    const id = controlIds.get(element);
    return id === undefined ? undefined : publishedNodes.get(id);
  }
  const click = (event: MouseEvent) => {
    const element = event.currentTarget as HTMLElement,
      node = currentNode(element);
    if (!node || !ownsSemanticEvent(element, event)) return;
    event.stopPropagation();
    performAction(node, 'activate', () => {
      // A screen reader can activate a DOM control without giving it input focus.
      semanticActivator = node.id;
      (node.actions?.activate ?? node.activate)?.();
    });
  };
  const keydown = (event: KeyboardEvent) => {
    const element = event.currentTarget as HTMLElement,
      node = currentNode(element);
    if (!node?.enabled || event.defaultPrevented) return;
    if (node.isSlider && isArrowKey(event.key)) {
      const increase =
          event.key === 'ArrowUp' ||
          event.key === (node.textDirection === 'rtl' ? 'ArrowLeft' : 'ArrowRight'),
        type = increase ? 'increase' : 'decrease',
        action = node.actions?.[type];
      if (action || semanticsAdjustmentTargets.has(element)) {
        event.preventDefault();
        if (action) performAction(node, type, action);
        return;
      }
    }
    if (
      event.key === 'ArrowDown' ||
      event.key === 'PageDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'PageUp'
    ) {
      const type =
          event.key === 'ArrowDown' || event.key === 'PageDown'
            ? 'scroll-forward'
            : 'scroll-backward',
        action = node.actions?.[type];
      if (action) {
        event.preventDefault();
        performAction(node, type, action);
      }
    }
  };
  const focus = (event: FocusEvent) => {
    if (moving) return;
    const node = currentNode(event.currentTarget as HTMLElement);
    if (node?.actions?.focus) performAction(node, 'focus', node.actions.focus);
  };
  const semanticPointer =
    (kind: 'down' | 'move' | 'up' | 'cancel' | 'leave') => (event: PointerEvent) => {
      const element = event.currentTarget as HTMLElement;
      if (
        event.target !== element ||
        nativeSelectionObservers.has(element) ||
        !currentNode(element)?.enabled ||
        !inputObserver?.observePointer
      )
        return;
      const rect = parent!.getBoundingClientRect();
      inputObserver.observePointer({
        kind: kind === 'move' && event.buttons === 0 ? 'hover' : kind,
        pointer: event.pointerId,
        device:
          event.pointerType === 'mouse' ||
          event.pointerType === 'touch' ||
          event.pointerType === 'pen'
            ? event.pointerType
            : 'unknown',
        buttons: event.buttons,
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        timestamp: event.timeStamp,
      });
    };
  const pointerDown = semanticPointer('down'),
    pointerMove = semanticPointer('move'),
    pointerUp = semanticPointer('up'),
    pointerCancel = semanticPointer('cancel'),
    pointerLeave = semanticPointer('leave');

  function publish(tree: readonly SemanticsNode[], revision?: SemanticsRevision) {
    if (closed) throw new Error('DOM semantics closed');
    const tabOrigin = pendingTabOrigin;
    pendingTabOrigin = undefined;
    // The input service can replace an editor element between publications.
    if (tree === publishedTree && !editorPublicationDirty) {
      publishedRevision = revision;
      return 0;
    }
    const roots = freezeSemantics(tree);
    let tabTarget: HTMLElement | undefined;
    publishedTree = undefined;
    const previousNodes = publishedNodes,
      previousElements = publishedElements;
    const activeBefore = document.activeElement;
    const activeId =
      activeBefore instanceof HTMLButtonElement && previousElements.has(activeBefore)
        ? controlIds.get(activeBefore)
        : undefined;
    const opener = semanticActivator ?? activeId;
    semanticActivator = undefined;
    publishedNodes = new Map();
    let dialog: string | undefined;
    for (const node of flattenSemantics(roots)) {
      publishedNodes.set(node.id, node);
      if (node.sourceRole === SemanticsRole.dialog || node.sourceRole === SemanticsRole.alertDialog)
        dialog = node.id;
    }
    let returnTo: string | undefined;
    if (dialog !== dialogs.at(-1)?.id) {
      const index = dialogs.findIndex((entry) => entry.id === dialog);
      if (dialog === undefined || index >= 0) {
        returnTo = dialogs[index + 1]?.returnTo;
        dialogs.length = index + 1;
      } else {
        dialogs.push({ id: dialog, returnTo: opener });
      }
    }
    publishedElements = new Set();
    for (const [id, editor] of fields)
      if (publishedNodes.get(id)?.role !== 'text-field') {
        cursor?.remove(editor.element);
        editor.element.style.display = 'none';
        editor.element.onkeydown = null;
        if (editor.binding && editor.refresh && editor.element.parentElement !== parent)
          place(editor.element, parent!);
        if (!editor.binding) {
          if (editor.element !== input) editor.element.remove();
          fields.delete(id);
        }
      }
    for (const [id, element] of buttons)
      if (publishedNodes.get(id)?.role !== 'button') {
        cursor?.remove(element);
        element.onclick = null;
        element.onkeydown = null;
        element.remove();
        buttons.delete(id);
      }
    const order = new Map<HTMLElement, HTMLElement[]>();
    const tabOrder: { element: HTMLElement; platformViewId?: number }[] = [];
    let writes = 0;
    const publishNode = (node: SemanticsNode, container: HTMLElement) => {
      let element: HTMLElement;
      if (node.role === 'text-field') element = field(node.id).element;
      else if (node.role === 'button') {
        let control = buttons.get(node.id);
        if (!control) {
          control = buttonUsed ? document.createElement('button') : button;
          buttonUsed = true;
          control.style.cssText =
            'position:absolute;background:transparent;color:transparent;border:0;pointer-events:none';
          buttons.set(node.id, control);
        }
        element = control;
      } else {
        let control = passive.get(node.id);
        if (!control) {
          control = document.createElement('div');
          control.style.cssText = 'position:absolute;pointer-events:none';
          passive.set(node.id, control);
        }
        element = control;
      }
      if (element.parentElement !== container) place(element, container);
      const retained = previousElements.has(element),
        previous = retained ? previousNodes.get(node.id) : undefined;
      writes += applyGeometry(node, element, retained);
      if (!previous || !sameContent(previous, node)) applyContent(node, element);
      if (touchSelectionEditors.has(element) && previous?.enabled !== node.enabled)
        element.style.pointerEvents = node.enabled ? 'auto' : 'none';
      if (
        tabOrigin &&
        element !== tabOrigin &&
        node.focused &&
        !previous?.focused &&
        node.enabled &&
        element.tabIndex >= 0 &&
        node.role !== 'text-field' &&
        node.platformViewId === undefined
      )
        tabTarget = element;
      if (platformViews)
        tabOrder.push(
          node.platformViewId === undefined
            ? { element }
            : { element, platformViewId: node.platformViewId },
        );
      if (!retained) {
        controlIds.set(element, node.id);
        if (node.role === 'button') element.onclick = click;
        element.onkeydown = keydown;
        // Native text-field focus remains owned by the editing service.
        if (node.role !== 'text-field') element.onfocus = focus;
        element.onpointerdown = pointerDown;
        element.onpointermove = pointerMove;
        element.onpointerup = pointerUp;
        element.onpointercancel = pointerCancel;
        element.onpointerleave = pointerLeave;
        cursor?.add(element);
      }
      publishedElements.add(element);
      const actualParent = element.parentElement!,
        siblings = order.get(actualParent);
      if (siblings) siblings.push(element);
      else order.set(actualParent, [element]);
      node.children?.forEach((child) => publishNode(child, element));
    };
    roots.forEach((node) => publishNode(node, parent!));
    // Reorder siblings around the focused editor instead of removing/reinserting its DOM subtree.
    const focused = document.activeElement;
    for (const [container, siblings] of order) {
      let anchor: Node | null = null;
      for (let index = siblings.length - 1; index >= 0; index--) {
        const element = siblings[index]!;
        if (element !== focused && !element.contains(focused) && element.nextSibling !== anchor)
          place(element, container, anchor);
        anchor = element;
      }
    }
    // A stable node id can gain a native control as it enters the viewport.
    // Retire the previous group after its descendants have been published.
    for (const [id, element] of passive)
      if (!publishedElements.has(element)) {
        cursor?.remove(element);
        element.onkeydown = null;
        for (const attribute of [
          'role',
          'aria-label',
          'aria-description',
          'aria-owns',
          'aria-hidden',
          'tabindex',
        ])
          element.removeAttribute(attribute);
        if (!containsComposition(element)) {
          element.remove();
          passive.delete(id);
        }
      }
    publishedTree = tree;
    publishedRevision = revision;
    editorPublicationDirty = false;
    platformViews?.syncSemantics(tabOrder);
    const active = document.activeElement;
    if (tabTarget && document.hasFocus() && (active === tabOrigin || active === document.body)) {
      // Core already moved focus. Reflect it in the accessibility tree without firing it again.
      moving = true;
      try {
        tabTarget.focus({ preventScroll: true });
      } finally {
        moving = false;
      }
    } else if (
      returnTo !== undefined &&
      (active === document.body ||
        (active instanceof HTMLCanvasElement && active.parentElement === parent)) &&
      document.hasFocus()
    ) {
      const buttonToRestore = buttons.get(returnTo);
      if (buttonToRestore && !buttonToRestore.disabled)
        buttonToRestore.focus({ preventScroll: true });
    }
    return writes;
  }
  function publishGeometry(update: SemanticsGeometryUpdate): number | false {
    const baseline = publishedRevision;
    if (
      !baseline ||
      !sameOwner(baseline.owner, update.owner) ||
      baseline.sequence !== update.baseSequence ||
      (update.sequence !== update.baseSequence + 1 &&
        (update.sequence !== update.baseSequence || update.nodes.length !== 0)) ||
      editorPublicationDirty
    )
      return false;
    const controls: HTMLElement[] = [];
    for (const node of update.nodes) {
      const entry = publishedNodes.get(node.id);
      const element =
        node.role === 'text-field'
          ? fields.get(node.id)?.element
          : node.role === 'button'
            ? buttons.get(node.id)
            : passive.get(node.id);
      if (
        !element ||
        !publishedElements.has(element) ||
        !element.parentElement ||
        !entry ||
        !sameContent(entry, node)
      )
        return false;
      controls.push(element);
    }
    let writes = 0;
    for (let index = 0; index < update.nodes.length; index++) {
      const node = update.nodes[index]!;
      publishedNodes.set(node.id, node);
      writes += applyGeometry(node, controls[index]!, true);
    }
    if (update.nodes.length) publishedTree = undefined;
    publishedRevision = { owner: update.owner, sequence: update.sequence };
    pendingTabOrigin = undefined;
    semanticActivator = undefined;
    dialogs.length = 0;
    return writes;
  }
  const hide = () => {
    bound = false;
    inputObserver = undefined;
    pendingTabOrigin = undefined;
    publishedTree = undefined;
    publishedRevision = undefined;
    publishedNodes.clear();
    for (const element of publishedElements) cursor?.remove(element);
    publishedElements.clear();
    platformViews?.syncSemantics([]);
    for (const editor of fields.values()) editor.element.style.display = 'none';
    for (const element of buttons.values()) element.style.display = 'none';
    for (const element of passive.values()) element.style.display = 'none';
  };
  const semantics: SemanticsHost = {
    capability: accessibilityEnabled ? 'dom' : 'unavailable',
    captureTextGeometry: false,
    bind(nodes, observer, revision) {
      if (!accessibilityEnabled || closed || bound) throw new Error('DOM semantics already bound');
      publish(nodes, revision);
      inputObserver = observer;
      bound = true;
      let alive = true;
      return {
        update(next, revision) {
          if (!alive) throw new Error('DOM semantics closed');
          return publish(next, revision);
        },
        updateGeometry(update) {
          if (!alive) throw new Error('DOM semantics closed');
          return publishGeometry(update);
        },
        dispose() {
          if (!alive) return;
          alive = false;
          hide();
        },
      };
    },
    dispose: hide,
  };
  const selectionStyle = installSelectionStyle(document);
  document.addEventListener('selectionchange', selectionChanged);
  return {
    editing,
    semantics,
    refreshEditors: () => {
      for (const editor of fields.values()) editor.refresh?.();
    },
    beginNativeTouchSelection: (target: EventTarget | null, position: { x: number; y: number }) => {
      const next =
        target instanceof HTMLElement &&
        nativeContextMenuEnabled?.() &&
        touchSelectionEditors.get(target)?.canStartNativeTouchSelection?.(position)
          ? target
          : null;
      setTouchSelectionEditor(next);
      return next !== null;
    },
    hitsNativeSelectionHandle: (position: { x: number; y: number }) => {
      const field = touchSelectionEditor;
      if (
        !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
        document.activeElement !== field ||
        !nativeContextMenuEnabled?.()
      )
        return false;
      const start = field.selectionStart,
        end = field.selectionEnd;
      if (start === null || end === null || start === end) return false;
      const options = touchSelectionEditors.get(field);
      // UIKit places the knobs just outside the first and last lines. The web
      // hit at a knob can therefore be the canvas underneath the editor.
      return [start, end].some((offset) => {
        const caret = options?.readRangeBounds?.(offset, offset)?.rect;
        if (!caret) return false;
        const x = caret.x + caret.width / 2;
        const y = offset === start ? caret.y - 4 : caret.y + caret.height + 4;
        return Math.hypot(position.x - x, position.y - y) <= 18;
      });
    },
    usesNativeEditingMenu: (target: EventTarget | null) =>
      target instanceof HTMLElement && nativeContextMenuTargets.get(target)?.() === true,
    usesNativeEditingSelection: (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      touchSelectionEditors.get(target)?.preferDomSelection === true &&
      nativeContextMenuEnabled?.() === true,
    ownsEditingTarget: (target: EventTarget | null) =>
      !closed &&
      [...fields.values()].some((editor) => !!editor.binding && editor.element === target),
    ownsSemanticsTarget: (target: EventTarget | null) =>
      !closed && bound && target instanceof HTMLElement && publishedElements.has(target),
    semanticsTabHandled: (target: EventTarget | null) => {
      if (bound && target instanceof HTMLElement && publishedElements.has(target))
        pendingTabOrigin = target;
    },
    ownsSemanticsAdjustmentTarget: (target: EventTarget | null) =>
      !closed &&
      bound &&
      target instanceof HTMLElement &&
      publishedElements.has(target) &&
      semanticsAdjustmentTargets.has(target),
    dispose() {
      if (closed) return;
      document.fonts?.removeEventListener('loadingdone', fontsChanged);
      selectionStyle.remove();
      document.removeEventListener('selectionchange', selectionChanged);
      editing.dispose();
      semantics.dispose();
      closed = true;
      button.onclick = null;
      button.onkeydown = null;
      input.onkeydown = null;
      restore(button, buttonParent, buttonSibling);
      restore(input, parent, inputSibling);
      for (const editor of fields.values()) {
        editor.element.onkeydown = null;
        if (editor.element !== input) editor.element.remove();
      }
      for (const element of buttons.values()) {
        element.onclick = null;
        element.onkeydown = null;
        if (element !== button) element.remove();
      }
      for (const element of passive.values()) {
        element.onkeydown = null;
        element.remove();
      }
      fields.clear();
      buttons.clear();
      passive.clear();
    },
  };
}
function setSelection(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: Pick<TextEditingValue, 'selection'>,
): void {
  element.setSelectionRange(
    Math.min(value.selection.anchor, value.selection.focus),
    Math.max(value.selection.anchor, value.selection.focus),
    value.selection.anchor > value.selection.focus ? 'backward' : 'forward',
  );
}
