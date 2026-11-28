import { describe, expect, it } from 'vitest';
import { PineTS } from '../../src/PineTS.class';
import { Provider } from '@pinets/marketData/Provider.class';
import { transpile } from '../../src/transpiler/index';

// TradingView evaluates a `var` (and `varip`) initializer on the first bar only: a function it
// calls runs once, however many bars follow (LuxAlgo/PineTS#503).
function weekly() {
    return new PineTS(Provider.Mock, 'BTCUSDC', 'W', null, new Date('2019-01-01').getTime(), new Date('2019-07-01').getTime());
}

describe('a var initializer', () => {
    it('runs once: a user function it calls counts one call, not one a bar', async () => {
        const { plots } = await weekly().run(`//@version=6
indicator("var initializer")
var calls = array.new<int>(1, 0)
make() =>
    array.set(calls, 0, array.get(calls, 0) + 1)
    array.new<float>(3, 0.0)
var a = make()
varip b = make()
plot(array.get(calls, 0), "calls")
plot(array.size(a), "size")
`);
        expect(plots.calls.data.length).toBeGreaterThan(20);
        expect(plots.calls.data.every((p: any) => p.value === 2)).toBe(true);
        expect(plots.size.data.every((p: any) => p.value === 3)).toBe(true);
    });

    it('runs once per call site inside a function, and keeps what later bars add', async () => {
        const { plots } = await weekly().run(`//@version=6
indicator("var in a function")
var made = array.new<int>(1, 0)
fresh() =>
    array.set(made, 0, array.get(made, 0) + 1)
    array.new<float>(0)
g(x) =>
    var acc = fresh()
    array.push(acc, x)
    array.size(acc)
plot(g(close), "first")
plot(g(open), "second")
plot(array.get(made, 0), "made")
`);
        const bars = plots.first.data.length;
        expect(plots.first.data.at(-1).value).toBe(bars);
        expect(plots.second.data.at(-1).value).toBe(bars);
        expect(plots.made.data.every((p: any) => p.value === 2)).toBe(true);
    });

    it('takes its first bar’s value from a ta call and a series read, as before', async () => {
        const { plots } = await weekly().run(`//@version=6
indicator("var ta")
var first = close + ta.change(close)
var c = close
plot(first, "first")
plot(c, "c")
plot(close, "close")
`);
        expect(plots.first.data.every((p: any) => Number.isNaN(p.value))).toBe(true);
        const firstClose = plots.close.data[0].value;
        expect(plots.c.data.every((p: any) => p.value === firstClose)).toBe(true);
    });

    it('is handed to initVar as a function; one that awaits request.* is still called on every bar', () => {
        const code = transpile(`//@version=6
indicator("shapes")
f() => request.security(syminfo.tickerid, "D", close)
var a = array.new<float>(10, 0.0)
var n = 0
var d = f()
plot(array.size(a) + n + d)
`).toString();
        expect(code).toMatch(/\$\.initVar\(\$\.var\.glb1_a, \(\) => \{/);
        expect(code).toContain('$.initVar($.var.glb1_n, 0)');
        expect(code).toMatch(/\$\.initVar\(\$\.var\.glb1_d, await \(async \(\) => await \$\.call\(f/);
    });
});
