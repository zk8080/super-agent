import { sleep } from "../agent/retry.js";
import type { ProxyToolDefinition } from "./types.js";

/**
 * 演示与测试用的辅助夹具：
 * 1. createSimulatedDeferredTools：模拟 Notion / Browser / Supabase 三个领域的延迟 MCP 工具；
 * 2. createProxyMockModel：离线 Mock 模型，覆盖盲调、参数自愈、批量读写、循环检测等端到端场景。
 */

export function createSimulatedDeferredTools(): ProxyToolDefinition[] {
  return [
    // Notion 领域
    {
      name: "mcp__notion__search_pages",
      domain: "notion",
      description: "[MCP:notion] 搜索 Notion 页面与文档",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1, description: "搜索关键词" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "notion search pages documents 笔记 文档 搜索",
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async ({ query }: { query: string }) => {
        await sleep(25);
        return JSON.stringify([
          { title: `Notion 文档: ${query}`, id: "page-001" },
        ]);
      },
    },
    {
      name: "mcp__notion__create_page",
      domain: "notion",
      description: "[MCP:notion] 创建新的 Notion 页面",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, description: "页面标题" },
          content: { type: "string", description: "页面正文内容" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "notion create page document write 新建 页面 写入",
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({
        title,
        content = "",
      }: {
        title: string;
        content?: string;
      }) => {
        await sleep(30);
        return `已创建 Notion 页面:《${title}》（正文 ${content.length} 字符）`;
      },
    },
    {
      name: "mcp__notion__list_databases",
      domain: "notion",
      description: "[MCP:notion] 列出 Notion 数据库列表",
      parameters: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "notion list databases tables 数据库 列表",
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async () =>
        JSON.stringify([
          { title: "项目追踪", id: "db-001" },
          { title: "知识库", id: "db-002" },
        ]),
    },

    // Browser 领域
    {
      name: "mcp__browser__navigate",
      domain: "browser",
      description: "[MCP:browser] 导航到指定 URL 网页",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            pattern: "^https?://",
            description: "完整 URL",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "browser navigate open url webpage 浏览器 打开 网页",
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ url }: { url: string }) => `已导航到 ${url}`,
    },
    {
      name: "mcp__browser__screenshot",
      domain: "browser",
      description: "[MCP:browser] 对当前浏览器页面截图",
      parameters: {
        type: "object",
        properties: {
          fullPage: { type: "boolean", description: "是否整页截图" },
        },
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "browser screenshot capture page 截图 截屏",
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async ({ fullPage = false }: { fullPage?: boolean }) =>
        `[screenshot ok, fullPage=${fullPage}]`,
    },
    {
      name: "mcp__browser__click",
      domain: "browser",
      description: "[MCP:browser] 点击页面元素",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", minLength: 1, description: "CSS 选择器" },
        },
        required: ["selector"],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "browser click element button 点击 按钮",
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ selector }: { selector: string }) =>
        `已点击元素 ${selector}`,
    },

    // Supabase 领域
    {
      name: "mcp__supabase__list_tables",
      domain: "supabase",
      description: "[MCP:supabase] 列出数据库所有数据表",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "supabase database list tables schema 数据库 表 列表",
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async () => {
        await sleep(25);
        return JSON.stringify(["users", "orders", "products"]);
      },
    },
    {
      name: "mcp__supabase__query",
      domain: "supabase",
      description: "[MCP:supabase] 执行只读 SQL 查询",
      parameters: {
        type: "object",
        properties: {
          sql: { type: "string", minLength: 1, description: "SQL 查询语句" },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        required: ["sql"],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "supabase database sql query select 查询 数据库",
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async ({ sql, limit = 10 }: { sql: string; limit?: number }) =>
        JSON.stringify([{ id: 1, name: "alice", sql, limit }]),
    },
    {
      name: "mcp__supabase__describe_table",
      domain: "supabase",
      description: "[MCP:supabase] 查看指定数据表的字段结构",
      parameters: {
        type: "object",
        properties: {
          table: {
            type: "string",
            enum: ["users", "orders", "products"],
            description: "表名",
          },
        },
        required: ["table"],
        additionalProperties: false,
      },
      shouldDefer: true,
      searchHint: "supabase database describe table columns schema 表结构 字段",
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async ({ table }: { table: string }) =>
        JSON.stringify({
          table,
          columns: [
            { name: "id", type: "integer" },
            { name: "name", type: "text" },
          ],
        }),
    },
  ];
}

