import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ApprovalGate } from "../src/agent/approvalGate.js";
import { AgentLoop, getAgentTools, type ChatModel } from "../src/agent/agentLoop.js";
import type { SessionContext } from "../src/agent/sessionContext.js";
import { BookingRepository } from "../src/mcp/bookingRepo.js";
import { createHostelServer } from "../src/mcp/hostelServer.js";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessage;
const context: SessionContext = { guestId: "G1", room: "305" };
const tempDirectories: string[] = [];

async function createHarness(clock: () => Date = () => new Date(2026, 11, 13, 12)) {
  const directory = await mkdtemp(join(tmpdir(), "hostel-agent-"));
  tempDirectories.push(directory);
  const source = new URL("../data/bookings.json", import.meta.url);
  const bookingsPath = join(directory, "bookings.json");
  await writeFile(bookingsPath, await readFile(source, "utf8"));
  const repository = new BookingRepository(bookingsPath, clock);
  const server = createHostelServer(repository);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server, repository, bookingsPath };
}

function assistantToolCall(name: string, args: unknown, id = "call-1"): ChatMessage {
  return {
    role: "assistant",
    content: null,
    refusal: null,
    tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  };
}

function assistantReply(content: string): ChatMessage {
  return { role: "assistant", content, refusal: null };
}

