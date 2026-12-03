/** League fixtures (double round-robin via the circle method) and table computation. */
export interface Fixture { round: number; home: string; away: string; played: boolean; hg: number; ag: number; scorers?: { id: string; team: 'h' | 'a'; minute: number }[]; }
export interface TableRow { teamId: string; p: number; w: number; d: number; l: number; gf: number; ga: number; gd: number; pts: number; form: string[]; }

export function makeFixtures(teamIds: string[], seed: number): Fixture[] {
  const ids = [...teamIds];
  // deterministic shuffle so each season differs
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  if (ids.length % 2) ids.push('BYE');
  const n = ids.length;
  const rounds: [string, string][][] = [];
  const arr = [...ids];
  for (let r = 0; r < n - 1; r++) {
    const pairs: [string, string][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i], b = arr[n - 1 - i];
      // alternate home/away for balance
      pairs.push(r % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    arr.splice(1, 0, arr.pop()!);
  }
  const out: Fixture[] = [];
  rounds.forEach((pairs, r) => pairs.forEach(([h, a]) => { if (h !== 'BYE' && a !== 'BYE') out.push({ round: r, home: h, away: a, played: false, hg: 0, ag: 0 }); }));
  // second half: reversed fixtures
  rounds.forEach((pairs, r) => pairs.forEach(([h, a]) => { if (h !== 'BYE' && a !== 'BYE') out.push({ round: r + n - 1, home: a, away: h, played: false, hg: 0, ag: 0 }); }));
  return out;
}

export function computeTable(teamIds: string[], fixtures: Fixture[]): TableRow[] {
  const rows = new Map<string, TableRow>();
  for (const id of teamIds) rows.set(id, { teamId: id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, gd: 0, pts: 0, form: [] });
  const played = fixtures.filter((f) => f.played).sort((a, b) => a.round - b.round);
  for (const f of played) {
    const h = rows.get(f.home), a = rows.get(f.away);
    if (!h || !a) continue;
    h.p++; a.p++; h.gf += f.hg; h.ga += f.ag; a.gf += f.ag; a.ga += f.hg;
    if (f.hg > f.ag) { h.w++; a.l++; h.pts += 3; h.form.push('W'); a.form.push('L'); }
    else if (f.hg < f.ag) { a.w++; h.l++; a.pts += 3; h.form.push('L'); a.form.push('W'); }
    else { h.d++; a.d++; h.pts++; a.pts++; h.form.push('D'); a.form.push('D'); }
  }
  const list = [...rows.values()];
  for (const r of list) { r.gd = r.gf - r.ga; r.form = r.form.slice(-5); }
  list.sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.teamId.localeCompare(b.teamId));
  return list;
}
