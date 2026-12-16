/**
 * Runs a tool plan. Clear questions stay on the database.
 * Groq only chooses tool names after the question is redacted.
 */
const { createResponse } = require('./ai-engine.service');
const { extractTestQuery, sampleCodeFromText, isChoice } = require('./ai-domain');
const { answerStaffLookup, parsePeriod, loadMemory } = require('./ai-lims-query.service');
const { runTool } = require('./ai-tool-registry');
const {
  TOOL_NAMES,
  planLocally,
  acceptPlan,
  toolsForKinds,
  redactQuestion,
} = require('./ai-agent-plan');

const CLARIFY_AR = 'وضّح المطلوب: اسم العميل، والفترة إن وجدت، وما الذي تريده مثل عدد العينات أو الرصيد أو كشف الحساب أو سعر الفحص.';
const CLARIFY_EN = 'Say which customer, which period, and what you need: sample count, balance, statement, or a test price.';
const DENY_AR = 'ليست لديك صلاحية عرض هذا الجزء.';
const DENY_EN = 'You do not have permission to view this part.';

const CUSTOMER_TOOLS = new Set([
  'getCustomerSummary',
  'getCustomerSamples',
  'countCustomerSamples',
  'getCustomerAnimals',
  'getCustomerBalance',
  'getCustomerStatement',
  'getCustomerInvoices',
  'getCustomerPayments',
  'getCustomerReports',
]);

const PLAN_SYSTEM = [
  'You map one redacted veterinary-laboratory question onto read-only tools for Rare Vet Care.',
  `Allowed tool names: ${TOOL_NAMES.join(', ')}.`,
  'Return JSON only: {"tools":[{"name":"countCustomerSamples","period":"this_month"}],"use_memory":false,"clarify":""}.',
  'period is one of: today, this_month, last_7, last_30, all.',
  'Set use_memory true only when the question continues the already selected customer.',
  'A compound question may list several tools.',
  'If the request is unclear, write a short Arabic clarification and return an empty tools array.',
  'Never return names, phone numbers, balances, counts, SQL, or any laboratory value.',
].join('\n');

const unique = (items) => [...new Set(items.filter(Boolean))];

const periodFromToken = (token) => {
  if (token === 'today') return parsePeriod('اليوم');
  if (token === 'this_month') return parsePeriod('هذا الشهر');
  if (token === 'last_7') return parsePeriod('آخر أسبوع');
  if (token === 'last_30') return parsePeriod('آخر شهر');
  return undefined;
};

const tag = (answer, names, engine) => {
  if (!answer) return answer;
  if (!answer.structured) answer.structured = { lookup: true };
  if ((answer.structured.customer || answer.structured.statement) && names.length) {
    answer.structured.tools = names.map((name) => ({ name, read_only: true }));
  }
  answer.structured.agent = { engine };
  return answer;
};

const clarify = (language, text) => ({
  handled: true,
  via: 'clarify',
  intent: 'clarify',
  content: text || (String(language).startsWith('ar') ? CLARIFY_AR : CLARIFY_EN),
  sources: [],
  structured: { lookup: true, clarify: true, agent: { engine: 'local' } },
});

const runDirectTools = async (names, params, period, engine) => {
  const ar = String(params.language || 'ar').startsWith('ar');
  const ctx = { userRole: params.userRole, userPermissions: params.userPermissions, ar };
  const blocks = [];
  const cards = [];
  let chart = null;
  let table = null;
  let denied = false;
  for (const name of names) {
    const result = await runTool(name, {
      period: period || null,
      testQuery: extractTestQuery(params.text),
      sampleCode: sampleCodeFromText(params.text),
      customerId: params.customerId || null,
      text: params.text,
    }, ctx);
    if (result.denied) {
      denied = true;
      continue;
    }
    if (result.text) blocks.push(result.text);
    if (result.cards) cards.push(...result.cards);
    if (result.chart) chart = result.chart;
    if (result.table && !table) table = result.table;
  }
  if (!blocks.length) {
    return {
      handled: true,
      via: 'db',
      content: denied
        ? (ar ? DENY_AR : DENY_EN)
        : (ar ? 'تعذر قراءة هذا الجزء من النظام.' : 'This part of the system could not be read.'),
      sources: [],
      structured: {
        lookup: true,
        tools: names.map((name) => ({ name, read_only: true })),
        agent: { engine },
      },
    };
  }
  if (denied) blocks.push(ar ? DENY_AR : DENY_EN);
  const structured = {
    lookup: true,
    tools: names.map((name) => ({ name, read_only: true })),
    agent: { engine },
  };
  if (cards.length) structured.cards = cards;
  if (chart) structured.chart = chart;
  if (table) structured.table = table;
  return {
    handled: true,
    via: 'db',
    content: blocks.join('\n'),
    sources: [{ type: 'lims', title: names.join(',') }],
    structured,
  };
};

