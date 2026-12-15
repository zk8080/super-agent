import "dotenv/config";
import { ModelMessage, stepCountIs, streamText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createMockModel } from "./mock-model";
import { createInterface } from "readline";
import { ToolRegistry } from "./tool-registry.js";
import { allTools } from "./tools.js";
import { agentLoop, BudgetState } from "./loop";
import { SdkMCPClient } from "./mcp-sdk-client.js";

const openai = createOpenAI({
  baseURL: process.env.OPENAI_BASE_URL,
  apiKey: process.env.OPENAI_API_KEY,
});

const model = process.env.OPENAI_API_KEY
  ? openai.chat("auto/grok-4.7")
  : createMockModel();

const registry = new ToolRegistry();
registry.register(...allTools);

async function connectMCP() {
  const githubToken = process.env.GITHUB_PERSONAL_ACCESS_TOKEN;

  let canSpawn = true;
  try {
    const { execSync } = await import("node:child_process");
    execSync("echo test", { stdio: "ignore" });
  } catch {
    canSpawn = false;
  }

  if (githubToken && canSpawn) {
    console.log("\n连接 GitHub MCP Server (SDK)...");
    try {
      const client = new SdkMCPClient(
        "npx",
        ["-y", "@modelcontextprotocol/server-github"],
        { GITHUB_PERSONAL_ACCESS_TOKEN: githubToken },
      );
      const tools = await registry.registerMCPServer("github", client);
      console.log(`  已注册 ${tools.length} 个 MCP 工具`);
      return;
    } catch (err) {
      console.log(
        `  MCP 连接失败: ${err instanceof Error ? err.message : err}`,
      );
      console.log("  降级为 Mock MCP...");
    }
  }
}

await connectMCP();

const tools = registry.getAll();
console.log(`已注册 ${tools.length} 个工具：`);
for (const tool of tools) {
  const flags = [
    tool.isConcurrencySafe ? "可并发" : "串行",
    tool.isReadOnly ? "只读" : "读写",
  ].join(", ");
  console.log(`  - ${tool.name}（${flags}）`);
}

const SYSTEM_PROMPT = `你是 Super Agent，一个能搜索互联网、读写代码的 AI 助手。

你有 web_search 和 web_fetch 两个搜索相关的工具：
- web_search：搜索互联网，返回相关网页的标题、链接和内容摘要
- web_fetch：抓取指定 URL 的完整内容，转为 Markdown

当用户问的问题需要最新信息时，先用 web_search 搜索，拿到结果后总结回答。
如果搜索结果的摘要不够详细，用 web_fetch 抓取具体链接的全文。

回答简洁直接，引用信息时标注来源链接。`;
// 预算由调用方持有，跨轮持续累计——agentLoop 只负责消费它
const budget: BudgetState = { used: 0, limit: 5000000 };
const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
});

const messages: ModelMessage[] = [];

function ask() {
  rl.question("\nYou: ", async (input) => {
    const trimmed = input.trim();
    if (!trimmed || trimmed === "exit") {
      await registry.closeAllMCP();
      console.log("Bye!");
      rl.close();
      return;
    }

    messages.push({ role: "user", content: trimmed });

    // // SDK 自动循环执行工具调用，直到满足 stopWhen 条件
    // const result = streamText({
    //   model,
    //   system: SYSTEM_PROMPT,
    //   messages,
    //   tools,
    //   stopWhen: stepCountIs(5),
    // });

    // process.stdout.write("Assistant: ");
    // let fullResponse = "";
    // for await (const part of result.stream) {
    //   switch (part.type) {
    //     case "text-delta":
    //       process.stdout.write(part.text);
    //       fullResponse += part.text;
    //       break;
    //     case "tool-call":
    //       console.log(
    //         `\n  [调用工具: ${part.toolName}(${JSON.stringify(part.input)})]`,
    //       );
    //       break;
    //     case "tool-result":
    //       console.log(`  [工具返回: ${JSON.stringify(part.output)}]`);
    //       break;
    //   }
    // }
    // console.log(); // 换行
    // messages.push({ role: "assistant", content: fullResponse });

    // 手动循环执行工具调用，直到模型认为可以回复了
    await agentLoop(model, registry, messages, SYSTEM_PROMPT, budget);
    ask();
  });
}

console.log('Super Agent v0.2 (type "exit" to quit)\n');
ask();
