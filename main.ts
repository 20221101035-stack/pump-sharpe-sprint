// Pump.fun Sharpe Sprint — steady paper bot.
//
// Idea: the ranking is hourly Sharpe, not raw PnL, so this bot chases few,
// high-quality bursts instead of spraying every new coin. It watches every
// fresh bonding curve, waits for an explosive first minute — price up 12%
// on at least 0.70 SOL of net buying — risks a fixed 0.20 SOL stake, and
// exits fast: a wide take-profit (+20%) so the rare runner pays for the
// many small stops, a tight stop, a trailing exit once a trade is up 10%,
// or a time limit, so no single coin can drag an hour's equity curve
// around. Most of the book stays in cash most of the time. Paper trading
// only: the harness replays market data and no real funds ever move.
//
// Sizing math: a round trip pays about 1.25% of curve fees each way plus a
// flat transaction fee per order, so a 0.10 SOL stake needs roughly +3% just
// to break even. The take-profit (+12%) and stop (-5%) brackets below are
// set wide of that cost band, and the trailing exit locks in gains when a
// burst fades instead of giving them back.
//
// Everything here is deterministic: no clock, no environment, no random
// numbers. Slot numbers and reserve ratios are the only inputs.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput } from "./vendor/makefun-bot.ts";

const SOL = LAMPORTS_PER_SOL;

// ---- tunables (all in lamports, basis points, or slots; 1 slot ~= 0.4 s) ----
// Selectivity is the whole game: offline, over the kit's 24 h of chain data,
// every loose momentum rule lost money after fees (median new coin is -10%
// after 15 minutes; only ~7% ever double). The one breakeven pocket was
// coins that exploded within their first minute — +20% on heavy buying —
// so this bot only chases those, with a wide take-profit to let the rare
// runner pay for the many small stops. Few trades, bigger stakes, mostly cash.
const STAKE_LAMPORTS = SOL / 5n; // 0.20 SOL per entry
const MIN_BUY_LAMPORTS = SOL / 100n; // 0.01 SOL: the guardrail floor for a round trip
const BUY_SLIPPAGE_BPS = 1000; // 10%: skip the fill when the price ran away in the latency
const SELL_SLIPPAGE_BPS = 10000; // exits must go through; never block a sell on price

const ENTRY_WINDOW_SLOTS = 300; // a coin only counts as "fresh" for ~2 minutes
const ENTRY_MIN_TRADES = 6; // how many trades must print before we trust the move
const ENTRY_MIN_BUY_SOL = (SOL * 7n) / 10n; // ...of which at least 0.70 SOL of net buying
const ENTRY_GAIN_BPS = 1200; // ...and the price must be up 12% from where we first saw it

const TAKE_PROFIT_BPS = 2000; // +20% from the fill's cost basis: let runners run
const STOP_LOSS_BPS = 500; // -5%: cut it, no second chances
const TRAIL_ARM_BPS = 1000; // once up 10%, arm the trailing exit
const TRAIL_DROP_BPS = 400; // ...and sell if it falls 4% off its peak
const MAX_HOLD_SLOTS = 2250; // ~15 minutes: never nurse a flat coin

// ---- per-mint bookkeeping, built only from what the harness delivers ----
interface CoinWatch {
  firstSlot: number;
  firstPrice: number;
  lastPrice: number;
  buys: number;
  buySol: bigint;
  sellSol: bigint;
  decided: boolean; // an entry was sent (or deliberately skipped) for this mint
}

interface OpenTrade {
  entryPrice: number; // SOL per token, from the reserves at decision time
  entrySlot: number;
  peakPrice: number;
}

const watch = new Map<string, CoinWatch>();
const openTrades = new Map<string, OpenTrade>();
const finished = new Set<string>(); // mints already round-tripped: one shot each

/** SOL per token from a curve's virtual reserves; 0 when the curve is empty. */
function quotePrice(virtualQuote: bigint, virtualTokens: bigint): number {
  if (virtualTokens <= 0n || virtualQuote <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualTokens);
}

/** Current mark price of a mint from the state's latest reserves, or 0. */
function markPrice(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (curve === undefined) return 0;
  return quotePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
}

