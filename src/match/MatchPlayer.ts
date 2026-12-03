import * as THREE from 'three';
import type { PlayerData, Position, AttrKey } from '../data/types';
import { lineOf } from '../data/positions';
import { clamp, wrapAngle, damp } from '../core/math';
import { BALL_R, type TeamSide } from './constants';
import type { Ball } from './Ball';

export type PState =
  | 'normal' | 'kick' | 'tackle' | 'slide' | 'fallen' | 'getup' | 'header' | 'dive' | 'celebrate'
  | 'gkHold' | 'skill' | 'throwIn' | 'injured' | 'catch' | 'react' | 'offPitch' | 'setPiece';

/** Animation actions understood by both the procedural animator and Meshy clip mapper. */
export type AnimAction =
  | 'none' | 'kick' | 'pass' | 'chip' | 'cross' | 'volley' | 'header' | 'tackle' | 'slide' | 'fall' | 'getup'
  | 'dive' | 'catch' | 'parry' | 'punch' | 'throw' | 'gkKick' | 'throwIn' | 'skill' | 'trap' | 'shoulder' | 'stumble'
  | 'celebrate' | 'dejected' | 'clap' | 'injured' | 'whistle' | 'point' | 'card' | 'advantage' | 'gkReady' | 'placeBall' | 'wave';

export interface AnimState {
  action: AnimAction;
  t: number;          // seconds into action
  dur: number;        // duration
  variant: string;    // celebration id, dive side etc.
  side: number;       // -1 left / +1 right (dive / point direction relative to body)
  loop: boolean;
}

export interface PlayerMatchStats {
  goals: number; assists: number; shots: number; shotsOnTarget: number; passes: number; passesCompleted: number;
  tackles: number; tacklesWon: number; interceptions: number; fouls: number; saves: number; rating: number; minutes: number;
}

/**
 * Runtime representation of a footballer on the pitch: physics state + locomotion (PlayerController),
 * action state machine, stamina and cards. Decisions are made by HumanController or AIManager which
 * write `desiredVel`, `sprinting`, `faceTarget` and call actions in PlayerActions.
 */
export class MatchPlayer {
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  heading = 0;               // radians, 0 = +x
  desiredVel = new THREE.Vector3();
  sprinting = false;
  faceTarget: THREE.Vector3 | null = null;
  state: PState = 'normal';
  stateTime = 0;
  stateDur = 0;
  anim: AnimState = { action: 'none', t: 0, dur: 0, variant: '', side: 1, loop: false };
  stamina = 100;
  yellow = 0;
  sentOff = false;
  injured = false;
  active = true;
  human = false;
  /** seconds; cannot touch the ball until this match time */
  noTouchUntil = 0;
  /** seconds; immune to standard tackles until (skill moves) */
  evadeUntil = 0;
  /** time of last possession gain */
  gainedAt = -10;
  /** player is the intended receiver of the ball currently travelling */
  expectingPass = false;
  /** queued first-time action set by human while ball travels toward them */
  queuedAction: { kind: 'shoot' | 'pass' | 'through' | 'cross'; power: number; dir: THREE.Vector3 } | null = null;
  // AI scratch
  aiTarget = new THREE.Vector3();
  aiTimer = Math.random() * 0.3;
  aiDecisionTimer = Math.random() * 0.5;
  runUntil = 0;
  runTarget = new THREE.Vector3();
  markId = -1;
  homeX = 0; homeZ = 0;
  dribbleTouch = 0;
  heavyTouchTimer = 0;
  slideDir = new THREE.Vector3();
  jumpY = 0;
  stats: PlayerMatchStats = { goals: 0, assists: 0, shots: 0, shotsOnTarget: 0, passes: 0, passesCompleted: 0, tackles: 0, tacklesWon: 0, interceptions: 0, fouls: 0, saves: 0, rating: 6.0, minutes: 0 };
  /** Index into the match's flat players array (stable) */
  idx = 0;

  readonly line: 'GK' | 'DEF' | 'MID' | 'ATT';

  constructor(public data: PlayerData, public team: TeamSide, public slot: number, public role: Position) {
    this.line = lineOf(role);
    this.stamina = Math.max(40, data.fitness ?? 100);
  }

  get isGK() { return this.role === 'GK'; }
  get name() { return this.data.lastName; }
  get speed() { return Math.hypot(this.vel.x, this.vel.z); }
  get onPitch() { return this.active && !this.sentOff && this.state !== 'offPitch'; }
  get canAct() {
    return this.onPitch && (this.state === 'normal' || this.state === 'setPiece' || this.state === 'gkHold' || this.state === 'skill');
  }

