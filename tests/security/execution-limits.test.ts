// SPDX-License-Identifier: AGPL-3.0-only
// setExecutionLimits(): the run-wide limits besides loops. Their defaults suit histories up to
// about 100,000 bars; a host that keeps longer ones (a one-minute chart of three months has
// 130,000) hits bars, function calls and memory charges with scripts that do nothing wrong, and
// raises them. The limits stay shared by the chart and its secondary request contexts.

import { describe, it, expect } from 'vitest';
import { PineTS } from '../../src';
import { PineRuntimeError } from '../../src/errors/PineRuntimeError';
import { ExecutionBudget } from '../../src/security/ExecutionBudget';

const MINUTE = 60_000;
const T0 = 1_700_000_000_000;
const candles = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
        open: 100 + i,
        high: 101 + i,
        low: 99 + i,
        close: 100 + i,
        volume: 1000,
        openTime: T0 + i * MINUTE,
        closeTime: T0 + (i + 1) * MINUTE - 1,
    }));

/** Calls a user function three times a bar. */
const calls = `//@version=6
indicator("t")
f(x) => x + 1
plot(f(close) + f(open) + f(high), "s")
`;

async function failure(run: Promise<unknown>): Promise<PineRuntimeError> {
    try {
        await run;
    } catch (error) {
        expect(error).toBeInstanceOf(PineRuntimeError);
        return error as PineRuntimeError;
    }
    throw new Error('the run did not fail');
}

describe('ExecutionBudget limits', () => {
    it('keeps the 0.14.0 defaults when none is given', () => {
        const budget = new ExecutionBudget();
        expect([budget.maxBars, budget.maxFunctionCalls, budget.maxWorkUnits, budget.maxMemoryBytes]).toEqual([100_000, 500_000, 50_000_000, 64 * 1024 * 1024]);
        expect([budget.maxProviderCalls, budget.maxProviderPages, budget.maxProviderRawBars, budget.maxProviderResponseBytes]).toEqual([200, 200, 100_000, 64 * 1024 * 1024]);
        for (let i = 0; i < 100_000; i++) budget.chargeBar();
        expect(() => budget.chargeBar()).toThrow('Script execution budget exceeded: bars.');
    });

    it('stops at the bar and function-call limits it is given', () => {
        const budget = new ExecutionBudget(1, { maxBars: 2, maxFunctionCalls: 3 });
        budget.chargeBar();
        budget.chargeBar();
        expect(() => budget.chargeBar()).toThrow('Script execution budget exceeded: bars.');
        for (let i = 0; i < 3; i++) {
            budget.enterFunctionCall();
            budget.leaveFunctionCall();
        }
        expect(() => budget.enterFunctionCall()).toThrow('Script execution budget exceeded: function calls.');
    });

    it('setLimits changes the limits given and keeps the others', () => {
        const budget = new ExecutionBudget(1, { maxBars: 2, maxWorkUnits: 10 });
        budget.setLimits({ maxBars: 600_000, maxWorkUnits: undefined });
        expect(budget.maxBars).toBe(600_000);
        expect(budget.maxWorkUnits).toBe(10);
        expect(budget.maxFunctionCalls).toBe(500_000);
        for (let i = 0; i < 100_001; i++) budget.chargeBar();
        expect(budget.bars).toBe(100_001);
    });

    it('refuses a limit that is not a positive safe integer', () => {
        expect(() => new ExecutionBudget(1, { maxBars: 0 })).toThrow(RangeError);
        expect(() => new ExecutionBudget(1, { maxMemoryBytes: 1.5 })).toThrow(RangeError);
        expect(() => new ExecutionBudget().setLimits({ maxFunctionCalls: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    });
});

describe('PineTS.setExecutionLimits', () => {
    it('a run stops with RESOURCE_LIMIT at the limit set', async () => {
        const pine = new PineTS(candles(10));
        pine.setExecutionLimits({ maxFunctionCalls: 10 });
        const error = await failure(pine.run(calls));
        expect(error.code).toBe('RESOURCE_LIMIT');
        expect(error.message).toBe('Script execution budget exceeded: function calls.');

        const bars = new PineTS(candles(10));
        bars.setExecutionLimits({ maxBars: 9 });
        expect((await failure(bars.run(calls))).message).toBe('Script execution budget exceeded: bars.');
    });

    it('a raised limit lets the run finish, and holds for the next run too', async () => {
        const pine = new PineTS(candles(10));
        pine.setExecutionLimits({ maxFunctionCalls: 30 });
        const first = await pine.run(calls);
        expect(first.plots.s.data).toHaveLength(10);
        // a later run gets fresh counters with the same limits
        const second = await pine.run(calls);
        expect(second.plots.s.data).toHaveLength(10);
        pine.setExecutionLimits({ maxFunctionCalls: 29 });
        expect((await failure(pine.run(calls))).message).toBe('Script execution budget exceeded: function calls.');
    });

    it('the secondary contexts of request.security share the limits', async () => {
        const provider = { getMarketData: async () => candles(10), getSymbolInfo: async () => null };
        const code = `//@version=6
indicator("t")
plot(request.security(syminfo.tickerid, "5", close), "htf")
`;
        // the chart's 10 bars and the secondary's 10
        const enough = new PineTS(provider as any, 'TEST', '1');
        enough.setExecutionLimits({ maxBars: 20 });
        expect((await enough.run(code)).plots.htf.data).toHaveLength(10);
        const short = new PineTS(provider as any, 'TEST', '1');
        short.setExecutionLimits({ maxBars: 19 });
        expect((await failure(short.run(code))).message).toBe('Script execution budget exceeded: bars.');
    });

    it('raises the raw-bar limit of the chart’s own load', async () => {
        const provider = { getMarketData: async () => candles(50), getSymbolInfo: async () => null };
        const low = new PineTS(provider as any, 'TEST', '1');
        low.setExecutionLimits({ maxProviderRawBars: 49 });
        expect((await failure(low.run(calls))).message).toBe('Script execution budget exceeded: provider raw bars.');
        const raised = new PineTS(provider as any, 'TEST', '1');
        raised.setExecutionLimits({ maxProviderRawBars: 50 });
        expect((await raised.run(calls)).plots.s.data).toHaveLength(50);
    });

    it('refuses an invalid limit before changing any', async () => {
        const pine = new PineTS(candles(10));
        expect(() => pine.setExecutionLimits({ maxBars: 5, maxFunctionCalls: -1 })).toThrow(RangeError);
        expect((await pine.run(calls)).plots.s.data).toHaveLength(10);
    });
});
