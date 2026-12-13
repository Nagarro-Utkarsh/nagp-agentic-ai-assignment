# ShopNow Smart Incident Response Agent (Task 2)

This n8n workflow helps the front desk choose one owning team and the first action to take. It uses a Google Sheets Team Directory as the contact source of truth, sanitizes every incoming text value before the AI Agent, and validates the agent's recommendation before displaying it.

## Workflow

`workflow/incident_routing.json` is the importable workflow export.

```text
Manual Trigger → Incident Input → Sanitize All Text → Derive Context
  → Read Team Directory → Build Agent Prompt → Incident Routing Agent
  → Validate Decision → Front Desk Report

OpenAI Chat Model ────────────────┘
Google Sheets Team Directory Tool ┘
```

The read-only Sheets node supplies directory rows to the validator; the connected Google Sheets Tool lets the agent look up the same directory while reasoning. Only the sanitized incident fields and derived context go in the agent prompt. The directory's trusted contact values are available through the tool and are checked against the sheet before display. If the model proposes a made-up team/contact, the report omits it and directs the front desk to the duty manager.

### Input fields

- `error_summary`: plain-language report.
- `specific_error`: optional customer-visible error.
- `users_affected`: rough count or description.
- `minutes_since_start`: elapsed minutes.

The sample Set node includes synthetic sensitive values to demonstrate masking. Edit the values in **Incident Input** for another run. All string fields are recursively scanned; redaction count and categories are retained, never the matched values.
The conservative token rule masks any contiguous 20-character alphanumeric/underscore/hyphen string, including alphabetic-only strings and possibly ordinary long words; numeric values of at least seven digits are also masked. Pattern-based redaction cannot guarantee detection of every possible secret, so do not enter sensitive data that does not match these rules.

### Context and decision checks

The simple deterministic thresholds are:

| Signal | Rule |
|---|---|
| Affected customers | under 10 = low; 10–99 = medium; 100+ = high; unknown = medium |
| Duration | under 15 minutes = new; 15–60 = ongoing; over 60 = prolonged |

After the agent, Code validation checks that the team and contact details match a directory row, that the action type and exact prescribed action match severity, and that the customer-message tone fits urgency. The report uses the prescribed action rather than free-form model text; invalid actions/messages are replaced with a safe version. Unverified team/contact details are never shown as a recommendation.

### Setup and run

1. In Google Sheets, create a spreadsheet (for example **ShopNow Support Data**) and a tab named exactly **Team Directory**. Import `sheets/team_directory.csv` with the first row as headers.
2. Copy the spreadsheet URL.
3. Import `workflow/incident_routing.json` into n8n. In **Read Team Directory** and **Team Directory Tool**, replace the placeholder spreadsheet URL with yours and select your Google Sheets OAuth2 credential.
4. Select an OpenAI credential in **OpenAI Chat Model** (the model is set to `gpt-4o-mini`; select another tool-calling model if required by your account).
5. Execute the workflow manually. The final **Front Desk Report** node returns concise plain text.

Credential IDs/names in the export are placeholders; select valid credentials after import. No API keys, real personal data, or live spreadsheet IDs are included.

### Tests

No n8n instance or external packages are needed for the Code-node tests:

```bash
node --test
```

The regression inserts synthetic email addresses, phone numbers, long digit strings, and token-like strings into every text field (including an optional text field), then asserts none appear in the prompt passed to the agent.
