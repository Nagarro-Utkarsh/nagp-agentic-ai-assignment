import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readSessionContext } from "../agent/sessionContext.js";
import { BookingRepository } from "./bookingRepo.js";

const bookingPath = fileURLToPath(new URL("../../data/bookings.json", import.meta.url));
const configPath = fileURLToPath(new URL("../../config/agent.config.json", import.meta.url));

export function createHostelServer(repository = new BookingRepository(bookingPath)): McpServer {
  const server = new McpServer({ name: "sunrise-hostel-bookings", version: "1.0.0" });

  server.registerTool(
    "view_booking",
    {
      description: "Read the booking belonging to the logged-in guest. A room may be supplied only to verify it matches the logged-in room.",
      inputSchema: { room: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ room }, extra) => {
      const context = readSessionContext(extra._meta);
      if (!context) return toolError("A valid logged-in guest context was not provided.");
      const result = await repository.view(context.guestId, context.room, room);
      return result.ok ? toolText(result.message) : toolError(result.message);
    },
  );

  server.registerTool(
    "request_booking_change",
    {
      description: "Request a check-in or checkout for the logged-in guest. Checkout may be scheduled; the app must approve this action first.",
      inputSchema: {
        action: z.enum(["check_in", "check_out"]),
        when: z.string().min(1),
      },
      annotations: { destructiveHint: true },
    },
    async ({ action, when }, extra) => {
      const context = readSessionContext(extra._meta);
      if (!context) return toolError("A valid logged-in guest context was not provided.");
      if (extra._meta?.approved !== true) {
        return toolError("This booking change was not approved by the guest.");
      }
      const result = await repository.change(context.guestId, context.room, action, when);
      return result.ok ? toolText(result.message) : toolError(result.message);
    },
  );

  return server;
}

function toolText(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function toolError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

async function startServer(): Promise<void> {
  const config = JSON.parse(await readFile(configPath, "utf8")) as { approvalTools: string[] };
  if (!config.approvalTools.includes("request_booking_change")) {
    throw new Error("request_booking_change must remain approval-gated in agent.config.json");
  }
  const server = createHostelServer();
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((error: unknown) => {
    console.error("Hostel MCP server failed to start:", error);
    process.exitCode = 1;
  });
}
