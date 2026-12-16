import type { ToolDefinition } from "../tools/tool-registry.js";

/** 先查后调门禁策略：strict 严格拦截盲调；self-heal 拦截盲执行但附带 Schema 并解锁 */
export type DiscoveryGateMode = "strict" | "self-heal";

/** 扩展工具定义（在原 ToolDefinition 基础上增加代理模式所需元信息） */
export interface ProxyToolDefinition extends ToolDefinition {
  /** 跳过外层静态锁与外层截断（专供 tool_search / call_tool 元工具，避免嵌套死锁） */
  bypassExecutionWrapper?: boolean;
  /** 所属能力域/分组（用于 System Prompt 精简展示，如 "notion" / "supabase"） */
  domain?: string;
}

export interface BudgetState {
  used: number;
  limit: number;
}

export interface SearchMatch {
  tool: ProxyToolDefinition;
  score: number;
}

export interface ProxiedCallItem {
  name: string;
  arguments?: unknown;
}

export interface ProxiedCallOutcome {
  ok: boolean;
  tool: string;
  result?: string;
  error?:
    | "INVALID_PROXY_INPUT"
    | "DISALLOWED_RECURSIVE_CALL"
    | "TOOL_NOT_FOUND"
    | "TOOL_NOT_DISCOVERED"
    | "TOOL_NOT_DISCOVERED_RECOVERABLE"
    | "INVALID_ARGUMENTS"
    | "EXECUTION_ERROR";
  message?: string;
  suggestions?: Array<{ name: string; description: string }>;
  validationErrors?: string[];
  expectedSchema?: Record<string, unknown>;
  hint?: string;
}

export interface ProxyRegistryOptions {
  gateMode?: DiscoveryGateMode;
  verboseLocks?: boolean;
}

export interface LoopRunSummary {
  steps: number;
  stoppedByLoopDetection: boolean;
  stoppedByBudget: boolean;
  stoppedByMaxSteps: boolean;
  finalText: string;
  toolCallsLogged: string[];
}
