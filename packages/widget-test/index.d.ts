import type { Key } from '@urivf/core/foundation/key';
import type { FoundationPlatformEnvironment } from '@urivf/core/foundation/platform';
import type { Element, Widget } from '@urivf/core/framework/widgets/framework';
import type { TaffySession } from '@urivf/core/hosting/taffy';
import type { KeyEvent, PointerEvent } from '@urivf/core/ui/input';
import type { SemanticsNode, ViewMetrics } from '@urivf/core/ui/types';

export interface WidgetTestOptions {
  readonly width?: number;
  readonly height?: number;
  readonly environment?: ViewMetrics['environment'];
  readonly platform?: FoundationPlatformEnvironment;
  readonly font?: { readonly family: string; readonly bytes: Uint8Array };
  readonly openLayout?: () => TaffySession;
  readonly onUnhandledBack?: () => void;
}

export interface WidgetTester {
  pump(elapsed?: number): Promise<number>;
  pumpAndSettle(step?: number, limit?: number): Promise<number>;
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

export function mountWidget(widget: Widget, options?: WidgetTestOptions): Promise<WidgetTester>;
