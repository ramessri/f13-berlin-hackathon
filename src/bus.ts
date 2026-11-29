// A tiny event bus between the Phaser world and the React overlay.
type Handler = (payload: any) => void;
const handlers = new Map<string, Set<Handler>>();

export const bus = {
  on(event: string, fn: Handler): () => void {
    if (!handlers.has(event)) handlers.set(event, new Set());
    handlers.get(event)!.add(fn);
    return () => handlers.get(event)!.delete(fn);
  },
  emit(event: string, payload?: unknown) {
    for (const fn of handlers.get(event) ?? []) fn(payload);
  },
};

// Walking input, written by the keyboard handler and read by the world every frame.
export const controls = { dx: 0, dy: 0, frozen: true };