/** Fold one batch of chain events into the watch table. */
function observe(batch: Batch): void {
  for (const event of batch.events) {
    if (event.event === "CreateEvent") {
      if (!watch.has(event.mint)) {
        watch.set(event.mint, {
          firstSlot: event.slot,
          firstPrice: 0,
          lastPrice: 0,
          buys: 0,
          buySol: 0n,
          sellSol: 0n,
          decided: false,
        });
      }
      continue;
    }
    if (event.event !== "TradeEvent") continue;
    let coin = watch.get(event.mint);
    if (coin === undefined) {
      coin = {
        firstSlot: event.slot,
        firstPrice: 0,
        lastPrice: 0,
        buys: 0,
        buySol: 0n,
        sellSol: 0n,
        decided: false,
      };
      watch.set(event.mint, coin);
    }
    const price = quotePrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
    if (price > 0) {
      if (coin.firstPrice === 0) coin.firstPrice = price;
      coin.lastPrice = price;
    }
    if (event.is_buy) {
      coin.buys += 1;
      coin.buySol += BigInt(event.sol_amount);
    } else {
      coin.sellSol += BigInt(event.sol_amount);
    }
  }
}

/** Drop watch entries that can no longer produce a trade, to bound memory. */
function prune(state: BotState): void {
  for (const [mint, coin] of watch) {
    const curve = state.curves.get(mint);
    if (curve?.complete === true) {
      watch.delete(mint);
      openTrades.delete(mint);
      continue;
    }
    if (coin.decided && !state.positions.has(mint) && !openTrades.has(mint)) {
      // Decided and flat: nothing left to learn from this mint.
      if (state.slot - coin.firstSlot > ENTRY_WINDOW_SLOTS) watch.delete(mint);
    }
  }
}

await runBot({
  onBatch(state, batch) {
    observe(batch);
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    let free = state.freeCashLamports();

    // ---- exits first: free slots and cash before looking for new entries ----
    for (const [mint, holding] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      const trade = openTrades.get(mint);
      const price = markPrice(state, mint);
      if (price <= 0) continue;
      const curve = state.curves.get(mint);
      if (curve?.complete === true) continue; // the harness closes completed curves itself
      let exit = false;
      if (trade !== undefined) {
        if (price > trade.peakPrice) trade.peakPrice = price;
        const costBasis = Number(holding.cost_lamports) / Number(holding.token_amount);
        if (price >= costBasis * (1 + TAKE_PROFIT_BPS / 10000)) exit = true;
        else if (price <= costBasis * (1 - STOP_LOSS_BPS / 10000)) exit = true;
        else if (
          trade.peakPrice >= trade.entryPrice * (1 + TRAIL_ARM_BPS / 10000) &&
          price <= trade.peakPrice * (1 - TRAIL_DROP_BPS / 10000)
        ) {
          exit = true;
        } else if (state.slot - trade.entrySlot >= MAX_HOLD_SLOTS) {
          exit = true;
        }
      } else {
        // A position with no remembered entry (e.g. filled after a restart of
        // our own bookkeeping): fall back to a plain time-and-mark exit using
        // the cost basis the harness reports.
        const costBasis = Number(holding.cost_lamports) / Number(holding.token_amount);
        if (price >= costBasis * (1 + TAKE_PROFIT_BPS / 10000)) exit = true;
        else if (price <= costBasis * (1 - STOP_LOSS_BPS / 10000)) exit = true;
      }
      if (exit) {
        orders.push({
          side: "sell",
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        openTrades.delete(mint);
        finished.add(mint);
      }
    }

    // ---- entries: fresh coins with confirmed buying pressure ----
    const room = caps.max_open_positions - state.committedPositionCount();
    if (room > 0) {
      let opened = 0;
      for (const event of batch.events) {
        if (opened >= room || orders.length >= caps.max_orders_per_batch) break;
        if (event.event !== "TradeEvent" && event.event !== "CreateEvent") continue;
        const mint = event.mint;
        const coin = watch.get(mint);
        if (coin === undefined || coin.decided || finished.has(mint)) continue;
        if (state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (state.slot - coin.firstSlot > ENTRY_WINDOW_SLOTS) {
          coin.decided = true;
          continue;
        }
        if (coin.firstPrice <= 0 || coin.lastPrice <= 0) continue;
        const gainBps = Math.floor(((coin.lastPrice - coin.firstPrice) / coin.firstPrice) * 10000);
        const netBuySol = coin.buySol - coin.sellSol;
        if (coin.buys < ENTRY_MIN_TRADES) continue;
        if (netBuySol < ENTRY_MIN_BUY_SOL) continue;
        if (gainBps < ENTRY_GAIN_BPS) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < MIN_BUY_LAMPORTS) continue;
        const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
        if (free < amount + txFee) continue;
        orders.push({ side: "buy", mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
        coin.decided = true;
        openTrades.set(mint, { entryPrice: coin.lastPrice, entrySlot: state.slot, peakPrice: coin.lastPrice });
        free -= amount + txFee;
        opened += 1;
      }
    }

    prune(state);
    return orders;
  },
});
