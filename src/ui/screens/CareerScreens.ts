import { app } from '../../game/App';
import { game } from '../../game/GameState';
import type { MatchResult } from '../../game/MatchSession';
import { autoPickLineup, fullName, playerOvr, playerValue, shortName, teamRating } from '../../data/Database';
import { ATTR_GROUPS, POSITIONS, type PlayerData, type Position, type SquadRole } from '../../data/types';
import { DIFFICULTIES, type Difficulty } from '../../match/constants';
import type { MatchConfig } from '../../match/Match';
import { settings } from '../../save/Settings';
import { activeCareer, career, careerSlotInfo, closeCareer, deleteCareer, loadCareer, newCareer, saveCareer, SEASON_ROUNDS } from '../../career/CareerManager';
import { badgeSVG } from '../badge';
import { clear, confirmDialog, h, modal, money, segmented, select, slider, toast } from '../dom';
import { t } from '../i18n';
import { formationPanel, ovrTag, posTag, tacticsPanel } from '../TeamPanels';
import { colorDist, screen } from './common';
import { chooseKits } from './PlayScreens';
import { playerCard } from './TeamsScreen';
import { mainMenu } from './MainMenu';

// ------------------------------------------------------------------ slots / new career
export function careerSlots(): HTMLElement {
  const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '640px' } });
  for (const s of careerSlotInfo()) {
    list.appendChild(h('div.panel', { style: { display: 'flex', alignItems: 'center', gap: '10px', margin: '0' } },
      h('div', { style: { flex: '1' } }, h('b', null, `Slot ${s.slot.slice(-1)}`), h('div.dim', { style: { fontSize: '13px' } }, s.info ?? 'Empty')),
      s.info && !s.info.startsWith('Corrupt') ? h('button.btn.primary', { onclick: () => { if (loadCareer(s.slot)) app.home(careerHub); else toast('Could not load this save', 'bad'); } }, 'Continue') : null,
      h('button.btn', { onclick: () => { const go = () => app.show(() => careerNew(s.slot)); if (s.info) confirmDialog('Overwrite save', 'Start a new career in this slot? The existing save will be replaced.', go, 'Overwrite'); else go(); } }, 'New'),
      s.info ? h('button.btn.warn.small', { onclick: () => confirmDialog('Delete save', 'Delete this career permanently?', () => { deleteCareer(s.slot); app.refresh(); }, 'Delete') }, '🗑') : null));
  }
  return screen(t('Career'), h('div.content', null, h('p.dim', null, 'Manage a club over multiple seasons: pick the XI, tactics and training, buy and sell players, develop youngsters, meet the board\'s objectives and chase trophies. Progress is saved automatically after every week.'), list));
}

function careerNew(slot: string): HTMLElement {
  let clubId = game.profile.favoriteTeam in game.world.teams ? game.profile.favoriteTeam : 't0';
  let diff: Difficulty = settings.data.difficulty;
  const name = h('input', { type: 'text', value: game.profile.name, maxLength: 20 }) as HTMLInputElement;
  const grid = h('div.grid-teams');
  const renderGrid = () => {
    clear(grid);
    const sorted = game.teamList().sort((a, b) => teamRating(b, game.world.players) - teamRating(a, game.world.players));
    sorted.forEach((tm, i) => grid.appendChild(h('button.team-card' + (tm.id === clubId ? '.on' : ''), { onclick: () => { clubId = tm.id; renderGrid(); } },
      h('span', { html: badgeSVG(tm.badge) }), h('div', { style: { flex: '1', textAlign: 'left' } }, h('b', null, tm.name), h('div.dim', { style: { fontSize: '11px' } }, `Budget ${money(tm.budget)} · ${i < 3 ? 'Title contender' : i < 7 ? 'Mid-table' : 'Underdog'}`)), ovrTag(teamRating(tm, game.world.players)))));
  };
  renderGrid();
  return screen('New Career', h('div.content', null,
    h('div.panel', null, h('label.row', null, h('span.lbl', null, 'Manager name'), name),
      segmented(t('Difficulty'), DIFFICULTIES.map((d) => ({ v: d, l: d })), diff, (v) => (diff = v))),
    h('h3', null, 'Choose your club'), grid,
    h('div.btn-row', null, h('button.btn.primary', { onclick: () => { newCareer(slot, name.value.trim() || 'Manager', clubId, diff); toast('Career started — good luck!', 'good'); app.home(careerHub); } }, 'Start Career ▸'))));
}

// ------------------------------------------------------------------ hub
let hubTab = 'Overview';
const TABS = ['Overview', 'Squad', 'Transfers', 'Training', 'Fixtures', 'League', 'Objectives', 'Statistics'];

export function careerHub(): HTMLElement {
  const c = activeCareer();
  if (!c) return careerSlots();
  if (c.sacked) return sackedScreen();
  if (c.seasonOver) return seasonReview();
  const club = career.club();
  const side = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', width: '150px', flexShrink: '0', overflowY: 'auto' } });
  const main = h('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', minWidth: '0', minHeight: '0' } });
  const renderSide = () => { clear(side); for (const tb of TABS) side.appendChild(h('button.btn' + (tb === hubTab ? '.primary' : ''), { onclick: () => { hubTab = tb; renderSide(); renderMain(); } }, t(tb))); };
  const renderMain = () => { clear(main); main.appendChild(TAB_VIEWS[hubTab]()); };
  renderSide(); renderMain();
  const nf = career.nextFixture();
  const right = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
    h('span.info', null, `Season ${c.season} · Week ${Math.min(c.week + 1, SEASON_ROUNDS)}/${SEASON_ROUNDS} · ${money(c.finances.balance)}`),
    nf ? h('button.btn.primary', { onclick: () => app.show(preMatch) }, t('Next Match') + ' ▸') : null);
  return screen(club.name, h('div', { style: { display: 'flex', gap: '12px', flex: '1', minHeight: '0' } }, side, main), { right, onBack: () => { saveCareer(); app.home(mainMenu); } });
}

