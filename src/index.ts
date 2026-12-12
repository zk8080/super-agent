import "dotenv/config";
import { ModelMessage, stepCountIs, streamText } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createMockModel } from "./mock-model";
import { createInterface } from "readline";
import { ToolRegistry } from "./tool-registry.js";
import { allTools } from "./tools.js";
import { agentLoop, BudgetState } from "./loop";

const openai = createOpenAI({
  baseURL: process.env.OPENAI_BASE_URL,
  apiKey: process.env.OPENAI_API_KEY,
});

const model = process.env.OPENAI_API_KEY
  ? openai.chat("auto/grok-4.7")
  : createMockModel();

const tools = new ToolRegistry();
tools.register(...allTools);

console.log(`已注册 ${tools.getAll().length} 个工具：`);
for (const tool of tools.getAll()) {
  const flags = [
    tool.isConcurrencySafe ? "可并发" : "串行",
    tool.isReadOnly ? "只读" : "读写",
  ].join(", ");
  console.log(`  - ${tool.name}（${flags}）`);
}

const SYSTEM_PROMPT = `你是 Super Agent，一个有工具调用能力的 AI 助手。需要时主动使用工具获取信息，不要编造数据。`;
// 预算由调用方持有，跨轮持续累计——agentLoop 只负责消费它
const budget: BudgetState = { used: 0, limit: 50000 };
const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
});

const messages: ModelMessage[] = [];

function ask() {
  rl.question("\nYou: ", async (input) => {
    const trimmed = input.trim();
    if (!trimmed || trimmed === "exit") {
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
    await agentLoop(model, tools, messages, SYSTEM_PROMPT, budget);
    ask();
  });
}

console.log('Super Agent v0.2 (type "exit" to quit)\n');
ask();
