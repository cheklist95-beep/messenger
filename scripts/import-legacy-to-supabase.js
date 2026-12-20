#!/usr/bin/env node
'use strict';

// Imports an exported legacy Snichat backup into a NEW Supabase staging project.
// Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, LEGACY_DB_JSON.
// Never run against production without a verified backup and a migration rehearsal.

const fs = require('node:fs');
const path = require('node:path');

const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const file = process.env.LEGACY_DB_JSON || '';
if (!url || !key || !file) {
  console.error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and LEGACY_DB_JSON.');
  process.exit(2);
}
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) {
  console.error('SUPABASE_URL must be the project HTTPS URL.');
  process.exit(2);
}
const root = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
const db = root.database || root;
const users = db.users || {};
const validPhone = v => /^[0-9]{7,15}$/.test(String(v || ''));
const userPhones = new Set(Object.keys(users).filter(validPhone));
const now = new Date().toISOString();
const asArray = v => Array.isArray(v) ? v : [];
const asObject = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
let total = 0;

async function upsert(table, rows, conflict) {
  const clean = rows.filter(Boolean);
  for (let i = 0; i < clean.length; i += 100) {
    const batch = clean.slice(i, i + 100);
    const endpoint = url + '/rest/v1/' + table + '?on_conflict=' + encodeURIComponent(conflict);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify(batch)
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(table + ' import failed (' + response.status + '): ' + detail);
    }
    total += batch.length;
  }
  console.log(table + ': ' + clean.length);
}

async function main() {
  const userRows = [...userPhones].map(phone => ({
    phone,
    credential: users[phone],
    created_at: new Date(Number(users[phone]?.createdAt) || Date.now()).toISOString(),
    updated_at: now
  }));
  await upsert('snichat_users', userRows, 'phone');

  const profiles = asObject(db.profiles);
  await upsert('snichat_profiles', [...userPhones].map(phone => ({
    phone,
    profile: profiles[phone] || {},
    updated_at: now
  })), 'phone');

  const groups = asObject(db.groups);
  await upsert('snichat_groups', Object.entries(groups).filter(([,g]) =>
    g && validPhone(g.owner) && userPhones.has(String(g.owner))
  ).map(([group_id, payload]) => ({
    group_id: String(group_id),
    owner_phone: String(payload.owner),
    payload,
    updated_at: now
  })), 'group_id');

  const history = asObject(db.messageHistory);
  const messages = Object.values(history).filter(m =>
    m && validPhone(m.from) && userPhones.has(String(m.from)) && m.id && m.chat
  ).map(m => ({
    chat_key: String(m.chat),
    sender_phone: String(m.from),
    message_id: String(m.id),
    payload: m,
    sent_at: new Date(Number(m.ts) || Date.now()).toISOString()
  }));
  await upsert('snichat_messages', messages, 'chat_key,sender_phone,message_id');

  const inboxRows = [];
  for (const [recipient, items] of Object.entries(asObject(db.inbox))) {
    if (!userPhones.has(recipient)) continue;
    for (const m of asArray(items)) {
      if (!m || !validPhone(m.from) || !userPhones.has(String(m.from)) || !m.id) continue;
      inboxRows.push({
        recipient_phone: recipient,
        sender_phone: String(m.from),
        message_id: String(m.id),
        group_id: m.groupId ? String(m.groupId) : '',
        payload: m,
        created_at: new Date(Number(m.ts) || Date.now()).toISOString()
      });
    }
  }
  // PostgREST treats nulls in a composite conflict key specially; deduplicate locally.
  const inboxMap = new Map();
  for (const row of inboxRows) inboxMap.set([row.recipient_phone,row.sender_phone,row.message_id,row.group_id||''].join('|'), row);
  await upsert('snichat_inbox', [...inboxMap.values()], 'recipient_phone,sender_phone,message_id,group_id');

  const blockRows = [];
  for (const [blocker, blocked] of Object.entries(asObject(db.blocks))) {
    if (!userPhones.has(blocker)) continue;
    for (const target of Object.keys(asObject(blocked))) {
      if (blocked[target] && userPhones.has(target) && blocker !== target) {
        blockRows.push({ blocker_phone: blocker, blocked_phone: target });
      }
    }
  }
  await upsert('snichat_blocks', blockRows, 'blocker_phone,blocked_phone');

  const mediaRows = [];
  for (const [type, store] of [['photo',db.photos],['video',db.videos],['audio',db.audios]]) {
    for (const [id, payload] of Object.entries(asObject(store))) {
      if (payload && validPhone(payload.from) && userPhones.has(String(payload.from))) {
        mediaRows.push({ media_id: String(id), media_type: type, owner_phone: String(payload.from), payload, updated_at: now });
      }
    }
  }
  await upsert('snichat_media', mediaRows, 'media_id');

  const pushRows = [...userPhones].map(phone => ({
    phone,
    web_subscription: db.subs?.[phone] || null,
    fcm_tokens: asArray(db.fcmTokens?.[phone]),
    updated_at: now
  })).filter(row => row.web_subscription || row.fcm_tokens.length);
  await upsert('snichat_push', pushRows, 'phone');

  const presence = asObject(db.presence);
  await upsert('snichat_presence', Object.entries(presence).filter(([phone]) => userPhones.has(phone)).map(([phone,p]) => ({
    phone,
    last_seen: new Date(Number(p?.lastSeen || p?.ts || p) || Date.now()).toISOString(),
    updated_at: now
  })), 'phone');

  console.log('Import completed. Rows submitted: ' + total);
  console.log('IMPORTANT: this is staging data only. Compare counts and verify credentials, media, groups and inbox before any cutover.');
}
main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
