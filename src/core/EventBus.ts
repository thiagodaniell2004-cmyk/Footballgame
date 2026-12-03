/** Minimal typed pub/sub used to decouple gameplay systems from presentation (audio, UI, stats, commentary). */
export type Handler<T = any> = (payload: T) => void;

export class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  on<T = any>(event: string, fn: Handler<T>): () => void {
    let set = this.handlers.get(event);
    if (!set) { set = new Set(); this.handlers.set(event, set); }
    set.add(fn as Handler);
    return () => set!.delete(fn as Handler);
  }

  emit<T = any>(event: string, payload?: T): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const fn of set) {
      try { fn(payload); } catch (e) { console.error(`[EventBus] handler for "${event}" failed`, e); }
    }
  }

  clear(): void { this.handlers.clear(); }
}

/** Global bus for app-level events (screen changes, settings). Match uses its own bus instance. */
export const appBus = new EventBus();
