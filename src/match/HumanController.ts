import * as THREE from 'three';
import { clamp } from '../core/math';
import type { Input, Slot } from '../core/Input';
import { PITCH, type TeamSide } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';
import { doCross, doPass, doShoot, doSkill, doSlide, doTackle, doThrow, findPassTarget } from './PlayerActions';

export type ControlContext =
  | 'attack' | 'attackNoBall' | 'defense' | 'gk' | 'none'
  | 'freeKick' | 'penaltyShoot' | 'penaltyKeep' | 'corner' | 'throwIn' | 'goalKick' | 'kickoff';

/** Labels for the contextual touch buttons. null = hidden. */
export type SlotLabels = Partial<Record<Slot, string | null>>;

export const CONTEXT_LABELS: Record<ControlContext, SlotLabels> = {
  attack: { a: 'Pass', b: 'Shoot', c: 'Through', d: 'Cross', e: 'Skill', sprint: 'Sprint', switch: null },
  attackNoBall: { a: 'Pass', b: 'Shoot', c: 'Through', d: 'Cross', e: null, sprint: 'Sprint', switch: 'Switch' },
  defense: { a: 'Tackle', b: 'Slide', c: 'Pressure', d: 'Team Press', e: null, sprint: 'Sprint', switch: 'Switch' },
  gk: { a: 'Throw', b: 'Kick', c: 'Roll', d: null, e: null, sprint: null, switch: null },
  freeKick: { a: 'Pass', b: 'Shoot', c: null, d: 'Lob', e: 'Curve', sprint: null, switch: null },
  penaltyShoot: { a: null, b: 'Shoot', c: null, d: null, e: 'Chip', sprint: null, switch: null },
  penaltyKeep: { a: 'Dive', b: null, c: null, d: null, e: null, sprint: null, switch: null },
  corner: { a: 'Short', b: null, c: null, d: 'Cross', e: 'Low', sprint: null, switch: null },
  throwIn: { a: 'Short', b: null, c: null, d: 'Long', e: null, sprint: null, switch: null },
  goalKick: { a: 'Short', b: 'Long', c: null, d: null, e: null, sprint: null, switch: null },
  kickoff: { a: 'Pass', b: null, c: null, d: null, e: null, sprint: null, switch: null },
  none: { a: null, b: null, c: null, d: null, e: null, sprint: null, switch: null },
};

/**
 * HumanController: converts touch/keyboard/gamepad input into the controlled player's movement and
 * contextual football actions. Implements power charging, assisted aiming, player switching
 * (manual + auto), pressure/jockey, teammate press and first-time queued actions.
 */
export class HumanController {
  controlled: MatchPlayer | null = null;
  context: ControlContext = 'none';
  /** Charging power bar value for HUD (0..1), and which slot */
  charge = 0;
  chargeSlot: Slot | null = null;
  autoSwitch = true;
  assisted = true;
  private camRight = new THREE.Vector3(1, 0, 0);
  private camFwd = new THREE.Vector3(0, 0, -1);
  private switchCooldown = 0;
  private lastPossTeam: TeamSide | -1 = -1;
  teamPressActive = false;

  constructor(private m: Match, private input: Input, public team: TeamSide) {
    m.bus.on('possession', (e: { player: MatchPlayer }) => {
      if (e.player.team === this.team && !e.player.isGK) this.setControlled(e.player);
      else if (e.player.team === this.team && e.player.isGK && this.m.ball.held) this.setControlled(e.player);
    });
    m.bus.on('kick', (e: { player: MatchPlayer; receiver: MatchPlayer | null }) => {
      // pass to a teammate: control switches to the receiver as the ball travels
      if (e.player.team === this.team && e.receiver && e.receiver.team === this.team && !e.receiver.isGK) this.setControlled(e.receiver);
      else if (e.player === this.controlled && this.controlled?.isGK) this.switchToBest(null);
    });
  }

  setCameraBasis(right: THREE.Vector3, fwd: THREE.Vector3) {
    this.camRight.copy(right).setY(0).normalize();
    this.camFwd.copy(fwd).setY(0).normalize();
  }

  /** Joystick → world-space direction (magnitude 0..1). */
  stickWorld(out = new THREE.Vector3()): THREE.Vector3 {
    const mx = this.input.move.x, my = this.input.move.y;
    return out.set(this.camRight.x * mx + this.camFwd.x * my, 0, this.camRight.z * mx + this.camFwd.z * my);
  }

  setControlled(p: MatchPlayer | null) {
    if (this.controlled === p) return;
    if (this.controlled) { this.controlled.human = false; this.controlled.queuedAction = null; }
    this.controlled = p;
    if (p) { p.human = true; p.faceTarget = null; }
    this.charge = 0; this.chargeSlot = null;
    this.m.bus.emit('controlChanged', p);
  }

