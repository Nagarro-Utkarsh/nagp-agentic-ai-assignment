const input = $input.first().json ?? {};
const affectedMatch = String(input.users_affected ?? '').replace(/,/g, '').match(/\d+/);
const affected = affectedMatch ? Number(affectedMatch[0]) : null;
const severity = affected === null ? 'medium'
  : affected >= 100 ? 'high'
    : affected >= 10 ? 'medium' : 'low';
const minutes = Number(input.minutes_since_start) || 0;
const urgency = minutes > 60 ? 'prolonged' : minutes >= 15 ? 'ongoing' : 'new';

return [{
  json: {
    ...input,
    minutes_since_start: minutes,
    severity_hint: severity,
    urgency,
  },
}];
