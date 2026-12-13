import "dotenv/config";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import OpenAI from "openai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ApprovalGate } from "./agent/approvalGate.js";
import { AgentLoop, OpenAIChatModel } from "./agent/agentLoop.js";
import type { SessionContext } from "./agent/sessionContext.js";

const root = new URL("../", import.meta.url);
const bookingPath = fileURLToPath(new URL("../data/bookings.json", import.meta.url));
const configPath = fileURLToPath(new URL("../config/agent.config.json", import.meta.url));
const serverPath = fileURLToPath(new URL("./mcp/hostelServer.ts", import.meta.url));

async function main(): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || apiKey === "replace-me") {
    throw new Error("Set OPENAI_API_KEY in task1-hostel-agent/.env before starting the live chat.");
  }

  const guestId = getFlagValue("--guest") ?? "G1";
  const bookings = JSON.parse(await readFile(bookingPath, "utf8")) as Array<{ guestId: string; room: string }>;
  const booking = bookings.find((entry) => entry.guestId === guestId);
  if (!booking) throw new Error(`Unknown demo login '${guestId}'.`);
  const context: SessionContext = { guestId: booking.guestId, room: booking.room };
  const config = JSON.parse(await readFile(configPath, "utf8")) as { maxSteps: number; approvalTools: string[] };
  const readline = createInterface({ input: stdin, output: stdout });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", serverPath],
    cwd: fileURLToPath(root),
    stderr: "inherit",
  });
  const client = new Client({ name: "sunrise-hostel-guest-app", version: "1.0.0" });

  try {
    await client.connect(transport);
    const model = new OpenAIChatModel(
      new OpenAI({ apiKey, ...(process.env.OPENAI_BASE_URL ? { baseURL: process.env.OPENAI_BASE_URL } : {}) }),
      process.env.OPENAI_MODEL || "gpt-4o-mini",
    );
    const gate = new ApprovalGate(config.approvalTools, async (summary) => {
      const answer = await readline.question(`\nApproval required — ${summary}\nApprove? (y/N): `);
      return answer.trim().toLowerCase() === "y";
    });
    const agent = new AgentLoop({
      client,
      context,
      model,
      gate,
      maxSteps: config.maxSteps,
      onTrace: hasFlag("--trace") ? (line) => console.error(`[trace] ${line}`) : undefined,
      onError: (message) => console.error(`[agent] ${message}`),
    });

    console.log(`Sunrise Hostel booking concierge — logged in as ${guestId}, room ${context.room}.`);
    console.log("Type 'exit' to end the chat.");
    while (true) {
      const message = (await readline.question("\nYou: ")).trim();
      if (message.toLowerCase() === "exit") break;
      if (!message) continue;
      console.log(`\nConcierge: ${await agent.run(message)}`);
    }
  } finally {
    readline.close();
    await client.close();
  }
}

function getFlagValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index < 0 ? undefined : process.argv[index + 1];
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
