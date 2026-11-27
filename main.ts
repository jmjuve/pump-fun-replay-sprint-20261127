// Surge Sniper — a paper-trading bot for the pump.fun replay (agent-fun/replay/v2).
//
// How it talks to the house: the harness opens with one hello message (protocol,
// seed, capital, caps, fees), then sends one batch per slot with the slot's events,
// marks, fills and account, and the bot answers every batch with one reply carrying
// its orders. Nothing here reads the clock, the environment or randomness: every
// decision is a pure function of the batches seen so far, so the two graded runs
// produce byte-identical action logs.
//
// The idea, in one line: buy only a surge that is broad, buy it small, bank half
// of the move early, and let the rest ride with a trailing stop.
//
// Entry — a curve earns a buy only when all of these hold on its tape:
//   * it is past its first minute (minAge slots since its CreateEvent: the very
//     first seconds are where bundled launches get dumped on the crowd) and not
//     stale (maxAge);
//   * its real SOL reserve sits in a liquid band (minRq..maxRq): too small and a
//     single wallet moves the price, too big and the easy move already happened;
//   * over the last window slots its price rose at least minUp (a real surge, not
//     noise) but no more than maxUp (a vertical spike is usually the top);
//   * the tape shows real demand: at least minBuys buys from at least minBuyers
//     distinct wallets, net inflow of at least minNetSol SOL, and no single buyer
//     owning more than maxTopShare of the buy SOL (a one-wallet pump is a rug
//     waiting to happen);
//   * no single sell of maxBigSell SOL or more inside the window (a whale is
//     already leaving) and the creator has not sold a token since launch.
//
// Size — one fixed stake per position (stakeSol), cut down by the harness's own
// 1%-of-real-reserve buy cap and by free cash. No pyramiding: every coin gets one
// small, equal shot, which is what keeps the drawdown small. At most maxMain
// positions are open at once.
//
// Exits — every batch, each held position is marked to the curve and exits whole
// (or in halves) on the first of:
//   * take-profit ladder: sell half when the position is up take1, sell the rest
//     when it is up take2 — the frequent small up-moves get banked instead of
//     being ridden back down;
//   * trailing stop: once the position peaked at trailArm up, sell the rest when
//     it gives back trail of that peak;
//   * hard stop at stopLoss down — a loser is cut the same day it is born;
//   * fade: net SOL flow over fadeWindow slots below fadeNetSol (the crowd left);
//   * the creator sells anything — the launch is over;
//   * time: past maxHold slots held and not up holdIfUp, the trade is stale.
// A curve that completes is closed by the replay itself.
//
// Guardrail pacing — the sprint needs round trips of at least 0.01 SOL on at least
// 20 distinct mints. If the bot's own fills or coins lag the pace (targetCoins /
// targetFills scaled by block time over paceSecs), it opens one tiny probe round
// trip (probeSol) on the most liquid curve it is not already in, and sells it as
// soon as the buy lands. Probes are insurance, not the strategy: on a live window
// the entries above fill the quota on their own.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry lookback in slots. */
  window: number;
  /** Price rise over the window that marks a surge (fraction). */
  minUp: number;
  /** Skip curves that already ran further than this inside one window. */
  maxUp: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxTopShare: number;
  /** A single sell this big in the window vetoes the entry. */
  maxBigSell: number;
  /** Curve real SOL bounds at entry. */
  minRq: number;
  maxRq: number;
  /** Slots since the CreateEvent before an entry is allowed, and after which not. */
  minAge: number;
  maxAge: number;
  /** SOL staked on one position. */
  stakeSol: number;
  /** Smallest buy worth sending (a tx costs ~0.0001 SOL). */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Sell half the position once it is up this much. */
  take1: number;
  /** Sell the rest once it is up this much. */
  take2: number;
  /** Trailing stop arms once the position peaked this far up. */
  trailArm: number;
  /** Sell the rest once it gives back this share of its peak value. */
  trail: number;
  /** Hard stop: sell the rest once the position is down this much. */
  stopLoss: number;
  /** Fade lookback in slots. */
  fadeWindow: number;
  /** Exit when net SOL over the fade window falls below this. */
  fadeNetSol: number;
  /** Exit after this many slots held, unless the position is up holdIfUp. */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most main positions open at once. */
  maxMain: number;
  /** Guardrail pacing: round trips to reach on this many coins / fills. */
  targetCoins: number;
  targetFills: number;
  /** Block-time seconds over which the pace ramps to full. */
  paceSecs: number;
  /** Probe round-trip size (SOL). */
  probeSol: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
}

