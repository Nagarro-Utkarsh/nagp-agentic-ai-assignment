const result = $input.first().json;
const lines = [
  `Severity: ${String(result.severity).toUpperCase()} (urgency: ${result.urgency})`,
  result.routing_verified
    ? `Team to contact: ${result.team}`
    : 'Team to contact: UNCONFIRMED — ask the duty manager to route using the Team Directory.',
];

if (result.routing_verified) {
  lines.push(`On-call: ${result.on_call_contact}`);
  lines.push(`Escalation channel: ${result.escalation_channel}`);
}

lines.push(`Do first: ${result.first_action}`);
lines.push(`Customer update: ${result.customer_message}`);
if (result.redactions_count) {
  lines.push(`Privacy: ${result.redactions_count} sensitive item(s) were masked before the agent.`);
}
if (result.validation.warnings.length > 0) {
  lines.push(`Guardrail: ${result.validation.warnings.join(' ')}`);
} else {
  lines.push('Guardrail: team, contact, action, and customer-message checks passed.');
}

return [{ json: { report: lines.join('\n'), ...result } }];
