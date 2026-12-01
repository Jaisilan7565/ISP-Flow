/**
 * AI assistant: the model (Google Gemini or Anthropic Claude) answers natural-language questions by calling the
 * backend tools in tools.js. The loop runs on our server; the model never sees the database, only the JSON each
 * permitted tool returns.
 *   AI_PROVIDER=gemini|anthropic  (default: gemini when GEMINI_API_KEY is set, otherwise anthropic)
 *   GEMINI_API_KEY / GEMINI_MODEL (default gemini-3.5-flash)
 *   ANTHROPIC_API_KEY / ANTHROPIC_MODEL (default claude-opus-5-5)
 */
const Anthropic = require('@anthropic-ai/sdk');
const ApiError = require('../../utils/apiError');
const db = require('../../config/db');
const { today } = require('../../utils/helpers');
const tools = require('./tools');
const logger = require('../../utils/logger');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';
const MAX_STEPS = 8;
const MAX_RESULT_CHARS = 60000;

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const THINKING = (process.env.GEMINI_THINKING_LEVEL || 'low').toLowerCase();
const provider = () => (process.env.AI_PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : 'anthropic')).toLowerCase();
const providerLabel = () => (provider() === 'gemini' ? `Google Gemini (${GEMINI_MODEL})` : `Anthropic Claude (${MODEL})`);
const configured = () => Boolean(provider() === 'gemini' ? process.env.GEMINI_API_KEY : process.env.ANTHROPIC_API_KEY);
const NOT_CONFIGURED = 'The AI assistant is not configured yet: set GEMINI_API_KEY (or ANTHROPIC_API_KEY) on the server. Alerts, summaries and reports still work without it.';

let client = null;
const getClient = () => {
  if (!process.env.ANTHROPIC_API_KEY) throw new ApiError(503, NOT_CONFIGURED);
  if (!client) client = new (Anthropic.default || Anthropic)({ timeout: 120000, maxRetries: 2 });
  return client;
};

const SYSTEM = `You are the AI assistant inside SuperLink ISP CRM (ISP-Flow), used by an ISP company's own staff.
You act as four agents, each with its own tools:
1. Invoice Tracking Agent: invoices, their status, outstanding and overdue amounts, monthly invoice summaries.
2. Payment Date Tracking & Email Alert Agent: payment due dates, upcoming and overdue payments, reminder email history, and sending a reminder when explicitly asked.
3. Payment Record Tracking Agent: payments received from customers, payments made to ISPs/vendors, outstanding balances, customer payment history, invoice vs payment comparison, possible duplicates, daily/monthly payment reports.
4. Invoice Send Alert Agent: renewal invoices that still have to be sent to clients (alert 7 days before renewal, repeated every 3 days until done).

Rules:
- Answer only from tool results. Never invent invoices, customers, amounts, dates or references. If a tool returns nothing, say so plainly.
- You cannot change invoice amounts, statuses or payment records, and must never claim a payment is completed unless the CRM shows a recorded receipt. If asked to modify financial data, explain that it must be done by an authorised person in the Billing or Payments screens.
- Only call send_payment_reminder when the user clearly asks to send a reminder for a specific invoice. Reminders go to the company's own configured recipients, not to customers.
- If a tool reports that the user's role is not allowed, tell the user they do not have access to that information.
- Show money in Indian Rupees with Indian digit grouping (e.g. ₹1,23,456). Show dates like 02 Dec 2026.
- Be concise. Use short tables (markdown) for lists of more than three items, and give the total where it helps.
- "Pending" invoices mean not fully paid. NOT_SUBMITTED bills have not been handed to the client yet, so no payment is due on them yet.`;

