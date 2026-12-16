import { createHash } from "node:crypto";
import { jsonSchema } from "ai";
import type { MCPClientLike } from "../tools/mcp-sdk-client.js";
import { truncateResult } from "../tools/tool-registry.js";
import { FairRWLock } from "./rw-lock.js";
import { parseArgumentsInput, validateJsonSchema } from "./schema-validator.js";
import {
  buildDeferredDomainOverview,
  inferToolDomain,
  rankToolsByQuery,
  summarizeDomains,
} from "./search.js";
import type {
  DiscoveryGateMode,
  ProxiedCallItem,
  ProxiedCallOutcome,
  ProxyRegistryOptions,
  ProxyToolDefinition,
  SearchMatch,
} from "./types.js";

/**
 * Step 4：双工具代理注册表（核心编排层）
 *
 * 串起 Step 1~3 的所有能力：
 * 1. 分层暴露：Core 原生工具 + 固定的 tool_search / call_tool 暴露给 LLM，延迟工具永不进入顶层 tools。
 * 2. Prompt Cache 保护：toAISDKFormat() 全程稳定不变（可用 getExposedToolsFingerprint() 验证）。
 * 3. 先查后调门禁（strict / self-heal）+ 运行时 JSON Schema 校验自愈。
 * 4. 批量调用（calls）+ 锁下沉（FairRWLock），杜绝外层静态锁引发的死锁。
 */
export class ProxyToolRegistry {
  private tools = new Map<string, ProxyToolDefinition>();
  private mcpClients: Array<MCPClientLike> = [];
  private discoveredTools = new Set<string>();
  private rwLock = new FairRWLock();

  public gateMode: DiscoveryGateMode;
  private verboseLocks: boolean;

  constructor(options: ProxyRegistryOptions = {}) {
    this.gateMode = options.gateMode ?? "strict";
    this.verboseLocks = options.verboseLocks ?? true;
    this.registerProxyMetaTools();
  }

  // --------------------------------------------------------------------------
  // 元工具注册：tool_search + call_tool
  // --------------------------------------------------------------------------