const TAB_VIEWS: Record<string, () => HTMLElement> = {
  Overview: overviewTab, Squad: squadTab, Transfers: transfersTab, Training: trainingTab,
  Fixtures: fixturesTab, League: leagueTab, Objectives: objectivesTab, Statistics: statsTab,
};

function overviewTab(): HTMLElement {
  const c = career.s, club = career.club();
  const nf = career.nextFixture();
  const opp = nf ? c.world.teams[nf.home === c.clubId ? nf.away : nf.home] : null;
  const pos = career.position();
  const f = c.finances;
  return h('div.content', null, h('div.cols', null,
    h('div', null,
      h('div.panel', null, h('h3', null, t('Next Match')), nf && opp ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
        h('span', { html: badgeSVG(opp.badge) }), h('div', { style: { flex: '1' } }, h('b', null, `${nf.home === c.clubId ? 'vs' : '@'} ${opp.name}`), h('div.dim', { style: { fontSize: '12px' } }, `${nf.home === c.clubId ? 'Home' : 'Away'} · Rating ${teamRating(opp, c.world.players)} vs ${teamRating(club, c.world.players)}`)),
        h('button.btn.primary', { onclick: () => app.show(preMatch) }, 'Go')) : h('p', null, 'No fixture this week.')),
      h('div.panel', null, h('h3', null, 'Club'), h('div.kv', null,
        h('span', null, 'League position'), h('b', null, `${pos}${ordinal(pos)}`),
        h('span', null, 'Board confidence'), h('b', { class: c.boardConfidence < 30 ? 'bad' : '' }, `${Math.round(c.boardConfidence)}%`),
        h('span', null, 'Team rating'), h('b', null, String(teamRating(club, c.world.players))),
        h('span', null, 'Trophies'), h('b', null, String(c.trophies.length)))),
      h('div.panel', null, h('h3', null, 'Finances'), h('div.kv', null,
        h('span', null, 'Bank balance'), h('b', { class: f.balance < 0 ? 'bad' : 'good' }, money(f.balance)),
        h('span', null, 'Transfer budget'), h('b', null, money(f.transferBudget)),
        h('span', null, 'Weekly wages'), h('b', null, `${money(career.wageBill())} / ${money(f.wageBudget)}`)),
        h('div', { style: { maxHeight: '120px', overflowY: 'auto', marginTop: '6px' } }, h('table', null, f.ledger.slice(-10).reverse().map((e) => h('tr', null, h('td.dim', null, `S${e.season} W${e.week + 1}`), h('td', null, e.label), h('td.num', { class: e.amount < 0 ? 'bad' : 'good' }, money(e.amount)))))))),
    h('div', null,
      h('div.panel', null, h('h3', null, 'Inbox'), h('div', { style: { maxHeight: '38vh', overflowY: 'auto' } }, c.inbox.slice(0, 15).map((m) => h('p', { style: { fontSize: '13px', margin: '0 0 6px' } }, h('span.dim', null, `S${m.season} W${m.week + 1} · `), m.text)))),
      h('div.panel', null, h('h3', null, 'League news'), h('div', { style: { maxHeight: '22vh', overflowY: 'auto' } }, c.news.slice(0, 12).map((m) => h('p', { style: { fontSize: '12px', margin: '0 0 4px' } }, m.text)))))));
}

const ordinal = (n: number) => (['st', 'nd', 'rd'][((n + 90) % 100 - 10) % 10 - 1] ?? 'th');

// ------------------------------------------------------------------ squad
function careerPlayerCard(p: PlayerData) {
  const c = career.s;
  const tm = career.transfers();
  const mine = p.teamId === c.clubId;
  const actions = h('div.btn-row', { style: { justifyContent: 'flex-start', flexWrap: 'wrap' } });
  if (mine) {
    const focus = select('Training focus', [{ v: '', l: 'Balanced' }, ...Object.keys(ATTR_GROUPS).filter((g) => g !== 'Goalkeeping' || p.position === 'GK').map((g) => ({ v: g, l: g }))], p.trainingFocus ?? '', (v) => { p.trainingFocus = v || undefined; saveCareer(); });
    actions.append(focus,
      h('button.btn.small', { onclick: () => contractDialog(p, 0, true) }, 'Renew contract'),
      h('button.btn.small', { onclick: () => { if (c.listed.includes(p.id)) c.listed = c.listed.filter((x) => x !== p.id); else c.listed.push(p.id); saveCareer(); toast(c.listed.includes(p.id) ? 'Listed for transfer — clubs may bid during a window' : 'Removed from transfer list'); } }, c.listed.includes(p.id) ? 'Unlist' : 'List for transfer'),
      h('button.btn.small.warn', { onclick: () => confirmDialog('Release player', `Release ${fullName(p)}? You pay ${money(Math.round(p.wage * 52 * p.contractYears * 0.5))} compensation.`, () => { if (career.club().playerIds.length <= 16) { toast('Squad too small to release players', 'bad'); return; } tm.release(p); saveCareer(); app.back(); }) }, 'Release'));
  } else {
    const seller = tm.sellerOf(p);
    const known = p.scouted || !!seller && seller.reputation < 0;
    actions.append(h('div.dim', { style: { fontSize: '12px', width: '100%' } }, seller ? `${seller.name} · asking about ${money(tm.askingPrice(p))}` : 'Free agent — no transfer fee', !p.scouted ? ' · Potential estimate: ' + potRange(p) : ''),
      h('button.btn.primary.small', { onclick: () => offerDialog(p) }, seller ? 'Make offer' : 'Offer contract'));
    void known;
  }
  return playerCard(p, actions);
}