  setRole(role: Position) { this.role = role; (this as any).line = lineOf(role); }

  /** Attribute 0..1 with fatigue penalty for physical/technical execution. */
  a(k: AttrKey): number {
    const fat = this.stamina < 60 ? (60 - this.stamina) / 60 * 0.18 : 0;
    return clamp(this.data.attrs[k] / 100 - fat * (k === 'sprintSpeed' || k === 'acceleration' ? 1 : 0.5), 0.05, 1);
  }

  /** Top speeds (m/s) derived from attributes. Pace 99 ≈ 9.6 m/s sprint. */
  sprintMax() { return 6.2 + this.a('sprintSpeed') * 3.4; }
  jogMax() { return 4.2 + this.a('sprintSpeed') * 1.2; }
  accel() { return 4.5 + this.a('acceleration') * 5.5; }
  turnRate() { return 5.5 + this.a('agility') * 7 + this.a('balance') * 2; }

  forward(out = new THREE.Vector3()) { return out.set(Math.cos(this.heading), 0, Math.sin(this.heading)); }

  setState(s: PState, dur = 0) { this.state = s; this.stateTime = 0; this.stateDur = dur; }

  play(action: AnimAction, dur: number, variant = '', side = 1, loop = false) {
    this.anim.action = action; this.anim.t = 0; this.anim.dur = dur; this.anim.variant = variant; this.anim.side = side; this.anim.loop = loop;
  }

  /**
   * Locomotion integration. Speed and acceleration curves depend on attributes, sprinting drains
   * stamina, sharp turns at speed bleed velocity (momentum), and some states lock movement.
   */
  updateMovement(dt: number, hasBall: boolean) {
    this.stateTime += dt;
    if (this.anim.action !== 'none') {
      this.anim.t += dt;
      if (!this.anim.loop && this.anim.t >= this.anim.dur) this.anim.action = 'none';
    }
    // timed states
    if (this.stateDur > 0 && this.stateTime >= this.stateDur) {
      if (this.state === 'fallen') { this.setState('getup', 0.7); this.play('getup', 0.7); }
      else if (this.state === 'slide') { this.setState('getup', 0.55); this.play('getup', 0.55); }
      else if (this.state === 'dive') { this.setState('getup', 0.6); this.play('getup', 0.6); }
      else if (this.state !== 'normal' && this.state !== 'gkHold' && this.state !== 'setPiece' && this.state !== 'celebrate' && this.state !== 'offPitch' && this.state !== 'injured') this.setState('normal');
    }

    const locked = this.state === 'fallen' || this.state === 'getup' || this.state === 'injured' || this.state === 'catch';
    if (this.state === 'slide') {
      // sliding: decelerating glide in slide direction
      const k = Math.max(0, 1 - this.stateTime / this.stateDur);
      this.vel.copy(this.slideDir).multiplyScalar(7.5 * k * k + 0.3);
    } else if (this.state === 'dive') {
      this.vel.multiplyScalar(Math.exp(-3.5 * dt));
    } else if (locked) {
      this.vel.multiplyScalar(Math.exp(-6 * dt));
    } else {
      let maxS = this.sprinting ? this.sprintMax() : this.jogMax();
      if (hasBall) maxS *= 0.86 + this.a('dribbling') * 0.1;
      if (this.state === 'kick' || this.state === 'header' || this.state === 'tackle' || this.state === 'throwIn') maxS *= 0.35;
      if (this.injured) maxS *= 0.45;
      if (this.isGK && this.state === 'gkHold') maxS = Math.min(maxS, 3);
      // desired velocity limited
      const dv = this.desiredVel;
      const dmag = Math.hypot(dv.x, dv.z);
      let tx = dv.x, tz = dv.z;
      if (dmag > maxS) { tx = (tx / dmag) * maxS; tz = (tz / dmag) * maxS; }
      // momentum: when desired direction differs strongly from current velocity at speed, turning is limited
      const sp = this.speed;
      const ax = tx - this.vel.x, az = tz - this.vel.z;
      const amag = Math.hypot(ax, az);
      let acc = this.accel();
      const decelerating = Math.hypot(tx, tz) < sp;
      if (decelerating) acc *= 1.6;
      if (sp > 4 && dmag > 0.1) {
        const cosA = (this.vel.x * tx + this.vel.z * tz) / (sp * Math.max(0.01, Math.hypot(tx, tz)));
        if (cosA < 0.5) acc *= 0.55 + 0.45 * this.a('agility');
      }
      if (amag > 1e-4) {
        const step = Math.min(amag, acc * dt);
        this.vel.x += (ax / amag) * step; this.vel.z += (az / amag) * step;
      }
    }
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.vel.y = 0;

    // heading
    let targetH: number | null = null;
    if (this.faceTarget && this.state !== 'slide') targetH = Math.atan2(this.faceTarget.z - this.pos.z, this.faceTarget.x - this.pos.x);
    else if (this.speed > 0.4 && this.state !== 'dive') targetH = Math.atan2(this.vel.z, this.vel.x);
    if (targetH !== null && !locked && this.state !== 'dive') {
      const diff = wrapAngle(targetH - this.heading);
      const maxTurn = this.turnRate() * dt * (this.sprinting ? 0.75 : 1);
      this.heading = wrapAngle(this.heading + clamp(diff, -maxTurn, maxTurn));
    }

    // stamina model
    const sp = this.speed;
    if (this.sprinting && sp > 5) this.stamina -= dt * (0.85 - this.a('stamina') * 0.5);
    else if (sp > 3.5) this.stamina -= dt * 0.03;
    else this.stamina += dt * (0.12 + this.a('stamina') * 0.1);
    this.stamina = clamp(this.stamina, 15, 100);

    // jump height decay (header)
    if (this.state === 'header') {
      const t = this.stateTime / Math.max(0.01, this.stateDur);
      this.jumpY = Math.sin(Math.PI * clamp(t, 0, 1)) * (0.25 + this.a('jumping') * 0.45);
    } else this.jumpY *= Math.exp(-10 * dt);
  }

