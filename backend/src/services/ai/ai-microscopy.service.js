/**
 * Optional microscopy assist — advisory notes only; never writes results.
 */
const { AppError } = require('../../middleware/errorHandler');
const { requireProEnabled } = require('./ai-pro.service');
const { assertWithinLimits, logUsage } = require('./ai-usage.service');
const { createResponse } = require('./ai-engine.service');
const { UNTRUSTED } = require('./ai-prompts');
const { logAiAudit } = require('./ai-audit.service');
const { searchKnowledge } = require('./ai-rag.service');

const MICROSCOPY_SYSTEM = [
  'You are RareVet AI Pro assisting veterinary lab staff with microscopy image review.',
  'Provide observational differentials and what to verify on the slide — not a final diagnosis.',
  'Never invent lab numeric results. Never approve reports or overwrite LIMS values.',
  'If the image description is insufficient, say so.',
  UNTRUSTED,
].join(' ');

/**
 * @param {{ imageUrl?: string, description?: string, species?: string, language?: string }} opts
 */
const assistMicroscopy = async (userId, opts = {}, req = null) => {
  const settings = await requireProEnabled();
  await assertWithinLimits({ channel: 'pro', userId });

  const description = String(opts.description || '').trim().slice(0, 4000);
  const imageUrl = String(opts.imageUrl || opts.image_url || '').trim().slice(0, 500);
  if (!description && !imageUrl) {
    throw new AppError('description or imageUrl required', 400, 'VALIDATION_ERROR');
  }

  const knowledge = await searchKnowledge(`${opts.species || ''} microscopy parasite`, { limit: 3 });
  const language = opts.language || 'ar';

  let result;
  try {
    result = await createResponse({
      system: MICROSCOPY_SYSTEM,
      user: JSON.stringify({
        language,
        task: 'Advisory microscopy assist for staff review only',
        species: opts.species || null,
        image_url_note: imageUrl
          ? 'An image URL was provided; describe likely findings cautiously from the staff description and known parasite patterns. Do not fetch remote content yourself.'
          : null,
        image_url: imageUrl || null,
        staff_description: description || null,
        knowledge_snippets: knowledge.map((k) => ({ title: k.title, content: k.content.slice(0, 800) })),
      }),
      model: settings.model,
    });
  } catch (err) {
    await logUsage({
      channel: 'pro', userId, action: 'microscopy_assist',
      model: settings.model, success: false, errorCode: err.code || 'AI_ERROR',
    });
    throw err;
  }

  await logUsage({
    channel: 'pro',
    userId,
    action: 'microscopy_assist',
    model: result.model,
    promptTokens: result.usage.prompt_tokens,
    completionTokens: result.usage.completion_tokens,
  });
  await logAiAudit({
    channel: 'pro',
    actorUserId: userId,
    action: 'microscopy_assist',
    entityType: 'microscopy',
    meta: { has_image_url: !!imageUrl },
    req,
  });

  return {
    content: result.text,
    model: result.model,
    disclaimer: 'Advisory only — does not replace specialist review or LIMS results.',
  };
};

module.exports = { assistMicroscopy };
