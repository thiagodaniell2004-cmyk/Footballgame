/**
 * Unified input layer. Touch controls, keyboard and gamepad all write into generic
 * "slots" (a..e, sprint, switch, pause). The HumanController maps slots to contextual
 * football actions (e.g. slot A = Pass in attack, Tackle in defence) so the same
 * physical button changes meaning with the game situation, as on real mobile football games.
 */
export type Slot = 'a' | 'b' | 'c' | 'd' | 'e' | 'sprint' | 'switch' | 'pause';
export const SLOTS: Slot[] = ['a', 'b', 'c', 'd', 'e', 'sprint', 'switch', 'pause'];

export class ButtonState {
  held = false;
  pressed = false;
  released = false;
  holdTime = 0;
  /** Hold duration at the moment of release (used for power). */
  releasedHold = 0;
}

type Source = 'touch' | 'key' | 'pad';

const KEYMAP: Record<string, Slot> = {
  KeyJ: 'a', Space: 'a',
  KeyK: 'b',
  KeyL: 'c',
  KeyI: 'd',
  KeyU: 'e',
  ShiftLeft: 'sprint', ShiftRight: 'sprint',
  KeyQ: 'switch',
  Escape: 'pause', KeyP: 'pause',
};

// Standard gamepad mapping
const PADMAP: [number, Slot][] = [
  [0, 'a'], [1, 'b'], [3, 'c'], [2, 'd'], [5, 'e'], [7, 'sprint'], [4, 'switch'], [9, 'pause'],
];

export class Input {
  readonly buttons: Record<Slot, ButtonState>;
  /** Movement stick, x right, y up (screen space), magnitude 0..1 */
  move = { x: 0, y: 0 };
  /** Secondary aim stick for gamepads / free camera */
  look = { x: 0, y: 0 };
  sensitivity = 1;
  deadzone = 0.12;
  gamepadConnected = false;

  private holds: Record<Source, Set<Slot>> = { touch: new Set(), key: new Set(), pad: new Set() };
  private touchMove = { x: 0, y: 0 };
  private keys = new Set<string>();
  private padMove = { x: 0, y: 0 };
  enabled = true;

  constructor() {
    this.buttons = {} as Record<Slot, ButtonState>;
    for (const s of SLOTS) this.buttons[s] = new ButtonState();
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.keys.add(e.code);
      const slot = KEYMAP[e.code];
      if (slot) { this.holds.key.add(slot); if (e.code === 'Space') e.preventDefault(); }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      const slot = KEYMAP[e.code];
      if (slot) {
        // only release if no other key maps to the slot is still down
        const still = Object.entries(KEYMAP).some(([k, s]) => s === slot && this.keys.has(k));
        if (!still) this.holds.key.delete(slot);
      }
    });
    window.addEventListener('blur', () => { this.keys.clear(); this.holds.key.clear(); this.holds.touch.clear(); });
    window.addEventListener('gamepadconnected', () => (this.gamepadConnected = true));
    window.addEventListener('gamepaddisconnected', () => (this.gamepadConnected = false));
  }

  setTouchButton(slot: Slot, down: boolean) {
    if (down) this.holds.touch.add(slot); else this.holds.touch.delete(slot);
  }
  setTouchMove(x: number, y: number) { this.touchMove.x = x; this.touchMove.y = y; }
  releaseAllTouch() { this.holds.touch.clear(); this.touchMove.x = 0; this.touchMove.y = 0; }

  private pollGamepad() {
    this.holds.pad.clear();
    this.padMove.x = 0; this.padMove.y = 0;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p) continue;
      this.gamepadConnected = true;
      const ax = p.axes[0] ?? 0, ay = p.axes[1] ?? 0;
      if (Math.hypot(ax, ay) > 0.15) { this.padMove.x = ax; this.padMove.y = -ay; }
      this.look.x = p.axes[2] ?? 0; this.look.y = -(p.axes[3] ?? 0);
      for (const [idx, slot] of PADMAP) if (p.buttons[idx]?.pressed) this.holds.pad.add(slot);
      if (p.buttons[6]?.pressed) this.holds.pad.add('sprint');
      // D-pad as movement fallback
      if (p.buttons[12]?.pressed) this.padMove.y = 1;
      if (p.buttons[13]?.pressed) this.padMove.y = -1;
      if (p.buttons[14]?.pressed) this.padMove.x = -1;
      if (p.buttons[15]?.pressed) this.padMove.x = 1;
      break;
    }
  }

  /** Call once per frame BEFORE gameplay reads input. */
  update(dt: number) {
    this.pollGamepad();
    let kx = 0, ky = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky -= 1;
    let mx = this.touchMove.x + this.padMove.x + kx;
    let my = this.touchMove.y + this.padMove.y + ky;
    let m = Math.hypot(mx, my);
    if (m < this.deadzone) { mx = 0; my = 0; m = 0; }
    else {
      const scaled = Math.min(1, ((m - this.deadzone) / (1 - this.deadzone)) * this.sensitivity);
      mx = (mx / m) * scaled; my = (my / m) * scaled;
    }
    this.move.x = this.enabled ? mx : 0;
    this.move.y = this.enabled ? my : 0;

    for (const s of SLOTS) {
      const b = this.buttons[s];
      const down = this.enabled && (this.holds.touch.has(s) || this.holds.key.has(s) || this.holds.pad.has(s));
      b.pressed = down && !b.held;
      b.released = !down && b.held;
      if (b.released) b.releasedHold = b.holdTime;
      if (down) b.holdTime = b.pressed ? 0 : b.holdTime + dt;
      else if (!b.released) b.holdTime = 0;
      b.held = down;
    }
  }

  /** Clear edge state (used when control context changes so a held button doesn't leak). */
  consume(slot: Slot) {
    const b = this.buttons[slot];
    b.pressed = false; b.released = false;
  }
  consumeAll() { for (const s of SLOTS) this.consume(s); }
}

export const input = new Input();
