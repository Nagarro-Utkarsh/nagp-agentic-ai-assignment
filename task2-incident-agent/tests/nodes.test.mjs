import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const readNode = (name) => readFile(path.join(root, 'nodes', name), 'utf8');

async function runNode(name, items, priorNodes = {}) {
  const code = await readNode(name);
  const context = {
    $input: {
      first: () => items[0] ?? { json: {} },
      all: () => items,
    },
    $: (nodeName) => {
      const records = priorNodes[nodeName];
      if (!records) throw new Error(`Missing mocked node: ${nodeName}`);
      return {
        first: () => records[0] ?? { json: {} },
        all: () => records,
      };
    },
  };
  return vm.runInNewContext(`(function () {\n${code}\n})()`, context);
}

const directory = [
  { json: {
    team: 'Payments backend',
    owns: 'Payment processing, checkout, refunds',
    typical_symptoms_reported: 'Checkout fails at payment',
    on_call_contact: 'payments-oncall@shopnow.example',
    escalation_channel: '#payments-oncall',
  } },
  { json: {
    team: 'Catalog and search',
    owns: 'Product listings, search, recommendations',
    typical_symptoms_reported: 'Search returns nothing',
    on_call_contact: 'catalog-oncall@shopnow.example',
    escalation_channel: '#catalog-search',
  } },
];

test('redacts sensitive values from every text input before prompt construction', async () => {
  const secrets = [
    'primary.person@example.test',
    '+1 (202) 555-0148',
    '4111 1111 1111 1111',
    'sk-demo-123456789abcdef',
    'abcdefghijklmnopqrstuvwxyzABCDEF',
  ];
  const raw = {
    error_summary: `Checkout down; email ${secrets[0]}, phone ${secrets[1]}, key ${secrets[3]}`,
    specific_error: `Card ${secrets[2]} declined; call ${secrets[1]}`,
    users_affected: `About 150 customers; reach ${secrets[0]} with token ${secrets[3]}`,
    minutes_since_start: 25,
    optional_note: `Forwarded: ${secrets[0]} ${secrets[1]} ${secrets[2]} ${secrets[3]} ${secrets[4]}`,
    nested: { numeric_secret: 1234567890123456 },
  };

  const sanitized = (await runNode('01_sanitize.js', [{ json: raw }]))[0].json;
  const derived = (await runNode('02_derive_context.js', [{ json: sanitized }]))[0].json;
  const built = (await runNode('03_build_prompt.js', [], {
    'Derive Context': [{ json: derived }],
  }))[0].json;

  for (const secret of secrets) {
    assert.equal(JSON.stringify(sanitized).includes(secret), false, `sanitized data contains ${secret}`);
    assert.equal(built.prompt.includes(secret), false, `agent prompt contains ${secret}`);
  }
  assert.equal(derived.severity_hint, 'high');
  assert.equal(derived.urgency, 'ongoing');
  assert.ok(sanitized.redactions.count >= 8);
  assert.equal(sanitized.nested.numeric_secret, '[NUMBER REDACTED]');
});

test('sanitizer preserves ordinary incident counts and text', async () => {
  const result = (await runNode('01_sanitize.js', [{
    json: { error_summary: 'Error 502 on 3 pages', users_affected: 'about 8 customers', minutes_since_start: 5 },
  }]))[0].json;
  assert.equal(result.error_summary, 'Error 502 on 3 pages');
  assert.equal(result.users_affected, 'about 8 customers');
  assert.equal(result.redactions.count, 0);
});

test('context enrichment uses simple customer-count and duration thresholds', async () => {
  const enriched = (await runNode('02_derive_context.js', [{
    json: {
      error_summary: 'Search returns no products',
      specific_error: '',
      users_affected: '5',
      minutes_since_start: 75,
      redactions: { count: 0, types: [] },
    },
  }]))[0].json;
  assert.equal(enriched.severity_hint, 'low');
  assert.equal(enriched.urgency, 'prolonged');
  const lowSeverity = (await runNode('02_derive_context.js', [{
    json: { users_affected: '8 customers', minutes_since_start: 5 },
  }]))[0].json;
  assert.equal(lowSeverity.severity_hint, 'low');
  assert.equal(lowSeverity.urgency, 'new');
});

