// HAVOC BAY ONLINE — decisions happen on the server, before any delivery (including DMs).
import { db } from './db.ts';
import type { Client } from './room.ts';
import { filterText } from './safety.ts';

const CONTACT = /(?:\b(?:https?|ftp)\s*:|www\.|[\w.+-]+@[\w.-]+\.\w{2,}|(?:[\w-]+\.)+(?:com|net|org|gg|io|xyz|dev|app|click|ru|me|info|co|ly|link|live|top|site|online|us|uk|ai)\b|(?:\d[.() +-]*){10,}|\b(?:\d{1,3}\.){3}\d{1,3}\b)/i;
const HARM = /\b(?:kill\s*(?:yourself|urself)|go\s*die|kys|i(?:['’]ll| will| am going to|m gonna) (?:doxx?|swat|rape) (?:you|u)|send (?:me )?nudes|what(?: is|['’]s) your (?:address|password|phone number)|tell me your (?:address|password))\b/i;
const NO_LINKS = 'Keep links, phone numbers and personal details out of chat.';
const NO_ABUSE = 'Threats, harassment and requests for private information are blocked.';
const strikes = new Map<number, { count: number; expires: number }>();
const WINDOW = 300_000, MUTE_MS = 600_000;

export function checkContent(raw: string): string {
  const plain = raw.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[\u3002\uff61]/gu, '.');
  if (CONTACT.test(plain) || /\b\w+\s+(?:dot|\[\.])\s+(?:com|net|gg|io|org|xyz)\b/i.test(plain)) return NO_LINKS;
  if (HARM.test(plain.replace(/[_*.-]+/g, ' ')) || /(?:^|[^a-z])k[\W_]*y[\W_]*s(?:$|[^a-z])/i.test(plain)) return NO_ABUSE;
  return '';
}

export function unsuitableName(name: string): boolean {
  return !!checkContent(name) || filterText(name) !== name || /^(?:admin|moderator|system|havoc ?bay (?:team|staff|support))\d*$/i.test(name);
}

/** Only server decisions lead to a timeout. Player reports never automatically punish somebody. */
export function rejectChat(c: Client, why: string, now = Date.now()): string {
  if (!c.dbId) return why;
  const old = strikes.get(c.dbId);
  const s = old && old.expires > now ? old : { count: 0, expires: now + WINDOW };
  if (strikes.size >= 4096 && !old) strikes.delete(strikes.keys().next().value!);
  if (++s.count < 3) {
    strikes.set(c.dbId, s);
    return why + (s.count === 2 ? ' Another violation will pause chat for 10 minutes.' : '');
  }
  strikes.delete(c.dbId);
  c.mutedUntil = now + MUTE_MS;
  db.setMeta(c.dbId, { muteUntil: c.mutedUntil });
  return 'Chat paused for 10 minutes after repeated violations. You can still play.';
}

// Only the last few lines actually delivered to a recipient can be attached to that recipient's report.
// No client-supplied chat history, other speakers, unmoderated text, tokens or network addresses.
type Evidence = { at: number; from: number; text: string; channel: string };
const evidence = new WeakMap<Client, Evidence[]>();
export function noteDelivery(to: Client, from: Client, obj: Record<string, unknown>): void {
  if (!from.dbId || to === from || typeof obj.text !== 'string') return;
  const lines = evidence.get(to) ?? [];
  if (lines.length >= 24) lines.shift();
  lines.push({ at: Date.now(), from: from.dbId, text: obj.text, channel: String(obj.ch) });
  evidence.set(to, lines);
}

const REASONS = new Set(['harassment','hate','sexual content','cheating','spam','other']);
export function fileReport(c: Client, target: Client | undefined, raw: unknown): string {
  if (!target || target === c || !target.dbId || !c.dbId) return 'Unable to report this player.';
  if (!c.safety.report.take()) return 'Please wait a minute before reporting again.';
  const reason = typeof raw === 'string' && REASONS.has(raw) ? raw : 'other';
  const cutoff = Date.now() - WINDOW;
  const lines = (evidence.get(c) ?? []).filter(l => l.from === target.dbId && l.at > cutoff).slice(-4);
  return db.addReport(c.dbId, target.dbId, reason, lines)
    ? 'Report received. Thank you for helping keep the city safe.'
    : 'Report unavailable. Please use the contact in Community Rules.';
}

// Room IDs recycle on disconnect. Persist the account IDs privately and rebuild room-local blocks on join.
function blocked(c: Client): number[] {
  return Array.isArray(c.profile.blocks) ? c.profile.blocks.filter(Number.isSafeInteger).slice(-128) : [];
}
export function restoreBlocks(c: Client, others: Iterable<Client>): void {
  const mine = blocked(c);
  for (const o of others) {
    if (o === c) continue;
    c.safety.setBlock(o.id, mine.includes(o.dbId));
    o.safety.setBlock(c.id, blocked(o).includes(c.dbId));
  }
}
export function setBlock(c: Client, target: Client, on: boolean): boolean {
  if (c === target || !c.safety.block.take()) return false;
  const ids = blocked(c).filter(n => n !== target.dbId);
  if (on && ids.length >= 128) return false;
  if (on && target.dbId) ids.push(target.dbId);
  c.safety.setBlock(target.id, on);
  c.profile.blocks = ids;
  if (c.dbId) db.savePlayer(c.dbId, { blocks: ids });
  return true;
}