function potRange(p: PlayerData) { const lo = Math.max(playerOvr(p), p.potential - 6 + ((p.id.charCodeAt(3) % 4))); return `${lo}–${lo + 8}`; }

function squadTab(): HTMLElement {
  const c = career.s, club = career.club();
  let sub = 'Players';
  const tabs = h('div.tabs');
  const body = h('div.content');
  const renderTabs = () => { clear(tabs); for (const x of ['Players', 'Formation & XI', 'Tactics']) tabs.appendChild(h('button.tab' + (x === sub ? '.on' : ''), { onclick: () => { sub = x; renderTabs(); render(); } }, x)); };
  const render = () => {
    clear(body);
    if (sub === 'Players') {
      const tb = h('table', null, h('tr', null, h('th', null, 'Pos'), h('th', null, 'Name'), h('th.num', null, 'Age'), h('th.num', null, 'OVR'), h('th.num', null, 'POT'), h('th.num', null, 'Fit'), h('th.num', null, 'Form'), h('th.num', null, 'Wage'), h('th.num', null, 'Yrs'), h('th', null, '')));
      const ps = club.playerIds.map((id) => c.world.players[id]).filter(Boolean).sort((a, b) => POSITIONS.indexOf(a.position) - POSITIONS.indexOf(b.position) || playerOvr(b) - playerOvr(a));
      for (const p of ps) tb.appendChild(h('tr.click', { onclick: () => app.show(() => careerPlayerCard(p)) },
        h('td', null, posTag(p.position)), h('td', null, shortName(p), p.isCustom ? h('span.tag.good', null, 'You') : null), h('td.num', null, String(p.age)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num.dim', null, String(p.potential)),
        h('td.num', { class: p.fitness < 70 ? 'bad' : '' }, Math.round(p.fitness) + '%'), h('td.num', null, String(Math.round(p.form))), h('td.num', null, money(p.wage)), h('td.num', { class: p.contractYears <= 1 ? 'bad' : '' }, String(p.contractYears)),
        h('td', null, club.lineup.includes(p.id) ? h('span.tag', null, 'XI') : club.bench.includes(p.id) ? h('span.tag', null, 'SUB') : null, p.injuryWeeks > 0 ? h('span.tag.bad', null, `Inj ${p.injuryWeeks}w`) : null, p.suspension > 0 ? h('span.tag.bad', null, `Susp ${p.suspension}`) : null, c.listed.includes(p.id) ? h('span.tag', null, 'Listed') : null)));
      body.appendChild(tb);
    } else if (sub === 'Formation & XI') {
      body.appendChild(h('div.btn-row', { style: { justifyContent: 'flex-start', marginTop: '0' } }, h('button.btn.small', { onclick: () => { autoPickLineup(club, c.world.players); saveCareer(); render(); } }, 'Auto-pick best available XI')));
      body.appendChild(formationPanel(club, c.world.players, (fc) => { if (fc) autoPickLineup(club, c.world.players); saveCareer(); }));
    } else body.appendChild(h('div.panel', null, tacticsPanel(club.tactics, () => saveCareer())));
  };
  renderTabs(); render();
  return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: '0', flex: '1' } }, tabs, body);
}

// ------------------------------------------------------------------ transfers
const mkt = { pos: 'Any' as Position | 'Any', maxPrice: 50_000_000, sort: 'ovr' as 'ovr' | 'pot' | 'price' | 'age', page: 0 };