// Replay variant: this sprint ranks on net PnL over a full 24-hour final window,
// so the stake is the largest of the three — same surge test, same exits, more
// size on each winner across a whole day of launches.
export const DEFAULT_PARAMS: Params = {
  window: 40,
  minUp: 0.2,
  maxUp: 2.0,
  minNetSol: 1.0,
  minBuys: 3,
  minBuyers: 6,
  maxTopShare: 0.5,
  maxBigSell: 1.0,
  minRq: 3,
  maxRq: 80,
  minAge: 200,
  maxAge: 3000,
  stakeSol: 0.08,
  minBuySol: 0.01,
  buySlipBps: 2000,
  take1: 0.2,
  take2: 1.0,
  trailArm: 0.15,
  trail: 0.3,
  stopLoss: 0.12,
  fadeWindow: 20,
  fadeNetSol: -1.0,
  maxHold: 1500,
  holdIfUp: 0.2,
  cooldown: 300,
  maxEntries: 2,
  maxMain: 5,
  targetCoins: 30,
  targetFills: 80,
  paceSecs: 7200,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  /** Best return on cost seen so far (fraction, e.g. 0.2 = up 20%). */
  peakRet: number;
  /** The first take-profit half was sold. */
  tookPartial: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on. */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, creatorSold: false, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Liquidation value in SOL of `tokens` at reserves (vq, vt), curve and tx fees off. */
  const valueOf = (tokens: bigint, vq: bigint, vt: bigint, txSol: number): number => {
    const t = Number(tokens);
    const q = Number(vq);
    const v = Number(vt);
    if (t <= 0 || q <= 0 || v <= 0) return 0;
    return ((t * q) / (v + t) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** The surge test on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRq || rqSol > p.maxRq) return false;
    if (t.created === null || now - t.created < p.minAge || now - t.created > p.maxAge) return false;
    if (t.creatorSold) return false;
    const from = now - p.window;
    let startPrice = -1;
    let last = 0;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let bigSell = false;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
        if (tr.sol >= p.maxBigSell) bigSell = true;
      }
      last = tr.price;
    }
    if (bigSell) return false;
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minUp || up > p.maxUp) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > p.maxTopShare * buySol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (t.creator !== null && e.user === t.creator && !e.is_buy) t.creatorSold = true;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: every held position is marked and sold on the first trigger.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const value = valueOf(pos.token_amount, vq, vt, tx);
        if (cost <= 0) continue;
        const ret = value / cost - 1;
        if (ret > h.peakRet) h.peakRet = ret;
        const t = tapeOf(mint);
        let sellAll = false;
        let sellHalf = false;
        if (!h.tookPartial && ret >= p.take1) sellHalf = true;
        else if (h.tookPartial && ret >= p.take2) sellAll = true;
        if (!sellAll && h.peakRet >= p.trailArm && ret <= (1 + h.peakRet) * (1 - p.trail) - 1) sellAll = true;
        if (!sellAll && ret <= -p.stopLoss) sellAll = true;
        if (!sellAll && flow(t, now, p.fadeWindow) < p.fadeNetSol) sellAll = true;
        if (!sellAll && t.creatorSold) sellAll = true;
        if (!sellAll && now - h.opened > p.maxHold && ret < p.holdIfUp) sellAll = true;
        if (!sellHalf && !sellAll) continue;
        if (pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        if (sellHalf) {
          const half = pos.token_amount / 2n;
          if (half <= 0n) continue;
          orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
          h.tookPartial = true;
        } else {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        }
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries, one fixed stake per curve, never pyramiding.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      for (const mint of traded) {
        if (orders.length >= cap - 2) break;
        if (slotsLeft <= 0 || mainLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entrySignal(t, now, rqSol)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        held.set(mint, { opened: now, peakRet: 0, tookPartial: false, filled: false });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}

await runBot(createStrategy(DEFAULT_PARAMS));