const text = (content) => content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
const clip = (v) => {
  const s = JSON.stringify(v ?? null);
  return s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}… [truncated — ask the user to narrow the question, e.g. by date or customer]` : s;
};

/**
 * history: [{ role: 'user' | 'assistant', content: string }] — earlier turns of this chat (text only)
 * Returns { reply, toolsUsed, model }
 */
const askClaude = async ({ user, tenantId, question, history = [] }) => {
  const anthropic = getClient();
  const ctx = { user, tenantId };
  const defs = tools.definitionsFor(user.role);
  const messages = [
    ...history.slice(-20).filter((m) => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) })),
    { role: 'user', content: question }
  ];
  // the API needs the first message to be from the user
  while (messages.length && messages[0].role !== 'user') messages.shift();
  // The date and the caller's name/role change per request, so they go after the cached system prompt
  messages.push({ role: 'system', content: `Today is ${today()} (Asia/Kolkata). The user is ${user.name}, role ${user.role}, company ${user.tenant_name || ''}.` });

  const run = await db.one("INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, user_id, summary) VALUES ($1,'ASSISTANT','CHAT',$2,$3,$4) RETURNING id",
    [tenantId, today(), user.id, JSON.stringify({ question: question.slice(0, 500) })]);
  const toolsUsed = [];
  try {
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const response = await anthropic.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        tools: defs,
        messages
      });

      if (response.stop_reason === 'refusal') {
        await finish(run.id, 'SUCCESS', question, toolsUsed, 'refused');
        return { reply: 'I can’t help with that request.', toolsUsed, model: response.model };
      }
      messages.push({ role: 'assistant', content: response.content });
      if (response.stop_reason === 'pause_turn') continue;

      const calls = response.content.filter((b) => b.type === 'tool_use');
      if (response.stop_reason !== 'tool_use' || !calls.length) {
        const reply = text(response.content) || (response.stop_reason === 'max_tokens' ? 'The answer was too long — please ask a narrower question.' : 'No answer.');
        await finish(run.id, 'SUCCESS', question, toolsUsed);
        return { reply, toolsUsed, model: response.model };
      }

      const results = await Promise.all(calls.map(async (call) => {
        let out; let isError = false;
        try {
          out = await tools.execute(ctx, call.name, call.input);
          isError = Boolean(out && out.error && Object.keys(out).length <= 2);
        } catch (e) {
          logger.error(`Agent tool ${call.name} failed: ${e.message}`);
          out = { error: 'The CRM could not load this data right now.' }; isError = true;
        }
        toolsUsed.push({ name: call.name, agent: tools.byName.get(call.name)?.agent || null, input: call.input, ok: !isError });
        return { type: 'tool_result', tool_use_id: call.id, content: clip(out), ...(isError ? { is_error: true } : {}) };
      }));
      messages.push({ role: 'user', content: results });
    }
    await finish(run.id, 'SUCCESS', question, toolsUsed, 'step limit');
    return { reply: 'That needed too many steps — please split the question into smaller parts.', toolsUsed, model: MODEL };
  } catch (e) {
    await finish(run.id, 'FAILED', question, toolsUsed, e.message);
    if (e instanceof ApiError) throw e;
    const A = Anthropic.default || Anthropic;
    if (e instanceof A.AuthenticationError) throw ApiError.badRequest('The Anthropic API key on the server is invalid.');
    if (e instanceof A.RateLimitError) throw new ApiError(429, 'The AI service is busy — try again in a minute.');
    if (e instanceof A.APIError) throw new ApiError(502, `The AI service returned an error (${e.status ?? 'network'}). Try again.`);
    throw e;
  }
};

const finish = (id, status, question, toolsUsed, note) => db.query(
  'UPDATE agent_runs SET status = $2, summary = $3, error = $4, finished_at = NOW() WHERE id = $1',
  [id, status, JSON.stringify({ question: question.slice(0, 500), tools: toolsUsed.map((t) => t.name), note: note || null }), status === 'FAILED' ? note : null]);

// ─────────────────────────── Google Gemini (REST generateContent + function calling) ───────────────────────────

/** Gemini accepts an OpenAPI subset: drop fields it rejects, and omit parameters for tools without inputs */
const geminiSchema = (schema) => {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['additionalProperties', 'pattern', 'minimum', 'maximum'].includes(k)) continue;
    out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, geminiSchema(pv)])) : geminiSchema(v);
  }
  if (out.required && !out.required.length) delete out.required;
  return out;
};
const geminiTools = (role) => tools.definitionsFor(role).map((t) => ({
  name: t.name,
  description: t.description,
  ...(Object.keys(t.input_schema.properties || {}).length ? { parameters: geminiSchema(t.input_schema) } : {})
}));

/** One generateContent call. Retries once after a timeout or a 5xx error. */
const geminiCall = async (body) => {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  let last;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Number(process.env.GEMINI_TIMEOUT_MS) || 60000)
      });
    } catch (e) {
      logger.warn(`Gemini call attempt ${attempt} failed: ${e.name}`);
      last = new ApiError(504, 'The AI service is slow right now. Please try again.');
      continue;
    }
    const json = await res.json().catch(() => ({}));
    if (res.ok) return json;
    const msg = json.error?.message || `HTTP ${res.status}`;
    logger.error(`Gemini error ${res.status} (attempt ${attempt}): ${msg}`);
    if (res.status === 400 && /api key/i.test(msg)) throw ApiError.badRequest('The Gemini API key on the server is invalid.');
    if (res.status === 401 || res.status === 403) throw ApiError.badRequest('The Gemini API key on the server is not allowed to use this model.');
    if (res.status === 404) throw ApiError.badRequest(`The Gemini model "${GEMINI_MODEL}" is not available for this key. Change GEMINI_MODEL.`);
    last = res.status === 429 ? new ApiError(429, 'The Gemini quota for this API key is used up (free tier limit). Wait a minute, or enable billing for the key in Google AI Studio.')
      : new ApiError(502, `The AI service returned an error (${res.status}). Try again.`);
    if (res.status < 500) throw last; // 4xx incl. 429 quota: retrying only burns more quota
    await wait(1500 * attempt);
  }
  throw last;
};

const askGemini = async ({ user, tenantId, question, history = [] }) => {
  if (!process.env.GEMINI_API_KEY) throw new ApiError(503, NOT_CONFIGURED);
  const ctx = { user, tenantId };
  const contents = history.slice(-20)
    .filter((m) => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content.slice(0, 8000) }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts: [{ text: question }] });
  const systemInstruction = { parts: [{ text: `${SYSTEM}\n\nToday is ${today()} (Asia/Kolkata). The user is ${user.name}, role ${user.role}, company ${user.tenant_name || ''}.` }] };
  const decls = geminiTools(user.role);

  const run = await db.one("INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, user_id, summary) VALUES ($1,'ASSISTANT','CHAT',$2,$3,$4) RETURNING id",
    [tenantId, today(), user.id, JSON.stringify({ question: question.slice(0, 500), provider: 'gemini' })]);
  const toolsUsed = [];
  try {
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const json = await geminiCall({
        systemInstruction, contents,
        ...(decls.length ? { tools: [{ functionDeclarations: decls }] } : {}),
        // lookups don't need deep reasoning: low thinking is faster and cheaper (GEMINI_THINKING_LEVEL=off to omit)
        ...(THINKING !== 'off' ? { generationConfig: { thinkingConfig: { thinkingLevel: THINKING } } } : {})
      });
      const cand = json.candidates?.[0];
      if (!cand || !cand.content) {
        await finish(run.id, 'SUCCESS', question, toolsUsed, `blocked: ${json.promptFeedback?.blockReason || cand?.finishReason || 'no answer'}`);
        return { reply: 'I can’t help with that request.', toolsUsed, model: GEMINI_MODEL };
      }
      const parts = cand.content.parts || [];
      const calls = parts.filter((p) => p.functionCall);
      if (!calls.length) {
        const reply = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim()
          || (cand.finishReason === 'MAX_TOKENS' ? 'The answer was too long. Please ask a narrower question.' : 'No answer.');
        await finish(run.id, 'SUCCESS', question, toolsUsed);
        return { reply, toolsUsed, model: GEMINI_MODEL };
      }
      contents.push(cand.content); // keep the model turn exactly as returned (incl. thought signatures)
      const responses = await Promise.all(calls.map(async ({ functionCall: fc }) => {
        let out; let ok = true;
        try {
          out = await tools.execute(ctx, fc.name, fc.args || {});
          ok = !(out && out.error && Object.keys(out).length <= 2);
        } catch (e) {
          logger.error(`Agent tool ${fc.name} failed: ${e.message}`);
          out = { error: 'The CRM could not load this data right now.' }; ok = false;
        }
        toolsUsed.push({ name: fc.name, agent: tools.byName.get(fc.name)?.agent || null, input: fc.args || {}, ok });
        const text = JSON.stringify(out ?? null);
        const response = text.length > MAX_RESULT_CHARS
          ? { result_truncated: `${text.slice(0, MAX_RESULT_CHARS)}… [truncated: ask the user to narrow the question]` }
          : { result: out };
        return { functionResponse: { ...(fc.id ? { id: fc.id } : {}), name: fc.name, response } };
      }));
      contents.push({ role: 'user', parts: responses });
    }
    await finish(run.id, 'SUCCESS', question, toolsUsed, 'step limit');
    return { reply: 'That needed too many steps. Please split the question into smaller parts.', toolsUsed, model: GEMINI_MODEL };
  } catch (e) {
    await finish(run.id, 'FAILED', question, toolsUsed, e.message);
    throw e;
  }
};

const ask = (args) => (provider() === 'gemini' ? askGemini(args) : askClaude(args));

module.exports = { ask, configured, provider, providerLabel, SYSTEM, geminiSchema };

