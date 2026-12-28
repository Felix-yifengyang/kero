import type { IncomingMessage, ServerResponse } from 'node:http';

export interface ServerRouteHelpers {
  readonly readObject: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  readonly sendJson: (res: ServerResponse, status: number, payload: unknown) => void;
}

/** 框外业务模块统一挂载接口：独立路由匹配、请求处理与停机清理。 */
export interface ServerModule {
  readonly name: string;
  readonly matches: (pathname: string) => boolean;
  readonly handleRequest: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    method: string,
    helpers: ServerRouteHelpers,
  ) => Promise<boolean>;
  readonly stop: () => void;
}