test('validation only emits exact directory contacts and replaces severity/tone failures', async () => {
  const incident = {
    severity_hint: 'high',
    urgency: 'prolonged',
    redactions: { count: 3 },
  };
  const valid = {
    team: 'Payments backend',
    on_call_contact: 'payments-oncall@shopnow.example',
    escalation_channel: '#payments-oncall',
    severity: 'high',
    first_action_type: 'page_now',
    first_action: 'Page the on-call team now.',
    customer_message: 'We are sorry this is taking longer. We will share another update.',
    rationale: 'Checkout and payments symptoms match the directory.',
  };
  const checked = (await runNode('04_validate_decision.js', [{
    json: { output: JSON.stringify(valid) },
  }], {
    'Derive Context': [{ json: incident }],
    'Read Team Directory': directory,
  }))[0].json;
  assert.equal(checked.routing_verified, true);
  assert.equal(checked.validation.passed, true);
  assert.equal(checked.on_call_contact, valid.on_call_contact);

  const invalid = {
    ...valid,
    on_call_contact: 'invented@shopnow.example',
    first_action_type: 'monitor_and_log',
    first_action: 'Just monitor this for now.',
    customer_message: 'It will be fixed in 5 minutes.',
  };
  const rejected = (await runNode('04_validate_decision.js', [{
    json: { output: invalid },
  }], {
    'Derive Context': [{ json: incident }],
    'Read Team Directory': directory,
  }))[0].json;
  assert.equal(rejected.routing_verified, false);
  assert.equal(rejected.on_call_contact, '');
  assert.match(rejected.first_action, /duty manager/i);
  assert.match(rejected.validation.warnings.join(' '), /Team Directory/i);
  assert.ok(rejected.validation.warnings.length >= 2);
});

test('validation replaces contradictory action text even when the action type matches', async () => {
  for (const [severity, type, text, expected] of [
    ['high', 'page_now', 'Do not page anyone; monitor instead.', 'Page the on-call team now.'],
    ['medium', 'contact_soon', 'Wait until tomorrow.', 'Contact the on-call team within 30 minutes.'],
    ['low', 'monitor_and_log', 'Page the team immediately.', 'Log the incident and monitor for further reports.'],
  ]) {
    const checked = (await runNode('04_validate_decision.js', [{
      json: { output: {
        team: 'Payments backend',
        on_call_contact: 'payments-oncall@shopnow.example',
        escalation_channel: '#payments-oncall',
        severity,
        first_action_type: type,
        first_action: text,
        customer_message: 'We are aware and investigating.',
      } },
    }], {
      'Derive Context': [{ json: { severity_hint: severity, urgency: 'new' } }],
      'Read Team Directory': directory,
    }))[0].json;
    assert.equal(checked.validation.checks.severity_action_fit, false);
    assert.equal(checked.first_action, expected);
  }
});

test('report is readable and makes validation outcomes explicit', async () => {
  const result = (await runNode('05_front_desk_report.js', [{
    json: {
      severity: 'high',
      urgency: 'ongoing',
      routing_verified: true,
      team: 'Payments backend',
      on_call_contact: 'payments-oncall@shopnow.example',
      escalation_channel: '#payments-oncall',
      first_action: 'Page the on-call team now.',
      customer_message: 'We are still investigating and will share an update.',
      rationale: 'Payment symptoms match.',
      redactions_count: 2,
      validation: { warnings: [] },
    },
  }]))[0].json;
  assert.match(result.report, /Severity: HIGH \(urgency: ongoing\)/);
  assert.match(result.report, /Team to contact: Payments backend/);
  assert.match(result.report, /Privacy: 2 sensitive item/);
  assert.match(result.report, /checks passed/);
});

test('workflow export wires the guarded path and embeds the tested Code-node files', async () => {
  const workflow = JSON.parse(await readFile(path.join(root, 'workflow', 'incident_routing.json'), 'utf8'));
  const byName = Object.fromEntries(workflow.nodes.map((node) => [node.name, node]));
  assert.equal(byName['Manual Trigger'].type, 'n8n-nodes-base.manualTrigger');
  assert.equal(byName['Incident Input'].type, 'n8n-nodes-base.set');
  assert.equal(byName['Team Directory Tool'].type, 'n8n-nodes-base.googleSheetsTool');
  assert.ok(workflow.connections['Team Directory Tool'].ai_tool);
  assert.ok(workflow.connections['OpenAI Chat Model'].ai_languageModel);

  const orderedPath = [
    'Incident Input',
    'Sanitize All Text',
    'Derive Context',
    'Read Team Directory',
    'Build Agent Prompt',
    'Incident Routing Agent',
    'Validate Decision',
    'Front Desk Report',
  ];
  assert.equal(workflow.connections['Manual Trigger'].main[0][0].node, orderedPath[0]);
  for (let index = 0; index < orderedPath.length - 1; index += 1) {
    assert.equal(
      workflow.connections[orderedPath[index]].main[0][0].node,
      orderedPath[index + 1],
    );
  }

  const codeNodes = [
    ['Sanitize All Text', '01_sanitize.js'],
    ['Derive Context', '02_derive_context.js'],
    ['Build Agent Prompt', '03_build_prompt.js'],
    ['Validate Decision', '04_validate_decision.js'],
    ['Front Desk Report', '05_front_desk_report.js'],
  ];
  for (const [nodeName, filename] of codeNodes) {
    assert.equal(byName[nodeName].parameters.jsCode, await readNode(filename));
  }
});
