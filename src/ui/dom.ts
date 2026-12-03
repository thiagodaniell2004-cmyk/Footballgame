import { audio } from '../audio/AudioSystem';

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, any> | null;

/** Tiny hyperscript helper: h('div.cls#id', {onclick}, children...) */
export function h<K extends keyof HTMLElementTagNameMap>(sel: K | string, attrs?: Attrs, ...children: Child[]): HTMLElement {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(sel);
  const tag = (m && m[1]) || 'div';
  const el = document.createElement(tag);
  if (m && m[2]) for (const part of m[2].match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      const ev = k.slice(2).toLowerCase();
      if (ev === 'click') {
        el.addEventListener('click', (e) => { if (!(el as HTMLButtonElement).disabled) { audio.click(); v(e); } });
      } else el.addEventListener(ev, v);
    } else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el: HTMLElement, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el: HTMLElement) { while (el.firstChild) el.removeChild(el.firstChild); }

let toastEl: HTMLElement | null = null;
let toastTimer = 0;
export function toast(msg: string, kind: 'info' | 'good' | 'bad' = 'info') {
  if (!toastEl) { toastEl = h('div.toast'); document.body.appendChild(toastEl); }
  toastEl.textContent = msg;
  toastEl.className = 'toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl && (toastEl.className = 'toast ' + kind), 2600);
}

/** Modal dialog. Returns a close function. */
export function modal(title: string, body: Node, buttons: { label: string; primary?: boolean; onClick?: () => boolean | void }[]): () => void {
  const back = h('div.modal-back');
  const close = () => back.remove();
  const box = h('div.modal', null,
    h('h2', null, title), body,
    h('div.modal-btns', null, buttons.map((b) => h('button.btn' + (b.primary ? '.primary' : ''), { onclick: () => { if (b.onClick?.() !== false) close(); } }, b.label))));
  back.appendChild(box);
  document.body.appendChild(back);
  return close;
}

export function confirmDialog(title: string, text: string, onYes: () => void, yes = 'Yes', no = 'Cancel') {
  modal(title, h('p', null, text), [{ label: no }, { label: yes, primary: true, onClick: () => { onYes(); } }]);
}

export const money = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1e6 ? (a / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M' : a >= 1e3 ? Math.round(a / 1e3) + 'K' : String(Math.round(a));
  return (v < 0 ? '-' : '') + '€' + s;
};

/** Labelled range slider. */
export function slider(label: string, value: number, min: number, max: number, step: number, onInput: (v: number) => void, fmt?: (v: number) => string): HTMLElement {
  const out = h('span.val', null, fmt ? fmt(value) : String(value));
  const inp = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) }) as HTMLInputElement;
  inp.addEventListener('input', () => { const v = Number(inp.value); out.textContent = fmt ? fmt(v) : String(v); onInput(v); });
  return h('label.row.slider', null, h('span.lbl', null, label), inp, out);
}

/** Segmented option selector. */
export function segmented<T extends string | number>(label: string, options: { v: T; l: string }[], value: T, onChange: (v: T) => void): HTMLElement {
  const wrap = h('div.seg');
  const render = (cur: T) => {
    clear(wrap);
    for (const o of options) wrap.appendChild(h('button.seg-btn' + (o.v === cur ? '.on' : ''), { onclick: () => { onChange(o.v); render(o.v); } }, o.l));
  };
  render(value);
  return h('div.row', null, h('span.lbl', null, label), wrap);
}

export function toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  return segmented(label, [{ v: 'off', l: 'Off' }, { v: 'on', l: 'On' }], value ? 'on' : 'off', (v) => onChange(v === 'on'));
}

export function colorPicker(label: string, value: string, onChange: (v: string) => void, palette?: string[]): HTMLElement {
  const inp = h('input', { type: 'color', value }) as HTMLInputElement;
  inp.addEventListener('input', () => onChange(inp.value));
  const sw = palette ? h('div.swatches', null, palette.map((c) => h('button.sw', { style: { background: c }, onclick: () => { inp.value = c; onChange(c); } }))) : null;
  return h('div.row', null, h('span.lbl', null, label), sw, inp);
}

export function select(label: string, options: { v: string; l: string }[], value: string, onChange: (v: string) => void): HTMLElement {
  const s = h('select', null, options.map((o) => h('option', { value: o.v, selected: o.v === value }, o.l))) as HTMLSelectElement;
  s.addEventListener('change', () => onChange(s.value));
  return h('label.row', null, h('span.lbl', null, label), s);
}

export function ovrClass(o: number) { return o >= 85 ? 'ovr-gold' : o >= 75 ? 'ovr-silver' : o >= 65 ? 'ovr-bronze' : 'ovr-low'; }