  private registerProxyMetaTools(): void {
    const toolSearchTool: ProxyToolDefinition = {
      name: "tool_search",
      description:
        "搜索延迟加载的扩展/MCP 工具并获取完整参数 Schema。支持精确名、逗号多选、或中英文关键词（如 'github issue'、'数据库 表'）。调用延迟工具前必须先搜索。",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              '搜索关键词或工具名，如 "notion,supabase"、"数据库 表"、"mcp__supabase__query"',
          },
          limit: {
            type: "number",
            description: "最多返回数量，默认 5，最大 15",
            minimum: 1,
            maximum: 15,
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      isConcurrencySafe: true,
      isReadOnly: true,
      bypassExecutionWrapper: true,
      execute: async ({
        query,
        limit = 5,
      }: {
        query: string;
        limit?: number;
      }) => {
        const clamped = Math.max(1, Math.min(15, Math.floor(limit || 5)));
        const matches = this.searchTools(query, clamped);

        if (matches.length === 0) {
          return JSON.stringify(
            {
              matched: 0,
              message: `没有找到匹配 "${query}" 的工具`,
              availableDomains: this.getDomainStats(),
            },
            null,
            2,
          );
        }

        return JSON.stringify(
          {
            matched: matches.length,
            tip: "请用 call_tool 按以下 parameters Schema 传入 name/arguments（或 calls 批量调用）",
            tools: matches.map(({ tool, score }) => ({
              name: tool.name,
              domain: inferToolDomain(tool),
              score,
              description: tool.description,
              isReadOnly: tool.isReadOnly ?? false,
              isConcurrencySafe: tool.isConcurrencySafe ?? false,
              parameters: tool.parameters,
            })),
          },
          null,
          2,
        );
      },
    };

    const callToolProxy: ProxyToolDefinition = {
      name: "call_tool",
      description:
        "统一代理执行延迟/MCP 工具。单次调用传 { name, arguments }；批量调用传 { calls: [{ name, arguments }, ...] }（只读工具自动并发，写工具自动串行）。",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: '单次调用的目标工具全名，如 "mcp__supabase__list_tables"',
          },
          arguments: {
            type: "object",
            description: "单次调用传给目标工具的参数对象",
          },
          calls: {
            type: "array",
            description:
              "批量调用列表（传入 calls 时忽略顶层 name/arguments）",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "目标工具全名" },
                arguments: { type: "object", description: "目标工具参数对象" },
              },
              required: ["name"],
            },
          },
        },
        additionalProperties: false,
      },
      // 关键：跳过外层锁与截断，交由内部真实目标工具动态加锁与截断
      bypassExecutionWrapper: true,
      execute: async (input: {
        name?: string;
        arguments?: unknown;
        calls?: ProxiedCallItem[];
      }) => {
        if (Array.isArray(input?.calls)) {
          if (input.calls.length === 0) {
            return JSON.stringify({
              ok: false,
              error: "INVALID_PROXY_INPUT",
              message: "calls 数组不能为空",
            });
          }
          const results = await this.executeProxiedBatch(input.calls);
          return JSON.stringify(
            {
              batch: true,
              total: results.length,
              succeeded: results.filter((r) => r.ok).length,
              failed: results.filter((r) => !r.ok).length,
              results,
            },
            null,
            2,
          );
        }

        if (!input?.name || typeof input.name !== "string") {
          return JSON.stringify({
            ok: false,
            error: "INVALID_PROXY_INPUT",
            message: "请提供目标工具名 name（单次调用）或 calls 数组（批量调用）",
          });
        }

        const outcome = await this.executeProxiedCall(
          input.name,
          input.arguments,
        );
        return JSON.stringify(outcome, null, 2);
      },
    };

    this.tools.set(toolSearchTool.name, toolSearchTool);
    this.tools.set(callToolProxy.name, callToolProxy);
  }

  // --------------------------------------------------------------------------
  // 注册与查询
  // --------------------------------------------------------------------------

  register(...tools: ProxyToolDefinition[]): void {
    for (const tool of tools) {
      this.tools.set(tool.name, tool);
    }
  }

  async registerMCPServer(
    serverName: string,
    client: MCPClientLike,
  ): Promise<string[]> {
    await client.connect();
    this.mcpClients.push(client);

    const tools = await client.listTools();
    const registered: string[] = [];

    for (const tool of tools) {
      const prefixedName = `mcp__${serverName}__${tool.name}`;
      if (this.tools.has(prefixedName)) continue;

      const isLikelyReadOnly =
        /^(list|get|search|read|describe|query|find)_?/i.test(tool.name);

      this.register({
        name: prefixedName,
        domain: serverName,
        description: `[MCP:${serverName}] ${tool.description}`,
        parameters: tool.inputSchema as Record<string, unknown>,
        isConcurrencySafe: isLikelyReadOnly,
        isReadOnly: isLikelyReadOnly,
        maxResultChars: 3000,
        shouldDefer: true,
        searchHint: `${serverName} ${tool.name.replace(/_/g, " ")} ${tool.description}`,
        execute: async (input: unknown) =>
          client.callTool(tool.name, (input ?? {}) as Record<string, unknown>),
      });

      registered.push(prefixedName);
    }

    return registered;
  }

  async closeAllMCP(): Promise<void> {
    for (const client of this.mcpClients) {
      await client.close();
    }
    this.mcpClients = [];
  }

  getAll(): ProxyToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /** 固定暴露给 LLM 的顶层工具：Core 原生工具 + tool_search + call_tool（不随搜索变化） */
  getExposedTools(): ProxyToolDefinition[] {
    return this.getAll().filter((t) => !t.shouldDefer);
  }

  getDeferredTools(): ProxyToolDefinition[] {
    return this.getAll().filter((t) => t.shouldDefer === true);
  }

  getDiscoveredToolNames(): string[] {
    return Array.from(this.discoveredTools);
  }

  getDomainStats(): Record<string, number> {
    return summarizeDomains(this.getDeferredTools());
  }

  getDeferredDomainOverview(): string {
    return buildDeferredDomainOverview(this.getDeferredTools());
  }

  /** 计算暴露给 LLM 的 tools Schema 指纹，用于验证 Prompt Cache 前缀稳定性 */
  getExposedToolsFingerprint(): string {
    const payload = this.getExposedTools()
      .map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex")
      .slice(0, 16);
  }

  // --------------------------------------------------------------------------
  // 搜索 + 代理执行（门禁 -> 参数解析 -> Schema 校验 -> 锁下沉执行）
  // --------------------------------------------------------------------------

  searchTools(query: string, limit = 5): SearchMatch[] {
    const matches = rankToolsByQuery(this.getAll(), query, limit);
    for (const item of matches) {
      this.discoveredTools.add(item.tool.name);
    }
    return matches;
  }

  async executeProxiedCall(
    name: string,
    rawArgs: unknown,
  ): Promise<ProxiedCallOutcome> {
    // 1. 防止递归代理元工具
    if (name === "call_tool" || name === "tool_search") {
      return {
        ok: false,
        tool: name,
        error: "DISALLOWED_RECURSIVE_CALL",
        message: `不允许通过 call_tool 递归调用 "${name}"，请直接调用它`,
      };
    }

    // 2. 工具是否存在（拼错时返回 Top-3 近似候选）
    const tool = this.tools.get(name);
    if (!tool) {
      const suggestions = this.searchTools(name.replace(/__/g, " "), 3).map(
        (m) => ({
          name: m.tool.name,
          description: m.tool.description,
        }),
      );
      return {
        ok: false,
        tool: name,
        error: "TOOL_NOT_FOUND",
        message: `未找到名为 "${name}" 的工具`,
        suggestions,
        hint: "请使用 tool_search 搜索正确的工具名",
      };
    }

    // 3. Discovery Gate（先查后调门禁，仅针对延迟工具）
    if (tool.shouldDefer && !this.discoveredTools.has(tool.name)) {
      if (this.gateMode === "self-heal") {
        this.discoveredTools.add(tool.name);
        return {
          ok: false,
          tool: tool.name,
          error: "TOOL_NOT_DISCOVERED_RECOVERABLE",
          message: `工具 "${tool.name}" 尚未搜索。已为你解锁并返回完整 Schema，请核对参数后重调 call_tool。`,
          expectedSchema: tool.parameters,
        };
      }

      return {
        ok: false,
        tool: tool.name,
        error: "TOOL_NOT_DISCOVERED",
        message: `拒绝盲调：延迟工具 "${tool.name}" 尚未通过 tool_search 查询，请先搜索获取 Schema。`,
        hint: `tool_search({ query: "${tool.name}" })`,
      };
    }

    // 4. 参数容错解析（兼容 object / JSON string / undefined）
    const parsed = parseArgumentsInput(rawArgs);
    if (!parsed.ok) {
      return {
        ok: false,
        tool: tool.name,
        error: "INVALID_ARGUMENTS",
        message: parsed.message,
        expectedSchema: tool.parameters,
      };
    }

    // 5. 运行时 JSON Schema 校验（失败不抛异常，引导模型自愈）
    const validationErrors = validateJsonSchema(tool.parameters, parsed.value);
    if (validationErrors.length > 0) {
      return {
        ok: false,
        tool: tool.name,
        error: "INVALID_ARGUMENTS",
        message: `参数校验失败（共 ${validationErrors.length} 项），请对照 expectedSchema 修正后重试`,
        validationErrors,
        expectedSchema: tool.parameters,
      };
    }

    // 6. 下沉到真实目标工具加锁、执行并做单次截断
    try {
      const result = await this.executeWithLockAndTruncate(tool, parsed.value);
      return { ok: true, tool: tool.name, result };
    } catch (err) {
      return {
        ok: false,
        tool: tool.name,
        error: "EXECUTION_ERROR",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** 批量调用：并发发起，由底层 FairRWLock 自动编排只读并行、写独占串行，部分失败互不影响 */
  async executeProxiedBatch(
    calls: ProxiedCallItem[],
  ): Promise<Array<ProxiedCallOutcome & { index: number }>> {
    return Promise.all(
      calls.map(async (item, index) => {
        if (!item || typeof item.name !== "string") {
          return {
            index,
            ok: false,
            tool: String(item?.name ?? ""),
            error: "INVALID_PROXY_INPUT" as const,
            message: `calls[${index}] 缺少有效的字符串字段 name`,
          };
        }
        const outcome = await this.executeProxiedCall(
          item.name,
          item.arguments,
        );
        return { index, ...outcome };
      }),
    );
  }

  private async executeWithLockAndTruncate(
    tool: ProxyToolDefinition,
    input: unknown,
  ): Promise<string> {
    const run = async () => {
      if (this.verboseLocks) {
        console.log(
          tool.isConcurrencySafe
            ? `  [并发] ${tool.name} 获取共享锁`
            : `  [串行] ${tool.name} 获取独占锁，等待其他工具完成`,
        );
      }
      const raw = await tool.execute(input);
      const text =
        typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
      return truncateResult(text, tool.maxResultChars);
    };

    return tool.isConcurrencySafe
      ? this.rwLock.withReadLock(run)
      : this.rwLock.withWriteLock(run);
  }

  /** 导出给 Vercel AI SDK 的固定工具集合 */
  toAISDKFormat(): Record<string, any> {
    const result: Record<string, any> = {};
    for (const tool of this.getExposedTools()) {
      result[tool.name] = {
        description: tool.description,
        inputSchema: jsonSchema(tool.parameters as any),
        execute: async (input: unknown) => {
          if (tool.bypassExecutionWrapper) {
            return tool.execute(input);
          }
          return this.executeWithLockAndTruncate(tool, input);
        },
      };
    }
    return result;
  }

  /** Token 估算对比：固定暴露 vs 隐藏节省 vs 领域概览 */
  countTokenEstimate(): {
    exposedFixed: number;
    deferredSaved: number;
    domainOverview: number;
    totalIfAllExposed: number;
  } {
    let exposedFixed = 0;
    let deferredSaved = 0;

    for (const tool of this.tools.values()) {
      const size = JSON.stringify({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }).length;
      const tokens = Math.ceil(size / 4);
      if (tool.shouldDefer) deferredSaved += tokens;
      else exposedFixed += tokens;
    }

    const domainOverview = Math.ceil(this.getDeferredDomainOverview().length / 4);
    return {
      exposedFixed,
      deferredSaved,
      domainOverview,
      totalIfAllExposed: exposedFixed + deferredSaved,
    };
  }
}
