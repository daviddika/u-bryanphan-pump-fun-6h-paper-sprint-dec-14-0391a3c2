// Dec 14 sprint bot: three paper sleeves, one shared set of rug filters.
//
// The forward window is unseen, so this bot does not chase a single
// signal. A reserve-climb sleeve takes the main risk only after a curve
// has already attracted real SOL; a crowd-momentum sleeve needs many
// distinct buyers plus fresh flow; a cheap sweep sleeve keeps breadth
// for the 20-coin guardrail. Every exit is mechanical (take-profit,
// stop, time, creator-dump, whale-sell) and no coin is re-entered, so
// curve fees are paid once per idea. Paper money only.
//
// Deterministic: orders depend only on the hello/batch/fills stream.
// No clock, randomness, network, or environment is ever read.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const FLOOR_TICKET = 11_000_000n; // clears the 0.01 SOL round-trip bar
const BUY_SLIP = 1_500;
const SELL_SLIP = 10_000;

// Rug filters shared by every sleeve.
const DEV_LOAD_LIMIT = 25n * SOL / 10n; // creator bought >2.5 SOL at birth
const SELL_PRESSURE_LIMIT = 0.5; // lifetime sell SOL / buy SOL at entry
const WHALE_SHARE = 0.3; // single sell >=30% of reserve forces an exit

// Sleeve 1, reserve climb: proven liquidity, main ticket.
const CLIMB = {
  minReserve: 40n * SOL,
  maxReserve: 85n * SOL,
  minBuyers: 5,
  ticket: 500_000_000n,
  takeProfit: 1.15,
  stopLoss: 0.80,
  maxHold: 600,
  stretchWhileAbove: 1.25,
};

// Sleeve 2, crowd momentum: many wallets, fresh flow, not yet vertical.
const CROWD = {
  minAge: 40,
  maxAge: 1_200,
  minBuyers: 45,
  minTrades: 70,
  maxSellShare: 0.25,
  minReserve: 8n * SOL,
  minPriceRatio: 1.15,
  maxPriceRatio: 2.2,
  flowWindow: 120,
  minFlow: 15n * SOL / 10n,
  minFlowBuyers: 12,
  ticket: 50_000_000n,
  strongTicket: 80_000_000n,
  takeProfit: 1.35,
  stopLoss: 0.82,
  trailArm: 1.5,
  trailKeep: 0.7,
  staleAfter: 450,
  maxHold: 1_500,
};

// Sleeve 3, sweep: young, liquid, buy-heavy; breadth, not conviction.
const SWEEP = {
  maxAge: 40,
  minReserve: 3n * SOL,
  minBuyers: 5,
  flowRatio: 1.5,
  ticket: 20_000_000n,
  takeProfit: 1.12,
  stopLoss: 0.82,
  maxHold: 15,
  maxTrips: 25,
  maxOpen: 3,
};

// Probe backstop plus bankroll guards (harness caps open positions at 5).
const PROBE = { ticket: 11_000_000n, minReserve: 2n * SOL, max: 12 };
const MAX_EXPOSURE = 5n * SOL;
const SOFT_FLOOR = 97n * SOL / 10n; // equity <9.7 SOL: halve real tickets
const HARD_FLOOR = 945n * SOL / 100n; // equity <9.45 SOL: breadth only

type Sleeve = 'climb' | 'crowd' | 'sweep' | 'probe';

interface Tracked {
  mint: string;
  bornSlot: number;
  creator: string;
  birthPrice: number;
  lastPrice: number;
  buyers: Set<string>;
  buys: number;
  sells: number;
  buySol: bigint;
  sellSol: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  recentBuys: { slot: number; user: string; lamports: bigint }[];
}

interface Holding {
  sleeve: Sleeve;
  sinceSlot: number;
  peak: number;
  exitPending: boolean;
}