function transfersTab(): HTMLElement {
  const c = career.s;
  const tm = career.transfers();
  let sub = 'Market';
  const tabs = h('div.tabs');
  const body = h('div.content');
  const renderTabs = () => { clear(tabs); for (const x of ['Market', 'Scouting', `Offers (${c.offers.length})`, 'History']) tabs.appendChild(h('button.tab' + (x.startsWith(sub) ? '.on' : ''), { onclick: () => { sub = x.split(' ')[0]; renderTabs(); render(); } }, x)); };
  const render = () => {
    clear(body);
    body.appendChild(h('p', { class: tm.windowOpen() ? 'good' : 'bad', style: { fontSize: '13px', margin: '0 0 6px' } }, tm.windowOpen() ? `Transfer window OPEN · Budget ${money(c.finances.transferBudget)} · Wage room ${money(c.finances.wageBudget - career.wageBill())}/wk` : 'Transfer window CLOSED (open in weeks 1–3 and 12–14). You can browse and scout.'));
    if (sub === 'Market') {
      body.appendChild(h('div.panel', null,
        segmented('Position', [{ v: 'Any', l: 'Any' }, ...POSITIONS.map((x) => ({ v: x, l: x }))], mkt.pos, (v) => { mkt.pos = v as any; mkt.page = 0; render(); }),
        slider('Max price', mkt.maxPrice, 0, 50_000_000, 500_000, (v) => { mkt.maxPrice = v; }, (v) => money(v)),
        segmented('Sort', [{ v: 'ovr', l: 'Overall' }, { v: 'pot', l: 'Potential (scouted)' }, { v: 'price', l: 'Price' }, { v: 'age', l: 'Age' }], mkt.sort, (v) => { mkt.sort = v; render(); }),
        h('div.btn-row', null, h('button.btn.small', { onclick: () => render() }, 'Apply filter'))));
      let list = tm.market().filter((p) => (mkt.pos === 'Any' || p.position === mkt.pos) && tm.askingPrice(p) <= mkt.maxPrice);
      const key = (p: PlayerData) => mkt.sort === 'ovr' ? -playerOvr(p) : mkt.sort === 'pot' ? -(p.scouted ? p.potential : 0) : mkt.sort === 'price' ? tm.askingPrice(p) : p.age;
      list.sort((a, b) => key(a) - key(b));
      const total = list.length;
      list = list.slice(mkt.page * 25, mkt.page * 25 + 25);
      const tb = h('table', null, h('tr', null, h('th', null, 'Pos'), h('th', null, 'Name'), h('th', null, 'Club'), h('th.num', null, 'Age'), h('th.num', null, 'OVR'), h('th.num', null, 'POT'), h('th.num', null, 'Price')));
      for (const p of list) tb.appendChild(h('tr.click', { onclick: () => app.show(() => careerPlayerCard(p)) }, h('td', null, posTag(p.position)), h('td', null, shortName(p)), h('td.dim', null, tm.sellerOf(p)?.short ?? 'FREE'), h('td.num', null, String(p.age)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num', null, p.scouted ? String(p.potential) : h('span.dim', null, potRange(p))), h('td.num', null, money(tm.askingPrice(p)))));
      body.appendChild(tb);
      body.appendChild(h('div.btn-row', null, h('span.dim', null, `${total} players`), h('button.btn.small', { disabled: mkt.page === 0, onclick: () => { mkt.page--; render(); } }, '‹ Prev'), h('button.btn.small', { disabled: (mkt.page + 1) * 25 >= total, onclick: () => { mkt.page++; render(); } }, 'Next ›')));
    } else if (sub === 'Scouting') {
      let pos: Position | 'Any' = 'Any', age = 23;
      body.appendChild(h('div.panel', null, h('h3', null, 'Send a scout (2 weeks, €50K)'),
        segmented('Position', [{ v: 'Any', l: 'Any' }, ...POSITIONS.map((x) => ({ v: x, l: x }))], pos, (v) => (pos = v as any)),
        slider('Max age', age, 17, 34, 1, (v) => (age = v)),
        h('div.btn-row', null, h('button.btn.primary.small', { disabled: c.scouting.assignments.length >= 2, onclick: () => {
          c.scouting.assignments.push({ id: String(Date.now()), position: pos, ageMax: age, weeksLeft: 2 });
          c.finances.balance -= 50000; c.finances.ledger.push({ week: c.week, season: c.season, label: 'Scouting assignment', amount: -50000 });
          saveCareer(); toast('Scout dispatched — report in 2 weeks', 'good'); render();
        } }, c.scouting.assignments.length >= 2 ? 'Max 2 scouts active' : 'Send scout')),
        c.scouting.assignments.length ? h('p.dim', null, 'Active: ' + c.scouting.assignments.map((a) => `${a.position} ≤${a.ageMax} (${a.weeksLeft}w)`).join(', ')) : ''));
      const tb = h('table', null, h('tr', null, h('th', null, 'Scouted players'), h('th', null, 'Club'), h('th.num', null, 'Age'), h('th.num', null, 'OVR'), h('th.num', null, 'POT'), h('th.num', null, 'Price')));
      for (const id of c.scouting.found) { const p = c.world.players[id]; if (!p || p.teamId === c.clubId) continue; tb.appendChild(h('tr.click', { onclick: () => app.show(() => careerPlayerCard(p)) }, h('td', null, posTag(p.position), ' ', shortName(p)), h('td.dim', null, tm.sellerOf(p)?.short ?? 'FREE'), h('td.num', null, String(p.age)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num.good', null, String(p.potential)), h('td.num', null, money(tm.askingPrice(p))))); }
      body.appendChild(tb);
    } else if (sub === 'Offers') {
      if (!c.offers.length) body.appendChild(h('p.dim', null, 'No offers. List players for transfer from the Squad screen to attract bids during a window.'));
      for (const o of c.offers) {
        const p = c.world.players[o.playerId], b = c.world.teams[o.buyerId];
        if (!p || !b) continue;
        body.appendChild(h('div.panel', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, h('div', { style: { flex: '1' } }, h('b', null, `${b.name} bid ${money(o.fee)} for ${fullName(p)}`), h('div.dim', { style: { fontSize: '12px' } }, `Value ${money(playerValue(p))} · OVR ${playerOvr(p)}`)),
          h('button.btn.primary.small', { onclick: () => { if (career.club().playerIds.length <= 16) { toast('Squad too small to sell', 'bad'); return; } tm.sellPlayer(p, b.id, o.fee); c.offers = c.offers.filter((x) => x !== o); saveCareer(); toast(`${p.lastName} sold for ${money(o.fee)}`, 'good'); render(); renderTabs(); } }, 'Accept'),
          h('button.btn.small', { onclick: () => { c.offers = c.offers.filter((x) => x !== o); saveCareer(); render(); renderTabs(); } }, 'Reject')));
      }
    } else {
      const tb = h('table', null, h('tr', null, h('th', null, 'Season'), h('th', null, 'Player'), h('th', null, 'From'), h('th', null, 'To'), h('th.num', null, 'Fee')));
      for (const x of [...c.history.transfers].reverse()) tb.appendChild(h('tr', null, h('td', null, String(x.season)), h('td', null, x.player), h('td', null, x.from), h('td', null, x.to), h('td.num', null, money(x.fee))));
      body.appendChild(c.history.transfers.length ? tb : h('p.dim', null, 'No transfers yet.'));
      body.appendChild(h('h3', { style: { marginTop: '10px' } }, 'Around the league'));
      for (const n of c.news.filter((x) => /moves|sign/.test(x.text)).slice(0, 10)) body.appendChild(h('p', { style: { fontSize: '12px', margin: '2px 0' } }, n.text));
    }
  };
  renderTabs(); render();
  return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: '0', flex: '1' } }, tabs, body);
}

function offerDialog(p: PlayerData) {
  const c = career.s; const tm = career.transfers();
  const seller = tm.sellerOf(p);
  if (!tm.windowOpen()) { toast('The transfer window is closed', 'bad'); return; }
  if (!seller) { contractDialog(p, 0, false); return; }
  let fee = tm.askingPrice(p);
  const out = h('p.dim', null, '');
  modal(`Offer for ${fullName(p)}`, h('div', null,
    h('p', null, `${seller.name} value him around ${money(tm.askingPrice(p))}. Your budget: ${money(c.finances.transferBudget)}.`),
    slider('Fee', fee, 0, Math.max(fee * 2, 1_000_000), 50_000, (v) => (fee = v), (v) => money(v)), out),
  [{ label: 'Cancel' }, { label: 'Submit offer', primary: true, onClick: () => {
    const r = tm.makeOffer(p, fee);
    saveCareer();
    if (r.kind === 'accepted') { toast('Offer accepted — now agree personal terms', 'good'); setTimeout(() => contractDialog(p, fee, false), 50); return true; }
    if (r.kind === 'counter') { out.textContent = `${seller.name} counter: they want ${money(r.fee)}.`; out.className = 'good'; fee = r.fee; return false; }
    out.textContent = r.reason; out.className = 'bad';
    return false;
  } }]);
}

function contractDialog(p: PlayerData, fee: number, renewal: boolean) {
  const tm = career.transfers();
  let role: SquadRole = p.role === 'Sporadic' ? 'Rotation' : p.role;
  let years = renewal ? 3 : 3;
  let wage = tm.wageDemand(p, role);
  const out = h('p.dim', null, '');
  const demandEl = h('p', null, '');
  const upd = () => { demandEl.textContent = `Agent's demand: about ${money(tm.wageDemand(p, role))}/week as a ${role} player.`; };
  upd();
  modal(renewal ? `Renew ${fullName(p)}` : `Contract for ${fullName(p)}`, h('div', null, demandEl,
    segmented('Squad role', (['Star', 'Important', 'Rotation', 'Sporadic', 'Prospect'] as SquadRole[]).map((r) => ({ v: r, l: r })), role, (v) => { role = v; upd(); }),
    slider('Weekly wage', wage, 500, Math.max(wage * 2, 20000), 100, (v) => (wage = v), (v) => money(v)),
    slider('Years', years, 1, 5, 1, (v) => (years = v), (v) => v + ' yrs'),
    h('p.dim', { style: { fontSize: '12px' } }, `Wage budget remaining: ${money(career.s.finances.wageBudget - career.wageBill())}/wk${fee ? ` · Agreed fee: ${money(fee)}` : ''}`), out),
  [{ label: 'Cancel' }, { label: renewal ? 'Offer renewal' : 'Sign player', primary: true, onClick: () => {
    const r = tm.proposeContract(p, { wage, years, role });
    out.textContent = r.msg; out.className = r.ok ? 'good' : 'bad';
    if (!r.ok) return false;
    if (renewal) { p.wage = wage; p.contractYears = years; p.role = role; p.morale = Math.min(100, p.morale + 8); }
    else tm.completeSigning(p, fee, { wage, years, role });
    saveCareer();
    toast(renewal ? `${p.lastName} signs a new ${years}-year deal` : `${p.firstName} ${p.lastName} joins the club!`, 'good');
    app.refresh();
    return true;
  } }]);
}

// ------------------------------------------------------------------ training
function trainingTab(): HTMLElement {
  const c = career.s, club = career.club();
  const body = h('div.content');
  body.appendChild(h('div.panel', null, h('h3', null, 'Team training'),
    segmented('Intensity', [{ v: 'light', l: 'Light (recovery)' }, { v: 'normal', l: 'Normal' }, { v: 'hard', l: 'Hard (growth, fatigue, injury risk)' }], c.training.intensity, (v) => { c.training.intensity = v as any; saveCareer(); }),
    h('p.dim', { style: { fontSize: '12px' } }, 'Players improve each week toward their potential: young players grow fastest, good form helps, and veterans decline at season end. A focus group concentrates ~70% of growth on those attributes.')));
  const tb = h('table', null, h('tr', null, h('th', null, 'Player'), h('th.num', null, 'Age'), h('th.num', null, 'OVR'), h('th.num', null, 'POT'), h('th', null, 'Focus')));
  for (const p of club.playerIds.map((id) => c.world.players[id]).filter(Boolean).sort((a, b) => a.age - b.age)) {
    const s = h('select', null, [h('option', { value: '' }, 'Balanced'), ...Object.keys(ATTR_GROUPS).filter((g) => g !== 'Goalkeeping' || p.position === 'GK').map((g) => h('option', { value: g, selected: p.trainingFocus === g }, g))]) as HTMLSelectElement;
    s.addEventListener('change', () => { p.trainingFocus = s.value || undefined; saveCareer(); });
    tb.appendChild(h('tr', null, h('td', null, posTag(p.position), ' ', shortName(p)), h('td.num', null, String(p.age)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num.dim', null, String(p.potential)), h('td', null, s)));
  }
  body.appendChild(tb);
  body.appendChild(h('div.panel', { style: { marginTop: '8px' } }, h('h3', null, 'Last week\'s progress'), c.lastTraining.length ? h('p', { style: { fontSize: '12px' } }, c.lastTraining.join(' · ')) : h('p.dim', null, 'No report yet.')));
  return body;
}

// ------------------------------------------------------------------ fixtures / league / objectives / stats
function fixturesTab(): HTMLElement {
  const c = career.s;
  const tb = h('table', null, h('tr', null, h('th', null, 'Wk'), h('th', null, 'Home'), h('th.num', null, ''), h('th', null, 'Away')));
  for (const f of career.clubFixtures()) {
    const H = c.world.teams[f.home], A = c.world.teams[f.away];
    const mine = f.home === c.clubId ? f.hg - f.ag : f.ag - f.hg;
    tb.appendChild(h('tr' + (f.round === c.week ? '.sel' : ''), null, h('td', null, String(f.round + 1)), h('td', { style: { fontWeight: f.home === c.clubId ? '800' : '400' } }, H.name), h('td.num', { class: f.played ? (mine > 0 ? 'good' : mine < 0 ? 'bad' : '') : 'dim' }, f.played ? `${f.hg} - ${f.ag}` : 'v'), h('td', { style: { fontWeight: f.away === c.clubId ? '800' : '400' } }, A.name)));
  }
  const last = c.fixtures.filter((f) => f.round === c.week - 1);
  return h('div.content', null, h('div.cols', null, h('div.panel', null, h('h3', null, 'Your fixtures'), tb),
    h('div.panel', null, h('h3', null, `Last round (week ${c.week})`), last.length ? h('table', null, last.map((f) => h('tr', null, h('td', null, c.world.teams[f.home].short), h('td.num', null, `${f.hg} - ${f.ag}`), h('td', null, c.world.teams[f.away].short)))) : h('p.dim', null, 'Season not started.'))));
}

function leagueTab(): HTMLElement {
  const c = career.s;
  const tb = h('table', null, h('tr', null, h('th', null, '#'), h('th', null, 'Team'), h('th.num', null, 'P'), h('th.num', null, 'W'), h('th.num', null, 'D'), h('th.num', null, 'L'), h('th.num', null, 'GF'), h('th.num', null, 'GA'), h('th.num', null, 'GD'), h('th.num', null, 'Pts'), h('th', null, 'Form')));
  career.table().forEach((r, i) => { const tm = c.world.teams[r.teamId]; tb.appendChild(h('tr' + (r.teamId === c.clubId ? '.me' : ''), null, h('td', null, String(i + 1)), h('td', null, tm.name), h('td.num', null, String(r.p)), h('td.num', null, String(r.w)), h('td.num', null, String(r.d)), h('td.num', null, String(r.l)), h('td.num', null, String(r.gf)), h('td.num', null, String(r.ga)), h('td.num', null, (r.gd > 0 ? '+' : '') + r.gd), h('td.num', null, h('b', null, String(r.pts))), h('td', null, r.form.map((x) => h('span', { class: x === 'W' ? 'good' : x === 'L' ? 'bad' : 'dim', style: { fontWeight: '800', marginRight: '2px' } }, x))))); });
  return h('div.content', null, h('div.panel', null, tb), h('p.dim', { style: { fontSize: '12px' } }, '12 clubs, 22 rounds (home & away). Champions win the league trophy; prize money depends on final position.'));
}

function objectivesTab(): HTMLElement {
  const c = career.s;
  const pos = career.position();
  const prog = (o: typeof c.objectives[number]) => o.kind === 'position' ? `Currently ${pos}${ordinal(pos)}` : o.kind === 'finance' ? `Balance ${money(c.finances.balance)}` : o.kind === 'youth' ? `${c.youthMinutes} / ${o.target} min` : `${career.leagueGoals()} / ${o.target} goals`;
  const ok = (o: typeof c.objectives[number]) => o.kind === 'position' ? pos <= o.target : o.kind === 'finance' ? c.finances.balance > 0 : o.kind === 'youth' ? c.youthMinutes >= o.target : career.leagueGoals() >= o.target;
  return h('div.content', null,
    h('div.panel', null, h('h3', null, 'Board confidence'), h('div.bar', { style: { height: '12px' } }, h('i', { style: { width: c.boardConfidence + '%', background: c.boardConfidence < 30 ? '#ff5a5a' : c.boardConfidence < 55 ? '#ffb340' : '#2fe08c' } })), h('p.dim', { style: { fontSize: '12px' } }, 'Evaluated at the end of each season. If confidence falls below 15% you will be dismissed.')),
    h('div.panel', null, h('h3', null, `Season ${c.season} objectives`), c.objectives.map((o) => h('div.row', null, h('span', { style: { flex: '1' } }, o.text), h('span', { class: ok(o) ? 'good' : 'dim' }, prog(o)), h('b', { class: ok(o) ? 'good' : 'bad' }, ok(o) ? '✓ on track' : '✗')))),
    h('div.panel', null, h('h3', null, 'Trophy cabinet'), c.trophies.length ? c.trophies.map((tr) => h('p', null, `🏆 Season ${tr.season}: ${tr.name}`)) : h('p.dim', null, 'No trophies yet.')));
}

function statsTab(): HTMLElement {
  const c = career.s, w = c.world;
  const all = Object.values(w.players).filter((p) => p.teamId);
  const top = (key: (p: PlayerData) => number, label: string, fmt = (v: number) => String(v)) => {
    const list = [...all].filter((p) => key(p) > 0).sort((a, b) => key(b) - key(a)).slice(0, 10);
    return h('div.panel', null, h('h3', null, label), h('table', null, list.map((p, i) => h('tr' + (p.teamId === c.clubId ? '.me' : ''), null, h('td', null, String(i + 1)), h('td', null, shortName(p)), h('td.dim', null, w.teams[p.teamId!]?.short ?? ''), h('td.num', null, fmt(key(p)))))));
  };
  const club = career.club();
  const clubTb = h('table', null, h('tr', null, h('th', null, 'Player'), h('th.num', null, 'Apps'), h('th.num', null, 'G'), h('th.num', null, 'A'), h('th.num', null, 'Avg'), h('th.num', null, 'Y/R'), h('th.num', null, 'CS')));
  for (const p of club.playerIds.map((id) => w.players[id]).filter((p) => p && p.stats.apps > 0).sort((a, b) => b.stats.apps - a.stats.apps))
    clubTb.appendChild(h('tr', null, h('td', null, shortName(p)), h('td.num', null, String(p.stats.apps)), h('td.num', null, String(p.stats.goals)), h('td.num', null, String(p.stats.assists)), h('td.num', null, (p.stats.ratingSum / p.stats.apps).toFixed(2)), h('td.num', null, `${p.stats.yellow}/${p.stats.red}`), h('td.num', null, String(p.stats.cleanSheets))));
  return h('div.content', null,
    h('div.cols', null, top((p) => p.stats.goals, 'Top scorers'), top((p) => p.stats.assists, 'Top assists'), top((p) => p.stats.apps >= 3 ? Math.round((p.stats.ratingSum / p.stats.apps) * 100) / 100 : 0, 'Best average rating', (v) => v.toFixed(2))),
    h('div.panel', null, h('h3', null, `${club.name} — season stats`), club.playerIds.some((id) => w.players[id]?.stats.apps) ? clubTb : h('p.dim', null, 'No matches played yet this season.')),
    h('div.panel', null, h('h3', null, 'Career history'), c.history.seasons.length ? h('table', null, h('tr', null, h('th', null, 'Season'), h('th', null, 'Club'), h('th.num', null, 'Pos'), h('th', null, 'Champion'), h('th', null, 'Top scorer')), c.history.seasons.map((x) => h('tr', null, h('td', null, String(x.season)), h('td', null, x.club), h('td.num', null, String(x.position)), h('td', null, x.champion), h('td', null, x.topScorer)))) : h('p.dim', null, 'Complete a season to build your history.')));
}

// ------------------------------------------------------------------ match flow
function preMatch(): HTMLElement {
  const c = career.s, club = career.club();
  const f = career.nextFixture();
  if (!f) return careerHub();
  const replaced = career.validateLineup();
  if (replaced.length) toast(`Unavailable players replaced in your XI: ${replaced.join(', ')}`, 'bad');
  const opp = c.world.teams[f.home === c.clubId ? f.away : f.home];
  const homeT = c.world.teams[f.home], awayT = c.world.teams[f.away];
  const side: 0 | 1 = f.home === c.clubId ? 0 : 1;
  const lineup = h('table', null, club.lineup.map((id) => { const p = c.world.players[id]; return h('tr', null, h('td', null, posTag(p.position)), h('td', null, shortName(p)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num', { class: p.fitness < 70 ? 'bad' : 'dim' }, Math.round(p.fitness) + '%')); }));
  const play = () => {
    let [hk, ak] = chooseKits(homeT, awayT);
    if (colorDist(hk.shirt, ak.shirt) < 60) ak = awayT.away;
    const cfg: MatchConfig = { home: homeT, away: awayT, players: c.world.players, humanTeam: side, difficulty: c.difficulty, halfLength: settings.data.halfLength, mode: 'match', homeKit: hk, awayKit: ak };
    app.startMatch(cfg, (r) => afterMatch(r), { label: 'career' });
  };
  const sim = () => { career.completeRound(null); app.show(roundResults, false); };
  return screen(`Week ${c.week + 1}: ${homeT.short} v ${awayT.short}`, h('div.content', null, h('div.cols', null,
    h('div.panel', null, h('div.vs', null,
      h('div.side', null, h('div', { html: badgeSVG(homeT.badge) }), h('b', null, homeT.name), ovrTag(teamRating(homeT, c.world.players))),
      h('div.vs-x', null, 'VS'),
      h('div.side', null, h('div', { html: badgeSVG(awayT.badge) }), h('b', null, awayT.name), ovrTag(teamRating(awayT, c.world.players)))),
      h('p.dim', { style: { textAlign: 'center' } }, `${homeT.stadium} · Opponent formation ${opp.formation} · ${c.difficulty}`),
      h('div.btn-row', { style: { justifyContent: 'center' } },
        h('button.btn', { onclick: () => { hubTab = 'Squad'; app.back(); } }, 'Edit XI / Tactics'),
        h('button.btn', { onclick: sim }, t('Simulate')),
        h('button.btn.primary', { onclick: play }, t('Play Match') + ' ▸'))),
    h('div.panel', null, h('h3', null, `Your XI (${club.formation})`), lineup))));
}

function afterMatch(r: MatchResult) {
  career.completeRound(r);
  if (r.abandoned) toast('Match forfeited (recorded as 0-3)', 'bad');
  app.home(careerHub);
  app.show(roundResults);
}

function roundResults(): HTMLElement {
  const c = career.s;
  const fx = c.fixtures.filter((f) => f.round === c.week - 1);
  const mine = fx.find((f) => f.home === c.clubId || f.away === c.clubId);
  const w = c.world;
  const scorerList = (f: typeof fx[number], side: 'h' | 'a') => (f.scorers ?? []).filter((s) => s.team === side).map((s) => `${w.players[s.id]?.lastName ?? '?'} ${s.minute}'`).join(', ');
  return screen(`Week ${c.week} results`, h('div.content', null,
    mine ? h('div.panel', null, h('div.result-head', null, h('span', null, w.teams[mine.home].name), h('span.sc', null, `${mine.hg} - ${mine.ag}`), h('span', null, w.teams[mine.away].name)),
      h('div.cols', { style: { fontSize: '12px' } }, h('div.dim', { style: { textAlign: 'right' } }, scorerList(mine, 'h')), h('div.dim', null, scorerList(mine, 'a')))) : null,
    h('div.panel', null, h('h3', null, 'Other results'), h('table', null, fx.filter((f) => f !== mine).map((f) => h('tr', null, h('td', null, w.teams[f.home].name), h('td.num', null, `${f.hg} - ${f.ag}`), h('td', null, w.teams[f.away].name), h('td.dim', { style: { fontSize: '11px' } }, [scorerList(f, 'h'), scorerList(f, 'a')].filter(Boolean).join(' | ')))))),
    h('div.btn-row', null, h('button.btn.primary', { onclick: () => app.home(careerHub) }, t('Continue') + ' ▸'))), { back: false });
}

function seasonReview(): HTMLElement {
  const c = career.s;
  const table = career.table();
  const pos = table.findIndex((r) => r.teamId === c.clubId) + 1;
  const champion = c.world.teams[table[0].teamId];
  const body = h('div.content', null,
    h('div.panel', null, h('div.result-head', null, h('span', { html: badgeSVG(champion.badge) }), h('span', null, `${champion.name} are champions!`)),
      h('p', { style: { textAlign: 'center' } }, `${career.club().name} finished ${pos}${ordinal(pos)} with ${table[pos - 1].pts} points.`)),
    h('div.btn-row', null, h('button.btn.primary', { onclick: () => {
      const res = career.endSeason();
      modal(`Season ${c.season - 1} review`, h('div', null,
        h('p', null, `Prize money: ${money(res.prize)} · Top scorer: ${res.topScorer}`),
        h('h3', null, 'Board objectives'), ...res.objectives.map((o) => h('p', { class: o.done ? 'good' : 'bad', style: { margin: '2px 0' } }, `${o.done ? '✓' : '✗'} ${o.text}`)),
        h('p', null, `Board confidence: ${Math.round(c.boardConfidence)}%`),
        res.retired.length ? h('p', null, 'Retired: ' + res.retired.join(', ')) : null,
        res.left.length ? h('p.bad', null, 'Left on free transfers (contracts expired): ' + res.left.join(', ')) : null,
        res.youth.length ? h('p.good', null, 'Youth academy graduates: ' + res.youth.join(', ')) : null), [{ label: t('Continue'), primary: true, onClick: () => { app.home(careerHub); } }]);
    } }, 'Complete season ▸')));
  return screen(`Season ${c.season} complete`, body, { back: false });
}

function sackedScreen(): HTMLElement {
  const c = career.s;
  return screen('Dismissed', h('div.content', null, h('div.panel', null, h('h2', null, `${c.manager} has been dismissed by ${career.club().name}.`), h('p', null, 'The board lost confidence after failing to meet objectives. Your career record:'),
    h('p', null, `Seasons: ${c.history.seasons.length} · Trophies: ${c.trophies.length}`),
    h('div.btn-row', null, h('button.btn', { onclick: () => { c.sacked = false; c.boardConfidence = 40; saveCareer(); toast('The board gives you one last chance (confidence 40%)'); app.home(careerHub); } }, 'Appeal (continue)'), h('button.btn.primary', { onclick: () => { deleteCareer(c.slot); app.home(mainMenu); } }, 'End career')))), { back: false });
}
void leagueTab; void closeCareer;