  /**
   * Dribbling: the ball is kept ahead of the dominant foot with periodic touches. Faster running
   * pushes the ball further ahead; poor dribblers occasionally take a heavy touch which frees the ball.
   */
  updateDribble(ball: Ball, dt: number, time: number, rand: () => number): boolean {
    const sp = this.speed;
    const fwdX = Math.cos(this.heading), fwdZ = Math.sin(this.heading);
    this.dribbleTouch += dt * (2.2 + sp * 0.35);
    const phase = Math.sin(this.dribbleTouch * Math.PI);
    const ctrl = (this.a('dribbling') + this.a('ballControl')) * 0.5;
    const ahead = 0.42 + sp * (0.07 + (1 - ctrl) * 0.05) + Math.max(0, phase) * sp * 0.035;
    const footSide = this.data.foot === 'L' ? -0.12 : 0.12;
    const tx = this.pos.x + fwdX * ahead - fwdZ * footSide;
    const tz = this.pos.z + fwdZ * ahead + fwdX * footSide;
    const k = damp(this.state === 'skill' ? 18 : 14, dt);
    const nx = ball.pos.x + (tx - ball.pos.x) * k;
    const nz = ball.pos.z + (tz - ball.pos.z) * k;
    ball.vel.set((nx - ball.pos.x) / Math.max(dt, 1e-4), 0, (nz - ball.pos.z) / Math.max(dt, 1e-4));
    ball.pos.set(nx, BALL_R, nz);
    ball.spin.set(ball.vel.z / BALL_R, 0, -ball.vel.x / BALL_R);
    // heavy touch when sprinting with poor control
    if (this.sprinting && sp > 6.5) {
      this.heavyTouchTimer += dt;
      if (this.heavyTouchTimer > 0.6) {
        this.heavyTouchTimer = 0;
        const p = (1 - ctrl) * 0.22;
        if (rand() < p) {
          ball.owner = null;
          ball.vel.set(fwdX * (sp + 3.5), 0, fwdZ * (sp + 3.5));
          this.noTouchUntil = time + 0.35;
          return false;
        }
      }
    } else this.heavyTouchTimer = 0;
    return true;
  }

  /** Approximate time for this player to reach a point (used for chasing/interceptions). */
  timeToReach(x: number, z: number): number {
    const d = Math.hypot(x - this.pos.x, z - this.pos.z);
    const vmax = this.sprintMax();
    const facing = Math.cos(Math.atan2(z - this.pos.z, x - this.pos.x) - this.heading);
    const turnPenalty = (1 - facing) * 0.25;
    const tAcc = vmax / this.accel();
    const dAcc = 0.5 * vmax * tAcc;
    const t = d < dAcc ? Math.sqrt((2 * d) / this.accel()) : tAcc + (d - dAcc) / vmax;
    return t + turnPenalty + (this.canAct ? 0 : 0.6);
  }

  resetMatchState() {
    this.vel.set(0, 0, 0); this.desiredVel.set(0, 0, 0);
    this.state = this.sentOff ? 'offPitch' : 'normal'; this.stateTime = 0; this.stateDur = 0;
    this.anim.action = 'none'; this.faceTarget = null; this.queuedAction = null; this.expectingPass = false;
    this.jumpY = 0;
  }
}
