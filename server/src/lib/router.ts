import { Router } from 'express';

/**
 * Express 4 does not catch rejected promises from async handlers, and Node
 * exits on an unhandled rejection. Every route here is async, so one failing
 * query would take the whole process (and every running bot) down with it.
 * This wraps handlers so a rejection reaches the error middleware instead.
 */
export function createRouter() {
  const router = Router();
  for (const method of ['get', 'post', 'patch', 'delete', 'put', 'use'] as const) {
    const original = (router as any)[method].bind(router);
    (router as any)[method] = (path: any, ...handlers: any[]) => original(path, ...handlers.map(wrap));
  }
  return router;
}

function wrap(handler: any) {
  if (typeof handler !== 'function') return handler;
  return (req: any, res: any, next: any) => {
    try {
      const result = handler(req, res, next);
      if (result && typeof result.catch === 'function') result.catch(next);
    } catch (error) {
      next(error);
    }
  };
}
