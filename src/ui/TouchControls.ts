import { input, type Slot } from '../core/Input';
import { CONTEXT_LABELS, type ControlContext } from '../match/HumanController';
import { settings } from '../save/Settings';
import { h } from './dom';

interface BtnDef { slot: Slot; x: number; y: number; size: number }
/** Default layout: positions are button centres in % of the viewport from the right/bottom. */
export const DEFAULT_LAYOUT: BtnDef[] = [
  { slot: 'b', x: 9, y: 17, size: 84 },
  { slot: 'a', x: 20, y: 11, size: 76 },
  { slot: 'c', x: 7.5, y: 42, size: 66 },
  { slot: 'd', x: 19, y: 34, size: 64 },
  { slot: 'e', x: 29, y: 22, size: 58 },
  { slot: 'sprint', x: 31, y: 8, size: 60 },
  { slot: 'switch', x: 30, y: 44, size: 54 },
];

/**
 * On-screen touch controls: dynamic/fixed virtual joystick on the left half, contextual action
 * buttons on the right whose labels follow the HumanController context. Size, opacity and
 * positions are user-customisable (layout editor drags buttons and stores them in settings).
 */
export class TouchControls {
  el: HTMLElement;
  private zone: HTMLElement;
  private base: HTMLElement;
  private knob: HTMLElement;
  private btns = new Map<Slot, HTMLElement>();
  private joyId: number | null = null;
  private joyCx = 0; private joyCy = 0;
  private lastCtx: ControlContext | null = null;
  editing = false;
  private haptic = (ms: number) => { if (settings.data.haptics && navigator.vibrate) try { navigator.vibrate(ms); } catch { /* unsupported */ } };

  constructor() {
    this.el = h('div.touch');
    this.zone = h('div.zone-l');
    this.base = h('div.joy-base', null, this.knob = h('div.joy-knob'));
    this.zone.appendChild(this.base);
    this.el.appendChild(this.zone);
    for (const d of DEFAULT_LAYOUT) {
      const b = h('div.tbtn.' + d.slot, { 'data-slot': d.slot }, '');
      this.btns.set(d.slot, b);
      this.el.appendChild(b);
      this.bindButton(b, d.slot);
    }
    this.bindJoystick();
    this.applySettings();
    this.setContext('none');
  }

  applySettings() {
    const s = settings.data;
    const fixed = s.joystickMode === 'fixed';
    const jl = s.layout['joy'];
    this.joyCx = (jl?.x ?? 14) / 100 * window.innerWidth;
    this.joyCy = window.innerHeight - (jl?.y ?? 26) / 100 * window.innerHeight;
    this.base.style.display = fixed ? 'block' : 'none';
    if (fixed) { this.base.style.left = this.joyCx + 'px'; this.base.style.top = this.joyCy + 'px'; }
    this.base.style.opacity = String(s.buttonOpacity);
    for (const d of DEFAULT_LAYOUT) {
      const b = this.btns.get(d.slot)!;
      const l = s.layout[d.slot];
      const size = d.size * s.buttonScale;
      b.style.width = b.style.height = size + 'px';
      b.style.right = `calc(${l?.x ?? d.x}vw - ${size / 2}px + env(safe-area-inset-right, 0px))`;
      b.style.bottom = `calc(${l?.y ?? d.y}vh - ${size / 2}px + env(safe-area-inset-bottom, 0px))`;
      b.style.opacity = String(s.buttonOpacity);
      b.style.fontSize = Math.round(11 * s.buttonScale) + 'px';
    }
  }

  setContext(ctx: ControlContext) {
    if (ctx === this.lastCtx && !this.editing) return;
    this.lastCtx = ctx;
    const labels = CONTEXT_LABELS[ctx] as Record<string, string | null>;
    for (const [slot, b] of this.btns) {
      const l = this.editing ? slot.toUpperCase() : labels[slot];
      b.textContent = l ?? '';
      b.classList.toggle('hidden', !l);
    }
  }

  private bindButton(b: HTMLElement, slot: Slot) {
    let pid: number | null = null;
    let drag: { sx: number; sy: number; ox: number; oy: number } | null = null;
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      pid = e.pointerId;
      try { b.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      if (this.editing) {
        const r = b.getBoundingClientRect();
        drag = { sx: e.clientX, sy: e.clientY, ox: r.left + r.width / 2, oy: r.top + r.height / 2 };
        return;
      }
      b.classList.add('down');
      input.setTouchButton(slot, true);
      this.haptic(12);
    });
    b.addEventListener('pointermove', (e) => {
      if (!this.editing || !drag || e.pointerId !== pid) return;
      const cx = drag.ox + e.clientX - drag.sx, cy = drag.oy + e.clientY - drag.sy;
      const x = (1 - cx / window.innerWidth) * 100, y = (1 - cy / window.innerHeight) * 100;
      settings.data.layout[slot] = { x: Math.max(3, Math.min(95, x)), y: Math.max(4, Math.min(92, y)) };
      this.applySettings();
    });
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      pid = null;
      if (this.editing) { drag = null; settings.save(); return; }
      b.classList.remove('down');
      input.setTouchButton(slot, false);
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  }

  private bindJoystick() {
    const z = this.zone;
    const move = (e: PointerEvent) => {
      const s = settings.data;
      const R = 52 * s.buttonScale;
      let dx = e.clientX - this.joyCx, dy = e.clientY - this.joyCy;
      const d = Math.hypot(dx, dy);
      if (d > R) { dx = (dx / d) * R; dy = (dy / d) * R; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      input.setTouchMove(dx / R, -dy / R);
    };
    z.addEventListener('pointerdown', (e) => {
      if (this.joyId !== null) return;
      e.preventDefault();
      this.joyId = e.pointerId;
      try { z.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      if (this.editing) {
        settings.data.layout['joy'] = { x: (e.clientX / window.innerWidth) * 100, y: (1 - e.clientY / window.innerHeight) * 100 };
        settings.save(); this.applySettings(); this.joyId = null; return;
      }
      if (settings.data.joystickMode === 'dynamic') {
        this.joyCx = e.clientX; this.joyCy = e.clientY;
        this.base.style.left = e.clientX + 'px'; this.base.style.top = e.clientY + 'px';
        this.base.style.display = 'block';
      }
      move(e);
    });
    z.addEventListener('pointermove', (e) => { if (e.pointerId === this.joyId) move(e); });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.joyId) return;
      this.joyId = null;
      input.setTouchMove(0, 0);
      this.knob.style.transform = '';
      if (settings.data.joystickMode === 'dynamic') this.base.style.display = 'none';
      else this.applySettings();
    };
    z.addEventListener('pointerup', end);
    z.addEventListener('pointercancel', end);
  }

  setEditing(v: boolean) {
    this.editing = v;
    this.el.classList.toggle('layout-edit', v);
    this.base.style.display = v || settings.data.joystickMode === 'fixed' ? 'block' : 'none';
    if (v) this.applySettings();
    this.lastCtx = null;
    this.setContext('attack');
  }

  reset() { input.releaseAllTouch(); for (const b of this.btns.values()) b.classList.remove('down'); this.joyId = null; this.knob.style.transform = ''; }
}

/** True on phones/tablets; on desktop the keyboard/gamepad is the default and touch UI is hidden. */
export const isTouchDevice = () => matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window || navigator.maxTouchPoints > 0;