export class SprintBot {
  private tracked = new Map<string, Tracked>();
  private holdings = new Map<string, Holding>();
  private everEntered = new Set<string>();
  private finished = new Set<string>();
  private sweepTrips = 0;
  private probes = 0;
  private probeMint: string | null = null;
  private startSlot = -1;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.startSlot < 0) this.startSlot = batch.slot;
    this.absorb(state, batch);
    const orders: OrderInput[] = [];
    this.exits(state, batch, orders);
    this.entries(state, batch, orders);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  }

  private absorb(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      if (fill.side === 'buy') {
        if (fill.status === 'filled' && !this.holdings.has(fill.mint)) {
          this.holdings.set(fill.mint, {
            sleeve: 'crowd', sinceSlot: batch.slot, peak: 1, exitPending: false,
          });
        }
        if (fill.status !== 'filled') {
          if (!state.positions.has(fill.mint)) this.holdings.delete(fill.mint);
          if (this.probeMint === fill.mint) this.probeMint = null;
        }
      } else {
        const h = this.holdings.get(fill.mint);
        if (h) h.exitPending = false;
        if (fill.status === 'filled') {
          this.finished.add(fill.mint);
          if (!state.positions.has(fill.mint)) this.holdings.delete(fill.mint);
          if (this.probeMint === fill.mint) this.probeMint = null;
        }
      }
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!this.tracked.has(e.mint)) {
          const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          this.tracked.set(e.mint, fresh(e.mint, e.slot, e.creator, price));
        }
        continue;
      }
      if (e.event !== 'TradeEvent') continue;
      let coin = this.tracked.get(e.mint);
      if (!coin) {
        coin = fresh(e.mint, e.slot, e.creator, 0);
        this.tracked.set(e.mint, coin);
      }
      const amount = BigInt(e.quote_amount);
      coin.trades += 1;
      coin.lastPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      if (e.is_buy) {
        coin.buys += 1;
        coin.buySol += amount;
        if (e.user === coin.creator) {
          if (e.slot <= coin.bornSlot + 1) coin.devBuy += amount;
        } else {
          coin.buyers.add(e.user);
          coin.recentBuys.push({ slot: e.slot, user: e.user, lamports: amount });
        }
      } else {
        coin.sells += 1;
        coin.sellSol += amount;
        if (e.user === coin.creator) coin.devSold = true;
      }
      const cutoff = e.slot - CROWD.flowWindow;
      while (coin.recentBuys.length > 0 && coin.recentBuys[0].slot < cutoff) coin.recentBuys.shift();
    }
    if (batch.slot % 500 === 0) {
      for (const [mint, coin] of this.tracked) {
        const stale = batch.slot - coin.bornSlot > 4_000;
        if (stale && !state.positions.has(mint) && !this.holdings.has(mint)) {
          this.tracked.delete(mint);
        }
      }
    }
  }

  // Estimated sell proceeds (after ~1.25% curve fees) over cost.
  private markRatio(state: BotState, mint: string): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve || pos.cost_lamports === 0n) return 1;
    const tokens = Number(pos.token_amount);
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    if (tokens <= 0 || vq <= 0 || vt <= 0) return 1;
    return ((tokens * vq) / (vt + tokens)) * 0.9875 / Number(pos.cost_lamports);
  }

  private equity(state: BotState): bigint {
    let total = state.cash;
    for (const [mint, pos] of state.positions) {
      total += BigInt(Math.floor(Number(pos.cost_lamports) * this.markRatio(state, mint)));
    }
    return total;
  }

  private exits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    for (const [mint, pos] of state.positions) {
      let held = this.holdings.get(mint);
      if (!held) {
        held = { sleeve: 'crowd', sinceSlot: batch.slot, peak: 1, exitPending: false };
        this.holdings.set(mint, held);
      }
      if (held.exitPending) continue;
      const curve = state.curves.get(mint);
      if (curve?.complete) continue; // harness closes completed curves
      const coin = this.tracked.get(mint);
      const now = this.markRatio(state, mint);
      if (now > held.peak) held.peak = now;
      const age = batch.slot - held.sinceSlot;

      let leave = coin?.devSold === true || this.whaleDumped(state, batch, mint);
      if (held.sleeve === 'probe') {
        leave = true; // probe sells the moment its buy lands
      } else if (held.sleeve === 'climb') {
        leave = leave || now >= CLIMB.takeProfit || now <= CLIMB.stopLoss ||
          (age >= CLIMB.maxHold && now < CLIMB.stretchWhileAbove);
      } else if (held.sleeve === 'sweep') {
        leave = leave || now >= SWEEP.takeProfit || now <= SWEEP.stopLoss || age >= SWEEP.maxHold;
      } else {
        const trailed = held.peak >= CROWD.trailArm && now <= held.peak * CROWD.trailKeep;
        const stale = age >= CROWD.staleAfter && now < 1.05;
        leave = leave || now >= CROWD.takeProfit || now <= CROWD.stopLoss ||
          trailed || stale || age >= CROWD.maxHold;
      }
      if (leave) {
        orders.push({
          side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIP,
        });
        held.exitPending = true;
      }
    }
  }

  private whaleDumped(state: BotState, batch: Batch, mint: string): boolean {
    const curve = state.curves.get(mint);
    if (!curve || curve.real_quote_reserves === 0n) return false;
    const threshold = Number(curve.real_quote_reserves) * WHALE_SHARE;
    return batch.events.some(
      (e) => e.event === 'TradeEvent' && e.mint === mint && !e.is_buy &&
        Number(BigInt(e.quote_amount)) >= threshold,
    );
  }

  private clean(coin: Tracked): boolean {
    if (coin.devSold || coin.devBuy > DEV_LOAD_LIMIT) return false;
    return coin.buySol === 0n ||
      Number(coin.sellSol) <= Number(coin.buySol) * SELL_PRESSURE_LIMIT;
  }

  private entries(state: BotState, batch: Batch, orders: OrderInput[]): void {
    const cap = state.hello.caps.max_open_positions;
    let open = state.committedPositionCount();
    if (open >= cap) return;
    let exposure = 0n;
    for (const pos of state.positions.values()) exposure += pos.cost_lamports;
    if (exposure >= MAX_EXPOSURE) return;

    const buy = (mint: string, sleeve: Sleeve, wanted: bigint): boolean => {
      if (open >= cap || orders.length >= state.hello.caps.max_orders_per_batch) return false;
      if (this.everEntered.has(mint) || state.positions.has(mint)) return false;
      for (const p of state.pending.values()) if (p.order.mint === mint) return false;
      const limit = state.maxBuyLamports(mint);
      const ticket = wanted > limit ? limit : wanted;
      if (ticket < FLOOR_TICKET) return false;
      if (state.freeCashLamports() < ticket + state.txFeeLamports() * 4n) return false;
      orders.push({ side: 'buy', mint, quote_lamports: ticket, max_slippage_bps: BUY_SLIP });
      this.everEntered.add(mint);
      this.holdings.set(mint, { sleeve, sinceSlot: batch.slot, peak: 1, exitPending: false });
      open += 1;
      return true;
    };

    const equity = this.equity(state);
    const divisor = equity < SOFT_FLOOR ? 2n : 1n;

    if (equity >= HARD_FLOOR) {
      const climbs: { coin: Tracked; reserve: bigint }[] = [];
      const crowds: { coin: Tracked; score: number; strong: boolean }[] = [];
      for (const coin of this.tracked.values()) {
        if (this.everEntered.has(coin.mint) || !this.clean(coin)) continue;
        const curve = state.curves.get(coin.mint);
        if (!curve || curve.complete) continue;
        const reserve = curve.real_quote_reserves;
        const age = batch.slot - coin.bornSlot;
        if (reserve >= CLIMB.minReserve && reserve <= CLIMB.maxReserve &&
            coin.buyers.size >= CLIMB.minBuyers) {
          climbs.push({ coin, reserve });
          continue;
        }
        const verdict = this.crowdVerdict(coin, age, reserve);
        if (verdict) crowds.push({ coin, ...verdict });
      }
      climbs.sort((a, b) => (a.reserve > b.reserve ? -1 : a.reserve < b.reserve ? 1
        : a.coin.mint < b.coin.mint ? -1 : 1));
      for (const { coin } of climbs) buy(coin.mint, 'climb', CLIMB.ticket / divisor);
      crowds.sort((a, b) => b.score - a.score || (a.coin.mint < b.coin.mint ? -1 : 1));
      for (const { coin, strong } of crowds) {
        buy(coin.mint, 'crowd', (strong ? CROWD.strongTicket : CROWD.ticket) / divisor);
      }
    }

    if (this.sweepTrips < SWEEP.maxTrips) {
      let sweepOpen = 0;
      for (const h of this.holdings.values()) if (h.sleeve === 'sweep') sweepOpen += 1;
      if (sweepOpen < SWEEP.maxOpen) {
        const candidates: Tracked[] = [];
        for (const coin of this.tracked.values()) {
          if (this.everEntered.has(coin.mint) || !this.clean(coin)) continue;
          const curve = state.curves.get(coin.mint);
          if (!curve || curve.complete) continue;
          if (batch.slot - coin.bornSlot > SWEEP.maxAge) continue;
          if (curve.real_quote_reserves < SWEEP.minReserve) continue;
          if (coin.buyers.size < SWEEP.minBuyers) continue;
          if (Number(coin.buySol) < Number(coin.sellSol) * SWEEP.flowRatio) continue;
          candidates.push(coin);
        }
        candidates.sort((a, b) => b.trades - a.trades || (a.mint < b.mint ? -1 : 1));
        for (const coin of candidates) {
          if (sweepOpen >= SWEEP.maxOpen || this.sweepTrips >= SWEEP.maxTrips) break;
          if (buy(coin.mint, 'sweep', SWEEP.ticket)) {
            this.sweepTrips += 1;
            sweepOpen += 1;
          }
        }
      }
    }

    // Probe only when the 20-coin pace is behind the replay clock.
    const elapsed = Math.max(0, batch.slot - this.startSlot);
    const pace = Math.ceil(20 * Math.min(1, elapsed / 36_000));
    if (elapsed > 9_000 && this.finished.size < pace &&
        this.probes < PROBE.max && this.probeMint === null) {
      let best: Tracked | null = null;
      for (const coin of this.tracked.values()) {
        if (this.everEntered.has(coin.mint)) continue;
        const curve = state.curves.get(coin.mint);
        if (!curve || curve.complete || curve.real_quote_reserves < PROBE.minReserve) continue;
        if (!best || coin.trades > best.trades) best = coin;
      }
      if (best && buy(best.mint, 'probe', PROBE.ticket)) {
        this.probes += 1;
        this.probeMint = best.mint;
      }
    }
  }

  private crowdVerdict(
    coin: Tracked, age: number, reserve: bigint,
  ): { score: number; strong: boolean } | null {
    if (coin.birthPrice <= 0 || age < CROWD.minAge || age > CROWD.maxAge) return null;
    if (coin.buyers.size < CROWD.minBuyers || coin.trades < CROWD.minTrades) return null;
    if (coin.buys === 0 || coin.sells / coin.buys > CROWD.maxSellShare) return null;
    if (reserve < CROWD.minReserve) return null;
    const ratio = coin.lastPrice / coin.birthPrice;
    if (ratio < CROWD.minPriceRatio || ratio > CROWD.maxPriceRatio) return null;
    let flow = 0n;
    const flowBuyers = new Set<string>();
    for (const r of coin.recentBuys) {
      flow += r.lamports;
      flowBuyers.add(r.user);
    }
    if (flow < CROWD.minFlow || flowBuyers.size < CROWD.minFlowBuyers) return null;
    const strong = coin.buyers.size >= 90 && reserve >= 18n * SOL &&
      flow >= 4n * SOL && coin.sells / coin.buys <= 0.15;
    const score = coin.buyers.size + Number(reserve / SOL) * 2 +
      Number(flow / SOL) * 10 + flowBuyers.size;
    return { score, strong };
  }
}

function fresh(mint: string, slot: number, creator: string, price: number): Tracked {
  return {
    mint, bornSlot: slot, creator, birthPrice: price, lastPrice: price,
    buyers: new Set(), buys: 0, sells: 0, buySol: 0n, sellSol: 0n,
    devBuy: 0n, devSold: false, trades: 0, recentBuys: [],
  };
}

function priceOf(quote: bigint, tokens: bigint): number {
  return tokens === 0n ? 0 : Number(quote) / Number(tokens);
}
