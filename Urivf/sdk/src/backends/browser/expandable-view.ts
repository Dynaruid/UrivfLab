// SPDX-License-Identifier: BSD-3-Clause
// Lets the toolbar of a mobile browser collapse while the app scrolls its own lists, and shows the
// app behind it. The view lies in a document that only has room to scroll. The document moves when
// the toolbar has to follow a finger, and the view is taken back by as much.
import { getFrontendHost } from './platform.ts';

export interface ExpandableView {
  /** Whether the view reaches behind the bars of the browser. It stays so once it does. */
  readonly active: boolean;
  /** The place of an element that fills the view, in the layout viewport. */
  bounds(element: HTMLElement): DOMRect;
  /**
   * Whether the browser may scroll the document with the touch that just started. `scrolls` tells
   * whether the touch belongs to a list of the page, and is asked again while it moves.
   */
  follow(event: TouchEvent, scrolls: () => boolean): boolean;
  /** The document was sent to its top without a touch, as by a tap on the status bar. */
  onStatusBarTap: (() => void) | null;
  /** Takes the document back and restores what was changed. */
  dispose(): void;
}

/** Reaches behind the status bar above the viewport and the toolbar below it, in CSS px. */
const BLEED = 120;
/** Room for the document on each side of where it rests. At its top Safari would show nothing above it. */
const HOME = 20_000;
const ROOM = 2 * HOME;
/**
 * From here on the direction of a finger is known. Its first moves are less than 1 px and often go
 * astray. Safari starts to scroll at about 10 px and can be kept from it until then.
 */
const DIRECTION = 3;
/** The document counts as still when it moves no more than this between two events, in CSS px. */
const STILL = 2;
/** The document counts as at rest this long after its last move, in ms. */
const REST = 150;
/** The browser may move the document by itself for this long after one of the events below, in ms. */
const SETTLE = 1000;

// The distance only has to equal the range and to reach as far as the document. A range left to the
// document would pull the view away whenever the two lengths differ. Without its `from` the animation
// starts where the view already is each time Safari resolves the style of the page anew, as after a
// change of `color-scheme`, and the view is gone from the screen.
const STYLE = `
@keyframes urivf-expand {
  from { transform: translateY(0px); }
  to { transform: translateY(${ROOM}px); }
}
[data-urivf-expand='root'], [data-urivf-expand='between'] {
  height: auto !important; min-height: 0 !important; margin: 0 !important;
  padding: 0 !important; overflow: visible !important;
}
[data-urivf-expand='root'] { overscroll-behavior-y: none !important; scrollbar-width: none !important; }
[data-urivf-expand='room'] {
  display: block !important; position: relative !important; overflow: clip !important;
  height: calc(100lvh + ${ROOM}px) !important; max-height: none !important;
  margin: 0 !important; padding: 0 !important;
}
[data-urivf-expand='pinned'], [data-urivf-expand='fixed'] {
  top: ${-BLEED}px !important; left: 0 !important;
  width: 100% !important; height: calc(100lvh + ${2 * BLEED}px) !important;
}
[data-urivf-expand][data-urivf-expand-units='screen'] {
  height: calc(100lvh + ${BLEED}px) !important;
}
[data-urivf-expand='pinned'] {
  position: absolute !important; animation: urivf-expand linear both !important;
  animation-timeline: scroll(root block) !important; animation-range: 0px ${ROOM}px !important;
}
[data-urivf-expand='fixed'] { position: fixed !important; }
[data-urivf-expand='pinned'] canvas, [data-urivf-expand='fixed'] canvas { touch-action: pan-y !important; }
`;

function isEditable(element: Element | null): boolean {
  return (
    !!element &&
    (element.matches('input, textarea') || (element as HTMLElement).isContentEditable === true)
  );
}

