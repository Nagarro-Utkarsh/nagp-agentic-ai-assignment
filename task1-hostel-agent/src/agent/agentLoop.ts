import type OpenAI from "openai";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ApprovalGate } from "./approvalGate.js";
import type { SessionContext } from "./sessionContext.js";
import { SessionMemory } from "./memory.js";
import { systemPrompt } from "./systemPrompt.js";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessage;
type ChatMessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ChatTool = OpenAI.Chat.Completions.ChatCompletionTool;

export interface ChatModel {
  complete(messages: ChatMessageParam[], tools: ChatTool[]): Promise<ChatMessage>;
}

export interface AgentLoopOptions {
  client: Client;
  context: SessionContext;
  model: ChatModel;
  gate: ApprovalGate;
  maxSteps: number;
  onTrace?: (line: string) => void;
  onError?: (message: string) => void;
}

const tools: ChatTool[] = [
  {
    type: "function",
    function: {
      name: "view_booking",
      description: "Read the booking belonging to the authenticated guest. Omit room or use null unless the guest explicitly specifies a room.",
      parameters: {
        type: "object",
        properties: { room: { type: ["string", "null"], description: "Room explicitly mentioned by the guest, or null if none was specified." } },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "request_booking_change",
      description: "Request check-in or checkout for the authenticated guest. Checkout can be scheduled. The app asks for approval before calling the MCP tool.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["check_in", "check_out"] },
          when: { type: "string", description: "Use 'now' for an immediate request, or the guest's exact future checkout time, e.g. 'tomorrow at 7 am'." },
        },
        required: ["action", "when"],
        additionalProperties: false,
      },
    },
  },
];
const argumentSchemas = {
  view_booking: z.object({ room: z.string().nullish().transform((room) => room ?? undefined) }).strict(),
  request_booking_change: z.object({
    action: z.enum(["check_in", "check_out"]),
    when: z.string().min(1),
  }).strict(),
};

export class AgentLoop {
  private readonly memory = new SessionMemory(systemPrompt);

  constructor(private readonly options: AgentLoopOptions) {
    if (!Number.isInteger(options.maxSteps) || options.maxSteps < 1) {
      throw new Error("maxSteps must be a positive integer.");
    }
  }

  async run(userMessage: string): Promise<string> {
    this.memory.append({ role: "user", content: userMessage });

    for (let step = 1; step <= this.options.maxSteps; step += 1) {
      let assistantMessage: ChatMessage;
      try {
        assistantMessage = await this.options.model.complete(this.memory.snapshot(), tools);
      } catch (error) {
        this.reportError("LLM request failed", error);
        return "Sorry, I couldn't get a response from the assistant service. Please try again or contact the front desk.";
      }
      this.memory.append(assistantMessage);

      const calls = assistantMessage.tool_calls ?? [];
      if (calls.length === 0) {
        return assistantMessage.content?.trim() || "I couldn't produce a reply. Please try asking again.";
      }

      for (const call of calls) {
        if (call.type !== "function") {
          this.memory.append({
            role: "tool",
            tool_call_id: call.id,
            content: "Custom tool calls are not supported.",
          });
          continue;
        }
        const toolName = call.function.name;
        this.options.onTrace?.(`Step ${step}: ${toolName}(${call.function.arguments})`);
        const result = await this.executeTool(toolName, call.function.arguments);
        this.memory.append({
          role: "tool",
          tool_call_id: call.id,
          content: result,
        });
        this.options.onTrace?.(`Tool result: ${result}`);
        if (calls.length === 1 && toolName === "request_booking_change") {
          this.memory.append({ role: "assistant", content: result });
          return result;
        }
      }

      if (step === this.options.maxSteps) {
        const message = `I stopped after ${this.options.maxSteps} tool steps without finishing. Please try a simpler request or ask the front desk for help.`;
        this.options.onTrace?.(`Step limit reached: ${this.options.maxSteps}`);
        return message;
      }
    }

    throw new Error("Agent loop exited unexpectedly.");
  }

  private async executeTool(name: string, rawArguments: string): Promise<string> {
    if (name !== "view_booking" && name !== "request_booking_change") {
      return `The requested tool '${name}' is not available.`;
    }

    let rawArgs: unknown;
    try {
      rawArgs = JSON.parse(rawArguments) as unknown;
    } catch {
      return "The tool request was invalid JSON and was not run.";
    }

    const parsed = argumentSchemas[name].safeParse(rawArgs);
    if (!parsed.success) {
      return "The tool request did not match the allowed arguments and was not run.";
    }

    const output = await this.options.gate.run(name, parsed.data, async (approved) => {
      try {
        const result = await this.options.client.callTool(
          {
            name,
            arguments: parsed.data,
            _meta: {
              guestId: this.options.context.guestId,
              room: this.options.context.room,
              ...(approved ? { approved: true } : {}),
            },
          },
          CallToolResultSchema,
        );
        if (!("content" in result) || !Array.isArray(result.content)) {
          throw new Error("The MCP server returned an invalid tool result.");
        }
        return result.content.flatMap((item) => {
          if (typeof item === "object" && item !== null && "type" in item && item.type === "text" && "text" in item && typeof item.text === "string") {
            return [item.text];
          }
          return [];
        }).join("\n");
      } catch (error) {
        this.reportError(`MCP tool '${name}' failed`, error);
        return "I couldn't confirm the booking system's response. Please check with the front desk before retrying.";
      }
    });

    return output;
  }

  private reportError(context: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.options.onError?.(`${context}: ${detail}`);
    this.options.onTrace?.(`${context}: ${detail}`);
  }
}

export class OpenAIChatModel implements ChatModel {
  constructor(private readonly openai: OpenAI, private readonly model: string) {}

  async complete(messages: ChatMessageParam[], chatTools: ChatTool[]): Promise<ChatMessage> {
    const response = await this.openai.chat.completions.create({
      model: this.model,
      messages,
      tools: chatTools,
      tool_choice: "auto",
      parallel_tool_calls: false,
    });
    const message = response.choices[0]?.message;
    if (!message) throw new Error("The LLM returned no message.");
    return message;
  }
}

export function getAgentTools(): ChatTool[] {
  return tools.map((tool) => structuredClone(tool));
}
