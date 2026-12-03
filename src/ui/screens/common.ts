import { app } from '../../game/App';
import { h } from '../dom';
import { t } from '../i18n';

/** Standard screen frame: top bar with back button + title, scrollable content. */
export function screen(title: string, body: HTMLElement | HTMLElement[], opts: { back?: boolean; right?: HTMLElement | null; transparent?: boolean; onBack?: () => void } = {}): HTMLElement {
  return h('div.screen' + (opts.transparent ? '.transparent' : ''), null,
    h('div.topbar', null,
      opts.back !== false ? h('button.btn.back-btn', { onclick: opts.onBack ?? (() => app.back()), 'aria-label': t('Back') }, '‹') : null,
      h('h1', null, title), opts.right ?? null),
    Array.isArray(body) ? body : [body]);
}

export function colorDist(a: string, b: string) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const dr = ((pa >> 16) & 255) - ((pb >> 16) & 255), dg = ((pa >> 8) & 255) - ((pb >> 8) & 255), db = (pa & 255) - (pb & 255);
  return Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11);
}
