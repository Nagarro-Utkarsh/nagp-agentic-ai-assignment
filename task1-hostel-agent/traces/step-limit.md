# step-limit

**User:** Keep checking my booking until I tell you to stop.

> Offline demonstration: the model responses are scripted; tool calls use the actual MCP server, booking rules, and approval gate.

- Step 1: view_booking({})
- Tool result: Room 305; check-in 2026-12-12; checkout 2026-12-15; status checked-in. Scheduled checkout: 2026-12-14 07:00 (Asia/Calcutta).
- Step 2: view_booking({})
- Tool result: Room 305; check-in 2026-12-12; checkout 2026-12-15; status checked-in. Scheduled checkout: 2026-12-14 07:00 (Asia/Calcutta).
- Step 3: view_booking({})
- Tool result: Room 305; check-in 2026-12-12; checkout 2026-12-15; status checked-in. Scheduled checkout: 2026-12-14 07:00 (Asia/Calcutta).
- Step 4: view_booking({})
- Tool result: Room 305; check-in 2026-12-12; checkout 2026-12-15; status checked-in. Scheduled checkout: 2026-12-14 07:00 (Asia/Calcutta).
- Step 5: view_booking({})
- Tool result: Room 305; check-in 2026-12-12; checkout 2026-12-15; status checked-in. Scheduled checkout: 2026-12-14 07:00 (Asia/Calcutta).
- Step limit reached: 5

**Concierge:** I stopped after 5 tool steps without finishing. Please try a simpler request or ask the front desk for help.
