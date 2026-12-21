export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/** 供 Agent（模型）调用的原子工具；实现方负责参数校验与边界安全。 */
export interface Tool extends ToolDefinition {
  execute(args: Record<string, unknown>): Promise<string>;
}