const executePlan = async (plan, params, engine) => {
  const named = unique([
    ...toolsForKinds(plan.kinds || [], params.text),
    ...(plan.tools || []),
  ]);
  const customerNames = named.filter((name) => CUSTOMER_TOOLS.has(name));
  const directNames = named.filter((name) => !CUSTOMER_TOOLS.has(name));
  const period = plan.periodToken ? periodFromToken(plan.periodToken) : undefined;
  let customerAnswer = null;
  const wantsCustomer = (plan.kinds && plan.kinds.length) || plan.mode === 'lookup';
  if (wantsCustomer) {
    customerAnswer = await answerStaffLookup({
      ...params,
      kinds: plan.kinds?.length ? plan.kinds : null,
      period,
    });
    customerAnswer = tag(
      customerAnswer,
      customerNames.length ? customerNames : toolsForKinds(customerAnswer?.structured?.kinds || [], params.text),
      engine
    );
  }
  if (!directNames.length) return customerAnswer;
  if (directNames.includes('compareAnimalResults') && !customerAnswer?.structured?.customer && !customerAnswer?.structured?.choices) {
    customerAnswer = tag(await answerStaffLookup({
      ...params,
      kinds: ['animals'],
      period,
    }), ['getCustomerAnimals'], engine);
  }
  if (customerAnswer?.structured?.choices || (customerAnswer && !customerAnswer.structured?.customer && directNames.includes('compareAnimalResults'))) {
    return customerAnswer;
  }
  const direct = await runDirectTools(directNames, {
    ...params,
    customerId: customerAnswer?.structured?.customer?.id || customerAnswer?.rememberCustomerId || null,
  }, period || parsePeriod(params.text), engine);
  if (!customerAnswer) return direct;
  return {
    ...customerAnswer,
    content: [customerAnswer.content, direct.content].filter(Boolean).join('\n'),
    structured: {
      ...customerAnswer.structured,
      tools: unique([
        ...(customerAnswer.structured?.tools || []).map((tool) => tool.name),
        ...directNames,
      ]).map((name) => ({ name, read_only: true })),
      cards: [...(customerAnswer.structured?.cards || []), ...(direct.structured?.cards || [])],
      chart: direct.structured?.chart || customerAnswer.structured?.chart,
      table: customerAnswer.structured?.statement ? customerAnswer.structured.table : (direct.structured?.table || customerAnswer.structured?.table),
      agent: { engine },
    },
  };
};

const planWithGroq = async (text, hasCustomer) => {
  const result = await createResponse({
    system: PLAN_SYSTEM,
    user: JSON.stringify({
      question: redactQuestion(text),
      customer_already_selected: !!hasCustomer,
    }),
    schema: { type: 'object' },
    schemaName: 'tool_plan',
  });
  return acceptPlan(result.json);
};

const answerWithAgent = async (params) => {
  if ((params.channel || 'pro') !== 'pro') return null;
  if (params.intent === 'staff_forbidden' || isChoice(params.text)) {
    return answerStaffLookup(params);
  }
  const local = planLocally(params.text);
  if (local.mode === 'skip') return null;
  if (local.mode === 'model') {
    if (params.allowModel === false) return clarify(params.language);
    try {
      const memory = await loadMemory(params.conversationId);
      const accepted = await planWithGroq(params.text, !!memory.customerId);
      if (accepted.rejected || (!accepted.kinds.length && !accepted.tools.length)) {
        return clarify(params.language, accepted.clarify);
      }
      return executePlan({ ...accepted, mode: 'run' }, params, 'groq-plan');
    } catch {
      return clarify(params.language);
    }
  }
  return executePlan(local, params, 'local');
};

const runAcceptedPlan = (json, params) => {
  const accepted = acceptPlan(json);
  if (accepted.rejected || (!accepted.kinds.length && !accepted.tools.length)) return null;
  return executePlan({ ...accepted, mode: 'run' }, params, 'groq-plan');
};

module.exports = {
  answerWithAgent,
  runAcceptedPlan,
  CLARIFY_AR,
};
