# NAGP Agentic-AI Assignment

Original implementation of both assignment tasks. The hostel concierge is a single TypeScript agent backed by an MCP server; the incident router is an importable n8n workflow. Both use mock data.

## Task 1 — Hostel Concierge

See [task1-hostel-agent/README.md](./task1-hostel-agent/README.md) for setup and usage. It includes the mock bookings, MCP tools, approval gate, agent loop, and design note.

```sh
cd task1-hostel-agent
npm install
cp .env.example .env
# Add OPENAI_API_KEY to .env for live model responses
npm run dev -- --guest G1 --trace
```

Screenshots of the reference prompts (R1–R4) from live runs are in [task1-hostel-agent/screenshots/](./task1-hostel-agent/screenshots/).

## Task 2 — Smart Incident Response

See [task2-incident-agent/README.md](./task2-incident-agent/README.md) for n8n setup and threshold definitions. Import [task2-incident-agent/workflow/incident_routing.json](./task2-incident-agent/workflow/incident_routing.json), configure Google Sheets and OpenAI credentials, and use [task2-incident-agent/sheets/team_directory.csv](./task2-incident-agent/sheets/team_directory.csv) to populate the `Team Directory` tab.

The workflow export includes synthetic sample inputs and placeholder credential/sheet references; replace them after import. No real credentials or customer data are committed.
