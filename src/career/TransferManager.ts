import type { Random } from '../core/Random';
import { autoPickLineup, playerOvr, playerValue, wageFor } from '../data/Database';
import type { PlayerData, SquadRole, TeamData } from '../data/types';
import type { CareerState } from './CareerManager';

export type OfferResponse = { kind: 'accepted' } | { kind: 'rejected'; reason: string } | { kind: 'counter'; fee: number };
export interface ContractTerms { wage: number; years: number; role: SquadRole; }

const ROLE_MUL: Record<SquadRole, number> = { Star: 1.0, Important: 1.05, Rotation: 1.15, Sporadic: 1.3, Prospect: 1.05 };

/**
 * Transfers: valuation, asking prices, bids with accept / reject / counter, contract negotiation
 * (wage, length, squad role), incoming AI bids for the user's players, releases and renewals.
 */
export class TransferManager {
  constructor(private s: CareerState, private r: Random) {}

  get world() { return this.s.world; }
  get club(): TeamData { return this.s.world.teams[this.s.clubId]; }

  windowOpen(): boolean { return this.s.week < 3 || (this.s.week >= 11 && this.s.week <= 13); }

  /** Players available on the market (other clubs + free agents). */
  market(): PlayerData[] {
    const w = this.world;
    const ids = new Set<string>(w.freeAgents);
    for (const t of Object.values(w.teams)) if (t.id !== this.s.clubId) t.playerIds.forEach((id) => ids.add(id));
    return [...ids].map((id) => w.players[id]).filter(Boolean);
  }

  sellerOf(p: PlayerData): TeamData | null { return p.teamId ? this.world.teams[p.teamId] ?? null : null; }

  askingPrice(p: PlayerData): number {
    const seller = this.sellerOf(p);
    if (!seller) return 0;
    const v = playerValue(p);
    const roleMul = p.role === 'Star' ? 1.5 : p.role === 'Important' ? 1.3 : p.role === 'Prospect' ? 1.35 : 1.1;
    const contractMul = p.contractYears <= 1 ? 0.7 : p.contractYears >= 4 ? 1.15 : 1;
    return Math.round((v * roleMul * contractMul) / 50000) * 50000;
  }

  /** Would the player even consider joining? (reputation & ambition) */
  interest(p: PlayerData): number {
    const seller = this.sellerOf(p);
    const repGap = this.club.reputation - (seller?.reputation ?? 40);
    return Math.max(0, Math.min(1, 0.6 + repGap * 0.02 + (p.age >= 30 ? 0.15 : 0) - (playerOvr(p) > 80 && this.club.reputation < 70 ? 0.35 : 0)));
  }

  makeOffer(p: PlayerData, fee: number): OfferResponse {
    if (!this.windowOpen()) return { kind: 'rejected', reason: 'The transfer window is closed.' };
    if (fee > this.s.finances.transferBudget) return { kind: 'rejected', reason: 'Not enough transfer budget.' };
    const seller = this.sellerOf(p);
    if (!seller) return { kind: 'accepted' };
    if (this.interest(p) < 0.15) return { kind: 'rejected', reason: `${p.lastName} is not interested in joining your club.` };
    const ask = this.askingPrice(p);
    const neg = this.s.negotiations[p.id] ?? 0;
    this.s.negotiations[p.id] = neg + 1;
    if (neg >= 4) return { kind: 'rejected', reason: `${seller.name} have ended negotiations.` };
    const squadOk = seller.playerIds.length > 18;
    if (!squadOk) return { kind: 'rejected', reason: `${seller.name} cannot sell — their squad is too thin.` };
    const ratio = fee / Math.max(1, ask);
    if (ratio >= 1 || (ratio >= 0.92 && this.r.chance(0.5))) return { kind: 'accepted' };
    if (ratio < 0.6) return { kind: 'rejected', reason: 'The offer is far below their valuation.' };
    const counter = Math.round(((ask + fee) / 2 + ask * 0.05) / 50000) * 50000;
    return { kind: 'counter', fee: counter };
  }

  /** Weekly wage the player demands for a given role. */
  wageDemand(p: PlayerData, role: SquadRole): number {
    const base = Math.max(wageFor(p), p.wage);
    const ambition = this.sellerOf(p) ? 1.15 : 1.05;
    return Math.round((base * ambition * ROLE_MUL[role]) / 100) * 100;
  }

  proposeContract(p: PlayerData, terms: ContractTerms): { ok: boolean; msg: string } {
    const demand = this.wageDemand(p, terms.role);
    const wageRoom = this.s.finances.wageBudget - this.wageBill() + (p.teamId === this.s.clubId ? p.wage : 0);
    if (terms.wage > wageRoom) return { ok: false, msg: 'This wage would exceed your weekly wage budget.' };
    const yearsPenalty = p.age >= 30 && terms.years > 2 ? -0.05 : p.age < 24 && terms.years < 3 ? 0.04 : 0;
    const need = demand * (1 + yearsPenalty);
    if (terms.wage >= need) return { ok: true, msg: `${p.lastName} accepts the contract.` };
    if (terms.wage >= need * 0.93 && this.r.chance(0.35)) return { ok: true, msg: `${p.lastName} accepts after some thought.` };
    return { ok: false, msg: `${p.lastName} wants at least €${Math.round(need / 100) / 10}K per week.` };
  }

  wageBill(): number { return this.club.playerIds.reduce((s, id) => s + (this.world.players[id]?.wage ?? 0), 0); }

