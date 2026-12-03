import type { AnimAction } from './MatchPlayer';
import type { Match } from './Match';

/**
 * Replay: fixed-size ring buffer of compact snapshots (30 Hz, ~8 s) of all actors. Used for goal
 * replays with a cinematic camera. Memory-bounded (preallocated Float32Arrays) for mobile.
 */
const HZ = 30;
const SECONDS = 8;
const FRAMES = HZ * SECONDS;
const PER_ACTOR = 7; // x, z, heading, jumpY, animT, speed, vy(unused)

export interface ReplayActorFrame { x: number; z: number; heading: number; jumpY: number; animT: number; speed: number; action: AnimAction; variant: string; side: number; state: string; }

export class Replay {
  private actors = 0;
  private data: Float32Array;
  private ball: Float32Array;                 // x,y,z,qx,qy,qz,qw
  private actions: string[][];                // per frame per actor "action|variant|side|state"
  private head = 0;
  private count = 0;
  private acc = 0;
  playing = false;
  playT = 0;
  playDur = 0;
  private startFrame = 0;

  constructor(maxActors = 26) {
    this.actors = maxActors;
    this.data = new Float32Array(FRAMES * maxActors * PER_ACTOR);
    this.ball = new Float32Array(FRAMES * 7);
    this.actions = Array.from({ length: FRAMES }, () => new Array(maxActors).fill('none||1|normal'));
  }

  reset() { this.head = 0; this.count = 0; this.acc = 0; this.playing = false; }

  record(m: Match, dt: number) {
    if (this.playing) return;
    this.acc += dt;
    if (this.acc < 1 / HZ) return;
    this.acc -= 1 / HZ;
    const f = this.head;
    const actors = m.replayActors();
    for (let i = 0; i < this.actors; i++) {
      const a = actors[i];
      const o = (f * this.actors + i) * PER_ACTOR;
      if (!a) { this.data[o] = 9999; continue; }
      this.data[o] = a.pos.x; this.data[o + 1] = a.pos.z; this.data[o + 2] = a.heading; this.data[o + 3] = a.jumpY;
      this.data[o + 4] = a.anim.t; this.data[o + 5] = Math.hypot(a.vel.x, a.vel.z);
      this.actions[f][i] = `${a.anim.action}|${a.anim.variant}|${a.anim.side}|${(a as any).state ?? 'normal'}|${a.sprinting ? 1 : 0}`;
    }
    const b = m.ball;
    const bo = f * 7;
    this.ball[bo] = b.pos.x; this.ball[bo + 1] = b.pos.y; this.ball[bo + 2] = b.pos.z;
    this.ball[bo + 3] = b.rot.x; this.ball[bo + 4] = b.rot.y; this.ball[bo + 5] = b.rot.z; this.ball[bo + 6] = b.rot.w;
    this.head = (this.head + 1) % FRAMES;
    this.count = Math.min(FRAMES, this.count + 1);
  }

  /** Begin playback of the last `seconds` (default 5). */
  start(seconds = 5) {
    const n = Math.min(this.count, Math.floor(seconds * HZ));
    if (n < 10) return false;
    this.startFrame = (this.head - n + FRAMES) % FRAMES;
    this.playDur = n / HZ;
    this.playT = 0;
    this.playing = true;
    return true;
  }
  stop() { this.playing = false; }

  update(dt: number, speed = 0.75) {
    if (!this.playing) return;
    this.playT += dt * speed;
    if (this.playT >= this.playDur) this.playing = false;
  }

  private frameIndex(): [number, number, number] {
    const ft = this.playT * HZ;
    const i0 = Math.floor(ft);
    const frac = ft - i0;
    const total = Math.floor(this.playDur * HZ);
    const a = (this.startFrame + Math.min(i0, total - 1)) % FRAMES;
    const b = (this.startFrame + Math.min(i0 + 1, total - 1)) % FRAMES;
    return [a, b, frac];
  }

  actorFrame(i: number, out: ReplayActorFrame): ReplayActorFrame | null {
    const [fa, fb, t] = this.frameIndex();
    const oa = (fa * this.actors + i) * PER_ACTOR, ob = (fb * this.actors + i) * PER_ACTOR;
    if (this.data[oa] === 9999) return null;
    const lerp = (k: number) => this.data[oa + k] + (this.data[ob + k] - this.data[oa + k]) * t;
    out.x = lerp(0); out.z = lerp(1);
    let ha = this.data[oa + 2], hb = this.data[ob + 2];
    if (hb - ha > Math.PI) hb -= Math.PI * 2; else if (ha - hb > Math.PI) hb += Math.PI * 2;
    out.heading = ha + (hb - ha) * t;
    out.jumpY = lerp(3); out.animT = lerp(4); out.speed = lerp(5);
    const [action, variant, side, state, spr] = this.actions[fa][i].split('|');
    out.action = action as AnimAction; out.variant = variant; out.side = Number(side); out.state = state;
    (out as any).sprinting = spr === '1';
    return out;
  }

  ballFrame(out: { x: number; y: number; z: number; q: [number, number, number, number] }) {
    const [fa, fb, t] = this.frameIndex();
    const a = fa * 7, b = fb * 7;
    out.x = this.ball[a] + (this.ball[b] - this.ball[a]) * t;
    out.y = this.ball[a + 1] + (this.ball[b + 1] - this.ball[a + 1]) * t;
    out.z = this.ball[a + 2] + (this.ball[b + 2] - this.ball[a + 2]) * t;
    out.q = [this.ball[a + 3], this.ball[a + 4], this.ball[a + 5], this.ball[a + 6]];
    return out;
  }
}
