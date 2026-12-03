/** Generic object pool to avoid GC churn on mobile (particles, notifications, trail points). */
export class ObjectPool<T> {
  private free: T[] = [];
  constructor(private factory: () => T, private reset: (o: T) => void = () => {}, prewarm = 0) {
    for (let i = 0; i < prewarm; i++) this.free.push(factory());
  }
  get(): T { return this.free.pop() ?? this.factory(); }
  release(o: T): void { this.reset(o); this.free.push(o); }
  get size(): number { return this.free.length; }
}
