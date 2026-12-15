import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface MCPClientLike {
  connect(): Promise<void>;
  listTools(): Promise<MCPTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

export class SdkMCPClient implements MCPClientLike {
  private client: Client;
  private transport: StdioClientTransport | null = null;

  constructor(
    private command: string,
    private args: string[],
    private env?: Record<string, string>,
  ) {
    this.client = new Client(
      { name: "super-agent", version: "0.5.0" },
      { capabilities: {} },
    );
  }

  async connect(): Promise<void> {
    this.transport = new StdioClientTransport({
      command: this.command,
      args: this.args,
      env: { ...getDefaultEnvironment(), ...this.env },
      stderr: "ignore",
    });

    // SDK 自动完成：启动子进程、建立 JSON-RPC 通道、initialize 握手和 notifications/initialized
    await this.client.connect(this.transport);
  }

  async listTools(): Promise<MCPTool[]> {
    const { tools } = await this.client.listTools();
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      inputSchema: t.inputSchema as Record<string, unknown>,
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.client.callTool({
      name,
      arguments: args,
    });

    const content = Array.isArray(result.content) ? result.content : [];
    const texts = content
      .filter(
        (c): c is { type: "text"; text: string } =>
          c.type === "text" && typeof c.text === "string",
      )
      .map((c) => c.text);

    return texts.join("\n") || "(无返回内容)";
  }

  async close(): Promise<void> {
    await this.client.close();
    this.transport = null;
  }
}