  completeSigning(p: PlayerData, fee: number, terms: ContractTerms) {
    const w = this.world;
    const seller = this.sellerOf(p);
    if (seller) {
      seller.playerIds = seller.playerIds.filter((id) => id !== p.id);
      seller.budget += fee;
      autoPickLineup(seller, w.players);
    } else w.freeAgents = w.freeAgents.filter((id) => id !== p.id);
    p.teamId = this.s.clubId;
    p.wage = terms.wage; p.contractYears = terms.years; p.role = terms.role;
    p.morale = 75;
    const used = new Set(this.club.playerIds.map((id) => w.players[id]?.number));
    if (used.has(p.number)) { let n = 2; while (used.has(n)) n++; p.number = n; }
    this.club.playerIds.push(p.id);
    this.s.finances.transferBudget -= fee;
    this.s.finances.balance -= fee;
    this.s.finances.ledger.push({ week: this.s.week, season: this.s.season, label: `Signed ${p.firstName} ${p.lastName}`, amount: -fee });
    this.s.history.transfers.push({ season: this.s.season, player: `${p.firstName} ${p.lastName}`, from: seller?.name ?? 'Free agent', to: this.club.name, fee });
    delete this.s.negotiations[p.id];
    autoPickLineup(this.club, w.players);
  }

  sellPlayer(p: PlayerData, buyerId: string, fee: number) {
    const w = this.world;
    const buyer = w.teams[buyerId];
    this.club.playerIds = this.club.playerIds.filter((id) => id !== p.id);
    buyer.playerIds.push(p.id);
    buyer.budget -= fee;
    p.teamId = buyer.id;
    this.s.finances.balance += fee;
    this.s.finances.transferBudget += Math.round(fee * 0.8);
    this.s.finances.ledger.push({ week: this.s.week, season: this.s.season, label: `Sold ${p.firstName} ${p.lastName} to ${buyer.name}`, amount: fee });
    this.s.history.transfers.push({ season: this.s.season, player: `${p.firstName} ${p.lastName}`, from: this.club.name, to: buyer.name, fee });
    this.s.listed = this.s.listed.filter((id) => id !== p.id);
    autoPickLineup(this.club, w.players); autoPickLineup(buyer, w.players);
  }

  release(p: PlayerData): number {
    const comp = Math.round(p.wage * 52 * p.contractYears * 0.5);
    this.club.playerIds = this.club.playerIds.filter((id) => id !== p.id);
    p.teamId = null; p.contractYears = 0;
    this.world.freeAgents.push(p.id);
    this.s.finances.balance -= comp;
    this.s.finances.ledger.push({ week: this.s.week, season: this.s.season, label: `Released ${p.firstName} ${p.lastName} (compensation)`, amount: -comp });
    autoPickLineup(this.club, this.world.players);
    return comp;
  }

  /** Weekly: AI clubs bid for listed players (and occasionally for stars). */
  weeklyIncomingBids() {
    if (!this.windowOpen()) return;
    const w = this.world;
    const candidates = this.club.playerIds.map((id) => w.players[id]).filter((p) => p && (this.s.listed.includes(p.id) || (p.role === 'Star' && this.r.chance(0.04))));
    for (const p of candidates) {
      if (this.s.offers.some((o) => o.playerId === p.id)) continue;
      if (!this.s.listed.includes(p.id) && !this.r.chance(0.5)) continue;
      if (this.s.listed.includes(p.id) && !this.r.chance(0.55)) continue;
      const buyers = Object.values(w.teams).filter((t) => t.id !== this.s.clubId && t.budget > playerValue(p) * 0.6);
      if (!buyers.length) continue;
      const b = this.r.pick(buyers);
      const fee = Math.round((playerValue(p) * this.r.range(0.75, 1.25)) / 50000) * 50000;
      this.s.offers.push({ playerId: p.id, buyerId: b.id, fee, week: this.s.week });
      this.s.inbox.unshift({ week: this.s.week, season: this.s.season, text: `${b.name} have bid ${'€' + (fee / 1e6).toFixed(2)}M for ${p.firstName} ${p.lastName}.` });
    }
  }

  /** AI clubs also do business among themselves (keeps the world alive). */
  aiTransfers() {
    if (!this.windowOpen() || !this.r.chance(0.35)) return;
    const w = this.world;
    const teams = Object.values(w.teams).filter((t) => t.id !== this.s.clubId);
    const buyer = this.r.pick(teams);
    if (w.freeAgents.length && this.r.chance(0.5)) {
      const fa = w.players[this.r.pick(w.freeAgents)];
      if (fa && buyer.playerIds.length < 26) {
        w.freeAgents = w.freeAgents.filter((id) => id !== fa.id);
        fa.teamId = buyer.id; fa.contractYears = this.r.int(1, 3); buyer.playerIds.push(fa.id);
        autoPickLineup(buyer, w.players);
        this.s.news.unshift({ week: this.s.week, season: this.s.season, text: `${buyer.name} sign free agent ${fa.firstName} ${fa.lastName}.` });
      }
      return;
    }
    const seller = this.r.pick(teams.filter((t) => t !== buyer && t.playerIds.length > 20));
    if (!seller) return;
    const p = w.players[this.r.pick(seller.playerIds)];
    if (!p || p.isCustom) return;
    const fee = Math.round(playerValue(p) / 50000) * 50000;
    if (buyer.budget < fee) return;
    seller.playerIds = seller.playerIds.filter((id) => id !== p.id); buyer.playerIds.push(p.id);
    p.teamId = buyer.id; buyer.budget -= fee; seller.budget += fee;
    autoPickLineup(buyer, w.players); autoPickLineup(seller, w.players);
    this.s.news.unshift({ week: this.s.week, season: this.s.season, text: `${p.firstName} ${p.lastName} moves from ${seller.name} to ${buyer.name} for €${(fee / 1e6).toFixed(2)}M.` });
  }
}
