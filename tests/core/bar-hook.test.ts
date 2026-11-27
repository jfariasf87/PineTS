// SPDX-License-Identifier: AGPL-3.0-only
// setBarHook(): host functions the runner calls around each execution of the script on a bar.
// Since runPretranspiled() runs only the compiler's own artifacts, a host can no longer wrap the
// transpiled function to see each bar; the hook is how it does, without touching the generated
// program: the closed-world verifier and the provenance check stay as they are.

import { describe, it, expect } from 'vitest';
import { PineTS, Indicator } from '../../src';
import { transpile } from '../../src/transpiler/index';

const MINUTE = 60_000;
const T0 = 1_700_000_000_000;
const candle = (i: number, close = 100 + i) => ({
    open: close - 1,
    high: close + 1,
    low: close - 2,
    close,
    volume: 1000,
    openTime: T0 + i * MINUTE,
    closeTime: T0 + (i + 1) * MINUTE - 1,
});
const candles = (count: number) => Array.from({ length: count }, (_, i) => candle(i));

/** Serves `count` candles, then the last one again with each tick's close. */
function tickingProvider(count: number) {
    const all = candles(count);
    const last = all[count - 1];
    let tick = 0;
    return {
        getMarketData: async (_t: string, _tf: string, _limit?: number, sDate?: number) => {
            if (sDate !== undefined && sDate >= last.openTime) return [candle(count - 1, last.close + ++tick * 0.5)];
            return all;
        },
        getSymbolInfo: async () => null,
    };
}

const code = `//@version=6
indicator("t")
plot(close, "c")
`;

/** Records each hook call as [phase, bar, plotted points of "c" at that moment]. */
function recorder() {
    const calls: [string, number, number][] = [];
    const points = (ctx: any) => ctx.plots?.c?.data?.length ?? 0;
    return {
        calls,
        hook: {
            beforeBar: (ctx: any) => calls.push(['before', ctx.idx, points(ctx)]),
            afterBar: (ctx: any) => calls.push(['after', ctx.idx, points(ctx)]),
        },
    };
}

describe('setBarHook', () => {
    it('run(): calls beforeBar and afterBar around the script on every bar, in bar order', async () => {
        const pine = new PineTS(candles(4));
        const { calls, hook } = recorder();
        pine.setBarHook(hook);
        const ctx = await pine.run(code);
        // before a bar the script has not plotted it; after, it has
        expect(calls).toEqual([
            ['before', 0, 0],
            ['after', 0, 1],
            ['before', 1, 1],
            ['after', 1, 2],
            ['before', 2, 2],
            ['after', 2, 3],
            ['before', 3, 3],
            ['after', 3, 4],
        ]);
        expect(ctx.plots.c.data.map((p: any) => p.value)).toEqual([100, 101, 102, 103]);
    });

    it('runPretranspiled(): the hook sees the bars of a compiled artifact, which a host wrapper cannot', async () => {
        const fn = transpile(code);
        const wrapped = (ctx: any) => fn(ctx);
        await expect(new PineTS(candles(3)).runPretranspiled(wrapped)).rejects.toThrow('runPretranspiled requires a PineTS compiled artifact');

        const pine = new PineTS(candles(3));
        const bars: number[] = [];
        pine.setBarHook({ beforeBar: (ctx) => bars.push(ctx.idx) });
        await pine.runPretranspiled(fn);
        expect(bars).toEqual([0, 1, 2]);
    });

    it('updateTail(): calls the hook for the bar it runs again, with the tick’s data', async () => {
        const pine = new PineTS(tickingProvider(5) as any, 'TEST', '1');
        const ctx = await pine.runPretranspiled(transpile(code));
        const seen: [number, number][] = [];
        pine.setBarHook({ afterBar: (c: any) => seen.push([c.idx, c.plots.c.data.at(-1).value]) });
        expect(await pine.updateTail(ctx)).toBe(true);
        expect(await pine.updateTail(ctx)).toBe(true);
        expect(seen).toEqual([
            [4, 104.5],
            [4, 105],
        ]);
    });

    it('a throw from the hook stops the run with that error', async () => {
        const pine = new PineTS(candles(5));
        const bars: number[] = [];
        pine.setBarHook({
            beforeBar: (ctx) => {
                if (ctx.idx === 2) throw new RangeError('stopped by the host');
                bars.push(ctx.idx);
            },
        });
        await expect(pine.run(code)).rejects.toThrow(new RangeError('stopped by the host'));
        expect(bars).toEqual([0, 1]);

        const after = new PineTS(candles(5));
        after.setBarHook({
            afterBar: (ctx) => {
                if (ctx.idx === 1) throw new RangeError('stopped after the bar');
            },
        });
        await expect(after.run(code)).rejects.toThrow('stopped after the bar');
    });

    it('setBarHook(null) removes the hook', async () => {
        const pine = new PineTS(candles(3));
        const { calls, hook } = recorder();
        pine.setBarHook(hook);
        await pine.run(code);
        expect(calls).toHaveLength(6);
        pine.setBarHook(null);
        await pine.run(code);
        expect(calls).toHaveLength(6);
    });

    it('the secondary contexts of request.security do not call it', async () => {
        const provider = {
            getMarketData: async () => candles(10),
            getSymbolInfo: async () => null,
        };
        const pine = new PineTS(provider as any, 'TEST', '1');
        const contexts = new Set<unknown>();
        const bars: number[] = [];
        pine.setBarHook({
            beforeBar: (ctx) => {
                contexts.add(ctx);
                bars.push(ctx.idx);
            },
        });
        const ctx = await pine.run(`//@version=6
indicator("t")
plot(request.security(syminfo.tickerid, "5", close), "htf")
`);
        expect(Object.keys(ctx.cache).some((key) => ctx.cache[key]?.context !== undefined)).toBe(true);
        expect([...contexts]).toEqual([ctx]);
        expect(bars).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it('calc_on_order_fills: calls the hook around each intrabar execution as well', async () => {
        const flat = (p: number) => ({ open: p, high: p + 0.5, low: p - 0.5, close: p });
        const ohlc = [flat(100), { open: 101, high: 101.2, low: 99, close: 100 }, flat(100), flat(100)];
        const bars = ohlc.map((b, i) => ({ ...b, openTime: (i + 1) * MINUTE, closeTime: (i + 2) * MINUTE - 1, volume: 1 }));
        const sym = { tickerid: 'TEST:X', ticker: 'X', root: 'X', prefix: 'TEST', type: 'crypto' as const, currency: 'USD', timezone: 'UTC', mintick: 0.01, pointvalue: 1, mincontract: 1, minmove: 1, pricescale: 100, session: '24x7', description: 'X' };
        const provider = { configure() {}, getSymbolInfo: async () => sym, getMarketData: async () => bars };
        const src = `//@version=6
strategy("cof", default_qty_type = strategy.fixed, default_qty_value = 1, pyramiding = 5, margin_long = 0, margin_short = 0, calc_on_order_fills = true)
if bar_index == 0
    strategy.entry("E", strategy.long)
`;
        const pine = new PineTS(provider, 'TEST:X', '1', bars.length, undefined, bars[bars.length - 1].closeTime);
        const { calls, hook } = recorder();
        pine.setBarHook(hook);
        await pine.run(new Indicator(src));
        // bar 1: the entry fills at the open, so the script runs once at that point and once on the bar
        expect(calls.map(([phase, bar]) => `${phase} ${bar}`)).toEqual([
            'before 0',
            'after 0',
            'before 1',
            'after 1',
            'before 1',
            'after 1',
            'before 2',
            'after 2',
            'before 3',
            'after 3',
        ]);
    });
});
