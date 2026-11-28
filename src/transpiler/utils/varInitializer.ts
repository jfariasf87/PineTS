// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A `var` initializer runs on the first bar only (TradingView). The transpiler hands `initVar` a
 * function of the initializer and the statements hoisted for it (`deferVarInitializer`), which
 * `initVar` calls on that bar only. One that comes to `await` (a call of a user function that
 * reads `request.*`, made async after the transform) becomes an immediate call again, evaluated on
 * every bar as before (`propagateAsyncAwait`): `initVar` cannot wait for a Promise.
 *
 * The `initVar` call of each deferred initializer, by its function. A WeakMap, not a node field:
 * the AST walkers would follow a field back into the call that holds the function.
 */
export const DEFERRED_VAR_INITIALIZERS = new WeakMap<object, any>();

const FUNCTION_TYPES = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);

/** Fields that point back up the tree or carry no code. */
const NOT_CHILDREN = new Set(['parent', 'loc', 'range']);

/** Whether `node` holds an expression of `predicate`, outside any function nested in it. */
function holds(node: any, predicate: (node: any) => boolean, seen = new WeakSet<object>()): boolean {
    if (node === null || typeof node !== 'object' || seen.has(node)) return false;
    seen.add(node);
    if (Array.isArray(node)) return node.some((child) => holds(child, predicate, seen));
    if (typeof node.type !== 'string') return false;
    if (predicate(node)) return true;
    if (FUNCTION_TYPES.has(node.type)) return false;
    for (const key of Object.keys(node)) {
        if (key.startsWith('_') || NOT_CHILDREN.has(key)) continue;
        if (holds(node[key], predicate, seen)) return true;
    }
    return false;
}

/** `$.get(series, n)`: reading a series is no work worth deferring. */
function isSeriesRead(node: any): boolean {
    const callee = node.callee;
    return callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier' && callee.object.name === '$' && callee.property?.name === 'get';
}

/**
 * The function to hand `initVar` for a `var` initializer `init`, taking the statements hoisted for
 * it since `before` out of `frame`; `null` (nothing moved) when it computes nothing (a literal, a
 * series read) or already awaits (`request.*`), which stay as they were.
 */
export function deferVarInitializer(init: any, frame: any[], before: number): any | null {
    const hoisted = frame.slice(before);
    const calls = hoisted.length > 0 || holds(init, (node) => node.type === 'CallExpression' && !isSeriesRead(node));
    if (!calls) return null;
    if ([init, ...hoisted].some((node) => holds(node, (inner) => inner.type === 'AwaitExpression'))) return null;
    frame.splice(before);
    const body = hoisted.length === 0 ? init : { type: 'BlockStatement', body: [...hoisted, { type: 'ReturnStatement', argument: init }] };
    return { type: 'ArrowFunctionExpression', id: null, params: [], body, expression: hoisted.length === 0, async: false, generator: false };
}

/**
 * When a deferred initializer's function has come to await: calls it at once, as an initializer
 * was before (`initVar(x, (() => {...})())`), so the async pass awaits the call. Returns whether
 * `fn` was one.
 */
export function undeferVarInitializer(fn: any): boolean {
    const call = DEFERRED_VAR_INITIALIZERS.get(fn);
    if (call === undefined) return false;
    DEFERRED_VAR_INITIALIZERS.delete(fn);
    const index = call.arguments.indexOf(fn);
    if (index >= 0) call.arguments[index] = { type: 'CallExpression', callee: fn, arguments: [], optional: false };
    return true;
}
