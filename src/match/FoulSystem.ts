import { clamp } from '../core/math';
import { PITCH } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';

export type FoulType = 'lateTackle' | 'tackleBehind' | 'slideBehind' | 'dangerous' | 'push' | 'trip' | 'shoulder' | 'handball' | 'reckless' | 'holding';
export const FOUL_NAMES: Record<FoulType, string> = {
  lateTackle: 'Late tackle', tackleBehind: 'Tackle from behind', slideBehind: 'Sliding tackle from behind', dangerous: 'Dangerous play',
  push: 'Pushing', trip: 'Tripping', shoulder: 'Illegal shoulder charge', handball: 'Handball', reckless: 'Reckless challenge', holding: 'Holding',
};

export interface Foul {
  type: FoulType;
  offender: MatchPlayer;
  victim: MatchPlayer | null;
  x: number; z: number;
  severity: number;        // 0..1
  card: 'none' | 'yellow' | 'red';
  penalty: boolean;
  dogso: boolean;          // denied obvious goal-scoring opportunity
  time: number;
}

/**
 * FoulSystem: contextual decision on whether a challenge is a foul and how severe it is.
 * Not every contact is a foul — clean ball-winning challenges, fair shoulder-to-shoulder duels and
 * minor incidental contact are allowed. Severity drives the card decision; strictness is a setting.
 */
export class FoulSystem {
  strictness = 1.0; // referee strictness multiplier (settings)
  constructor(private m: Match) {}

  /** Called by tackles/slides/duels when bodies make contact. */
  challengeContact(off: MatchPlayer, vic: MatchPlayer, kind: FoulType, ctx: { wonBall?: boolean; missedBall?: boolean; late?: number; slide?: boolean } = {}) {
    const m = this.m;
    if (m.phase !== 'play' || off.team === vic.team) return;
    const rng = m.rng;
    let pFoul = 0;
    let sev = 0;
    const speed = off.speed;
    const vicHadBall = m.ball.owner === vic || (m.ball.lastTouch === vic && m.time - vic.gainedAt < 3);
    switch (kind) {
      case 'shoulder':
        // fair shoulder charges are legal unless from behind / excessive
        pFoul = ctx.wonBall ? 0.04 : 0.1; sev = 0.15; break;
      case 'push': pFoul = 0.3; sev = 0.25; break;
      case 'trip': pFoul = ctx.missedBall ? 0.75 : 0.3; sev = 0.35; break;
      case 'holding': pFoul = 0.6; sev = 0.3; break;
      case 'lateTackle': pFoul = ctx.missedBall ? 0.7 : 0.25; sev = 0.4 + (ctx.late ?? 0) * 0.5; break;
      case 'tackleBehind': pFoul = ctx.wonBall ? 0.35 : 0.85; sev = 0.5; break;
      case 'slideBehind': pFoul = ctx.wonBall ? 0.4 : 0.95; sev = 0.68; break;
      case 'dangerous': pFoul = 0.9; sev = 0.75; break;
      case 'reckless': pFoul = 0.95; sev = 0.7; break;
      case 'handball': pFoul = 1; sev = 0.3; break;
    }
    if (ctx.slide) { sev += 0.12; if (!ctx.wonBall) pFoul += 0.15; }
    sev += clamp((speed - 5) / 10, 0, 0.15);
    sev += (1 - off.a('tackling')) * 0.12;
    sev += rng.gauss(0, 0.08);
    pFoul *= this.strictness;
    if (!vicHadBall && kind !== 'handball') pFoul *= 0.5;
    if (rng.next() > clamp(pFoul, 0, 1)) return; // play on: not every contact is a foul
    this.registerFoul(kind, off, vic, vic.pos.x, vic.pos.z, clamp(sev, 0, 1));
  }

  /** Handball check when a ball strikes an outfield player's upper body. */
  checkHandball(p: MatchPlayer, ballHeight: number, ballSpeed: number) {
    const m = this.m;
    if (p.isGK && this.inOwnBox(p, p.pos.x, p.pos.z)) return false;
    if (ballHeight < 0.95 || ballHeight > 1.75 || ballSpeed < 7) return false;
    // arms in unnatural position – a small chance, higher for sliding/jumping defenders
    let pr = 0.06 + (p.state === 'slide' ? 0.12 : 0) + (p.state === 'header' ? 0.05 : 0);
    pr *= this.strictness;
    if (m.rng.next() < pr) {
      this.registerFoul('handball', p, null, p.pos.x, p.pos.z, 0.25 + m.rng.next() * 0.3);
      return true;
    }
    return false;
  }

  inOwnBox(p: MatchPlayer, x: number, z: number) {
    const ownGoalX = -this.m.attackDir(p.team) * PITCH.HL;
    return Math.abs(x - ownGoalX) <= PITCH.BOX_D && Math.abs(z) <= PITCH.BOX_HW;
  }

  /** Denying an obvious goal-scoring opportunity: victim heading to goal, close, and offender is last man. */
  isDOGSO(off: MatchPlayer, vic: MatchPlayer | null): boolean {
    if (!vic) return false;
    const m = this.m;
    const ad = m.attackDir(vic.team);
    const gx = ad * PITCH.HL;
    const dist = Math.hypot(gx - vic.pos.x, vic.pos.z);
    if (dist > 28) return false;
    if (m.ball.owner !== vic && !(m.ball.lastTouch === vic)) return false;
    // defenders goal-side of the victim (excluding offender and GK)
    let cover = 0;
    for (const d of m.teams[off.team].players) {
      if (d === off || d.isGK || !d.onPitch) continue;
      if ((d.pos.x - vic.pos.x) * ad > 0 && Math.abs(d.pos.z - vic.pos.z) < 15) cover++;
    }
    return cover === 0;
  }

  registerFoul(type: FoulType, off: MatchPlayer, vic: MatchPlayer | null, x: number, z: number, severity: number) {
    const m = this.m;
    const penalty = this.inOwnBox(off, x, z);
    const dogso = this.isDOGSO(off, vic);
    let card: Foul['card'] = 'none';
    const s = severity * (0.85 + this.strictness * 0.15);
    if (s > 0.86) card = 'red';
    else if (s > 0.55) card = 'yellow';
    if (type === 'handball' && dogso) card = penalty ? 'yellow' : 'red';
    if (dogso && type !== 'handball') {
      // in the box with a genuine attempt to play the ball, DOGSO is downgraded to yellow
      card = penalty && (type === 'lateTackle' || type === 'trip') ? (card === 'red' ? 'red' : 'yellow') : 'red';
    }
    const foul: Foul = { type, offender: off, victim: vic, x, z, severity, card, penalty, dogso, time: m.time };
    off.stats.fouls++;
    m.referee.onFoul(foul);
  }
}
