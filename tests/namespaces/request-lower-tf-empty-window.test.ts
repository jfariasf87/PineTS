import { describe, expect, it } from 'vitest';
import { PineTS } from '../../src/PineTS.class';
import { Provider } from '@pinets/marketData/Provider.class';

// On a chart bar no lower-timeframe bar falls in (older than the lower timeframe's history),
// TradingView gives empty arrays, never na (LuxAlgo/PineTS#504). The mock provider has no 1-minute
// data for 2019, so every weekly bar here is such a bar.
function weekly2019() {
    return new PineTS(Provider.Mock, 'BTCUSDC', 'W', null, new Date('2019-01-01').getTime(), new Date('2019-03-01').getTime());
}

async function sizes(script: string): Promise<Record<string, number[]>> {
    const { plots } = await weekly2019().run(script);
    const out: Record<string, number[]> = {};
    for (const name of ['v', 'c', 'up']) {
        if (plots[name]) out[name] = plots[name].data.map((p: any) => p.value);
    }
    return out;
}

describe('request.security_lower_tf on a bar with no lower-timeframe bars', () => {
    it('gives an empty array for one expression', async () => {
        const { v } = await sizes(`//@version=6
indicator("one")
v = request.security_lower_tf(syminfo.tickerid, "1", volume)
plot(na(v) ? -1 : array.size(v), "v")
`);
        expect(v.length).toBeGreaterThan(3);
        expect(v.every((size) => size === 0)).toBe(true);
    });

    it('gives an empty array for each element of a tuple of built-in series, where array.size threw on na', async () => {
        const { v, c } = await sizes(`//@version=6
indicator("built-in tuple")
[v, c] = request.security_lower_tf(syminfo.tickerid, "1", [volume, close])
plot(na(v) ? -1 : array.size(v), "v")
plot(na(c) ? -1 : array.size(c), "c")
`);
        expect(v.every((size) => size === 0)).toBe(true);
        expect(c.every((size) => size === 0)).toBe(true);
    });

    it('gives an empty array for each element of a tuple with an expression of its own', async () => {
        const { v, up } = await sizes(`//@version=6
indicator("mixed tuple")
[v, up] = request.security_lower_tf(syminfo.tickerid, "1", [volume, close > open])
plot(na(v) ? -1 : array.size(v), "v")
plot(na(up) ? -1 : array.size(up), "up")
`);
        expect(v.every((size) => size === 0)).toBe(true);
        expect(up.every((size) => size === 0)).toBe(true);
    });
});
