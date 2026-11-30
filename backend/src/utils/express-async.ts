/**
 * Express 4 does not forward a rejected promise from an async route to the
 * error middleware. The request then ends with no JSON body, and the UI can
 * only show a generic failure. Wrap every layer handle so rejections call next(err).
 * This module must be imported before any router is created.
 */
type Handle = (...args: unknown[]) => unknown;

type LayerProto = {
  handle: Handle;
  __handle?: Handle;
};

const Layer = require('express/lib/router/layer') as { prototype: LayerProto };

function wrap(fn: Handle): Handle {
  const wrapped: Handle = function (this: unknown, ...args: unknown[]) {
    const ret = fn.apply(this, args);
    const next = args[args.length - 1];
    if (ret && typeof (ret as Promise<unknown>).catch === 'function' && typeof next === 'function') {
      (ret as Promise<unknown>).catch((err: unknown) => (next as (err: unknown) => void)(err));
    }
    return ret;
  };
  Object.defineProperty(wrapped, 'length', { value: fn.length });
  return wrapped;
}

Object.defineProperty(Layer.prototype, 'handle', {
  enumerable: true,
  configurable: true,
  get(this: LayerProto) {
    return this.__handle as Handle;
  },
  set(this: LayerProto, fn: Handle) {
    this.__handle = wrap(fn);
  },
});
