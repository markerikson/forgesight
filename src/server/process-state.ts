/**
 * Mutable state that lives once per process rather than once per module instance.
 *
 * Vite's dev server re-evaluates a server module when it or one of its imports changes.
 * Module-level `let` variables would then start empty and leak the old database handles,
 * timers and SSE streams. State kept on `globalThis` under a registered symbol survives
 * the reload, so the new module copy can reuse or close what the old one opened.
 */
export function processState<T extends object>(name: string, init: () => T): T {
  const key = Symbol.for(`forgesight.server.${name}`);
  const slots = globalThis as unknown as Record<symbol, T | undefined>;
  let value = slots[key];
  if (value === undefined) {
    value = init();
    slots[key] = value;
  }
  return value;
}
