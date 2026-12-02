import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';

/**
 * Single canonical check for whether code is executing inside the Tauri v2 desktop WebView.
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

/**
 * Subscribes to a Tauri backend event with race-free unmount disposal.
 * Returns a synchronous cleanup callback safe to return directly from `useEffect`.
 */
export function subscribeTauriEvent<T>(
  eventName: string,
  handler: (payload: T) => void,
): () => void {
  if (!isTauriRuntime()) return () => undefined;
  let disposed = false;
  let unlistenFn: (() => void) | null = null;
  void listen<T>(eventName, (event) => {
    if (!disposed) {
      handler(event.payload);
    }
  })
    .then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    unlistenFn?.();
  };
}

export type WebviewDragDropEvent =
  | { type: 'enter' | 'over' | 'leave' }
  | { type: 'drop'; paths: string[] };

/**
 * Subscribes to native Tauri webview drag-and-drop events with race-free disposal.
 */
export function subscribeWebviewDragDrop(
  handler: (event: WebviewDragDropEvent) => void,
): () => void {
  if (!isTauriRuntime()) return () => undefined;
  let disposed = false;
  let unlistenFn: (() => void) | null = null;
  void getCurrentWebview()
    .onDragDropEvent((event) => {
      if (disposed) return;
      const payload = event.payload;
      if (payload.type === 'enter' || payload.type === 'over') {
        handler({ type: payload.type });
      } else if (payload.type === 'leave') {
        handler({ type: 'leave' });
      } else if (payload.type === 'drop') {
        handler({ type: 'drop', paths: payload.paths });
      }
    })
    .then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    unlistenFn?.();
  };
}
