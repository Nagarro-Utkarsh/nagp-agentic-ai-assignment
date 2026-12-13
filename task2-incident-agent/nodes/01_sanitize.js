const input = $input.first().json ?? {};
const redactions = {};

const rules = [
  {
    label: 'EMAIL',
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  },
  {
    label: 'TOKEN',
    pattern: /\bBearer\s+[A-Za-z0-9._-]{8,}|\b(?:sk|pk|rk|tok|api|key)[_-][A-Za-z0-9._-]{8,}|(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/gi,
  },
  {
    label: 'NUMBER',
    pattern: /(?<!\w)(?:\+?\d[\d().\s-]{5,}\d)(?!\w)/g,
  },
];

function redactString(value) {
  let text = value;
  for (const rule of rules) {
    text = text.replace(rule.pattern, (match) => {
      const digits = match.replace(/\D/g, '').length;
      if (rule.label === 'NUMBER' && digits < 7) return match;
      redactions[rule.label] = (redactions[rule.label] ?? 0) + 1;
      return `[${rule.label} REDACTED]`;
    });
  }
  return text;
}

function sanitize(value) {
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) >= 1000000) {
    redactions.NUMBER = (redactions.NUMBER ?? 0) + 1;
    return '[NUMBER REDACTED]';
  }
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, sanitize(child)]),
    );
  }
  return value;
}

const safeInput = sanitize(input);
const count = Object.values(redactions).reduce((sum, value) => sum + value, 0);

return [{
  json: {
    ...safeInput,
    redactions: { count, types: Object.keys(redactions).sort() },
  },
}];