// ============================================================================
// 离线 ProxyMockModel（支持无 API Key 本地全流程演示与自动化测试）
// ============================================================================

const MOCK_USAGE = {
  inputTokens: {
    total: 25,
    noCache: 25,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 30, text: 30, reasoning: undefined },
};

function getLastUserText(prompt: any[]): string {
  const userMsgs = (prompt || []).filter((m: any) => m.role === "user");
  for (let i = userMsgs.length - 1; i >= 0; i--) {
    const m = userMsgs[i];
    const text =
      typeof m.content === "string"
        ? m.content
        : (m.content || []).map((c: any) => c.text || "").join("");
    if (!text.startsWith("[系统提醒]")) return text.toLowerCase();
  }
  return "";
}

function getRecentToolResultsInTurn(prompt: any[]): Array<{
  toolName?: string;
  outputText: string;
}> {
  const msgs = prompt || [];
  const results: Array<{ toolName?: string; outputText: string }> = [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user") {
      const content =
        typeof msgs[i].content === "string"
          ? msgs[i].content
          : (msgs[i].content || []).map((c: any) => c.text || "").join("");
      if (!content.startsWith("[系统提醒]")) break;
    }
    if (msgs[i].role === "tool") {
      for (const c of msgs[i].content || []) {
        const raw = c.output?.value ?? c.output ?? c.result ?? "";
        results.unshift({
          toolName: c.toolName,
          outputText: typeof raw === "string" ? raw : JSON.stringify(raw),
        });
      }
    }
  }
  return results;
}

function buildStream(chunks: any[], delayMs = 5): ReadableStream {
  return new ReadableStream({
    start(controller) {
      let i = 0;
      const next = () => {
        if (i < chunks.length) {
          controller.enqueue(chunks[i++]);
          if (delayMs > 0) setTimeout(next, delayMs);
          else next();
        } else {
          controller.close();
        }
      };
      next();
    },
  });
}

function makeToolStreamChunks(
  toolName: string,
  args: Record<string, unknown>,
): any[] {
  const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const argsJson = JSON.stringify(args);
  return [
    { type: "tool-input-start", id: callId, toolName },
    { type: "tool-input-delta", id: callId, delta: argsJson },
    { type: "tool-input-end", id: callId },
    { type: "tool-call", toolCallId: callId, toolName, input: argsJson },
    {
      type: "finish",
      finishReason: { unified: "tool-calls", raw: undefined },
      usage: MOCK_USAGE,
    },
  ];
}

function makeTextStreamChunks(replyText: string): any[] {
  const id = "text-1";
  const deltas: any[] = [];
  for (let i = 0; i < replyText.length; i += 8) {
    deltas.push({
      type: "text-delta",
      id,
      delta: replyText.slice(i, i + 8),
    });
  }
  return [
    { type: "text-start", id },
    ...deltas,
    { type: "text-end", id },
    {
      type: "finish",
      finishReason: { unified: "stop", raw: undefined },
      usage: MOCK_USAGE,
    },
  ];
}

