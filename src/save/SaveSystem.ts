/**
 * SaveSystem: persistent storage with corruption protection.
 * - Each slot stores { v, ts, sum, data } where sum is a FNV-1a checksum of the JSON payload.
 * - Writes go to a temp key, are read back and verified, then committed; the previous good copy is
 *   kept as a backup (`.bak`). Loading falls back to the backup if the main copy fails verification.
 * - Export/import to a file for manual backups or device transfer.
 */
const PREFIX = 'apexfb.';
export const SAVE_VERSION = 1;

function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

export interface SaveEnvelope<T> { v: number; ts: number; sum: string; data: T; }
export type LoadResult<T> = { ok: true; data: T; fromBackup: boolean; ts: number } | { ok: false; reason: 'missing' | 'corrupt' };

let memoryFallback: Record<string, string> = {};
function storage() {
  try { const k = '__t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return localStorage; }
  catch { return { getItem: (k: string) => memoryFallback[k] ?? null, setItem: (k: string, v: string) => { memoryFallback[k] = v; }, removeItem: (k: string) => { delete memoryFallback[k]; } } as Storage; }
}

export class SaveSystem {
  private store = storage();

  save<T>(slot: string, data: T): boolean {
    const json = JSON.stringify(data);
    const env: SaveEnvelope<string> = { v: SAVE_VERSION, ts: Date.now(), sum: fnv1a(json), data: json };
    const raw = JSON.stringify(env);
    const key = PREFIX + slot;
    try {
      this.store.setItem(key + '.tmp', raw);
      // verify the temp write before committing
      const back = this.store.getItem(key + '.tmp');
      if (back !== raw) throw new Error('verify failed');
      const prev = this.store.getItem(key);
      if (prev && this.verify(prev)) this.store.setItem(key + '.bak', prev);
      this.store.setItem(key, raw);
      this.store.removeItem(key + '.tmp');
      return true;
    } catch (e) {
      console.error('[SaveSystem] save failed', slot, e);
      return false;
    }
  }

  private verify(raw: string): SaveEnvelope<string> | null {
    try {
      const env = JSON.parse(raw) as SaveEnvelope<string>;
      if (typeof env.data !== 'string' || fnv1a(env.data) !== env.sum) return null;
      return env;
    } catch { return null; }
  }

  load<T>(slot: string, migrate?: (d: any, v: number) => T): LoadResult<T> {
    const key = PREFIX + slot;
    const main = this.store.getItem(key);
    const bak = this.store.getItem(key + '.bak');
    if (!main && !bak) return { ok: false, reason: 'missing' };
    for (const [raw, fromBackup] of [[main, false], [bak, true]] as [string | null, boolean][]) {
      if (!raw) continue;
      const env = this.verify(raw);
      if (!env) continue;
      try {
        let data = JSON.parse(env.data);
        if (migrate) data = migrate(data, env.v);
        if (fromBackup) console.warn('[SaveSystem] main save corrupt, restored backup for', slot);
        return { ok: true, data, fromBackup, ts: env.ts };
      } catch { /* try next */ }
    }
    return { ok: false, reason: 'corrupt' };
  }

  has(slot: string) { return !!this.store.getItem(PREFIX + slot); }
  remove(slot: string) { for (const s of ['', '.bak', '.tmp']) this.store.removeItem(PREFIX + slot + s); }
  meta(slot: string): { ts: number } | null {
    const raw = this.store.getItem(PREFIX + slot);
    if (!raw) return null;
    const env = this.verify(raw);
    return env ? { ts: env.ts } : null;
  }

  /** Download all slots as a JSON file. */
  exportAll(slots: string[]): void {
    const out: Record<string, string | null> = {};
    for (const s of slots) out[s] = this.store.getItem(PREFIX + s);
    const blob = new Blob([JSON.stringify({ app: 'apex-football', exported: Date.now(), slots: out })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `apex-football-save-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /** Import from a previously exported file; verifies each slot before writing. */
  async importFile(file: File): Promise<{ imported: string[]; rejected: string[] }> {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (parsed.app !== 'apex-football') throw new Error('Not an Apex Football save file');
    const imported: string[] = [], rejected: string[] = [];
    for (const [slot, raw] of Object.entries(parsed.slots as Record<string, string | null>)) {
      if (raw && this.verify(raw)) {
        const prev = this.store.getItem(PREFIX + slot);
        if (prev) this.store.setItem(PREFIX + slot + '.bak', prev);
        this.store.setItem(PREFIX + slot, raw);
        imported.push(slot);
      } else rejected.push(slot);
    }
    return { imported, rejected };
  }
}

export const saves = new SaveSystem();