/** The part of the layout viewport above an open keyboard, or null while there is none. */
export function readOpenKeyboard(window: Window): { top: number; bottom: number } | null {
  const viewport = window.visualViewport;
  const { activeElement, documentElement } = window.document;
  // A zoomed page shows less of the layout viewport too.
  if (!viewport || Math.abs(viewport.scale - 1) > 0.01 || !isEditable(activeElement)) return null;
  if (viewport.height >= documentElement.clientHeight - 1) return null;
  return { top: viewport.offsetTop, bottom: viewport.offsetTop + viewport.height };
}

/** Its toolbar always collapses. An app that shows pages in a web view does not name a version. */
function isPhoneSafari(window: Window): boolean {
  return /\(iPhone;.* Version\/.* Safari\//.test(window.navigator.userAgent);
}

/** Tells the state of the browser's toolbar from the viewport between its smallest and largest height. */
function watchToolbar(document: Document, onChange: () => void) {
  const window = document.defaultView!;
  const probe = (height: string) => {
    const element = document.createElement('div');
    element.setAttribute('aria-hidden', 'true');
    element.style.cssText = `position:absolute;top:0;left:0;width:0;height:${height};visibility:hidden;pointer-events:none`;
    document.body.append(element);
    return element;
  };
  const largest = probe('100lvh');
  const smallest = probe('100svh');
  const editing = () => isEditable(document.activeElement);
  // Safari opens some pages with both units as high as the screen, and the first one after it starts
  // with both as high as the viewport. They stay so. Nothing is then known but the heights the
  // viewport has had. A page opens with its toolbar expanded.
  const known = () => largest.offsetHeight > smallest.offsetHeight;
  const coverScreen = () => !known() && smallest.offsetHeight > window.innerHeight + 1;
  let width = 0;
  let lowest = 0;
  let highest = 0;
  const resized = () => {
    const height = window.innerHeight;
    // A keyboard makes the viewport lower too.
    if (window.innerWidth !== width) lowest = highest = height;
    else if (!editing()) {
      lowest = Math.min(lowest, height);
      highest = Math.max(highest, height);
    }
    width = window.innerWidth;
  };
  resized();
  window.addEventListener('resize', resized);
  // The units can change after the page has opened.
  const observer = new window.ResizeObserver(onChange);
  observer.observe(largest);
  observer.observe(smallest);
  return {
    /** Whether the units reach to the bottom of the screen and not only to the collapsed toolbar. */
    get coversScreen(): boolean {
      return coverScreen();
    },
    /** Whether the browser has a toolbar that collapses. */
    get collapses(): boolean {
      return (
        window.matchMedia('(display-mode: browser)').matches &&
        (known() || isPhoneSafari(window) || (coverScreen() && !editing()))
      );
    },
    /** Whether the toolbar would collapse if the document scrolled down, or expand if it scrolled up. */
    follows(direction: 'down' | 'up'): boolean {
      const height = window.innerHeight;
      if (known())
        return direction === 'up' ? height > smallest.offsetHeight : height < largest.offsetHeight;
      return highest === lowest || (direction === 'up' ? height > lowest : height < highest);
    },
    dispose() {
      window.removeEventListener('resize', resized);
      observer.disconnect();
      largest.remove();
      smallest.remove();
    },
  };
}

/**
 * Takes back what the document scrolls with a scroll-driven animation, so that the view is part of
 * the document and Safari shows it behind its bars. Behind a fixed view Safari paints one color.
 * From 26.4 on the animation does not wait for the main thread. Grid lanes came with that version.
 */
function canPin(window: Window & typeof globalThis): boolean {
  return (
    getFrontendHost(window).os === 'iOS' &&
    window.CSS.supports('animation-timeline', 'scroll(root block)') &&
    window.CSS.supports('display', 'grid-lanes')
  );
}

function expand(
  view: HTMLElement,
  toolbar: ReturnType<typeof watchToolbar>,
  onStatusBarTap: () => void,
) {
  const document = view.ownerDocument;
  const window = document.defaultView!;
  const root = document.documentElement;
  const room = view.parentElement!;
  const { history } = window;
  const placement = canPin(window) ? 'pinned' : 'fixed';

  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(STYLE);
  const marked: HTMLElement[] = [];
  const mark = (element: HTMLElement, role: string) => {
    element.dataset.urivfExpand = role;
    marked.push(element);
  };
  const before = root.scrollTop;
  const { scrollRestoration } = history;
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  history.scrollRestoration = 'manual';
  mark(root, 'root');
  for (
    let element = room.parentElement;
    element && element !== root;
    element = element.parentElement
  )
    mark(element, 'between');
  mark(room, 'room');
  mark(view, placement);
  /** The center of a view that is higher than it has to be, and with it a dialog, would be too low. */
  const fit = () => {
    if (toolbar.coversScreen) view.dataset.urivfExpandUnits = 'screen';
    else delete view.dataset.urivfExpandUnits;
  };
  fit();

  /** The one finger that may move the document. */
  let finger: {
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly scrolls: () => boolean;
    /** Whether the document stays where it is, or null before the direction is known. */
    alone: boolean | null;
  } | null = null;
  let touches = 0;
  /** Who is moving the document, until it rests. */
  let mover: 'touch' | 'self' | null = 'self';
  /** The finger is off the screen, and the document may go on by itself. */
  let released = false;
  let previous = HOME;
  let settled = 0;
  let timer = 0;

  const smoothTo = (top: number) => window.scrollTo({ top, behavior: 'smooth' });
  const rest = () => {
    if (touches > 0) return;
    // `released` stays. A busy page hears late that the document coasts, 0.4 s after the finger has
    // left, and taking the document back does not end that.
    mover = null;
    if (Math.abs(root.scrollTop - HOME) < 1) {
      view.dataset.urivfExpand = placement;
      return;
    }
    // The document needs room both ways, and it must not get to its top.
    mover = 'self';
    previous = HOME;
    window.scrollTo({ top: HOME, behavior: 'instant' });
    waitForRest();
  };
  const waitForRest = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(rest, REST);
  };
  /** The browser is about to move the document, which then is no tap on the status bar. */
  const settle = () => {
    settled = window.performance.now() + SETTLE;
    released = false;
    waitForRest();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const passive = { passive: true, capture: true, signal };
  const active = { passive: false, capture: true, signal };
  const onScroll = () => {
    const top = root.scrollTop;
    const moved = top - previous;
    previous = top;
    if (touches === 0 && moved !== 0) {
      if (mover === null && moved < 0 && window.performance.now() > settled) {
        // A tap sends the document all the way, by more than 1000 px before its first event. To show
        // a part of the view, as for a screen reader, it never has to move farther than the height
        // of the view that is above the lower end of the viewport. It goes back once it rests.
        const tapped = HOME - top > window.innerHeight + BLEED;
        // The document moves so fast that a pinned view would be away from the screen for a frame.
        if (tapped || -moved > BLEED) view.dataset.urivfExpand = 'fixed';
        if (tapped) {
          // It is stopped before it gets to its top, where the page color would show behind the
          // status bar. Only a smooth move ends the one of Safari, and a short one, since a pinned
          // view jumps for a frame at the end of a long one.
          mover = 'self';
          released = false;
          smoothTo(top - 1);
          onStatusBarTap();
        }
      }
      if (released && Math.abs(moved) > STILL) {
        // Only the list coasts. While the document does, iOS takes a touch as the end of that and
        // sends the page no event. Once is enough, and a pinned view can jump for a frame each time.
        released = false;
        smoothTo(top + Math.sign(moved));
      }
    }
    waitForRest();
  };
  const onTouchStart = (event: TouchEvent) => {
    touches = event.touches.length;
    mover = 'touch';
    released = false;
    if (touches === 1) finger = null;
  };
  const touchOf = (event: TouchEvent) =>
    [...event.changedTouches].find(({ identifier }) => identifier === finger?.id);
  const onTouchMove = (event: TouchEvent) => {
    const touch = touchOf(event);
    if (!finger || !touch || !event.cancelable) return;
    const dx = touch.clientX - finger.x;
    const dy = touch.clientY - finger.y;
    if (Math.hypot(dx, dy) < DIRECTION && finger.alone === null) return;
    // The document only has to move for the toolbar. Left where it is, it does not coast.
    finger.alone ??= Math.abs(dy) >= Math.abs(dx) && !toolbar.follows(dy < 0 ? 'down' : 'up');
    // Another gesture can still win the finger, such as one that begins with a long press.
    finger.alone ||= !finger.scrolls();
    if (finger.alone) event.preventDefault();
  };
  const onTouchEnd = (event: TouchEvent) => {
    touches = event.touches.length;
    if (touchOf(event)) {
      finger = null;
      // A touch that was let pass would be followed by the mouse events of a click.
      if (event.type === 'touchend' && event.cancelable) event.preventDefault();
    }
    if (touches > 0) return;
    released = true;
    waitForRest();
  };
  window.addEventListener('touchstart', onTouchStart, passive);
  window.addEventListener('touchmove', onTouchMove, active);
  window.addEventListener('touchend', onTouchEnd, active);
  window.addEventListener('touchcancel', onTouchEnd, passive);
  document.addEventListener('scroll', onScroll, { passive: true, signal });

  // Safari moves the document to show a field that takes focus or text, and after a rotation. A page
  // from the back/forward cache opens at its top, and goes there once more after `pageshow`.
  const edited = ({ target }: Event) => {
    if (isEditable(target instanceof window.Element ? target : document.activeElement)) settle();
  };
  for (const type of ['focusin', 'focusout', 'input'])
    document.addEventListener(type, edited, passive);
  for (const type of ['keydown', 'wheel', 'visibilitychange'])
    document.addEventListener(type, settle, passive);
  window.visualViewport?.addEventListener('resize', edited, { signal });
  window.addEventListener('pageshow', settle, { signal });
  let width = window.innerWidth;
  const onResize = () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    settle();
  };
  window.addEventListener('resize', onResize, { signal });

  window.scrollTo({ top: HOME, behavior: 'instant' });
  settle();

  return {
    fit,
    follow(event: TouchEvent, scrolls: () => boolean): boolean {
      const touch = event.changedTouches[0];
      if (!touch || touches !== 1 || !scrolls()) return false;
      finger = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        scrolls,
        alone: null,
      };
      return true;
    },
    dispose() {
      listeners.abort();
      window.clearTimeout(timer);
      for (const element of marked) delete element.dataset.urivfExpand;
      delete view.dataset.urivfExpandUnits;
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
      history.scrollRestoration = scrollRestoration;
      window.scrollTo({ top: before, behavior: 'instant' });
    },
  };
}