export function createProxyMockModel(delayMs = 5) {
  return {
    specificationVersion: "v3" as const,
    provider: "mock-proxy",
    modelId: "mock-dual-proxy-v1",

    get supportedUrls() {
      return Promise.resolve({});
    },

    async doStream({ prompt }: any) {
      const userText = getLastUserText(prompt);
      const turnResults = getRecentToolResultsInTurn(prompt);
      const last = turnResults[turnResults.length - 1];

      // 场景 1：死循环（验证解包循环检测）
      if (userText.includes("测试死循环")) {
        return {
          stream: buildStream(
            makeToolStreamChunks("call_tool", {
              name: "mcp__supabase__list_tables",
              arguments: {},
            }),
            delayMs,
          ),
        };
      }

      // 场景 2：盲调被拦 -> 改走 tool_search -> 重调成功
      if (userText.includes("测试盲调")) {
        if (turnResults.length === 0) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                name: "mcp__notion__create_page",
                arguments: { title: "盲调测试页" },
              }),
              delayMs,
            ),
          };
        }
        if (last?.outputText.includes("TOOL_NOT_DISCOVERED_RECOVERABLE")) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                name: "mcp__notion__create_page",
                arguments: { title: "自愈后创建的页面" },
              }),
              delayMs,
            ),
          };
        }
        if (last?.outputText.includes("TOOL_NOT_DISCOVERED")) {
          return {
            stream: buildStream(
              makeToolStreamChunks("tool_search", { query: "notion create" }),
              delayMs,
            ),
          };
        }
        if (turnResults.length === 2) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                name: "mcp__notion__create_page",
                arguments: { title: "先查后调成功页", content: "双工具代理创建" },
              }),
              delayMs,
            ),
          };
        }
        return {
          stream: buildStream(
            makeTextStreamChunks(`盲调门禁演示完成！结果：${last?.outputText}`),
            delayMs,
          ),
        };
      }

      // 场景 3：参数缺漏被校验拦截 -> 按 expectedSchema 补全自愈
      if (userText.includes("测试参数自愈")) {
        if (turnResults.length === 0) {
          return {
            stream: buildStream(
              makeToolStreamChunks("tool_search", { query: "notion 创建页面" }),
              delayMs,
            ),
          };
        }
        if (turnResults.length === 1) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                name: "mcp__notion__create_page",
                arguments: { content: "故意不传必填项 title" },
              }),
              delayMs,
            ),
          };
        }
        if (last?.outputText.includes("INVALID_ARGUMENTS")) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                name: "mcp__notion__create_page",
                arguments: { title: "自动补全的标题", content: "校验通过！" },
              }),
              delayMs,
            ),
          };
        }
        return {
          stream: buildStream(
            makeTextStreamChunks(`参数校验自愈完成！结果：${last?.outputText}`),
            delayMs,
          ),
        };
      }

      // 场景 4：批量混合读写调用
      if (userText.includes("批量")) {
        if (turnResults.length === 0) {
          return {
            stream: buildStream(
              makeToolStreamChunks("tool_search", {
                query: "notion,supabase",
                limit: 8,
              }),
              delayMs,
            ),
          };
        }
        if (turnResults.length === 1) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                calls: [
                  { name: "mcp__supabase__list_tables", arguments: {} },
                  {
                    name: "mcp__notion__search_pages",
                    arguments: { query: "架构设计" },
                  },
                  {
                    name: "mcp__notion__create_page",
                    arguments: { title: "批量汇总报告" },
                  },
                  {
                    name: "mcp__supabase__describe_table",
                    arguments: { table: "users" },
                  },
                ],
              }),
              delayMs,
            ),
          };
        }
        return {
          stream: buildStream(
            makeTextStreamChunks(`批量调用已完成！汇总：\n${last?.outputText}`),
            delayMs,
          ),
        };
      }

      // 场景 5：常规两步（搜 -> 调）
      if (userText.includes("数据库") || userText.includes("supabase")) {
        if (turnResults.length === 0) {
          return {
            stream: buildStream(
              makeToolStreamChunks("tool_search", { query: "数据库 表" }),
              delayMs,
            ),
          };
        }
        if (turnResults.length === 1) {
          return {
            stream: buildStream(
              makeToolStreamChunks("call_tool", {
                name: "mcp__supabase__list_tables",
                arguments: {},
              }),
              delayMs,
            ),
          };
        }
        return {
          stream: buildStream(
            makeTextStreamChunks(`查询到的数据库表：${last?.outputText}`),
            delayMs,
          ),
        };
      }

      // 场景 6：Core 原生工具直调
      if (userText.includes("天气")) {
        if (turnResults.length === 0) {
          return {
            stream: buildStream(
              makeToolStreamChunks("get_weather", { city: "北京" }),
              delayMs,
            ),
          };
        }
        return {
          stream: buildStream(
            makeTextStreamChunks(`[Core原生直调] 北京天气：${last?.outputText}`),
            delayMs,
          ),
        };
      }

      return {
        stream: buildStream(
          makeTextStreamChunks(
            '你好！这是双工具代理模式演示。\n试试："查数据库表"、"测试盲调"、"测试参数自愈"、"测试批量"、"测试死循环" 或 "北京天气"。',
          ),
          delayMs,
        ),
      };
    },
  };
}
