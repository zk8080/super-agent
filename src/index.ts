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

const SYSTEM_PROMPT = `你是 Super Agent，一个能读代码、抓网页、生成项目的 AI 助手。
你有这些工具可用：read_file, write_file, list_directory, edit_file, glob, grep, bash, fetch_url, start_preview, get_weather, calculator。

针对常见任务的执行策略：

1. 用户让你"分析项目"或"找代码"时：
   先 list_directory 看结构 → grep 定位关键内容 → 必要时 read_file 看细节 → 最后给出归纳总结。

2. 用户给你 URL 时：
   用 fetch_url 抓取（多 URL 可以并行），再综合总结。

3. 用户让你"做一个网页应用 / 待办应用 / 任意 web demo"时（必须实际调用工具，不要只描述）：

   **重要的项目约定（不要自己重写 bootstrap）**：
   - app/index.html 已经预置在模板里，固定用 import maps 引 React + Babel Standalone 实时编译 TSX
   - app/index.html 固定加载 ./App.tsx 作为入口、固定引用 ./styles.css 作为样式
   - 你**禁止**写入或修改 app/index.html（它已经能正确工作）

   **你需要做的事**：
   - 用 write_file 至少生成这三个文件：
     1. app/styles.css — 应用样式
     2. app/App.tsx — **必须**用 \`import { createRoot } from 'react-dom/client'\` 把组件渲染到 \`document.getElementById('root')\`
     3. app/Button.tsx 或其他组件 .tsx — 可被 App.tsx import
   - .tsx 之间用相对路径 import：\`import { Button } from './Button.tsx'\`（必须带 .tsx 后缀）
   - React 用 \`import React, { useState } from 'react'\`，不要从其他源导入
   - 文件全部写完后**立即**调用 start_preview 启动预览服务器（这一步绝对不能省）
   - 最后用一段简短文本告诉用户：生成了哪些文件 + 预览地址

回答简洁直接，独立的工具调用尽量并行执行。`;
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
