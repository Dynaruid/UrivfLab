import type { FlutterErrorDetails } from '@urivf/core/foundation/assertions';
import type { Key } from '@urivf/core/foundation/key';
import type { FoundationPlatformEnvironment } from '@urivf/core/foundation/platform';
import type { Element, Widget } from '@urivf/core/framework/widgets/framework';
import type { BentoSession } from '@urivf/core/hosting/bento';
import type { ViewRuntime } from '@urivf/core/hosting/runtime';
import type { KeyEvent, PointerEvent } from '@urivf/core/ui/input';
import type { SemanticsNode, ViewMetrics } from '@urivf/core/ui/types';

export interface WidgetTestOptions {
  readonly width?: number;
  readonly height?: number;
  readonly environment?: ViewMetrics['environment'];
  readonly platform?: FoundationPlatformEnvironment;
  readonly font?: { readonly family: string; readonly bytes: Uint8Array };
  /** The languages of the test device, `['en-US']` when absent. The app picks from its own
   * `supportedLocales`; those of a MaterialApp default to Korean. */
  readonly locales?: readonly string[];
  /** Bytes of an image asset. Reading an asset fails when absent. */
  readonly loadAsset?: (key: string) => Uint8Array | Promise<Uint8Array>;
  /** Receives errors the framework recovered from. When absent, the next `pump` throws them. */
  readonly reportError?: (details: FlutterErrorDetails) => void;
  readonly openLayout?: () => BentoSession;
  readonly onUnhandledBack?: () => void;
}

export interface WidgetTester {
  /** The view as its host sees it. */
  readonly view: ViewRuntime;
  pump(elapsed?: number): Promise<number>;
  pumpAndSettle(step?: number, limit?: number): Promise<number>;
  /** Changes the safe area or the keyboard, and not the size. */
  setEnvironment(environment: NonNullable<ViewMetrics['environment']>): void;
  findByKey(key: Key): readonly Element[];
  findSemantics(query: string | ((node: SemanticsNode) => boolean)): readonly SemanticsNode[];
  pointer(
    kind: 'down' | 'move' | 'up' | 'cancel',
    x: number,
    y: number,
    contact?: number,
    device?: PointerEvent['device'],
  ): void;
  tap(node: SemanticsNode, device?: PointerEvent['device']): void;
  key(key: string, options?: Partial<Omit<KeyEvent, 'kind' | 'key' | 'timestamp'>>): boolean;
  readonly handlesBack: boolean;
  /** The text clipboard of this view. */
  clipboard: string;
  popRoute(): Promise<boolean | null>;
  backGesture(
    method:
      | 'startBackGesture'
      | 'updateBackGestureProgress'
      | 'commitBackGesture'
      | 'cancelBackGesture',
    motion?: {
      readonly progress: number;
      readonly swipeEdge: 0 | 1;
      readonly touchOffset: readonly [number, number];
    },
  ): Promise<boolean | null>;
  dispose(): Promise<void>;
}

/** Pass a function when building the widget depends on `options.platform`. */
export function mountWidget(
  widget: Widget | (() => Widget),
  options?: WidgetTestOptions,
): Promise<WidgetTester>;
