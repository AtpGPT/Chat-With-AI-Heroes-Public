import { token } from "./api.ts";

/** Invalidation events from GET /api/events. They carry no data; listeners refetch what changed. */
export type ServerEvent =
  | { type: "conversation"; conversationId: string }
  | { type: "conversations" }
  | { type: "run"; conversationId: string; turnId: string; vendor: string; state: "started" | "finished" }
  | { type: "auth" };

export type BusEvent = ServerEvent | { type: "reconnected" };
type Listener = (event: BusEvent) => void;

export type Bus = { on(listener: Listener): () => void; emit(event: BusEvent): void };

export function createBus(): Bus {
  const listeners = new Set<Listener>();
  return {
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event) {
      for (const listener of listeners) listener(event);
    },
  };
}

/** "stale": the server restarted with a new per-launch token; only reloading the page helps. */
export type ConnectionState = "connecting" | "open" | "lost" | "stale";

/**
 * Keep one EventSource open. EventSource retries by itself; when the browser gives up (readyState CLOSED)
 * we reopen after a pause. `onReconnect` runs after every reopen so the caller can refetch everything.
 */
export function connectEvents(handlers: {
  onEvent: (event: ServerEvent) => void;
  onState: (state: ConnectionState) => void;
  onReconnect: () => void;
  /** Called when the browser gave up on the stream; resolve true to keep retrying. */
  shouldRetry: () => Promise<boolean>;
}): () => void {
  let source: EventSource | null = null;
  let retryTimer: number | undefined;
  let everOpened = false;
  let lost = false;
  let closed = false;

  const open = () => {
    if (closed) return;
    source = new EventSource("/api/events?token=" + encodeURIComponent(token));
    source.onopen = () => {
      handlers.onState("open");
      if (everOpened && lost) handlers.onReconnect();
      everOpened = true;
      lost = false;
    };
    source.onmessage = (message) => {
      try {
        handlers.onEvent(JSON.parse(message.data) as ServerEvent);
      } catch {
        // Ignore malformed frames; the next event or reconnect refetches anyway.
      }
    };
    source.onerror = () => {
      lost = true;
      handlers.onState("lost");
      if (source?.readyState === EventSource.CLOSED) {
        source.close();
        window.clearTimeout(retryTimer);
        void handlers.shouldRetry().then((retry) => {
          if (retry && !closed) retryTimer = window.setTimeout(open, 3000);
        });
      }
    };
  };
  open();
  return () => {
    closed = true;
    window.clearTimeout(retryTimer);
    source?.close();
  };
}

/** Collapse bursts of events into one call per key after `ms` of quiet. */
export function createDebouncer(ms = 100) {
  const timers = new Map<string, number>();
  return {
    run(key: string, fn: () => void) {
      window.clearTimeout(timers.get(key));
      timers.set(
        key,
        window.setTimeout(() => {
          timers.delete(key);
          fn();
        }, ms),
      );
    },
    cancelAll() {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    },
  };
}
