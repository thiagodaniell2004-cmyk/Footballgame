import { PITCH } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';
import type { KickKind } from './PlayerActions';

/**
 * Offside: at the moment a teammate plays the ball, attackers who are in the opponent's half, ahead of
 * the ball and ahead of the second-last opponent are flagged. If a flagged player is the next to touch
 * the ball (before any opponent), an indirect free kick is awarded. No offside from throw-ins, corners
 * or goal kicks.
 */
export class OffsideSystem {
  flagged = new Set<MatchPlayer>();
  enabled = true;
  constructor(private m: Match) {}

  secondLastDefenderX(defTeam: 0 | 1): number {
    const m = this.m;
    const ad = m.attackDir(defTeam === 0 ? 1 : 0); // attacking direction of the attackers
    const xs: number[] = [];
    for (const d of m.teams[defTeam].players) if (d.onPitch) xs.push(d.pos.x * ad);
    xs.sort((a, b) => b - a);
    return (xs[1] ?? xs[0] ?? 0) * ad;
  }

  onKick(kicker: MatchPlayer, kind: KickKind) {
    this.flagged.clear();
    if (!this.enabled) return;
    if (kind === 'throwIn' || kind === 'corner' || kind === 'goalKick') return;
    const m = this.m;
    const ad = m.attackDir(kicker.team);
    const defTeam = kicker.team === 0 ? 1 : 0;
    const line = this.secondLastDefenderX(defTeam) * ad;
    const ballX = m.ball.pos.x * ad;
    for (const p of m.teams[kicker.team].players) {
      if (p === kicker || !p.onPitch) continue;
      const px = p.pos.x * ad;
      if (px > 0 && px > ballX + 0.2 && px > line + 0.25) this.flagged.add(p);
    }
  }

  /** Called whenever a player touches the ball. Returns true if offside is called. */
  onTouch(p: MatchPlayer): boolean {
    if (this.flagged.size === 0) return false;
    const m = this.m;
    if (this.flagged.has(p)) {
      this.flagged.clear();
      m.referee.onOffside(p);
      return true;
    }
    // any touch by an opponent (or a non-flagged teammate) resets the phase
    this.flagged.clear();
    return false;
  }

  clear() { this.flagged.clear(); }
  isInOffsidePosition(p: MatchPlayer): boolean {
    const m = this.m;
    const ad = m.attackDir(p.team);
    const line = this.secondLastDefenderX(p.team === 0 ? 1 : 0) * ad;
    const px = p.pos.x * ad;
    return px > 0 && px > m.ball.pos.x * ad && px > line;
  }
}
