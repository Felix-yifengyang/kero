export type ToolKind = 'core' | 'extension';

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

/** 供 Agent（模型）调用的工具：core 为极简内建原语，extension 为可插拔扩展工具。 */
export interface Tool extends ToolDefinition {
  readonly kind: ToolKind;
  execute(args: Record<string, unknown>): Promise<string>;
}
