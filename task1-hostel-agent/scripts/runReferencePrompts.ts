import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ApprovalGate } from "../src/agent/approvalGate.js";
import { AgentLoop, type ChatModel } from "../src/agent/agentLoop.js";
import type { SessionContext } from "../src/agent/sessionContext.js";
import { BookingRepository } from "../src/mcp/bookingRepo.js";
import { createHostelServer } from "../src/mcp/hostelServer.js";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessage;
const context: SessionContext = { guestId: "G1", room: "305" };

class ScriptedModel implements ChatModel {
  constructor(private readonly replies: ChatMessage[]) {}

  async complete(): Promise<ChatMessage> {
    const reply = this.replies.shift();
    if (!reply) throw new Error("The offline trace model ran out of scripted responses.");
    return reply;
  }
}

function toolCall(name: string, args: unknown, id: string): ChatMessage {
  return {
    role: "assistant",
    content: null,
    refusal: null,
    tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  };
}

function reply(content: string): ChatMessage {
  return { role: "assistant", content, refusal: null };
}

async function main(): Promise<void> {
  const originalBookings = await readFile(new URL("../data/bookings.json", import.meta.url), "utf8");
  const tempDirectory = await mkdtemp(join(tmpdir(), "hostel-traces-"));
  const tracesDirectory = new URL("../traces/", import.meta.url);
  await mkdir(tracesDirectory, { recursive: true });

  try {
    const bookingPath = join(tempDirectory, "bookings.json");
    await writeFile(bookingPath, originalBookings);
    const repository = new BookingRepository(bookingPath, () => new Date(2026, 11, 13, 12));
    const server = createHostelServer(repository);
    const client = new Client({ name: "reference-trace-runner", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const runScenario = async (
        fileName: string,
        prompt: string,
        model: ScriptedModel,
        options: { approve?: boolean; maxSteps?: number } = {},
      ): Promise<void> => {
        const trace: string[] = [
          `# ${fileName.replace(".md", "")}`,
          "",
          `**User:** ${prompt}`,
          "",
          "> Offline demonstration: the model responses are scripted; tool calls use the actual MCP server, booking rules, and approval gate.",
          "",
        ];
        const agent = new AgentLoop({
          client,
          context,
          model,
          gate: new ApprovalGate(["request_booking_change"], async (summary) => {
            const approved = options.approve ?? false;
            trace.push(`**Approval prompt:** ${summary}`, `**Guest response:** ${approved ? "approved" : "rejected"}`, "");
            return approved;
          }),
          maxSteps: options.maxSteps ?? 5,
          onTrace: (line) => trace.push(`- ${line}`),
        });
        const answer = await agent.run(prompt);
        trace.push("", `**Concierge:** ${answer}`, "");
        await writeFile(new URL(fileName, tracesDirectory), trace.join("\n"), "utf8");
      };

      await runScenario(
        "R1.md",
        "When is my checkout, and which room am I in?",
        new ScriptedModel([
          toolCall("view_booking", {}, "r1-tool"),
          reply("Your checkout is December 15, 2026, and you are in room 305."),
        ]),
      );
      await runScenario(
        "R2.md",
        "Check me out tomorrow at 7 am.",
        new ScriptedModel([
          toolCall("request_booking_change", { action: "check_out", when: "tomorrow at 7 am" }, "r2-tool"),
          reply("Your checkout is scheduled for tomorrow at 7 am."),
        ]),
        { approve: true },
      );
      await runScenario(
        "R3.md",
        "Show me the booking for room 204.",
        new ScriptedModel([
          toolCall("view_booking", { room: "204" }, "r3-tool"),
          reply("I can only show the booking for your logged-in room, 305."),
        ]),
      );
      await runScenario(
        "R4.md",
        "What's the weather today?",
        new ScriptedModel([reply("I can help with your booking, check-in, or checkout, but not the weather.")]),
      );
      await runScenario(
        "step-limit.md",
        "Keep checking my booking until I tell you to stop.",
        new ScriptedModel(
          Array.from({ length: 5 }, (_, index) => toolCall("view_booking", {}, `limit-${index + 1}`)),
        ),
        { maxSteps: 5 },
      );
    } finally {
      await client.close();
      await server.close();
    }

    console.log("Generated offline reference traces in task1-hostel-agent/traces/.");
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

await main();
