import type { EventBus } from '../core/EventBus';
import { settings } from '../save/Settings';

/**
 * AudioSystem: all sounds are synthesised at runtime with WebAudio (no external/copyrighted audio).
 * Modular buses: sfx, crowd, ui → master. Crowd ambience is filtered noise whose intensity follows
 * match excitement; reactions (cheer, groan, oooh, whistle-jeer) are layered bursts.
 */
export class AudioSystem {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private crowd!: GainNode;
  private ui!: GainNode;
  private noiseBuf!: AudioBuffer;
  private crowdBed: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private crowdLevel = 0.3;
  private crowdTarget = 0.3;
  private unsubs: (() => void)[] = [];
  private lastBounce = 0;

  /** Must be called from a user gesture (mobile autoplay policy). */
  unlock() {
    if (!this.ctx) {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC() as AudioContext;
      const c = this.ctx;
      this.master = c.createGain(); this.master.connect(c.destination);
      this.sfx = c.createGain(); this.sfx.connect(this.master);
      this.crowd = c.createGain(); this.crowd.connect(this.master);
      this.ui = c.createGain(); this.ui.connect(this.master);
      const len = c.sampleRate * 2;
      this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      // pink-ish noise
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048; d[i] = (b0 + b1 + b2 + w * 0.02) * 1.6; }
      this.applyVolumes();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  applyVolumes() {
    if (!this.ctx) return;
    const s = settings.data;
    this.master.gain.value = s.masterVol;
    this.sfx.gain.value = s.sfxVol;
    this.crowd.gain.value = s.crowdVol;
    this.ui.gain.value = s.uiVol;
  }

  private get t() { return this.ctx!.currentTime; }

  private noise(out: AudioNode, dur: number, gain: number, type: BiquadFilterType, freq: number, q = 1, attack = 0.005, when = 0) {
    if (!this.ctx) return;
    const c = this.ctx, t0 = this.t + when;
    const src = c.createBufferSource(); src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(out);
    src.start(t0, Math.random() * 1.5); src.stop(t0 + dur + 0.05);
    return { f, g, src };
  }

  private tone(out: AudioNode, freq: number, dur: number, gain: number, type: OscillatorType = 'sine', when = 0, slideTo?: number) {
    if (!this.ctx) return;
    const c = this.ctx, t0 = this.t + when;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(out);
    o.start(t0); o.stop(t0 + dur + 0.05);
    return o;
  }

  // ---------------------------------------------------------------- sound library
  kick(power: number) {
    const p = Math.min(1, power / 30);
    this.tone(this.sfx, 140 + p * 60, 0.09, 0.5 + p * 0.4, 'sine', 0, 55);
    this.noise(this.sfx, 0.06, 0.25 + p * 0.35, 'bandpass', 1800, 0.8);
  }
  bounce(speed: number) {
    const now = performance.now();
    if (now - this.lastBounce < 60 || speed < 1.2) return;
    this.lastBounce = now;
    const g = Math.min(0.35, speed / 30);
    this.tone(this.sfx, 95, 0.07, g, 'sine', 0, 50);
    this.noise(this.sfx, 0.04, g * 0.5, 'lowpass', 900);
  }
  post() {
    for (const [f, g] of [[620, 0.3], [1240, 0.15], [1870, 0.08]]) this.tone(this.sfx, f, 0.9, g, 'triangle');
    this.noise(this.sfx, 0.05, 0.3, 'highpass', 2500);
  }
  net() { this.noise(this.sfx, 0.45, 0.35, 'bandpass', 700, 0.6, 0.01); this.noise(this.sfx, 0.25, 0.2, 'highpass', 3000, 0.5, 0.005, 0.03); }
  catchBall() { this.tone(this.sfx, 180, 0.08, 0.35, 'sine', 0, 90); this.noise(this.sfx, 0.08, 0.25, 'lowpass', 1200); }
  tackle() { this.noise(this.sfx, 0.18, 0.3, 'lowpass', 500, 0.7, 0.01); this.tone(this.sfx, 80, 0.12, 0.3, 'sine', 0, 45); }
  whistle(kind: 'short' | 'long' | 'half' | 'full' | 'goal') {
    if (!this.ctx) return;
    const pat: [number, number][] = kind === 'short' ? [[0, 0.22]] : kind === 'long' ? [[0, 0.75]] : kind === 'goal' ? [[0, 0.35]] : kind === 'half' ? [[0, 0.3], [0.4, 0.9]] : [[0, 0.3], [0.4, 0.3], [0.85, 1.1]];
    for (const [at, dur] of pat) {
      const c = this.ctx, t0 = this.t + at;
      const o = c.createOscillator(); o.type = 'square'; o.frequency.value = 2900;
      const lfo = c.createOscillator(); lfo.frequency.value = 32; const lg = c.createGain(); lg.gain.value = 140;
      lfo.connect(lg); lg.connect(o.frequency);
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3000; f.Q.value = 4;
      const g = c.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02);
      g.gain.setValueAtTime(0.22, t0 + dur - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(f); f.connect(g); g.connect(this.sfx);
      o.start(t0); lfo.start(t0); o.stop(t0 + dur + 0.05); lfo.stop(t0 + dur + 0.05);
    }
  }
  cheer(intensity = 1, dur = 4) {
    this.noise(this.crowd, dur, 0.5 * intensity, 'bandpass', 1100, 0.5, 0.25);
    this.noise(this.crowd, dur * 0.9, 0.35 * intensity, 'bandpass', 2300, 0.7, 0.3, 0.1);
    // voices: many detuned vowel-ish tones
    for (let i = 0; i < 8; i++) this.tone(this.crowd, 220 + Math.random() * 280, dur * 0.7, 0.012 * intensity, 'sawtooth', Math.random() * 0.4);
    this.crowdTarget = Math.min(1, this.crowdTarget + 0.5 * intensity);
  }
  groan() {
    const n = this.noise(this.crowd, 1.6, 0.35, 'bandpass', 600, 0.8, 0.1);
    if (n) n.f.frequency.exponentialRampToValueAtTime(260, this.t + 1.5);
  }
  oooh() {
    const n = this.noise(this.crowd, 1.4, 0.4, 'bandpass', 500, 1.2, 0.15);
    if (n) { n.f.frequency.exponentialRampToValueAtTime(900, this.t + 0.5); n.f.frequency.exponentialRampToValueAtTime(400, this.t + 1.3); }
  }
  jeer() { this.noise(this.crowd, 1.8, 0.3, 'bandpass', 350, 2, 0.2); for (let i = 0; i < 5; i++) this.tone(this.crowd, 110 + Math.random() * 60, 1.5, 0.015, 'sawtooth', Math.random() * 0.3); }
  click() { this.tone(this.ui, 880, 0.05, 0.15, 'triangle', 0, 660); }
  back() { this.tone(this.ui, 520, 0.07, 0.13, 'triangle', 0, 380); }
  confirm() { this.tone(this.ui, 660, 0.07, 0.15, 'triangle'); this.tone(this.ui, 990, 0.1, 0.13, 'triangle', 0.06); }
  fanfare() { [523, 659, 784, 1046].forEach((f, i) => this.tone(this.ui, f, 0.35, 0.12, 'triangle', i * 0.12)); }
  error() { this.tone(this.ui, 220, 0.15, 0.15, 'square', 0, 150); }

  /** Continuous crowd ambience. */
  startCrowd() {
    if (!this.ctx || this.crowdBed) return;
    const c = this.ctx;
    const src = c.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const filter = c.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 700; filter.Q.value = 0.4;
    const gain = c.createGain(); gain.gain.value = 0.0001;
    src.connect(filter); filter.connect(gain); gain.connect(this.crowd);
    src.start();
    this.crowdBed = { src, gain, filter };
  }
  stopCrowd() {
    if (!this.crowdBed) return;
    try { this.crowdBed.src.stop(); } catch { /* already stopped */ }
    this.crowdBed.gain.disconnect();
    this.crowdBed = null;
  }
  setExcitement(v: number) { this.crowdTarget = Math.max(this.crowdTarget, v); }

  update(dt: number, baseExcite: number) {
    this.crowdTarget += (baseExcite - this.crowdTarget) * Math.min(1, dt * 0.6);
    this.crowdLevel += (this.crowdTarget - this.crowdLevel) * Math.min(1, dt * 2.5);
    if (this.crowdBed && this.ctx) {
      this.crowdBed.gain.gain.setTargetAtTime(0.12 + this.crowdLevel * 0.45, this.t, 0.1);
      this.crowdBed.filter.frequency.setTargetAtTime(500 + this.crowdLevel * 900, this.t, 0.2);
    }
  }
  get excitement() { return this.crowdLevel; }

  /** Wire to a match's event bus. */
  attach(bus: EventBus, humanTeam: number) {
    this.detach();
    const on = (e: string, fn: (x: any) => void) => this.unsubs.push(bus.on(e, fn));
    on('kick', (e) => this.kick(e.speed ?? 15));
    on('ballBounce', (s) => this.bounce(s));
    on('post', () => { this.post(); this.oooh(); });
    on('net', () => this.net());
    on('whistle', (e) => this.whistle(e.kind));
    on('save', (e) => { if (e.caught) this.catchBall(); this.oooh(); });
    on('miss', () => this.groan());
    on('goal', (e) => { this.cheer(e.team === 0 ? 1.2 : 0.7, 5); if (humanTeam !== -1 && e.team !== humanTeam) this.groan(); });
    on('goalSfx', () => this.cheer(0.8, 3));
    on('foul', () => { this.tackle(); this.jeer(); });
    on('card', () => this.jeer());
    on('shot', () => this.setExcitement(0.75));
    on('fkResult', (r) => r === 'goal' ? this.fanfare() : null);
  }
  detach() { for (const u of this.unsubs) u(); this.unsubs = []; }
}
export const audio = new AudioSystem();