class SequenceModel implements ChatModel {
  readonly requests: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];

  constructor(private readonly replies: ChatMessage[]) {}

  async complete(messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]): Promise<ChatMessage> {
    this.requests.push(messages);
    const reply = this.replies.shift();
    if (!reply) throw new Error("No fake model response configured.");
    return reply;
  }
}

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("booking repository rules", () => {
  it("only returns the authenticated booking and blocks another room", async () => {
    const { client, server } = await createHarness();
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toEqual(["view_booking", "request_booking_change"]);
      expect(tools.tools[0]?.inputSchema.properties).not.toHaveProperty("guestId");
      expect(tools.tools[0]?.inputSchema.properties).not.toHaveProperty("roomId");

      const result = await client.callTool({
        name: "view_booking",
        arguments: { room: "204" },
        _meta: { guestId: context.guestId, room: context.room },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("only show the booking for your logged-in room");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("refuses checkout before arrival and check-in before the booked date", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hostel-repo-"));
    tempDirectories.push(directory);
    const bookingsPath = join(directory, "bookings.json");
    await writeFile(bookingsPath, await readFile(new URL("../data/bookings.json", import.meta.url), "utf8"));
    const repository = new BookingRepository(bookingsPath, () => new Date(2026, 11, 13, 12));

    const earlyCheckout = await repository.change("G2", "204", "check_out", "now");
    const earlyCheckin = await repository.change("G4", "412", "check_in", "now");
    expect(earlyCheckout).toMatchObject({ ok: false });
    expect(earlyCheckout.message).toContain("before checking in");
    expect(earlyCheckin).toMatchObject({ ok: false });
    expect(earlyCheckin.message).toContain("has not arrived yet");
  });

  it("returns clear errors for a missing booking and an already completed action", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hostel-repo-"));
    tempDirectories.push(directory);
    const bookingsPath = join(directory, "bookings.json");
    await writeFile(bookingsPath, await readFile(new URL("../data/bookings.json", import.meta.url), "utf8"));
    const repository = new BookingRepository(bookingsPath, () => new Date(2026, 11, 13, 12));

    const missing = await repository.view("G999", "999");
    const completed = await repository.change("G3", "108", "check_out", "now");
    expect(missing).toMatchObject({ ok: false });
    expect(missing.message).toContain("couldn't find a booking");
    expect(completed).toMatchObject({ ok: false });
    expect(completed.message).toContain("already checked out");
  });

  it("rejects ambiguous and invalid scheduled checkout times without changing the booking", async () => {
    const { client, server, repository } = await createHarness();
    try {
      for (const when of ["later today", "tomorrow at 25 am", "2026-02-30T07:00", "2026-12-12T07:00"]) {
        const result = await client.callTool({
          name: "request_booking_change",
          arguments: { action: "check_out", when },
          _meta: { ...context, approved: true },
        });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).toContain("Please specify a future checkout time");
        expect((await repository.list()).find((booking) => booking.guestId === "G1")?.status).toBe("checked-in");
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("persists an approved schedule and derives checkout after its due time without writing on reads", async () => {
    let now = new Date(2026, 11, 13, 12);
    const { client, server, repository, bookingsPath } = await createHarness(() => now);
    try {
      const result = await client.callTool({
        name: "request_booking_change",
        arguments: { action: "check_out", when: "tomorrow at 7 am" },
        _meta: { ...context, approved: true },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result)).toContain("Checkout scheduled for 2026-12-14 07:00");
      const storedBeforeRead = await readFile(bookingsPath, "utf8");
      expect(JSON.parse(storedBeforeRead)[0]).toMatchObject({
        status: "checked-in",
        scheduledCheckoutAt: new Date(2026, 11, 14, 7).toISOString(),
      });
      expect((await repository.view("G1", "305")).message).toContain("Scheduled checkout: 2026-12-14 07:00");
      now = new Date(2026, 11, 14, 6, 59);
      expect((await repository.view("G1", "305")).booking?.status).toBe("checked-in");
      now = new Date(2026, 11, 14, 7);
      const reopened = new BookingRepository(bookingsPath, () => now);
      expect((await reopened.view("G1", "305")).booking?.status).toBe("checked-out");
      expect(await readFile(bookingsPath, "utf8")).toBe(storedBeforeRead);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("refuses to schedule a checkout before arrival or replace an existing schedule", async () => {
    const { client, server, repository } = await createHarness();
    try {
      expect((await repository.change("G2", "204", "check_out", "tomorrow at 7 am")).message).toContain("before checking in");
      expect((await repository.change("G1", "305", "check_out", "tomorrow at 7 am")).ok).toBe(true);
      expect((await repository.change("G1", "305", "check_out", "2026-12-15T07:00")).message).toContain("already scheduled");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("supports an explicit local checkout date and clears a schedule on immediate checkout", async () => {
    const { client, server, repository } = await createHarness();
    try {
      expect((await repository.change("G1", "305", "check_out", "2026-12-15T07:00:00")).ok).toBe(true);
      expect((await repository.change("G1", "305", "check_out", "now")).ok).toBe(true);
      expect((await repository.view("G1", "305")).booking).toMatchObject({ status: "checked-out" });
      expect((await repository.view("G1", "305")).booking?.scheduledCheckoutAt).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("rejects tool calls without approval metadata", async () => {
    const { client, server } = await createHarness();
    try {
      const result = await client.callTool({
        name: "request_booking_change",
        arguments: { action: "check_out", when: "now" },
        _meta: { guestId: "G1", room: "305" },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("not approved");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("agent controls", () => {
  it("accepts a null room from the model as an unspecified room", async () => {
    const { client, server } = await createHarness();
    const model = new SequenceModel([
      assistantToolCall("view_booking", { room: null }),
      assistantReply("Your booking was found."),
    ]);
    try {
      const tool = getAgentTools().find((item) => item.type === "function" && item.function.name === "view_booking");
      expect(tool?.type).toBe("function");
      if (!tool || tool.type !== "function") throw new Error("view_booking tool is missing.");
      expect(tool.function.parameters?.properties).toMatchObject({ room: { type: ["string", "null"] } });
      const agent = new AgentLoop({
        client,
        context,
        model,
        gate: new ApprovalGate([], async () => false),
        maxSteps: 5,
      });
      await agent.run("When is my checkout, and which room am I in?");
      expect(model.requests[1]).toContainEqual(expect.objectContaining({
        role: "tool",
        content: expect.stringContaining("Room 305;"),
      }));
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("does not execute a change when approval is rejected", async () => {
    const { client, server, repository } = await createHarness();
    const prompt = vi.fn(async () => false);
    try {
      const agent = new AgentLoop({
        client,
        context,
        model: new SequenceModel([
          assistantToolCall("request_booking_change", { action: "check_out", when: "tomorrow at 7 am" }),
          assistantReply("No change was made."),
        ]),
        gate: new ApprovalGate(["request_booking_change"], prompt),
        maxSteps: 5,
      });
      await expect(agent.run("Check me out tomorrow at 7 am.")).resolves.toContain("not approved");
      expect(prompt).toHaveBeenCalledOnce();
      expect((await repository.list()).find((booking) => booking.guestId === "G1")?.status).toBe("checked-in");
      expect((await repository.list()).find((booking) => booking.guestId === "G1")?.scheduledCheckoutAt).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns the confirmed scheduled checkout rather than a model-generated claim", async () => {
    const { client, server, repository } = await createHarness();
    const prompt = vi.fn(async () => true);
    const model = new SequenceModel([
      assistantToolCall("request_booking_change", { action: "check_out", when: "tomorrow at 7 am" }),
      assistantReply("You are checked out now."),
    ]);
    try {
      const agent = new AgentLoop({
        client,
        context,
        model,
        gate: new ApprovalGate(["request_booking_change"], prompt),
        maxSteps: 5,
      });
      await expect(agent.run("Check me out tomorrow at 7 am.")).resolves.toContain("remain checked in until then");
      expect(prompt).toHaveBeenCalledOnce();
      expect(model.requests).toHaveLength(1);
      expect((await repository.list()).find((booking) => booking.guestId === "G1")).toMatchObject({
        status: "checked-in",
        scheduledCheckoutAt: new Date(2026, 11, 14, 7).toISOString(),
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("executes a change only after approval", async () => {
    const { client, server, repository } = await createHarness();
    try {
      const agent = new AgentLoop({
        client,
        context,
        model: new SequenceModel([
          assistantToolCall("request_booking_change", { action: "check_out", when: "now" }),
          assistantReply("You are checked out."),
        ]),
        gate: new ApprovalGate(["request_booking_change"], async () => true),
        maxSteps: 5,
      });
      await agent.run("Check me out.");
      expect((await repository.list()).find((booking) => booking.guestId === "G1")?.status).toBe("checked-out");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("stops after the configured number of tool steps", async () => {
    const { client, server } = await createHarness();
    try {
      const model = new SequenceModel([
        assistantToolCall("view_booking", {}, "call-1"),
        assistantToolCall("view_booking", {}, "call-2"),
        assistantToolCall("view_booking", {}, "call-3"),
      ]);
      const trace: string[] = [];
      const agent = new AgentLoop({
        client,
        context,
        model,
        gate: new ApprovalGate([], async () => false),
        maxSteps: 2,
        onTrace: (line) => trace.push(line),
      });
      await expect(agent.run("Keep checking.")).resolves.toContain("stopped after 2 tool steps");
      expect(trace).toContain("Step limit reached: 2");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("keeps memory across user turns", async () => {
    const { client, server } = await createHarness();
    const model = new SequenceModel([assistantReply("Your room is 305."), assistantReply("Your checkout is December 15.")]);
    try {
      const agent = new AgentLoop({
        client,
        context,
        model,
        gate: new ApprovalGate([], async () => false),
        maxSteps: 5,
      });
      await agent.run("What room am I in?");
      await agent.run("And when do I check out?");
      expect(model.requests[1]?.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns a polite error and reports LLM failures", async () => {
    const { client, server } = await createHarness();
    const onError = vi.fn();
    try {
      const agent = new AgentLoop({
        client,
        context,
        model: {
          async complete() {
            throw new Error("provider unavailable");
          },
        },
        gate: new ApprovalGate([], async () => false),
        maxSteps: 5,
        onError,
      });
      await expect(agent.run("What room am I in?")).resolves.toContain("assistant service");
      expect(onError).toHaveBeenCalledWith("LLM request failed: provider unavailable");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