  /** Switch to the best teammate: in stick direction if pushed, otherwise closest to the ball. */
  switchToBest(dir: THREE.Vector3 | null) {
    const m = this.m;
    const b = m.ball.pos;
    let best: MatchPlayer | null = null, bs = -1e9;
    for (const q of m.teams[this.team].players) {
      if (!q.onPitch || q.isGK || q === this.controlled || q.state === 'fallen') continue;
      const db = Math.hypot(q.pos.x - b.x, q.pos.z - b.z);
      let s = -db;
      // prefer goal-side defenders
      const goalSide = (q.pos.x - b.x) * -m.attackDir(this.team) > 0;
      if (goalSide) s += 3;
      if (dir && (dir.x || dir.z) && this.controlled) {
        const vx = q.pos.x - this.controlled.pos.x, vz = q.pos.z - this.controlled.pos.z;
        const d = Math.hypot(vx, vz) || 1;
        const cos = (vx * dir.x + vz * dir.z) / (d * Math.hypot(dir.x, dir.z));
        s = cos * 20 - d * 0.3;
      }
      if (s > bs) { bs = s; best = q; }
    }
    if (best) this.setControlled(best);
  }

  computeContext(): ControlContext {
    const m = this.m;
    const p = this.controlled;
    const sp = m.setPieces;
    if (m.phase === 'penalty' || m.phase === 'shootout') {
      if (sp.taker && sp.taker.team === this.team) return 'penaltyShoot';
      return 'penaltyKeep';
    }
    if (m.phase === 'freeKick') return sp.taker?.team === this.team ? 'freeKick' : 'none';
    if (m.phase === 'corner') return sp.taker?.team === this.team ? 'corner' : 'none';
    if (m.phase === 'throwIn') return sp.taker?.team === this.team ? 'throwIn' : 'none';
    if (m.phase === 'goalKick') return sp.taker?.team === this.team ? 'goalKick' : 'none';
    if (m.phase === 'kickoff') return sp.taker?.team === this.team ? 'kickoff' : 'none';
    if (m.phase !== 'play' || !p) return 'none';
    if (m.ball.owner === p) return p.isGK && m.ball.held ? 'gk' : 'attack';
    const poss = m.ai.possessionTeam();
    if (poss === this.team) return 'attackNoBall';
    return 'defense';
  }

  update(dt: number) {
    const m = this.m;
    const inp = this.input;
    this.context = this.computeContext();
    this.switchCooldown -= dt;
    this.teamPressActive = false;
    // in set pieces the SetPieceSystem reads the input
    if (this.context !== 'attack' && this.context !== 'attackNoBall' && this.context !== 'defense' && this.context !== 'gk') return;
    let p = this.controlled;
    if (!p || !p.onPitch) { this.switchToBest(null); p = this.controlled; if (!p) return; }

    // ---------------- movement
    const dir = this.stickWorld();
    const mag = Math.min(1, dir.length());
    const sprint = inp.buttons.sprint.held && p.stamina > 18;
    p.sprinting = sprint && mag > 0.2;
    const maxS = p.sprinting ? p.sprintMax() : p.jogMax();
    p.desiredVel.copy(dir).multiplyScalar(mag > 0 ? maxS / Math.max(mag, 1e-3) * mag : 0);
    p.faceTarget = null;

    const B = inp.buttons;
    if (this.context === 'attack') {
      // Charging feedback
      this.updateCharge(['a', 'b', 'c', 'd']);
      const aimDir = mag > 0.25 ? dir.clone() : null;
      if (B.e.pressed && !B.b.held && !B.c.held) {
        const r = new THREE.Vector3(-Math.sin(p.heading), 0, Math.cos(p.heading));
        const side = aimDir ? Math.sign(r.dot(aimDir)) || 1 : (Math.random() < 0.5 ? -1 : 1);
        doSkill(m, p, side);
      }
      if (B.a.released) doPass(m, p, aimDir ?? p.forward(), this.power(B.a.releasedHold, 1.0), 'ground', 1);
      else if (B.c.released) {
        if (B.e.held) doShoot(m, p, { aimZ: this.aimZ(dir, mag), power: this.power(B.c.releasedHold, 0.9), kind: 'chip' });
        else doPass(m, p, aimDir ?? p.forward(), this.power(B.c.releasedHold, 1.0), 'through', 1);
      } else if (B.d.released) {
        const nearBox = Math.abs(m.attackDir(p.team) * PITCH.HL - p.pos.x) < 40;
        if (nearBox && Math.abs(p.pos.z) > 8) doCross(m, p, this.power(B.d.releasedHold, 1.0), 1, B.d.releasedHold < 0.12);
        else doPass(m, p, aimDir ?? p.forward(), this.power(B.d.releasedHold, 1.0), 'lofted', 1);
      } else if (B.b.released) {
        doShoot(m, p, { aimZ: this.aimZ(dir, mag), power: this.power(B.b.releasedHold, 0.9), kind: B.e.held ? 'finesse' : 'normal' });
      }
      return;
    }

    if (this.context === 'gk') {
      p.desiredVel.multiplyScalar(0.4);
      const aimDir = mag > 0.25 ? dir.clone() : null;
      if (B.a.pressed) doThrow(m, p, aimDir, false);
      else if (B.b.pressed) doThrow(m, p, aimDir, true);
      else if (B.c.pressed) doThrow(m, p, aimDir, false);
      return;
    }

    if (this.context === 'attackNoBall') {
      // queue first-time actions while the ball travels to us
      const aimDir = mag > 0.25 ? dir.clone() : p.forward();
      if (B.b.pressed) p.queuedAction = { kind: 'shoot', power: 0.75, dir: aimDir };
      else if (B.a.pressed) p.queuedAction = { kind: 'pass', power: 0.4, dir: aimDir };
      else if (B.c.pressed) p.queuedAction = { kind: 'through', power: 0.5, dir: aimDir };
      else if (B.d.pressed) p.queuedAction = { kind: 'cross', power: 0.7, dir: aimDir };
      if (B.switch.pressed && this.switchCooldown <= 0) { this.switchToBest(mag > 0.3 ? dir : null); this.switchCooldown = 0.25; }
      return;
    }

    // ---------------- defense
    if (B.switch.pressed && this.switchCooldown <= 0) {
      this.switchToBest(mag > 0.3 ? dir : null); this.switchCooldown = 0.25;
      return;
    }
    const carrier = m.ball.owner && m.ball.owner.team !== this.team ? m.ball.owner : null;
    if (B.c.held && carrier) {
      // Pressure / jockey: move goal-side of the carrier, face the ball
      const ownGoalX = -m.attackDir(this.team) * PITCH.HL;
      const gx = ownGoalX - carrier.pos.x, gz = -carrier.pos.z;
      const gl = Math.hypot(gx, gz) || 1;
      const tx = carrier.pos.x + (gx / gl) * 1.5 + carrier.vel.x * 0.2 + dir.x * 1.5;
      const tz = carrier.pos.z + (gz / gl) * 1.5 + carrier.vel.z * 0.2 + dir.z * 1.5;
      const dx = tx - p.pos.x, dz = tz - p.pos.z;
      const d = Math.hypot(dx, dz);
      const s = Math.min(sprint ? p.sprintMax() : p.jogMax(), d * 3);
      p.desiredVel.set(d > 0.05 ? (dx / d) * s : 0, 0, d > 0.05 ? (dz / d) * s : 0);
      p.faceTarget = m.ball.pos;
    }
    if (B.d.held) this.teamPressActive = true;
    if (B.a.pressed) doTackle(m, p);
    else if (B.b.pressed) {
      const lead = carrier ? m.ball.pos.clone().addScaledVector(carrier.vel, 0.3).sub(p.pos) : (mag > 0.2 ? dir : p.forward());
      doSlide(m, p, mag > 0.3 ? dir : lead);
    }

    // auto-switch on defence when the ball is far from our player
    if (this.autoSwitch && this.switchCooldown <= 0 && mag < 0.15) {
      const db = Math.hypot(p.pos.x - m.ball.pos.x, p.pos.z - m.ball.pos.z);
      if (db > 22) { this.switchToBest(null); this.switchCooldown = 1.2; }
    }
  }

