export interface NewEvent<TType extends string = string, TData = unknown> {
  readonly type: TType;
  readonly source: string;
  readonly data: TData;
  readonly ts?: number;
  readonly cause?: string;
}

export interface KeroEvent<TType extends string = string, TData = unknown> {
  readonly id: string;
  readonly ts: number;
  readonly type: TType;
  readonly source: string;
  readonly data: TData;
  readonly cause?: string;
}

export interface EventQuery {
  /** 精确类型，或以 `.*` 结尾的前缀，如 `window.*` */
  readonly type?: string;
  readonly source?: string;
  readonly since?: number;
  readonly until?: number;
  readonly limit?: number;
  /** 排序方向，默认 `asc`（按时间正序） */
  readonly order?: 'asc' | 'desc';
}
