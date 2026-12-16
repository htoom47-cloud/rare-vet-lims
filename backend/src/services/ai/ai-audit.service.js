const { query } = require('../../config/database');

const logAiAudit = async ({
  channel,
  actorUserId = null,
  actorCustomerId = null,
  action,
  entityType = null,
  entityId = null,
  meta = null,
  req = null,
}) => {
  const ip = req?.ip || req?.headers?.['x-forwarded-for'] || null;
  await query(
    `INSERT INTO ai_audit_logs
       (channel, actor_user_id, actor_customer_id, action, entity_type, entity_id, meta, ip_address)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      channel,
      actorUserId,
      actorCustomerId,
      action,
      entityType,
      entityId,
      meta ? JSON.stringify(meta) : null,
      ip ? String(ip).slice(0, 200) : null,
    ]
  );
};

module.exports = { logAiAudit };
