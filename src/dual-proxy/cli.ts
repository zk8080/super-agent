import "dotenv/config";
import { createInterface } from "node:readline";
import { type ModelMessage } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { allTools } from "../tools.js";
import { MCPClient } from "../mcp-client.js";
import {
  createProxyMockModel,
  createSimulatedDeferredTools,
} from "./fixtures.js";
import { runProxyAgentLoop } from "./proxy-loop.js";
import { ProxyToolRegistry } from "./proxy-registry.js";
import type { BudgetState, DiscoveryGateMode } from "./types.js";

/**
 * 交互式 CLI 入口
 *
 * 运行方式：
 * - 真实模型：pnpm exec tsx src/dual-proxy/cli.ts
 * - 离线模拟：pnpm exec tsx src/dual-proxy/cli.ts --mock
 * - 自愈门禁：pnpm exec tsx src/dual-proxy/cli.ts --mock --gate=self-heal
 */

async function connectOptionalGitHubMCP(
  registry: ProxyToolRegistry,
): Promise<void> {
  const githubToken = process.env.GITHUB_PERSONAL_ACCESS_TOKEN;
  if (!githubToken) {
    console.log("未配置 GITHUB_PERSONAL_ACCESS_TOKEN，跳过真实 GitHub MCP");
    return;
  }

  console.log("连接 GitHub MCP Server...");
  try {
    const client = new MCPClient(
      "npx",
      ["-y", "@modelcontextprotocol/server-github"],
      { GITHUB_PERSONAL_ACCESS_TOKEN: githubToken },
    );
    const tools = await registry.registerMCPServer("github", client);
    console.log(`  已注册 ${tools.length} 个 GitHub MCP 延迟工具`);
  } catch (err) {
    console.log(
      `  GitHub MCP 连接失败（继续使用模拟 MCP）: ${err instanceof Error ? err.message : err}`,
    );
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const forceMock = args.includes("--mock");
  const gateMode: DiscoveryGateMode = args.includes("--gate=self-heal")
    ? "self-heal"
    : "strict";

  const registry = new ProxyToolRegistry({ gateMode, verboseLocks: true });
  registry.register(...allTools);

  if (!forceMock) {
    await connectOptionalGitHubMCP(registry);
  }
  registry.register(...createSimulatedDeferredTools());

  const qwen = createOpenAI({
    baseURL: process.env.OPENAI_BASE_URL,
    apiKey: process.env.OPENAI_API_KEY,
  });

  const useRealModel = Boolean(process.env.OPENAI_API_KEY) && !forceMock;
  const modelId = process.env.MODEL_ID || "deepseek/deepseek-flash";
  const model = useRealModel ? qwen.chat(modelId) : createProxyMockModel(5);

  const est = registry.countTokenEstimate();
  const initialFp = registry.getExposedToolsFingerprint();

  console.log("\n=== 双工具代理模式（方案 2 + 方案 3）启动统计 ===");
  console.log(`  运行模型: ${useRealModel ? modelId : "MockProxyModel (--mock)"}`);
  console.log(`  门禁策略: ${gateMode}`);
  console.log(`  全部工具: ${registry.getAll().length} 个`);
  console.log(
    `  固定暴露: ${registry.getExposedTools().length} 个（Core 原生 + tool_search + call_tool）`,
  );
  console.log(`  延迟代理: ${registry.getDeferredTools().length} 个`);
  console.log(`  暴露指纹: ${initialFp}（整场对话保持不变，保护 Prompt Cache）`);
  console.log(
    `  Token 估算: ~${est.exposedFixed} (固定暴露) + ~${est.domainOverview} (领域概览) | 省下 ~${est.deferredSaved} (隐藏延迟 Schema)`,
  );

  const SYSTEM = `你是 Super Agent（双工具代理版）。
1. 本地文件/搜索/命令等核心工具可直接调用。
2. 扩展/MCP 工具必须遵循「先查后调」：先用 tool_search 检索目标工具并查看完整 Schema，再用 call_tool({ name, arguments }) 或 call_tool({ calls: [...] }) 代理执行。
3. 若 call_tool 返回参数校验错误，请对照 expectedSchema 修正后重试。
回答简洁直接。${registry.getDeferredDomainOverview()}`;

  const budget: BudgetState = { used: 0, limit: 10000000 };
  const messages: ModelMessage[] = [];
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });

  console.log('\n输入 "exit" 退出；输入 "/stats" 查看已解锁工具与暴露指纹。');
  if (!useRealModel) {
    console.log(
      '离线演示口令："查数据库表" | "测试盲调" | "测试参数自愈" | "测试批量" | "测试死循环" | "北京天气"\n',
    );
  } else {
    console.log(
      '实测建议："查一下数据库里有哪些表，再在 Notion 里搜索架构文档并新建一篇汇总页"\n',
    );
  }

  process.stdout.write("\nYou: ");
  for await (const rawLine of rl) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed === "exit") {
      console.log("Bye!");
      break;
    }

    if (trimmed === "/stats") {
      console.log(
        `  已解锁延迟工具 (${registry.getDiscoveredToolNames().length}): ${registry.getDiscoveredToolNames().join(", ") || "无"}`,
      );
      console.log(
        `  当前暴露指纹: ${registry.getExposedToolsFingerprint()}（初始: ${initialFp}）`,
      );
      process.stdout.write("\nYou: ");
      continue;
    }

    if (!process.stdin.isTTY) {
      console.log(trimmed);
    }
    messages.push({ role: "user", content: trimmed });
    await runProxyAgentLoop(model, registry, messages, SYSTEM, budget);
    process.stdout.write("\nYou: ");
  }

  await registry.closeAllMCP();
  rl.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
