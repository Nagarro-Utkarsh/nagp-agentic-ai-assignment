const raw = $input.first().json ?? {};
const incident = $('Derive Context').first().json;
const directory = $('Read Team Directory').all().map((item) => item.json);
const output = raw.output ?? raw.text ?? raw.response ?? raw;
let decision = output;
if (typeof output === 'string') {
  try {
    decision = JSON.parse(output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    decision = {};
  }
}
if (!decision || typeof decision !== 'object') decision = {};

const row = directory.find((entry) => entry.team === decision.team);
const routingVerified = Boolean(row)
  && decision.on_call_contact === row.on_call_contact
  && decision.escalation_channel === row.escalation_channel;
const severityRank = { low: 0, medium: 1, high: 2 };
const severity = severityRank[decision.severity] >= severityRank[incident.severity_hint]
  ? decision.severity : incident.severity_hint;
const actionPolicy = {
  high: { type: 'page_now', text: 'Page the on-call team now.' },
  medium: { type: 'contact_soon', text: 'Contact the on-call team within 30 minutes.' },
  low: { type: 'monitor_and_log', text: 'Log the incident and monitor for further reports.' },
};
const expectedAction = actionPolicy[severity];
const actionFits = decision.first_action_type === expectedAction.type
  && String(decision.first_action ?? '').trim() === expectedAction.text;
const message = String(decision.customer_message ?? '');
const toneFits = incident.urgency === 'new'
  ? /\b(aware|checking|looking into|investigating)\b/i.test(message)
  : incident.urgency === 'ongoing'
    ? /\b(update|still working|progress)\b/i.test(message)
    : /\b(sorry|apolog)\b/i.test(message) && /\b(update|progress)\b/i.test(message);
const noFixTimePromise = !/\b(?:fix|fixed|resolve|resolved|restore|restored|working again|back to normal)\b[^.!?\n]{0,50}\b(?:by|in|within)\s+(?:\d+|an?\s+\w+)\s*(?:minutes?|hours?|mins?|hrs?)?\b/i.test(message);

const checks = {
  directory_match: routingVerified,
  severity_action_fit: actionFits,
  urgency_tone_fit: toneFits && noFixTimePromise,
};
const warnings = [];
if (!routingVerified) warnings.push('Routing could not be verified in the Team Directory.');
if (!actionFits) warnings.push('The first action was replaced to match severity.');
if (!toneFits || !noFixTimePromise) warnings.push('The customer message was replaced to match urgency.');
const firstAction = expectedAction.text;
const customerMessage = toneFits && noFixTimePromise ? message
  : incident.urgency === 'prolonged'
    ? 'We are sorry this is taking longer than expected. We are still investigating and will share another update.'
    : incident.urgency === 'ongoing'
      ? 'We are still investigating and will share an update.'
      : 'We are aware of the report and are looking into it.';

return [{
  json: {
    routing_verified: routingVerified,
    team: routingVerified ? row.team : '',
    on_call_contact: routingVerified ? row.on_call_contact : '',
    escalation_channel: routingVerified ? row.escalation_channel : '',
    severity,
    severity_hint: incident.severity_hint,
    urgency: incident.urgency,
    first_action: routingVerified ? firstAction : 'Ask the duty manager to identify the owning team from the Team Directory before contacting anyone.',
    customer_message: customerMessage,
    rationale: routingVerified ? String(decision.rationale ?? '') : '',
    redactions_count: incident.redactions?.count ?? 0,
    validation: {
      passed: routingVerified && actionFits && toneFits && noFixTimePromise,
      checks,
      warnings,
    },
  },
}];
