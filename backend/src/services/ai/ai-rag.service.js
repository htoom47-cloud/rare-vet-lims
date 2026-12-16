const path = require('path');
const fs = require('fs');
const { query } = require('../../config/database');
const { uuidv4 } = require('../../utils/uuid');
const { AppError } = require('../../middleware/errorHandler');
const env = require('../../config/env');

const asTextArray = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) {
    return v.split(/[,|]/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
};

/** Search approved + active KB only (never unapproved drafts). */
const searchKnowledge = async (q, {
  limit = 5,
  channelScope = 'pro',
  animalType = null,
  testCode = null,
} = {}) => {
  const text = String(q || '').trim();
  const scopes = channelScope === 'client'
    ? ['both']
    : ['pro', 'both'];
  const params = [scopes];
  let filter = `is_active = true AND is_approved = true AND channel_scope = ANY($1::text[])`;
  if (animalType) {
    params.push(animalType);
    filter += ` AND (animal_types IS NULL OR cardinality(animal_types) = 0 OR $${params.length} = ANY(animal_types))`;
  }
  if (testCode) {
    params.push(testCode);
    filter += ` AND (test_codes IS NULL OR cardinality(test_codes) = 0 OR $${params.length} = ANY(test_codes))`;
  }
  if (text) {
    params.push(`%${text.slice(0, 80)}%`);
    filter += ` AND (title ILIKE $${params.length} OR COALESCE(title_ar,'') ILIKE $${params.length} OR content ILIKE $${params.length} OR category ILIKE $${params.length} OR knowledge_type ILIKE $${params.length})`;
  }
  params.push(limit);
  const result = await query(
    `SELECT id, title, title_ar, category, knowledge_type, content, source_url,
            animal_types, test_codes
     FROM ai_knowledge_base
     WHERE ${filter}
     ORDER BY updated_at DESC
     LIMIT $${params.length}`,
    params
  );
  return result.rows;
};

const formatSources = (rows) => (rows || []).map((k) => ({
  id: k.id,
  title: k.title_ar || k.title,
  type: k.knowledge_type || k.category || 'knowledge',
  source_url: k.source_url || null,
}));

const listKnowledge = async ({ includeDrafts = true } = {}) => {
  const result = await query(
    `SELECT id, title, title_ar, category, knowledge_type, content, source_url, file_path,
            is_active, is_approved, approved_at, approved_by, channel_scope,
            animal_types, test_codes, created_at, updated_at
     FROM ai_knowledge_base
     ${includeDrafts ? '' : 'WHERE is_approved = true AND is_active = true'}
     ORDER BY updated_at DESC
     LIMIT 200`
  );
  return result.rows;
};

const upsertKnowledge = async (data, userId) => {
  const title = String(data.title || '').trim();
  const content = String(data.content || '').trim();
  if (!title) throw new AppError('Title required', 400, 'VALIDATION_ERROR');
  if (!content && !data.file_path) {
    throw new AppError('Content or file required', 400, 'VALIDATION_ERROR');
  }
  const animalTypes = asTextArray(data.animal_types);
  const testCodes = asTextArray(data.test_codes);
  const knowledgeType = ['protocol', 'reference', 'sop', 'general'].includes(data.knowledge_type)
    ? data.knowledge_type
    : (data.category === 'protocol' ? 'protocol' : 'general');
  const channelScope = data.channel_scope === 'both' ? 'both' : 'pro';

  if (data.id) {
    await query(
      `UPDATE ai_knowledge_base SET
         title = $1, title_ar = $2, category = $3, knowledge_type = $4, content = $5,
         source_url = $6, is_active = $7, channel_scope = $8,
         animal_types = $9, test_codes = $10,
         file_path = COALESCE($11, file_path),
         is_approved = CASE WHEN $12::boolean IS TRUE THEN false ELSE is_approved END,
         updated_at = NOW()
       WHERE id = $13`,
      [
        title,
        data.title_ar || null,
        data.category || knowledgeType,
        knowledgeType,
        content || '',
        data.source_url || null,
        data.is_active !== false,
        channelScope,
        animalTypes,
        testCodes,
        data.file_path || null,
        data.reset_approval === true,
        data.id,
      ]
    );
    return { id: data.id };
  }

  const id = uuidv4();
  await query(
    `INSERT INTO ai_knowledge_base
       (id, title, title_ar, category, knowledge_type, content, source_url, file_path,
        is_active, is_approved, channel_scope, animal_types, test_codes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,$10,$11,$12,$13)`,
    [
      id, title, data.title_ar || null, data.category || knowledgeType, knowledgeType,
      content || '', data.source_url || null, data.file_path || null,
      data.is_active !== false, channelScope, animalTypes, testCodes, userId,
    ]
  );
  return { id, is_approved: false };
};

const approveKnowledge = async (id, userId) => {
  const result = await query(
    `UPDATE ai_knowledge_base SET
       is_approved = true, approved_by = $2, approved_at = NOW(),
       is_active = true, updated_at = NOW()
     WHERE id = $1
     RETURNING id, title, is_approved`,
    [id, userId]
  );
  if (!result.rows[0]) throw new AppError('Knowledge not found', 404, 'NOT_FOUND');
  return result.rows[0];
};

const setKnowledgeActive = async (id, isActive) => {
  await query(
    `UPDATE ai_knowledge_base SET is_active = $2, updated_at = NOW() WHERE id = $1`,
    [id, !!isActive]
  );
};

const deleteKnowledge = async (id) => {
  await query(`UPDATE ai_knowledge_base SET is_active = false, updated_at = NOW() WHERE id = $1`, [id]);
};

const persistKnowledgeFile = async (file) => {
  if (!file) return null;
  const storageRoot = path.isAbsolute(env.storage.path)
    ? env.storage.path
    : path.join(process.cwd(), env.storage.path);
  const dir = path.join(storageRoot, 'ai-knowledge');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(file.originalname || file.filename || '') || '.pdf';
  const filename = `${Date.now()}-${uuidv4().slice(0, 8)}${ext}`;
  const dest = path.join(dir, filename);
  if (file.path) {
    await fs.promises.rename(file.path, dest).catch(async () => {
      await fs.promises.copyFile(file.path, dest);
      await fs.promises.unlink(file.path).catch(() => {});
    });
  } else if (file.buffer) {
    await fs.promises.writeFile(dest, file.buffer);
  } else {
    throw new AppError('Invalid upload', 400, 'VALIDATION_ERROR');
  }
  return {
    file_path: dest,
    public_url: `/uploads/ai-knowledge/${filename}`,
  };
};

module.exports = {
  searchKnowledge,
  formatSources,
  listKnowledge,
  upsertKnowledge,
  approveKnowledge,
  setKnowledgeActive,
  deleteKnowledge,
  persistKnowledgeFile,
};
