# Sunrise Hostel Concierge

A single-agent booking assistant demonstrating an explicit LLM/tool loop, two MCP tools, app-supplied guest context, human approval, short-term chat memory, and a per-request tool-step limit. All guest records are fictional.

## Run locally

Requires Node.js 24+.

```sh
npm install
cp .env.example .env
# Set OPENAI_API_KEY in .env
npm run build
npm test
npm run dev -- --guest G1 --trace
```

The CLI simulates an authenticated app session. `--guest G1` selects the demo login; the app derives room 305 from the booking file. The guest ID and room are sent in MCP request `_meta`, never offered as LLM tool arguments. Enter `exit` to leave the chat. The live chat needs an OpenAI API key; `OPENAI_MODEL` and `OPENAI_BASE_URL` are optional.

`request_booking_change` always pauses for an explicit `y` approval. Rejecting it does not contact the MCP tool. The MCP server independently rejects any change call without the client approval marker. The app returns the change tool's actual response to the guest rather than relying on the model to summarize it.

Check-in and checkout can be immediate (`now` or `immediately`). Checkout can also be scheduled using `tomorrow at 7 am` (with another 12-hour time) or a local date and time such as `2026-12-15T07:00`. Times use the machine's local time zone, which is shown in the confirmation. The approved time is saved in `scheduledCheckoutAt` and the guest remains checked in until it is due. There is no background job: when booking data is read, the effective status is computed as checked out at or after the scheduled time, without modifying the JSON during a read. This is a mock, not a notification or real-world checkout service. A scheduled checkout cannot be replaced without editing the mock data; an immediate checkout clears it. Ambiguous or past times and scheduled check-in are rejected.

## MCP tools

The MCP server exposes exactly:

- `view_booking` — read-only, scoped to the logged-in guest; an optional room is only used to detect and block requests for another room.
- `request_booking_change` — requests check-in or checkout, with booking-state/date rules and an approval requirement.

The JSON store is [data/bookings.json](./data/bookings.json); approval and loop settings are in [config/agent.config.json](./config/agent.config.json). The configured `maxSteps` is the maximum tool-call rounds in one user request.

## Reference prompts and traces

```sh
npm run traces
```

This writes R1–R4 and a step-limit example into [traces/](./traces/). They are deterministic offline demonstrations: scripted model responses exercise the actual MCP tools, booking rules, context, and approval gate, so no API key is needed. The live LLM chat is available from the CLI commands above.

See [DESIGN_NOTE.md](./DESIGN_NOTE.md) for the architecture summary.