/** Changes nothing in a browser whose toolbar does not collapse. */
export function createExpandableView(view: HTMLElement): ExpandableView {
  const window = view.ownerDocument.defaultView!;
  const { target, os } = getFrontendHost(window);
  let expanded: ReturnType<typeof expand> | undefined;
  let onStatusBarTap: (() => void) | null = null;
  const toolbar =
    target === 'web' && (os === 'iOS' || os === 'android')
      ? watchToolbar(view.ownerDocument, () => update())
      : undefined;
  const update = () => {
    if (expanded) expanded.fit();
    else if (toolbar?.collapses) expanded = expand(view, toolbar, () => onStatusBarTap?.());
  };
  update();
  return {
    get active() {
      return expanded !== undefined;
    },
    // Measured while a finger moves the document, WebKit puts the view up to 7 px away from where
    // it is on the screen, since it reads its place and that of the animation at different times.
    bounds: (element) =>
      expanded
        ? new window.DOMRect(0, -BLEED, element.clientWidth, element.clientHeight)
        : element.getBoundingClientRect(),
    follow: (event, scrolls) => expanded?.follow(event, scrolls) ?? false,
    get onStatusBarTap() {
      return onStatusBarTap;
    },
    set onStatusBarTap(listener) {
      onStatusBarTap = listener;
    },
    dispose() {
      toolbar?.dispose();
      expanded?.dispose();
      expanded = undefined;
    },
  };
}