  /** Map hold duration to 0..1 power. */
  power(hold: number, full: number) { return clamp(0.12 + (hold / full) * 0.88, 0.12, 1); }

  /** Lateral aim on goal from stick (null = auto). */
  aimZ(dir: THREE.Vector3, mag: number): number | null {
    if (mag < 0.25) return null;
    return clamp((dir.z / mag) * 1.3, -1, 1);
  }

  private updateCharge(slots: Slot[]) {
    this.charge = 0; this.chargeSlot = null;
    for (const s of slots) {
      const b = this.input.buttons[s];
      if (b.held) { this.chargeSlot = s; this.charge = clamp(b.holdTime / (s === 'b' ? 0.9 : 1.0), 0, 1); }
    }
  }

  /** Execute a queued first-time action when the ball arrives (called by Match on contact). */
  executeQueued(p: MatchPlayer): boolean {
    const q = p.queuedAction;
    if (!q) return false;
    p.queuedAction = null;
    const m = this.m;
    const by = m.ball.pos.y;
    if (q.kind === 'shoot') {
      const mag = Math.hypot(q.dir.x, q.dir.z);
      doShoot(m, p, { aimZ: this.aimZ(q.dir, mag || 1), power: q.power, kind: by > 1.3 ? 'header' : by > 0.35 ? 'volley' : 'normal' });
    } else if (q.kind === 'cross') doCross(m, p, q.power, 1.1);
    else doPass(m, p, q.dir, q.power, q.kind === 'through' ? 'through' : 'ground', 1.15);
    return true;
  }

  /** Helper for teammate-press: returns the nearest non-controlled teammate to the carrier. */
  teamPresser(): MatchPlayer | null {
    const m = this.m;
    const c = m.ball.owner;
    if (!c) return null;
    let best: MatchPlayer | null = null, bd = 1e9;
    for (const q of m.teams[this.team].players) {
      if (q === this.controlled || q.isGK || !q.onPitch) continue;
      const d = Math.hypot(q.pos.x - c.pos.x, q.pos.z - c.pos.z);
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  }
}

export { findPassTarget };
