import express from 'express';
import cors from 'cors';
import session from 'express-session';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import 'dotenv/config';
import {
  CALENDAR_SCOPES,
  accessTokenFor,
  consentUrl,
  createEvent,
  deleteEvent,
  exchangeCode,
  fetchBusy,
  fetchBusyFor,
  fetchEvents,
  forgetAccessToken,
  generateState,
  updateEventTime,
} from './calendar.js';
import {
  diagnoseSlot,
  generateSlots,
  interpretGuidance,
  cleanDurations,
  applyDurations,
  reviewSlots,
  slotIsAvailable,
  slotsInBusinessDays,
  zonedParts,
  zonedTimeToUtc,
} from './scheduling.js';
import { costOf, priceFor, usageEntries } from './llm.js';
import {
  cacheSlotReview,
  cachedSlotReview,
  fingerprintOf,
} from './classify.js';
import { assignmentsFor, describeRules, sanitizeRules } from '../shared/commitmentRules.js';
import { aiMatches, aiMatchesForTypes, translateToRules } from './commitmentAi.js';
import {
  GUIDANCE_FIXABLE,
  askCalendar,
  buildCalendarContext,
  explainSlot,
  suggestGuidanceFix,
} from './assistant.js';
import { canSealSecrets, decryptSecret, encryptSecret, maskSecret } from './secrets.js';
import { gmailConsentUrl, gmailProfile } from './gmail.js';
import { summarizeTranscript, todoReport } from './todos.js';
import {
  avomaMeetingSignals,
  avomaMeetings,
  avomaNotes,
  gongHighlights,
  zoomDownload,
  zoomMeetingSummary,
  zoomTranscript,
  avomaProbe,
  findRecordings,
  gongCalls,
  gongProbe,
  matchZoomRecordings,
  zoomCreateMeeting,
  zoomDeleteMeeting,
  zoomInviteText,
  zoomProbe,
  zoomRecordings,
  zoomRescheduleMeeting,
} from './recordings.js';
import {
  checkAssistant,
  getAssistants,
  writeReply,
  handlePushNotification,
  publicAssistant,
  renewWatches,
  saveAssistants,
  startPolling,
  startWatch,
  stopAssistantWatch,
  tokenKey,
} from './virtualAssistants.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
app.set('trust proxy', 1); // Trust nginx reverse proxy for secure cookies
const PORT = process.env.PORT || 3002;

const DOMAINS_FILE = join(__dirname, 'allowed-domains.json');
const SUPER_ADMINS_FILE = join(__dirname, 'super-admins.json');
const USERS_FILE = join(__dirname, 'users.json');
const ORGS_FILE = join(__dirname, 'orgs.json');
const EVENT_TYPES_FILE = join(__dirname, 'event-types.json');
const BOOKINGS_FILE = join(__dirname, 'bookings.json');
const COMMITMENT_TYPES_FILE = join(__dirname, 'commitment-types.json');
const NOTES_FILE = join(__dirname, 'notes.json');
const TODO_REPORTS_FILE = join(__dirname, 'todo-reports.json');
const ONE_OFF_LINKS_FILE = join(__dirname, 'one-off-links.json');
const ZOOM_SUMMARIES_FILE = join(__dirname, 'zoom-summaries.json');
const CHAT_SESSIONS_FILE = join(__dirname, 'chat-sessions.json');

// Public base URL for links in calendar invites (the frontend origin).
const PUBLIC_URL = (process.env.CLIENT_URL || 'http://localhost:5178').replace(/\/+$/, '');

// Domains that can always sign in (hardcoded)
const ALWAYS_ALLOWED_DOMAINS = ['airmdr.com'];

// Bootstrap super admin (also seed via super-admins.json)
const BOOTSTRAP_SUPER_ADMINS = ['kumar@airmdr.com'];

// ---------------------------------------------------------------------------
// File initialization
// ---------------------------------------------------------------------------
if (!existsSync(DOMAINS_FILE)) {
  writeFileSync(DOMAINS_FILE, JSON.stringify({ domains: [] }, null, 2));
}
if (!existsSync(SUPER_ADMINS_FILE)) {
  writeFileSync(SUPER_ADMINS_FILE, JSON.stringify({ superAdminEmails: BOOTSTRAP_SUPER_ADMINS }, null, 2));
}
if (!existsSync(USERS_FILE)) {
  writeFileSync(USERS_FILE, JSON.stringify({ users: [] }, null, 2));
}
if (!existsSync(ORGS_FILE)) {
  writeFileSync(ORGS_FILE, JSON.stringify({ orgs: [] }, null, 2));
}
if (!existsSync(EVENT_TYPES_FILE)) {
  writeFileSync(EVENT_TYPES_FILE, JSON.stringify({ eventTypes: [] }, null, 2));
}
if (!existsSync(BOOKINGS_FILE)) {
  writeFileSync(BOOKINGS_FILE, JSON.stringify({ bookings: [] }, null, 2));
}
if (!existsSync(COMMITMENT_TYPES_FILE)) {
  writeFileSync(COMMITMENT_TYPES_FILE, JSON.stringify({ commitmentTypes: [] }, null, 2));
}
if (!existsSync(NOTES_FILE)) {
  writeFileSync(NOTES_FILE, JSON.stringify({ notes: [] }, null, 2));
}
if (!existsSync(CHAT_SESSIONS_FILE)) {
  writeFileSync(CHAT_SESSIONS_FILE, JSON.stringify({ sessions: [] }, null, 2));
}

// ---------------------------------------------------------------------------
// Generic JSON helpers
// ---------------------------------------------------------------------------
function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return fallback;
  }
}

function generateId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------
function getAllowedDomains() {
  return readJson(DOMAINS_FILE, { domains: [] }).domains || [];
}

function saveAllowedDomains(domains) {
  writeFileSync(DOMAINS_FILE, JSON.stringify({ domains }, null, 2));
}

function isDomainAllowed(email) {
  const domain = email?.split('@')[1]?.toLowerCase();
  if (!domain) return false;
  if (ALWAYS_ALLOWED_DOMAINS.includes(domain)) return true;
  return getAllowedDomains().includes(domain);
}

// ---------------------------------------------------------------------------
// Super admins
// ---------------------------------------------------------------------------
function getSuperAdmins() {
  const fromFile = readJson(SUPER_ADMINS_FILE, { superAdminEmails: [] }).superAdminEmails || [];
  // Always include the hardcoded bootstrap admins
  return [...new Set([...BOOTSTRAP_SUPER_ADMINS, ...fromFile].map(e => e.toLowerCase()))];
}

function isSuperAdmin(email) {
  return getSuperAdmins().includes(email?.toLowerCase());
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------
function getUsers() {
  return readJson(USERS_FILE, { users: [] }).users || [];
}

function saveUsers(users) {
  writeFileSync(USERS_FILE, JSON.stringify({ users }, null, 2));
}

function findUser(email) {
  return getUsers().find(u => u.email === email?.toLowerCase());
}

function upsertUser(userData) {
  const users = getUsers();
  const email = userData.email.toLowerCase();
  const now = new Date().toISOString();
  const existingIndex = users.findIndex(u => u.email === email);

  if (existingIndex >= 0) {
    users[existingIndex] = {
      ...users[existingIndex],
      name: userData.name,
      picture: userData.picture,
      domain: userData.domain,
      lastLoginAt: now,
    };
  } else {
    users.push({
      id: generateId('user'),
      email,
      name: userData.name,
      picture: userData.picture,
      domain: userData.domain,
      role: 'user', // default; super_admin is derived, admin is granted
      createdAt: now,
      lastLoginAt: now,
    });
  }

  saveUsers(users);
  return users.find(u => u.email === email);
}

// Effective role for a user: super_admin (derived) > stored role
function effectiveRole(email) {
  if (isSuperAdmin(email)) return 'super_admin';
  const user = findUser(email);
  return user?.role || 'user';
}

// ---------------------------------------------------------------------------
// Active role
// ---------------------------------------------------------------------------
// A privileged user picks, at sign-in, whether to act with their full rights or
// as an ordinary member. The choice lives in the session and is enforced by the
// authorization middleware below — so "sign in as user" genuinely closes the
// admin endpoints rather than only hiding them in the UI.
const ROLE_RANK = { user: 0, admin: 1, super_admin: 2 };

// The roles this account may act as: its own, plus plain 'user'.
function availableRoles(email) {
  const actual = effectiveRole(email);
  return actual === 'user' ? ['user'] : [actual, 'user'];
}

// The role in force for this request. A session choice can only ever reduce
// privilege, never raise it, so a stale or forged value is harmless.
function activeRole(req) {
  const actual = effectiveRole(req.user?.email);
  const chosen = req.session?.activeRole;
  if (chosen && ROLE_RANK[chosen] !== undefined && ROLE_RANK[chosen] < ROLE_RANK[actual]) {
    return chosen;
  }
  return actual;
}

function isActiveAdmin(req) {
  const role = activeRole(req);
  return role === 'admin' || role === 'super_admin';
}

function isActiveSuperAdmin(req) {
  return activeRole(req) === 'super_admin';
}

// Whether a signed-in session user may use the app.
function isUserAllowed(sessionUser) {
  if (!sessionUser?.email) return false;
  return isDomainAllowed(sessionUser.email);
}

// ---------------------------------------------------------------------------
// Orgs
// ---------------------------------------------------------------------------
function getOrgs() {
  return readJson(ORGS_FILE, { orgs: [] }).orgs || [];
}

function saveOrgs(orgs) {
  writeFileSync(ORGS_FILE, JSON.stringify({ orgs }, null, 2));
}

// Claim any unclaimed org whose domain matches this email, making the signer-in
// its admin. Called on a real sign-in only (the OAuth callback) — not on every
// /auth/user session check, so the creator doesn't claim their own org simply by
// having the page open when it is created.
// Returns the orgs claimed, for logging.
function claimOrgsOnLogin(email) {
  const domain = email?.split('@')[1]?.toLowerCase();
  if (!domain) return [];

  const orgs = getOrgs();
  const now = new Date().toISOString();
  const claimed = [];
  for (const org of orgs) {
    if (org.domain === domain && !org.adminEmail) {
      org.adminEmail = email.toLowerCase();
      org.adminClaimedAt = now;
      org.updatedAt = now;
      claimed.push(org.name);
    }
  }
  if (claimed.length) saveOrgs(orgs);
  return claimed;
}

// Whether this user administers the org: its claimed admin, its creator, or a
// platform admin.
function canManageOrg(req, org) {
  const email = req.user?.email?.toLowerCase();
  return org.adminEmail === email || org.createdBy === email || isActiveAdmin(req);
}

// Orgs this user is the claimed admin of.
function orgsAdministeredBy(email) {
  const e = email?.toLowerCase();
  return e ? getOrgs().filter(o => o.adminEmail === e) : [];
}

// Email domains whose users an org admin may manage.
function administeredDomains(email) {
  return [...new Set(orgsAdministeredBy(email).map(o => o.domain).filter(Boolean))];
}

// Platform admins manage everyone; an org admin manages users on their org's
// email domain.
function canManageUsers(req) {
  return isActiveAdmin(req) || administeredDomains(req.user?.email).length > 0;
}

function canManageUser(req, targetEmail) {
  if (isActiveAdmin(req)) return true;
  const domain = targetEmail?.split('@')[1]?.toLowerCase();
  return !!domain && administeredDomains(req.user?.email).includes(domain);
}

// Which Anthropic key a user's model calls should run on: their organization's,
// when an admin of it has provided one, otherwise the server-wide key from .env.
// The org is matched on the user's email domain.
function anthropicKeyFor(email) {
  const domain = email?.split('@')[1]?.toLowerCase();
  if (domain) {
    const org = getOrgs().find(o => o.domain === domain && o.anthropicKey);
    if (org) {
      const key = decryptSecret(org.anthropicKey);
      if (key) return { key, source: 'org', orgName: org.name };
      console.error(`[orgs] could not decrypt the API key for ${org.name} — was the server secret changed?`);
    }
  }
  if (process.env.ANTHROPIC_API_KEY) return { key: process.env.ANTHROPIC_API_KEY, source: 'server' };
  return { key: null, source: null };
}

// Orgs go to the client without the sealed key — only whether one is set, and a
// masked hint so an admin can recognise which key it is.
function publicOrg(org) {
  const { anthropicKey, anthropicKeyHint, ...rest } = org;
  return {
    ...rest,
    hasAnthropicKey: !!anthropicKey,
    anthropicKeyHint: anthropicKey ? anthropicKeyHint || '••••' : null,
  };
}

// Avoma and Gong credentials are personal: each user connects their own on
// the Settings page. Sealed at rest, never sent to a browser.
function recordingCredsFor(email) {
  const user = findUser(email);
  let avoma = null;
  if (user?.avoma?.apiKey) {
    const apiKey = decryptSecret(user.avoma.apiKey);
    if (apiKey) avoma = { apiKey };
  }
  let gong = null;
  if (user?.gong?.accessKey) {
    const accessKey = decryptSecret(user.gong.accessKey);
    const secretKey = decryptSecret(user.gong.secretKey);
    if (accessKey && secretKey) gong = { accessKey, secretKey };
  }
  let zoom = null;
  if (user?.zoom?.clientId) {
    const accountId = decryptSecret(user.zoom.accountId);
    const clientId = decryptSecret(user.zoom.clientId);
    const clientSecret = decryptSecret(user.zoom.clientSecret);
    if (accountId && clientId && clientSecret) {
      zoom = { accountId, clientId, clientSecret, userEmail: user.zoom.userEmail || email.toLowerCase() };
    }
  }
  return { avoma, gong, zoom };
}

// What Settings shows about a connection: whether it's there, and a hint.
function integrationStatus(entry) {
  return entry?.apiKey || entry?.accessKey || entry?.clientId
    ? {
        connected: true,
        hint: entry.hint || '••••',
        setAt: entry.setAt || null,
        ...(entry.userEmail ? { userEmail: entry.userEmail } : {}),
      }
    : { connected: false };
}

// A URL-safe slug derived from the org name, e.g. "Acme Corp." -> "acme-corp".
function slugify(name) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------------------
// Event types and bookings
// ---------------------------------------------------------------------------
function getEventTypes() {
  return readJson(EVENT_TYPES_FILE, { eventTypes: [] }).eventTypes || [];
}

function saveEventTypes(eventTypes) {
  writeFileSync(EVENT_TYPES_FILE, JSON.stringify({ eventTypes }, null, 2));
}

// Stored in priority order: an entry takes the first type whose rules match.
function getCommitmentTypes(ownerEmail) {
  const all = readJson(COMMITMENT_TYPES_FILE, { commitmentTypes: [] }).commitmentTypes || [];
  return ownerEmail ? all.filter(t => t.ownerEmail === ownerEmail.toLowerCase()).map(withCondition) : all;
}

// `description` is what the owner wrote in plain English (a type from before
// rules keeps its old condition there). `mode` is "rules" or "ai" — whether the
// rules or a model reading the description decides. `condition` is the
// plain-English meaning handed to the slot review and the assistant.
function withCondition(t) {
  const rules = t.rules || [];
  const mode = t.mode === 'ai' ? 'ai' : 'rules';
  const description = t.description ?? t.condition ?? '';
  return {
    ...t,
    rules,
    mode,
    description,
    condition: mode === 'ai' || !rules.length ? description : describeRules(rules),
  };
}

// AI verdicts for any "let AI decide" types, as the shared classifier wants them.
async function aiContext(ownerEmail, events, timezone, commitmentTypes) {
  if (!commitmentTypes.some(t => t.mode === 'ai')) return { aiMatches: new Map(), errors: [] };
  const key = anthropicKeyFor(ownerEmail);
  const { matches, errors } = await aiMatchesForTypes(commitmentTypes, events, {
    timezone,
    apiKey: key.key,
    email: ownerEmail,
    keySource: key.source,
  });
  return { aiMatches: matches, errors };
}

// Label calendar entries with commitment types: rules instantly, AI-decided
// types from cached verdicts plus a model call for anything new.
async function labelEvents(ownerEmail, events, timezone, commitmentTypes = getCommitmentTypes(ownerEmail)) {
  const tz = timezone || ownerTimezone(ownerEmail);
  const { aiMatches: ai } = await aiContext(ownerEmail, events, tz, commitmentTypes);
  return assignmentsFor(events, commitmentTypes, { timezone: tz, ownerEmail, aiMatches: ai });
}

function saveCommitmentTypes(commitmentTypes) {
  writeFileSync(COMMITMENT_TYPES_FILE, JSON.stringify({ commitmentTypes }, null, 2));
}

// Colours are picked from a fixed palette so the calendar stays legible.
const COMMITMENT_COLORS = [
  '#2563eb', '#db2777', '#dc2626', '#ea580c', '#ca8a04',
  '#0d9488', '#0891b2', '#4b5563',
  // Four greens and four purples, dark to light, for related types.
  '#14532d', '#16a34a', '#4ade80', '#86efac',
  '#4c1d95', '#7c3aed', '#a78bfa', '#c4b5fd',
];

function getBookings() {
  return readJson(BOOKINGS_FILE, { bookings: [] }).bookings || [];
}

function saveBookings(bookings) {
  writeFileSync(BOOKINGS_FILE, JSON.stringify({ bookings }, null, 2));
}

// Per-booking secret in the cancel/reschedule links. Longer than the page slug
// because it authorizes changes to someone's meeting.
function generateManageToken() {
  return randomBytes(24).toString('base64url');
}

function cancelUrl(token) {
  return `${PUBLIC_URL}/cancel/${token}`;
}

function rescheduleUrl(token) {
  return `${PUBLIC_URL}/reschedule/${token}`;
}

// The invite body the guest and host both see in the calendar event.
function eventDescription({ eventTypeName, name, email, notes, manageToken, zoomText }) {
  return [
    zoomText ? `${zoomText}\n` : '',
    `${eventTypeName} booked via Calby by ${name} <${email}>.`,
    notes ? `\nNotes:\n${notes}` : '',
    '\nNeed to change this meeting?',
    `Reschedule: ${rescheduleUrl(manageToken)}`,
    `Cancel: ${cancelUrl(manageToken)}`,
  ].filter(Boolean).join('\n');
}

// Event types carry an internal name (what the owner calls it) and an external
// name (what guests see). Older records predate the split, so fall back.
function externalNameOf(eventType) {
  return eventType.externalName?.trim() || eventType.name;
}

// The public part of a booking URL: 16 random characters, unguessable, and the
// only thing standing between a stranger and the page — so it comes from a CSPRNG.
function generatePublicSlug() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789ACDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

// Colleagues whose calendars an event type may also be checked against:
// everyone else on the owner's email domain who has signed in to Calby, plus
// people on that domain the owner has had meetings with. Only free/busy is
// ever read from them — never their event titles.
function colleaguesFor(email) {
  const domain = email?.toLowerCase().split('@')[1];
  if (!domain) return [];
  return getUsers()
    .filter(u => u.email !== email.toLowerCase() && u.domain === domain)
    .map(u => ({
      email: u.email,
      name: u.name || u.email,
      picture: u.picture || null,
      calendarConnected: !!u.calendar?.refreshToken,
    }));
}

// People on the owner's domain seen in their calendar (organisers and
// attendees) over the last few months — the directory the colleague search
// draws from. Read once an hour per owner.
const calendarPeople = new Map();
const CALENDAR_PEOPLE_TTL = 60 * 60 * 1000;
async function calendarPeopleFor(email) {
  const key = email.toLowerCase();
  const cached = calendarPeople.get(key);
  if (cached && Date.now() - cached.fetchedAt < CALENDAR_PEOPLE_TTL) return cached.people;
  const calendar = calendarFor(key);
  if (!calendar?.refreshToken) return [];
  const domain = key.split('@')[1];
  const token = await accessTokenFor(key, calendar.refreshToken);
  const now = Date.now();
  const events = await fetchEvents(token, new Date(now - 120 * 86400_000), new Date(now + 30 * 86400_000));
  const people = new Map();
  for (const e of events) {
    for (const p of [e.organizer, ...e.attendees]) {
      const addr = p?.email?.toLowerCase();
      if (!addr || addr === key || addr.split('@')[1] !== domain) continue;
      // Resource calendars (rooms) and groups aren't people.
      if (addr.includes('resource.calendar.google.com')) continue;
      const known = people.get(addr);
      if (!known || (!known.name && p.name)) people.set(addr, { email: addr, name: p.name || '' });
    }
  }
  const list = [...people.values()];
  calendarPeople.set(key, { fetchedAt: Date.now(), people: list });
  return list;
}

// Everyone the colleague search can suggest, Calby users first.
async function colleagueDirectoryFor(email) {
  const byEmail = new Map(colleaguesFor(email).map(c => [c.email, c]));
  try {
    for (const p of await calendarPeopleFor(email)) {
      if (!byEmail.has(p.email)) {
        byEmail.set(p.email, { email: p.email, name: p.name || p.email, picture: null, calendarConnected: false });
      }
    }
  } catch (err) {
    console.error(`[colleagues] calendar people for ${email} failed:`, err.message);
  }
  return [...byEmail.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Keep only well-formed addresses on the owner's own domain (not the owner).
function ownColleagueEmails(email, emails) {
  if (!Array.isArray(emails)) return [];
  const me = email.toLowerCase();
  const domain = me.split('@')[1];
  return [...new Set(
    emails
      .map(e => String(e).trim().toLowerCase())
      .filter(e => /^[^\s@]+@[^\s@]+$/.test(e) && e !== me && e.split('@')[1] === domain)
  )];
}

// Keep only ids that are actually this owner's commitment types.
function ownCommitmentTypeIds(email, ids) {
  if (!Array.isArray(ids)) return [];
  const mine = new Set(getCommitmentTypes(email).map(t => t.id));
  return [...new Set(ids.filter(id => mine.has(id)))];
}

// Validate and normalise a list of organizers (email + weight).
// Organizers must be well-formed email addresses; weight is clamped to [1, 100].
function cleanOrganizers(organizers) {
  if (!Array.isArray(organizers)) return [];
  return organizers
    .filter(o => o && /^[^\s@]+@[^\s@]+$/.test(String(o.email || '').trim()))
    .map(o => ({ email: String(o.email).trim().toLowerCase(), weight: Math.max(1, Math.min(100, Number(o.weight) || 1)) }))
    .filter((o, i, arr) => arr.findIndex(x => x.email === o.email) === i);
}

// Validate a plain list of CC email addresses.
function cleanCcEmails(emails) {
  if (!Array.isArray(emails)) return [];
  return [...new Set(
    emails.map(e => String(e || '').trim().toLowerCase()).filter(e => /^[^\s@]+@[^\s@]+$/.test(e))
  )];
}

// Pick the best organizer from eventType.organizers for a new booking.
// Selects the available organizer whose actual booking share is furthest below
// their target share (i.e. weighted least-loaded).
function pickOrganizer(eventType, startIso, perOrganizerDays) {
  const organizers = eventType.organizers || [];
  if (!organizers.length) return null;
  const available = organizers.filter(o => slotIsAvailable(startIso, perOrganizerDays[o.email] || []));
  if (!available.length) return null;
  const bookings = getBookings().filter(b => b.eventTypeId === eventType.id && b.status !== 'cancelled');
  const totalWeight = organizers.reduce((s, o) => s + o.weight, 0);
  const totalBookings = bookings.length;
  let best = available[0];
  let bestScore = -Infinity;
  for (const org of available) {
    const orgCount = bookings.filter(b => b.organizerEmail === org.email).length;
    const targetRatio = org.weight / totalWeight;
    const actualRatio = totalBookings > 0 ? orgCount / totalBookings : 0;
    const score = targetRatio - actualRatio;
    if (score > bestScore) { bestScore = score; best = org; }
  }
  return best.email;
}

// Which meeting length to use: the requested one when it is on offer, the
// event type's default otherwise. Returns null for an unsupported request.
function resolveDuration(eventType, requested) {
  const options = eventType.rules.durationOptions?.length
    ? eventType.rules.durationOptions
    : [eventType.rules.durationMinutes];
  if (requested === undefined || requested === null || requested === '') {
    return eventType.rules.durationMinutes;
  }
  const wanted = Number(requested);
  return options.includes(wanted) ? wanted : null;
}

// What a booking page may see. Never leaks the owner's guidance or email.
function publicEventType(eventType, ownerName, durationMinutes) {
  return {
    name: externalNameOf(eventType),
    description: eventType.description || '',
    ownerName,
    durationMinutes: durationMinutes || eventType.rules.durationMinutes,
    // The event type's own default, whatever length was asked for.
    defaultDurationMinutes: eventType.rules.durationMinutes,
    durationOptions: eventType.rules.durationOptions?.length
      ? eventType.rules.durationOptions
      : [eventType.rules.durationMinutes],
    timezone: eventType.rules.timezone,
    availabilitySummary: eventType.rules.summary || '',
    location: eventType.meetingLocation === 'zoom' ? 'zoom' : null,
  };
}

// Where an event type's meetings happen: "zoom" makes a Zoom meeting per booking.
const MEETING_LOCATIONS = ['none', 'zoom'];

// Zoom needs the owner's Zoom credentials (Settings), so choosing it without
// them is refused up front rather than discovered at booking time.
function meetingLocationFor(email, value, current = 'none') {
  if (value === undefined) return current;
  if (!MEETING_LOCATIONS.includes(value)) return current;
  if (value === 'zoom' && !recordingCredsFor(email).zoom) {
    const err = new Error('Connect Zoom on the Settings page first — Calby uses it to create the meeting for each booking.');
    err.status = 400;
    throw err;
  }
  return value;
}

// The calendar credentials stored on a user record, if they connected one.
function calendarFor(email) {
  return findUser(email)?.calendar || null;
}

function saveCalendarFor(email, calendar) {
  const users = getUsers();
  const index = users.findIndex(u => u.email === email.toLowerCase());
  if (index < 0) return;
  users[index] = { ...users[index], calendar };
  saveUsers(users);
}

// ---------------------------------------------------------------------------
// Calendar snapshots — a short-lived copy of what Google returned, so the
// owner's preview can be recalculated (new guidance, another meeting length)
// without reading the calendar again. Only the owner's own preview and
// explanations use it; public booking pages and bookings always read live, so
// a cached copy can never hand out a slot that has since been taken.
// ---------------------------------------------------------------------------
const calendarSnapshots = new Map();
// The preview page re-reads every 5 minutes; this is the outer limit.
const SNAPSHOT_TTL = 10 * 60 * 1000;

/**
 * Busy intervals (and, with withEvents, the entries) for [from, to), from the
 * cache when a fresh-enough copy covers that window, otherwise from Google.
 */
async function calendarSnapshot(email, refreshToken, from, to, { withEvents = true, fresh = false } = {}) {
  const key = email.toLowerCase();
  const cached = calendarSnapshots.get(key);
  const usable = !fresh && cached &&
    Date.now() - cached.fetchedAt < SNAPSHOT_TTL &&
    cached.from <= from && cached.to >= to &&
    (!withEvents || cached.events);
  if (usable) {
    return {
      fromCache: true,
      fetchedAt: cached.fetchedAt,
      busy: cached.busy.filter(b => b.end > from && b.start < to),
      events: withEvents
        ? cached.events.filter(e => new Date(e.end) > from && new Date(e.start) < to)
        : null,
    };
  }
  // Windows run from "now", so each later request ends a little later. Reading
  // a day past the end keeps this copy covering them for its whole lifetime.
  const readTo = new Date(to.getTime() + 86400_000);
  const token = await accessTokenFor(email, refreshToken);
  const [busy, events] = await Promise.all([
    fetchBusy(token, from, readTo),
    withEvents ? fetchEvents(token, from, readTo) : Promise.resolve(null),
  ]);
  const fetchedAt = Date.now();
  calendarSnapshots.set(key, { fetchedAt, from, to: readTo, busy, events });
  return {
    fromCache: false,
    fetchedAt,
    busy: busy.filter(b => b.end > from && b.start < to),
    events: events ? events.filter(e => new Date(e.end) > from && new Date(e.start) < to) : null,
  };
}

// Colleagues' free/busy as the owner sees it, kept as long as a calendar
// snapshot so a page of slots doesn't re-ask Google on every load.
const ownerViewCache = new Map();
async function colleagueBusyViaOwner(ownerEmail, token, emails, from, to, { cached }) {
  const out = new Map();
  const missing = [];
  for (const email of emails) {
    const hit = ownerViewCache.get(`${ownerEmail.toLowerCase()}|${email}`);
    if (cached && hit && Date.now() - hit.fetchedAt < SNAPSHOT_TTL && hit.from <= from && hit.to >= to) {
      out.set(email, hit.result.error
        ? hit.result
        : { busy: hit.result.busy.filter(b => b.end > from && b.start < to) });
    } else {
      missing.push(email);
    }
  }
  if (missing.length) {
    const readTo = new Date(to.getTime() + 86400_000);
    const fresh = await fetchBusyFor(token, missing, from, readTo);
    const fetchedAt = Date.now();
    for (const [email, result] of fresh) {
      ownerViewCache.set(`${ownerEmail.toLowerCase()}|${email}`, { fetchedAt, from, to: readTo, result });
      out.set(email, result.error ? result : { busy: result.busy.filter(b => b.end > from && b.start < to) });
    }
  }
  return out;
}

const clockTime = ms => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// The model's reading of a piece of guidance, remembered so previewing a draft
// and then saving it costs one reading, not two.
const interpretations = new Map();
const INTERPRETATIONS_MAX = 200;

async function interpretGuidanceCached(guidance, { timezone, email }) {
  const key = fingerprintOf({ guidance, timezone });
  const hit = interpretations.get(key);
  if (hit) return hit;
  const apiKey = anthropicKeyFor(email);
  const result = await interpretGuidance(guidance, {
    timezone,
    apiKey: apiKey.key,
    email,
    keySource: apiKey.source,
  });
  // Only keep model readings: a text fallback (no key, or a failed call)
  // should be retried next time.
  if (result.source === 'claude') {
    if (interpretations.size >= INTERPRETATIONS_MAX) {
      interpretations.delete(interpretations.keys().next().value);
    }
    interpretations.set(key, result);
  }
  return result;
}

// Busy time + open slots for one event type. Shared by the owner's preview and
// the public booking page.
// `review` controls the commitment-aware pass over the candidate slots:
//   'compute' — run it (and cache the result). Used by the owner's own preview.
//   'cached'  — apply a cached review if one exists, never call the model.
// Public booking pages use 'cached' so a stranger loading a link can never
// trigger a model call, and the page stays fast.
async function availabilityFor(
  eventType,
  {
    ignoreBookingId = null,
    durationMinutes = null,
    review = 'cached',
    progress = () => {},
    // 'live' (default) reads Google every time; 'use' takes a recent snapshot
    // when there is one; 'refresh' reads Google and updates the snapshot.
    calendarCache = 'live',
  } = {}
) {
  const calendar = calendarFor(eventType.ownerEmail);
  if (!calendar?.refreshToken) {
    const err = new Error('The owner has not connected a calendar yet.');
    err.status = 409;
    throw err;
  }

  const now = new Date();
  const horizonEnd = new Date(now.getTime() + eventType.rules.horizonWeeks * 7 * 86400_000);
  const weeks = eventType.rules.horizonWeeks;
  const useSnapshot = calendarCache !== 'live';
  const token = await accessTokenFor(eventType.ownerEmail, calendar.refreshToken);
  let busy;
  let snapshotEvents = null;
  let calendarFetchedAt = Date.now();
  if (useSnapshot) {
    const snap = await calendarSnapshot(eventType.ownerEmail, calendar.refreshToken, now, horizonEnd, {
      fresh: calendarCache === 'refresh',
    });
    progress(snap.fromCache
      ? `Using your calendar as read at ${clockTime(snap.fetchedAt)} (cached — Refresh to re-read it)`
      : `Read your calendar for the next ${weeks} week${weeks === 1 ? '' : 's'} from Google`);
    busy = snap.busy;
    snapshotEvents = snap.events;
    calendarFetchedAt = snap.fetchedAt;
  } else {
    progress(`Reading your free/busy time for the next ${weeks} week${weeks === 1 ? '' : 's'}`);
    busy = await fetchBusy(token, now, horizonEnd);
  }

  // Bookings we made are already on the calendar, but freeBusy can lag a moment;
  // excluding them explicitly avoids handing out the same slot twice.
  const takenStarts = getBookings()
    .filter(b => b.eventTypeId === eventType.id && b.status !== 'cancelled' && b.id !== ignoreBookingId)
    .map(b => b.start);

  // Colleagues this event type also books for. Only busy intervals come back,
  // never titles or attendees. A colleague who connected their own calendar to
  // Calby is read with their credentials (all of it); anyone else on the domain
  // is read with the owner's token — the free/busy Google Calendar would show
  // the owner for them anyway.
  const colleagueEmails = eventType.colleagueEmails || [];
  const colleagueCount = colleagueEmails.length;
  if (colleagueCount) {
    progress(`Checking ${colleagueCount} colleague${colleagueCount === 1 ? '\'s' : 's\''} calendar${colleagueCount === 1 ? '' : 's'}`);
  }
  const viaOwner = colleagueEmails.filter(e => !findUser(e)?.calendar?.refreshToken);
  let ownerView = new Map();
  if (viaOwner.length) {
    try {
      ownerView = await colleagueBusyViaOwner(eventType.ownerEmail, token, viaOwner, now, horizonEnd, {
        cached: useSnapshot && calendarCache !== 'refresh',
      });
    } catch (err) {
      console.error(`[availability] colleague free/busy via ${eventType.ownerEmail} failed:`, err.message);
      ownerView = new Map(viaOwner.map(e => [e, { error: err.message }]));
    }
  }
  const colleagues = await Promise.all(
    colleagueEmails.map(async colleagueEmail => {
      const user = findUser(colleagueEmail);
      const base = { email: colleagueEmail, name: user?.name || colleagueEmail, busy: [] };
      if (!user?.calendar?.refreshToken) {
        const seen = ownerView.get(colleagueEmail) || { error: 'not read' };
        return seen.error ? { ...base, error: seen.error } : { ...base, busy: seen.busy };
      }
      try {
        if (useSnapshot) {
          const snap = await calendarSnapshot(colleagueEmail, user.calendar.refreshToken, now, horizonEnd, {
            withEvents: false,
            fresh: calendarCache === 'refresh',
          });
          return { ...base, busy: snap.busy };
        }
        const colleagueToken = await accessTokenFor(colleagueEmail, user.calendar.refreshToken);
        return { ...base, busy: await fetchBusy(colleagueToken, now, horizonEnd) };
      } catch (err) {
        console.error(`[availability] colleague ${colleagueEmail} busy fetch failed:`, err.message);
        return { ...base, error: err.message };
      }
    })
  );

  const apiKey = anthropicKeyFor(eventType.ownerEmail).key;
  const bookOver = eventType.bookOverCommitmentTypeIds || [];
  const commitmentTypes = getCommitmentTypes(eventType.ownerEmail);

  // Events are needed to know which commitments may be booked over, and to give
  // the slot review something to reason about.
  let events = [];
  let assignments = new Map();
  if (snapshotEvents || bookOver.length || apiKey) {
    if (snapshotEvents) {
      events = snapshotEvents;
    } else {
      progress('Fetching your calendar entries');
      events = await fetchEvents(token, now, horizonEnd);
    }
    assignments = await labelEvents(eventType.ownerEmail, events, eventType.rules.timezone, commitmentTypes);
  }

  // One decision function: the generator diagnoses every candidate, and keeps
  // the ones with no reasons against them.
  const slotInputs = {
    calendarFetchedAt,
    rules: eventType.rules,
    busy,
    now,
    takenStarts,
    durationMinutes,
    events,
    assignments,
    commitmentTypes,
    bookOver,
    colleagues,
  };
  progress(events.length
    ? `Working out open slots around ${events.length} calendar entries`
    : 'Working out open slots from your free/busy time');
  let { days, diagnoses } = generateSlots(slotInputs);
  const context = { ...slotInputs, diagnoses };
  if (!apiKey || !days.length) {
    return { days, token, reviewNote: null, drops: [], ...context };
  }

  // Same inputs, same answer — so the whole thing is cached under one key that
  // covers the guidance, the slots on offer, and the classified commitments.
  const cacheKey = fingerprintOf({
    guidance: eventType.guidance,
    rules: eventType.rules,
    bookOver,
    duration: durationMinutes || eventType.rules.durationMinutes,
    slots: days.flatMap(d => d.slots.map(s => s.start)),
    events: events.map(e => `${e.id}:${e.start}:${e.end}:${e.summary}:${assignments.get(e.id) || ''}`),
    types: commitmentTypes.map(t => `${t.id}:${t.condition}`),
    colleagues: colleagues.map(c =>
      `${c.email}:${c.error || c.busy.map(b => `${b.start.toISOString()}-${b.end.toISOString()}`).join(',')}`
    ),
  });

  // Re-run the generator with the review's drops folded in, so a dropped slot
  // is closed by the same code that opens the others and carries its reason.
  const withDrops = (drops) => {
    const regenerated = generateSlots({ ...slotInputs, drops });
    return { days: regenerated.days, diagnoses: regenerated.diagnoses, drops };
  };

  const cached = cachedSlotReview(cacheKey);
  if (cached) {
    const applied = withDrops(cached.drops);
    return {
      days: applied.days,
      token,
      reviewNote: cached.note,
      drops: applied.drops,
      ...context,
      diagnoses: applied.diagnoses,
    };
  }
  if (review !== 'compute') return { days, token, reviewNote: null, drops: [], ...context };

  const candidateCount = days.reduce((n, d) => n + d.slots.length, 0);
  progress(`Reviewing ${candidateCount} candidate slots against your commitments (AI)`);
  const result = await reviewSlots({
    guidance: eventType.guidance,
    rules: eventType.rules,
    days,
    events,
    commitmentTypes,
    assignments,
    apiKey,
    email: eventType.ownerEmail,
  });
  if (result.reviewed) {
    cacheSlotReview(cacheKey, { drops: result.drops, note: result.note });
  }
  const applied = withDrops(result.drops);
  return {
    days: applied.days,
    token,
    reviewNote: result.note,
    drops: applied.drops,
    ...context,
    diagnoses: applied.diagnoses,
  };
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------
app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:5178',
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'calby-secret-change-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    // 'lax' (not 'strict') so the session cookie is sent on the top-level
    // redirect back from Google's OAuth screen; 'strict' would drop it and
    // bounce the user back to the login page after sign-in.
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  },
}));
app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

passport.use(new GoogleStrategy({
  clientID: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackURL: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:3002/auth/google/callback',
}, (accessToken, refreshToken, profile, done) => {
  const email = profile.emails?.[0]?.value?.toLowerCase();
  const user = {
    id: profile.id,
    email,
    name: profile.displayName,
    picture: profile.photos?.[0]?.value,
    domain: email?.split('@')[1]?.toLowerCase(),
  };
  return done(null, user);
}));

// ---------------------------------------------------------------------------
// Auth routes
// ---------------------------------------------------------------------------
app.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/auth/failure' }),
  (req, res) => {
    // A genuine sign-in: hand this user any unclaimed org on their domain.
    if (isUserAllowed(req.user)) {
      const claimed = claimOrgsOnLogin(req.user.email);
      if (claimed.length) {
        console.log(`${req.user.email} is now admin of: ${claimed.join(', ')}`);
      }
    }
    // A URL the browser has never seen, so it can't serve a stale cached copy
    // of the app (one whose scripts a later deploy has removed) and hang.
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5178';
    res.redirect(`${clientUrl}/?signed_in=${Date.now()}`);
  }
);

app.get('/auth/failure', (req, res) => {
  const clientUrl = process.env.CLIENT_URL || 'http://localhost:5178';
  res.redirect(`${clientUrl}/login?error=auth_failed`);
});

app.get('/auth/logout', (req, res) => {
  req.logout((err) => {
    if (err) return res.status(500).json({ error: 'Logout failed' });
    res.json({ success: true });
  });
});

app.get('/auth/user', (req, res) => {
  if (!req.user) {
    return res.json({ authenticated: false });
  }

  const allowed = isUserAllowed(req.user);
  let storedUser = null;
  if (allowed) {
    storedUser = upsertUser({
      email: req.user.email,
      name: req.user.name,
      picture: req.user.picture,
      domain: req.user.domain,
    });
  }

  const actualRole = effectiveRole(req.user.email);
  const roles = allowed ? availableRoles(req.user.email) : ['user'];
  const role = allowed ? activeRole(req) : actualRole;
  res.json({
    authenticated: true,
    allowed,
    user: {
      ...req.user,
      name: storedUser?.name || req.user.name,
      role,
    },
    role,
    actualRole,
    availableRoles: roles,
    // The frontend shows the role picker while this is true.
    needsRoleChoice: allowed && roles.length > 1 && !req.session.activeRole,
    isAdmin: role === 'admin' || role === 'super_admin',
    isSuperAdmin: role === 'super_admin',
    // Org admins can manage users on their org's domain without being platform
    // admins, so the frontend needs this separately from isAdmin.
    canManageUsers: allowed && canManageUsers(req),
    // Where this user's model calls get their API key: their org, the server, or nowhere.
    aiKeySource: allowed ? anthropicKeyFor(req.user.email).source : null,
    orgAdminOf: allowed ? orgsAdministeredBy(req.user.email).map(o => o.name) : [],
  });
});

// Choose (or switch) the role to act as for the rest of the session.
// Lives under /api/ so it is covered by the existing nginx proxy block.
app.post('/api/session/role', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (!isUserAllowed(req.user)) return res.status(403).json({ error: 'Access not allowed' });

  const role = req.body.role;
  if (!availableRoles(req.user.email).includes(role)) {
    return res.status(400).json({ error: 'That role is not available to this account' });
  }

  req.session.activeRole = role;
  req.session.save(err => {
    if (err) return res.status(500).json({ error: 'Could not save the role selection' });
    res.json({ ok: true, role, actualRole: effectiveRole(req.user.email) });
  });
});

// ---------------------------------------------------------------------------
// Authorization middleware
// ---------------------------------------------------------------------------
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (!isUserAllowed(req.user)) return res.status(403).json({ error: 'Access not allowed' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (!isActiveAdmin(req)) return res.status(403).json({ error: 'Admin access required' });
  next();
}

function requireSuperAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (!isActiveSuperAdmin(req)) return res.status(403).json({ error: 'Super admin access required' });
  next();
}

// ---------------------------------------------------------------------------
// Orgs — any authenticated user can list and create; the creator (or an admin)
// can rename or delete.
// ---------------------------------------------------------------------------
app.get('/api/orgs', requireAuth, (req, res) => {
  const orgs = [...getOrgs()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(publicOrg);
  res.json({ orgs });
});

app.post('/api/orgs', requireAuth, (req, res) => {
  const name = req.body.name?.trim();
  const domain = req.body.domain?.toLowerCase().trim() || '';
  if (!name) return res.status(400).json({ error: 'Organization name is required' });

  const orgs = getOrgs();
  const slug = slugify(name);
  if (!slug) return res.status(400).json({ error: 'Organization name must contain letters or numbers' });
  if (orgs.some(o => o.slug === slug)) {
    return res.status(400).json({ error: 'An organization with that name already exists' });
  }

  const now = new Date().toISOString();
  const org = {
    id: generateId('org'),
    name,
    slug,
    domain,
    // Claimed by the first person with a matching email domain to sign in.
    // An org with no domain stays unclaimed; its creator still manages it.
    adminEmail: null,
    adminClaimedAt: null,
    createdBy: req.user.email,
    createdAt: now,
    updatedAt: now,
  };
  orgs.push(org);
  saveOrgs(orgs);
  res.json(publicOrg(org));
});

app.put('/api/orgs/:id', requireAuth, (req, res) => {
  const orgs = getOrgs();
  const index = orgs.findIndex(o => o.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Organization not found' });
  if (!canManageOrg(req, orgs[index])) {
    return res.status(403).json({ error: 'Only this organization\'s admin can edit it' });
  }

  const name = req.body.name?.trim() || orgs[index].name;
  const slug = slugify(name);
  if (!slug) return res.status(400).json({ error: 'Organization name must contain letters or numbers' });
  if (orgs.some((o, i) => i !== index && o.slug === slug)) {
    return res.status(400).json({ error: 'An organization with that name already exists' });
  }

  orgs[index] = {
    ...orgs[index],
    name,
    slug,
    domain: req.body.domain !== undefined ? req.body.domain.toLowerCase().trim() : orgs[index].domain,
    updatedAt: new Date().toISOString(),
  };
  saveOrgs(orgs);
  res.json(publicOrg(orgs[index]));
});

// An org admin supplies one Anthropic key for everyone on the org's domain, so
// individual users never have to hold one. Verified against the API before it
// is stored, then sealed — it is never sent back to a client.
app.put('/api/orgs/:id/anthropic-key', requireAuth, async (req, res) => {
  const orgs = getOrgs();
  const index = orgs.findIndex(o => o.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Organization not found' });
  if (!canManageOrg(req, orgs[index])) {
    return res.status(403).json({ error: 'Only this organization\'s admin can set its API key' });
  }
  if (!orgs[index].domain) {
    return res.status(400).json({
      error: 'Give this organization an email domain first — the key is shared with everyone on that domain.',
    });
  }
  if (!canSealSecrets()) {
    return res.status(500).json({ error: 'Set SESSION_SECRET on the server before storing API keys.' });
  }

  const apiKey = req.body.apiKey?.trim();
  if (!apiKey) return res.status(400).json({ error: 'Paste an Anthropic API key' });
  if (!apiKey.startsWith('sk-ant-')) {
    return res.status(400).json({ error: 'That does not look like an Anthropic API key (they start with sk-ant-).' });
  }

  // Check the key works before saving, so a typo fails here rather than later
  // for every user in the org.
  try {
    const probe = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    });
    if (probe.status === 401 || probe.status === 403) {
      return res.status(400).json({ error: 'Anthropic rejected that key. Check it and try again.' });
    }
    if (!probe.ok) {
      const detail = await probe.json().catch(() => ({}));
      return res.status(400).json({
        error: detail.error?.message || `Could not verify the key (HTTP ${probe.status}).`,
      });
    }
  } catch (err) {
    return res.status(502).json({ error: `Could not reach the Anthropic API: ${err.message}` });
  }

  const now = new Date().toISOString();
  orgs[index] = {
    ...orgs[index],
    anthropicKey: encryptSecret(apiKey),
    anthropicKeyHint: maskSecret(apiKey),
    anthropicKeySetBy: req.user.email,
    anthropicKeySetAt: now,
    updatedAt: now,
  };
  saveOrgs(orgs);
  res.json(publicOrg(orgs[index]));
});

app.delete('/api/orgs/:id/anthropic-key', requireAuth, (req, res) => {
  const orgs = getOrgs();
  const index = orgs.findIndex(o => o.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Organization not found' });
  if (!canManageOrg(req, orgs[index])) {
    return res.status(403).json({ error: 'Only this organization\'s admin can remove its API key' });
  }

  orgs[index] = {
    ...orgs[index],
    anthropicKey: null,
    anthropicKeyHint: null,
    anthropicKeySetBy: null,
    anthropicKeySetAt: null,
    updatedAt: new Date().toISOString(),
  };
  saveOrgs(orgs);
  res.json(publicOrg(orgs[index]));
});

app.delete('/api/orgs/:id', requireAuth, (req, res) => {
  const orgs = getOrgs();
  const org = orgs.find(o => o.id === req.params.id);
  if (!org) return res.status(404).json({ error: 'Organization not found' });
  if (!canManageOrg(req, org)) {
    return res.status(403).json({ error: 'Only this organization\'s admin can delete it' });
  }
  saveOrgs(orgs.filter(o => o.id !== org.id));
  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Users (admin)
// ---------------------------------------------------------------------------
// Platform admins see every user; an org admin sees only their domain's users.
app.get('/api/users', requireAuth, (req, res) => {
  if (!canManageUsers(req)) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const domains = administeredDomains(req.user.email);
  const users = getUsers()
    .filter(u => isActiveAdmin(req) || domains.includes(u.domain))
    // Stored credentials (calendar token, Avoma/Gong keys) never leave the server.
    .map(({ calendar, avoma, gong, ...u }) => ({
      ...u,
      role: effectiveRole(u.email),
      calendarConnected: !!calendar?.refreshToken,
    }));
  res.json({ users, scopedToDomains: isActiveAdmin(req) ? null : domains });
});

// Create a user ahead of their first sign-in. They still authenticate with
// Google; this pre-registers the account (and its name) so it can be listed and
// given a role before they ever log in.
app.post('/api/users', requireAuth, (req, res) => {
  const email = req.body.email?.toLowerCase().trim();
  const name = req.body.name?.trim() || '';

  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  if (!canManageUsers(req)) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  if (!canManageUser(req, email)) {
    return res.status(403).json({ error: 'You can only add users on your own organization\'s domain' });
  }
  if (findUser(email)) {
    return res.status(400).json({ error: 'That user already exists' });
  }

  const domain = email.split('@')[1];
  const users = getUsers();
  const user = {
    id: generateId('user'),
    email,
    name: name || email,
    domain,
    role: 'user',
    createdAt: new Date().toISOString(),
    createdBy: req.user.email,
    lastLoginAt: null,
  };
  users.push(user);
  saveUsers(users);

  // Sign-in is still gated by the allowed-domain list.
  res.json({ ...user, canSignIn: isDomainAllowed(email) });
});

app.delete('/api/users/:email', requireAuth, (req, res) => {
  const email = req.params.email.toLowerCase();

  if (!canManageUsers(req)) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  if (!canManageUser(req, email)) {
    return res.status(403).json({ error: 'You can only remove users on your own organization\'s domain' });
  }
  if (email === req.user.email.toLowerCase()) {
    return res.status(400).json({ error: 'You cannot remove your own account' });
  }
  if (isSuperAdmin(email)) {
    return res.status(400).json({ error: 'Super admins are managed in super-admins.json' });
  }

  const users = getUsers();
  if (!users.some(u => u.email === email)) {
    return res.status(404).json({ error: 'User not found' });
  }
  saveUsers(users.filter(u => u.email !== email));

  // Hand any org they administered back to the next matching sign-in.
  const orgs = getOrgs();
  let released = false;
  for (const org of orgs) {
    if (org.adminEmail === email) {
      org.adminEmail = null;
      org.adminClaimedAt = null;
      released = true;
    }
  }
  if (released) saveOrgs(orgs);

  res.json({ success: true, releasedOrgs: released });
});

app.put('/api/users/:email/role', requireSuperAdmin, (req, res) => {
  const email = req.params.email.toLowerCase();
  const role = req.body.role;
  if (!['user', 'admin'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }
  if (isSuperAdmin(email)) {
    return res.status(400).json({ error: 'Super admin roles are managed in super-admins.json' });
  }
  const users = getUsers();
  const index = users.findIndex(u => u.email === email);
  if (index < 0) return res.status(404).json({ error: 'User not found' });
  users[index] = { ...users[index], role };
  saveUsers(users);
  res.json(users[index]);
});

// ---------------------------------------------------------------------------
// Allowed domains (who can sign in)
// ---------------------------------------------------------------------------
app.get('/api/domains', requireAdmin, (req, res) => {
  res.json({ domains: getAllowedDomains(), alwaysAllowed: ALWAYS_ALLOWED_DOMAINS });
});

app.post('/api/domains', requireSuperAdmin, (req, res) => {
  const domain = req.body.domain?.toLowerCase().trim();
  if (!domain) return res.status(400).json({ error: 'Invalid domain' });
  const domains = getAllowedDomains();
  if (domains.includes(domain) || ALWAYS_ALLOWED_DOMAINS.includes(domain)) {
    return res.status(400).json({ error: 'Domain already allowed' });
  }
  domains.push(domain);
  saveAllowedDomains(domains);
  res.json({ domains, alwaysAllowed: ALWAYS_ALLOWED_DOMAINS });
});

app.delete('/api/domains/:domain', requireSuperAdmin, (req, res) => {
  const domains = getAllowedDomains().filter(d => d !== req.params.domain.toLowerCase());
  saveAllowedDomains(domains);
  res.json({ domains, alwaysAllowed: ALWAYS_ALLOWED_DOMAINS });
});


// ---------------------------------------------------------------------------
// Calendar connection (explicit, separate from sign-in)
// ---------------------------------------------------------------------------
app.get('/api/calendar/status', requireAuth, (req, res) => {
  const calendar = calendarFor(req.user.email);
  res.json({
    connected: !!calendar?.refreshToken,
    connectedAt: calendar?.connectedAt || null,
    scopes: CALENDAR_SCOPES,
  });
});

app.get('/api/calendar/connect', requireAuth, (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(500).json({ error: 'GOOGLE_CLIENT_ID is not configured' });
  }
  const state = generateState();
  req.session.calendarState = state;
  req.session.save(err => {
    if (err) return res.status(500).json({ error: 'Could not start the calendar connection' });
    res.redirect(consentUrl(state));
  });
});

app.get('/api/calendar/callback', async (req, res) => {
  const clientUrl = process.env.CLIENT_URL || 'http://localhost:5178';
  // Virtual assistants' Gmail consent shares this redirect URI, so no extra one
  // has to be registered with Google. The session state says which flow it is.
  if (req.session.vaConnect && req.query.state === req.session.vaConnect.state) {
    return virtualAssistantCallback(req, res);
  }
  const fail = reason => res.redirect(`${clientUrl}/event-types?calendar=${reason}`);

  if (!req.user) return fail('signin_required');
  if (!req.query.code || req.query.state !== req.session.calendarState) return fail('failed');
  delete req.session.calendarState;

  try {
    const tokens = await exchangeCode(req.query.code);
    saveCalendarFor(req.user.email, {
      refreshToken: tokens.refresh_token,
      scopes: (tokens.scope || '').split(' ').filter(Boolean),
      connectedAt: new Date().toISOString(),
    });
    forgetAccessToken(req.user.email);
    res.redirect(`${clientUrl}/event-types?calendar=connected`);
  } catch (err) {
    console.error('[calendar] connect failed:', err.message);
    fail('failed');
  }
});

app.delete('/api/calendar/connect', requireAuth, (req, res) => {
  saveCalendarFor(req.user.email, null);
  forgetAccessToken(req.user.email);
  res.json({ connected: false });
});

// ---------------------------------------------------------------------------
// Event types — a name plus plain-text guidance, which Claude turns into rules
// ---------------------------------------------------------------------------
// Who else on your domain can be added to an event type, and whether their
// calendar is connected — an event type can only check a connected one.
app.get('/api/colleagues', requireAuth, async (req, res) => {
  res.json({ colleagues: await colleagueDirectoryFor(req.user.email) });
});

app.get('/api/event-types', requireAuth, (req, res) => {
  const mine = getEventTypes()
    .filter(e => e.ownerEmail === req.user.email.toLowerCase())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ eventTypes: mine });
});

app.post('/api/event-types', requireAuth, async (req, res) => {
  const name = req.body.name?.trim();
  const guidance = req.body.guidance?.trim() || '';
  if (!name) return res.status(400).json({ error: 'A name is required' });
  if (!guidance) return res.status(400).json({ error: 'Guidance is required — describe when people may book you' });
  let meetingLocation;
  try {
    meetingLocation = meetingLocationFor(req.user.email, req.body.meetingLocation);
  } catch (err) {
    return res.status(err.status).json({ error: err.message });
  }

  const key = anthropicKeyFor(req.user.email);
  const { rules: guidedRules, source } = await interpretGuidance(guidance, {
    timezone: req.body.timezone,
    apiKey: key.key,
    email: req.user.email,
    keySource: key.source,
  });
  // Lengths picked on the form win over any the guidance mentions.
  const durations = cleanDurations(req.body.durations);
  const rules = applyDurations(guidedRules, durations);
  const now = new Date().toISOString();
  const eventTypes = getEventTypes();
  const organizerMode = req.body.organizerMode === 'multiple' ? 'multiple' : 'single';
  const eventType = {
    id: generateId('evt'),
    ownerEmail: req.user.email.toLowerCase(),
    name,
    externalName: req.body.externalName?.trim() || name,
    // Commitment types whose entries this event type may be booked over.
    bookOverCommitmentTypeIds: ownCommitmentTypeIds(req.user.email, req.body.bookOverCommitmentTypeIds),
    // Colleagues who must also be free for a slot to be offered.
    colleagueEmails: ownColleagueEmails(req.user.email, req.body.colleagueEmails),
    meetingLocation,
    description: req.body.description?.trim() || '',
    guidance,
    slug: generatePublicSlug(),
    organizerMode,
    organizers: organizerMode === 'multiple' ? cleanOrganizers(req.body.organizers) : [],
    ccEmails: cleanCcEmails(req.body.ccEmails),
    durations,
    rules,
    rulesSource: source,
    rulesUpdatedAt: now,
    active: true,
    createdAt: now,
    updatedAt: now,
  };
  eventTypes.push(eventType);
  saveEventTypes(eventTypes);
  res.json(eventType);
});

app.put('/api/event-types/:id', requireAuth, async (req, res) => {
  const eventTypes = getEventTypes();
  const index = eventTypes.findIndex(
    e => e.id === req.params.id && e.ownerEmail === req.user.email.toLowerCase()
  );
  if (index < 0) return res.status(404).json({ error: 'Event type not found' });

  const current = eventTypes[index];
  const guidance = req.body.guidance?.trim() ?? current.guidance;
  let meetingLocation;
  try {
    meetingLocation = meetingLocationFor(req.user.email, req.body.meetingLocation, current.meetingLocation || 'none');
  } catch (err) {
    return res.status(err.status).json({ error: err.message });
  }
  const now = new Date().toISOString();

  // Re-read the guidance only when it actually changed — one model call per edit.
  let { rules, rulesSource, rulesUpdatedAt } = current;
  const durations = req.body.durations !== undefined
    ? cleanDurations(req.body.durations)
    : current.durations || null;
  const durationsChanged = JSON.stringify(durations) !== JSON.stringify(current.durations || null);
  if (guidance !== current.guidance || durationsChanged) {
    // Usually already read while previewing it, so this costs nothing.
    const interpreted = await interpretGuidanceCached(guidance, {
      timezone: current.rules.timezone,
      email: req.user.email,
    });
    rules = applyDurations(interpreted.rules, durations);
    rulesSource = interpreted.source;
    rulesUpdatedAt = now;
  }

  const updatedOrganizerMode = req.body.organizerMode === 'multiple' ? 'multiple'
    : req.body.organizerMode === 'single' ? 'single'
    : (current.organizerMode || 'single');
  eventTypes[index] = {
    ...current,
    name: req.body.name?.trim() || current.name,
    externalName: req.body.externalName?.trim() || externalNameOf(current),
    bookOverCommitmentTypeIds: req.body.bookOverCommitmentTypeIds
      ? ownCommitmentTypeIds(req.user.email, req.body.bookOverCommitmentTypeIds)
      : current.bookOverCommitmentTypeIds || [],
    colleagueEmails: req.body.colleagueEmails
      ? ownColleagueEmails(req.user.email, req.body.colleagueEmails)
      : current.colleagueEmails || [],
    meetingLocation,
    description: req.body.description?.trim() ?? current.description,
    guidance,
    active: typeof req.body.active === 'boolean' ? req.body.active : current.active,
    organizerMode: updatedOrganizerMode,
    organizers: req.body.organizers !== undefined
      ? (updatedOrganizerMode === 'multiple' ? cleanOrganizers(req.body.organizers) : [])
      : (current.organizers || []),
    ccEmails: req.body.ccEmails !== undefined ? cleanCcEmails(req.body.ccEmails) : (current.ccEmails || []),
    durations,
    rules,
    rulesSource,
    rulesUpdatedAt,
    updatedAt: now,
  };
  saveEventTypes(eventTypes);
  res.json(eventTypes[index]);
});

app.delete('/api/event-types/:id', requireAuth, (req, res) => {
  const eventTypes = getEventTypes();
  const eventType = eventTypes.find(
    e => e.id === req.params.id && e.ownerEmail === req.user.email.toLowerCase()
  );
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });
  saveEventTypes(eventTypes.filter(e => e.id !== eventType.id));
  res.json({ success: true });
});

// Progress for slow requests. The client makes up an id, passes it with the
// request, and polls /api/progress/:id while it runs, so a long wait shows
// what is actually happening.
const progressTracker = new Map();
const PROGRESS_TTL = 10 * 60 * 1000;

function progressFor(req) {
  const id = typeof req.query.progress === 'string' ? req.query.progress.slice(0, 64) : null;
  if (!id) return () => {};
  for (const [key, entry] of progressTracker) {
    if (entry.updatedAt < Date.now() - PROGRESS_TTL) progressTracker.delete(key);
  }
  const entry = { ownerEmail: req.user.email.toLowerCase(), startedAt: Date.now(), steps: [], updatedAt: Date.now() };
  progressTracker.set(id, entry);
  return message => {
    const last = entry.steps[entry.steps.length - 1];
    const now = Date.now();
    // Repeated updates of one step (e.g. "3 of 40 done") replace its message.
    const sameStep = last && message.split(' — ')[0] === last.message.split(' — ')[0];
    if (sameStep) last.message = message;
    else entry.steps.push({ message, at: now });
    entry.updatedAt = now;
  };
}

app.get('/api/progress/:id', requireAuth, (req, res) => {
  const entry = progressTracker.get(req.params.id);
  if (!entry || entry.ownerEmail !== req.user.email.toLowerCase()) {
    return res.json({ steps: [], elapsedMs: 0 });
  }
  res.json({
    steps: entry.steps.map(s => ({ message: s.message, offsetMs: s.at - entry.startedAt })),
    elapsedMs: Date.now() - entry.startedAt,
  });
});

// The event type as the preview should treat it: with unsaved draft guidance
// read into rules when the owner is trying some out, otherwise as saved.
async function previewTarget(req, eventType, draftGuidance, progress = () => {}) {
  const draft = typeof draftGuidance === 'string' ? draftGuidance.trim() : '';
  if (!draft || draft === eventType.guidance) return { target: eventType, draft: false };
  if (draft.length > 10_000) {
    const err = new Error('That guidance is too long');
    err.status = 400;
    throw err;
  }
  progress('Reading your edited guidance into scheduling rules (AI)');
  const { rules, source } = await interpretGuidanceCached(draft, {
    timezone: eventType.rules.timezone,
    email: req.user.email,
  });
  return {
    target: { ...eventType, guidance: draft, rules: applyDurations(rules, eventType.durations), rulesSource: source },
    draft: true,
  };
}

function ownEventType(req) {
  return getEventTypes().find(
    e => e.id === req.params.id && e.ownerEmail === req.user.email.toLowerCase()
  );
}

// The owner's own preview: bookable slots plus the meetings already on their
// calendar, so the two can be seen side by side.
//
// The calendar comes from a short-lived snapshot, so recalculating (edited
// guidance, another meeting length) doesn't read Google again; `refresh`
// re-reads it. `guidance` previews unsaved guidance without changing the
// live booking link.
async function previewAvailability(req, res, { duration, guidance, refresh }) {
  const eventType = ownEventType(req);
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });

  const progress = progressFor(req);
  try {
    const { target, draft } = await previewTarget(req, eventType, guidance, progress);
    // A draft may offer different lengths; fall back to its default.
    const durationMinutes = resolveDuration(target, duration) || target.rules.durationMinutes;

    const availability = await availabilityFor(target, {
      durationMinutes,
      review: 'compute',
      progress,
      calendarCache: refresh ? 'refresh' : 'use',
    });
    const { days, reviewNote, drops, calendarFetchedAt } = availability;
    // Event titles are the owner's own data — this route is behind requireAuth
    // and scoped to event types they own.
    const events = availability.events || [];

    // Colour-code the calendar by commitment type.
    const commitmentTypes = getCommitmentTypes(req.user.email);
    const assignments = await labelEvents(req.user.email, events, target.rules.timezone, commitmentTypes);
    if ((availability.colleagues || []).length) progress('Reading colleagues\u2019 calendar entries');
    const colleagues = await colleagueCalendars(target, availability, { fresh: !!refresh });
    progress('Done');
    const labelled = events.map(e => ({ ...e, commitmentTypeId: assignments.get(e.id) || null }));

    res.json({
      days,
      rules: target.rules,
      guidance: target.guidance,
      // True when these slots come from unsaved guidance.
      draft,
      events: labelled,
      colleagues,
      commitmentTypes,
      durationMinutes,
      // What the commitment-aware review did to the candidate slots.
      reviewNote,
      drops,
      // When the calendar behind this was read from Google.
      calendarFetchedAt: new Date(calendarFetchedAt).toISOString(),
    });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
}

app.get('/api/event-types/:id/availability', requireAuth, (req, res) =>
  previewAvailability(req, res, { duration: req.query.duration, refresh: req.query.refresh === '1' })
);

app.post('/api/event-types/:id/availability', requireAuth, (req, res) =>
  previewAvailability(req, res, {
    duration: req.body.durationMinutes,
    guidance: req.body.guidance,
    refresh: !!req.body.refresh,
  })
);

// The first N open slots inside a business-day window — "six times in the next
// five business days", or "in 5 to 10 business days", where the window then
// starts on the fifth business day.
app.post('/api/event-types/:id/suggest-slots', requireAuth, async (req, res) => {
  const eventType = getEventTypes().find(
    e => e.id === req.params.id && e.ownerEmail === req.user.email.toLowerCase()
  );
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });

  const count = Math.min(20, Math.max(1, Number(req.body.count) || 6));
  const from = Math.min(30, Math.max(1, Number(req.body.fromBusinessDay) || 1));
  const to = Math.min(30, Math.max(from, Number(req.body.toBusinessDay) || from));
  try {
    const { target } = await previewTarget(req, eventType, req.body.guidance);
    // A draft may offer different lengths; fall back to its default.
    const durationMinutes = resolveDuration(target, req.body.durationMinutes) || target.rules.durationMinutes;
    const availability = await availabilityFor(target, {
      durationMinutes,
      review: 'cached',
      calendarCache: 'use',
    });
    const result = slotsInBusinessDays({
      days: availability.days,
      count,
      from,
      to,
      timezone: target.rules.timezone,
      now: availability.now || new Date(),
    });
    res.json({
      ...result,
      count,
      fromBusinessDay: from,
      toBusinessDay: to,
      durationMinutes,
      timezone: target.rules.timezone,
    });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Why a given time is, or isn't, offered on this event type's booking page.
app.post('/api/event-types/:id/slot-explanation', requireAuth, async (req, res) => {
  const eventType = getEventTypes().find(
    e => e.id === req.params.id && e.ownerEmail === req.user.email.toLowerCase()
  );
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });

  const start = req.body.start;
  if (!start || Number.isNaN(Date.parse(start))) {
    return res.status(400).json({ error: 'Pick a time' });
  }
  try {
    // Explain against what the preview is showing: draft guidance included.
    const { target, draft } = await previewTarget(req, eventType, req.body.guidance);
    // Edited guidance may offer different lengths; fall back to its default.
    const durationMinutes = resolveDuration(target, req.body.durationMinutes) || target.rules.durationMinutes;

    // Reuse exactly what the availability computation decided. Times on the slot
    // grid already have a verdict; anything else (a click between slots, outside
    // the window) is diagnosed with the same function.
    const availability = await availabilityFor(target, { durationMinutes, review: 'cached', calendarCache: 'use' });
    const startIso = new Date(start).toISOString();
    const diagnosis =
      availability.diagnoses?.get(startIso) ||
      diagnoseSlot({
        rules: target.rules,
        start: startIso,
        durationMinutes,
        busy: availability.busy || [],
        events: availability.events || [],
        assignments: availability.assignments || new Map(),
        commitmentTypes: availability.commitmentTypes || [],
        bookOver: target.bookOverCommitmentTypeIds || [],
        takenStarts: availability.takenStarts || [],
        drops: availability.drops || [],
        colleagues: availability.colleagues || [],
        now: availability.now || new Date(),
      });

    const key = anthropicKeyFor(req.user.email);
    const llm = { apiKey: key.key, email: req.user.email, keySource: key.source };
    const fixable = diagnosis.reasons.some(r => GUIDANCE_FIXABLE.has(r.code));
    const [explanation, proposal] = await Promise.all([
      explainSlot({ diagnosis, eventType: target, start, timezone: target.rules.timezone, ...llm }),
      suggestGuidanceFix({ diagnosis, eventType: target, start, timezone: target.rules.timezone, ...llm })
        .catch(err => {
          console.error('[slot-explanation] suggestion failed:', err.message);
          return null;
        }),
    ]);

    // Check the suggestion rather than trust it: read it into rules (cached, so
    // trying it afterwards is free) and run the same diagnosis against the
    // same calendar. The commitment-aware review would run afresh for new
    // guidance, so its old verdict is left out of the check.
    let suggestion = null;
    if (proposal) {
      const { rules: proposedRules } = await interpretGuidanceCached(proposal.guidance, {
        timezone: target.rules.timezone,
        email: req.user.email,
      });
      const rules = applyDurations(proposedRules, target.durations);
      const checkDuration = (rules.durationOptions?.length ? rules.durationOptions : [rules.durationMinutes])
        .includes(durationMinutes) ? durationMinutes : rules.durationMinutes;
      const check = diagnoseSlot({
        rules,
        start: startIso,
        durationMinutes: checkDuration,
        busy: availability.busy || [],
        events: availability.events || [],
        assignments: availability.assignments || new Map(),
        commitmentTypes: availability.commitmentTypes || [],
        bookOver: target.bookOverCommitmentTypeIds || [],
        takenStarts: availability.takenStarts || [],
        drops: [],
        colleagues: availability.colleagues || [],
        now: availability.now || new Date(),
      });
      const stillFromGuidance = check.reasons.filter(r => GUIDANCE_FIXABLE.has(r.code));
      suggestion = {
        guidance: proposal.guidance,
        change: proposal.change,
        readAs: rules.summary || '',
        // The guidance no longer stands in the way of this time.
        verified: stillFromGuidance.length === 0,
        // Whether the time would then actually be offered.
        opensSlot: check.open,
        remainingReasons: check.reasons,
      };
    }

    res.json({
      start,
      durationMinutes,
      ...diagnosis,
      explanation,
      explained: !!key.key,
      // Whether any of the reasons are down to the guidance at all.
      fixableByGuidance: fixable,
      suggestion,
      // What this was checked against.
      guidance: target.guidance,
      draft,
      readAs: target.rules.summary || '',
      calendarFetchedAt: new Date(availability.calendarFetchedAt).toISOString(),
    });
  } catch (err) {
    console.error('[slot-explanation] failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Bookings taken against the signed-in user's event types.
app.get('/api/bookings', requireAuth, (req, res) => {
  const mine = new Set(
    getEventTypes().filter(e => e.ownerEmail === req.user.email.toLowerCase()).map(e => e.id)
  );
  const bookings = getBookings()
    .filter(b => mine.has(b.eventTypeId))
    .sort((a, b) => b.start.localeCompare(a.start))
    .map(b => ({
      ...b,
      cancelUrl: b.manageToken ? cancelUrl(b.manageToken) : null,
      rescheduleUrl: b.manageToken ? rescheduleUrl(b.manageToken) : null,
    }));
  res.json({ bookings });
});

// ---------------------------------------------------------------------------
// Public booking page — no authentication, addressed only by the 16-char slug
// ---------------------------------------------------------------------------
function findBySlug(slug) {
  return getEventTypes().find(e => e.slug === slug && e.active);
}

// One-off links: a link of their own to an event type, good for one booking
// and gone two weeks after it was made, whichever comes first.
const ONE_OFF_TTL_MS = 14 * 86400_000;

function getOneOffLinks() {
  return readJson(ONE_OFF_LINKS_FILE, { links: [] }).links || [];
}

function saveOneOffLinks(links) {
  writeFileSync(ONE_OFF_LINKS_FILE, JSON.stringify({ links }, null, 2));
}

const oneOffState = link =>
  link.bookingId ? 'used' : Date.parse(link.expiresAt) <= Date.now() ? 'expired' : link.claimedAt ? 'booking' : 'open';

/** The event type behind a public slug — its own link, or a one-off one. */
function resolveSlug(slug) {
  const eventType = findBySlug(slug);
  if (eventType) return { eventType, oneOff: null };
  const link = getOneOffLinks().find(l => l.slug === slug);
  if (!link) return { error: 'This booking link is not valid.' };
  const state = oneOffState(link);
  if (state === 'used') return { error: 'This one-off link has already been used to book a meeting.' };
  if (state === 'expired') return { error: 'This one-off link has expired.' };
  const target = getEventTypes().find(e => e.id === link.eventTypeId && e.active);
  if (!target) return { error: 'This booking link is not available right now.' };
  return { eventType: target, oneOff: link };
}

// A one-off link's date range may reach past its event type's booking horizon:
// the link then offers the longer window. Its own meeting lengths, if any, are
// applied too. Returns the event type to compute
// availability with, and a filter that keeps only days inside the link's range.
const ONE_OFF_MAX_WEEKS = 52;
function oneOffWindow(eventType, oneOff) {
  // A link's own meeting lengths replace the event type's.
  if (oneOff?.durations) {
    eventType = { ...eventType, rules: applyDurations(eventType.rules, oneOff.durations) };
  }
  if (!oneOff?.rangeStart && !oneOff?.rangeEnd) return { eventType, inRange: days => days };
  let target = eventType;
  if (oneOff.rangeEnd) {
    // The end of the range's last day, in any timezone, plus a day of slack.
    const until = Date.parse(`${oneOff.rangeEnd}T00:00:00Z`) + 2 * 86400_000;
    const weeks = Math.min(ONE_OFF_MAX_WEEKS, Math.ceil((until - Date.now()) / (7 * 86400_000)));
    if (weeks > eventType.rules.horizonWeeks) {
      target = { ...eventType, rules: { ...eventType.rules, horizonWeeks: weeks } };
    }
  }
  const inRange = days => days.filter(d =>
    (!oneOff.rangeStart || d.date >= oneOff.rangeStart) &&
    (!oneOff.rangeEnd || d.date <= oneOff.rangeEnd)
  );
  return { eventType: target, inRange };
}

// Claimed while a booking is being made, so two guests can't both use it.
// A claim older than two minutes is a booking that died part-way.
function claimOneOff(id) {
  const links = getOneOffLinks();
  const link = links.find(l => l.id === id);
  if (!link || oneOffState(link) === 'used' || oneOffState(link) === 'expired') return false;
  if (link.claimedAt && Date.now() - Date.parse(link.claimedAt) < 120_000) return false;
  link.claimedAt = new Date().toISOString();
  saveOneOffLinks(links);
  return true;
}

function settleOneOff(id, bookingId) {
  const links = getOneOffLinks();
  const link = links.find(l => l.id === id);
  if (!link) return;
  delete link.claimedAt;
  if (bookingId) {
    link.bookingId = bookingId;
    link.usedAt = new Date().toISOString();
  }
  saveOneOffLinks(links);
}

const oneOffView = l => ({
  id: l.id,
  slug: l.slug,
  description: l.description || '',
  createdAt: l.createdAt,
  expiresAt: l.expiresAt,
  usedAt: l.usedAt || null,
  state: oneOffState(l) === 'booking' ? 'open' : oneOffState(l),
  rangeStart: l.rangeStart || null,
  rangeEnd: l.rangeEnd || null,
  durations: l.durations || null,
});

app.get('/api/event-types/:id/organizer-slots', requireAuth, async (req, res) => {
  const eventType = ownEventType(req);
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });

  const now = new Date();
  const end7 = new Date(now.getTime() + 7 * 86400_000).toISOString().slice(0, 10);
  const end14 = new Date(now.getTime() + 14 * 86400_000).toISOString().slice(0, 10);

  // Build the list of organizers to report on.
  const isMulti = eventType.organizerMode === 'multiple' && eventType.organizers?.length;
  const orgEmails = isMulti
    ? eventType.organizers.map(o => o.email)
    : [eventType.ownerEmail];

  const results = await Promise.all(orgEmails.map(async orgEmail => {
    const user = findUser(orgEmail);
    const name = user?.name || orgEmail;
    try {
      const syntheticEt = { ...eventType, ownerEmail: orgEmail, colleagueEmails: [] };
      const { days } = await availabilityFor(syntheticEt, { calendarCache: 'use' });
      const slots7 = days.filter(d => d.date <= end7).reduce((s, d) => s + d.slots.length, 0);
      const slots14 = days.filter(d => d.date <= end14).reduce((s, d) => s + d.slots.length, 0);
      return { email: orgEmail, name, slots7, slots14 };
    } catch (err) {
      return { email: orgEmail, name, slots7: 0, slots14: 0, error: err.message };
    }
  }));

  res.json({ organizers: results });
});

app.get('/api/event-types/:id/one-off-links', requireAuth, (req, res) => {
  const eventType = ownEventType(req);
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });
  // Expired ones linger a day so you can see they're gone, then drop off.
  const links = getOneOffLinks()
    .filter(l => l.eventTypeId === eventType.id)
    .filter(l => Date.parse(l.expiresAt) > Date.now() - 86400_000 || l.bookingId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(oneOffView);
  res.json({ links });
});

app.post('/api/event-types/:id/one-off-links', requireAuth, (req, res) => {
  const eventType = ownEventType(req);
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });
  const description = String(req.body?.description || '').trim().replace(/\s+/g, ' ');
  if (!description) return res.status(400).json({ error: 'Add a short description, so you know who the link is for.' });
  if (description.length > 120) return res.status(400).json({ error: 'Keep the description under 120 characters.' });
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const rangeStart = req.body?.rangeStart && ISO_DATE_RE.test(req.body.rangeStart) ? req.body.rangeStart : null;
  const rangeEnd = req.body?.rangeEnd && ISO_DATE_RE.test(req.body.rangeEnd) ? req.body.rangeEnd : null;
  if (rangeStart && rangeEnd && rangeStart > rangeEnd) {
    return res.status(400).json({ error: 'The start date must be before the end date.' });
  }
  // Lengths for this link only; they may differ from the event type's.
  const durations = cleanDurations(req.body?.durations);
  const now = Date.now();
  const link = {
    id: generateId('oneoff'),
    slug: generatePublicSlug(),
    description,
    eventTypeId: eventType.id,
    ownerEmail: eventType.ownerEmail,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ONE_OFF_TTL_MS).toISOString(),
    ...(rangeStart && { rangeStart }),
    ...(rangeEnd && { rangeEnd }),
    ...(durations && { durations }),
  };
  // Tidy up: drop unused links that expired over a day ago.
  const kept = getOneOffLinks().filter(l => l.bookingId || Date.parse(l.expiresAt) > now - 86400_000);
  saveOneOffLinks([...kept, link]);
  res.json({ link: oneOffView(link) });
});

app.delete('/api/event-types/:id/one-off-links/:linkId', requireAuth, (req, res) => {
  const eventType = ownEventType(req);
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });
  const links = getOneOffLinks();
  if (!links.some(l => l.id === req.params.linkId && l.eventTypeId === eventType.id)) {
    return res.status(404).json({ error: 'No such link' });
  }
  saveOneOffLinks(links.filter(l => l.id !== req.params.linkId));
  res.json({ ok: true });
});

// Colleagues' calendar entries as the owner can see them in Google Calendar —
// titles where the colleague shares event details with the owner, nothing
// where they share only free/busy. Read with the owner's own token, never the
// colleague's, and only for the owner's preview. Cached like a snapshot.
const colleagueEntriesCache = new Map();
async function colleagueEntriesAsOwnerSees(ownerEmail, token, emails, from, to, { fresh = false } = {}) {
  return Promise.all(emails.map(async email => {
    const key = `${ownerEmail.toLowerCase()}|${email}`;
    const hit = colleagueEntriesCache.get(key);
    if (!fresh && hit && Date.now() - hit.fetchedAt < SNAPSHOT_TTL && hit.from <= from && hit.to >= to) {
      return { email, events: hit.events };
    }
    let events = null;
    try {
      const all = await fetchEvents(token, from, to, { calendarId: email });
      // Only what blocks their time: not declined, not shown as free.
      events = all
        .filter(e => e.showAs !== 'free' && e.myResponse !== 'declined')
        .map(e => ({
          id: e.id,
          summary: e.summary === '(no title)' ? null : e.summary,
          start: e.start,
          end: e.end,
          allDay: e.allDay,
        }));
    } catch (err) {
      // 404/403: they share only free/busy with you — busy blocks will do.
      if (err.status !== 404 && err.status !== 403) {
        console.error(`[preview] colleague ${email} entries failed:`, err.message);
      }
    }
    colleagueEntriesCache.set(key, { fetchedAt: Date.now(), from, to, events });
    return { email, events };
  }));
}

// Each colleague an event type checks, for the owner's previews: their busy
// time (what decides the slots) and their entries where the owner can see
// them (null when they share only free/busy).
async function colleagueCalendars(eventType, availability, { fresh = false } = {}) {
  const checked = availability.colleagues || [];
  if (!checked.length) return [];
  const entries = await colleagueEntriesAsOwnerSees(
    eventType.ownerEmail,
    availability.token,
    checked.map(c => c.email),
    new Date(),
    new Date(Date.now() + eventType.rules.horizonWeeks * 7 * 86400_000),
    { fresh },
  );
  return checked.map(c => ({
    email: c.email,
    name: c.name,
    error: c.error || null,
    busy: (c.busy || []).map(b => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() })),
    events: entries.find(x => x.email === c.email)?.events ?? null,
  }));
}

// Quick preview: exactly what the public link offers (same rules, the same
// cached-review mode, never a model call), next to your own calendar entries.
// It reads the calendar from the recent snapshot, so it's fast; `refresh=1`
// re-reads Google.
app.get('/api/event-types/:id/quick-preview', requireAuth, async (req, res) => {
  const eventType = ownEventType(req);
  if (!eventType) return res.status(404).json({ error: 'Event type not found' });
  const durationMinutes = resolveDuration(eventType, req.query.duration);
  if (!durationMinutes) return res.status(400).json({ error: 'That meeting length is not offered' });
  try {
    const availability = await availabilityFor(eventType, {
      durationMinutes,
      review: 'cached',
      calendarCache: req.query.refresh === '1' ? 'refresh' : 'use',
    });
    const owner = findUser(eventType.ownerEmail);
    const assignments = availability.assignments || new Map();
    res.json({
      eventType: publicEventType(eventType, owner?.name || 'the host', durationMinutes),
      colleagues: await colleagueCalendars(eventType, availability, { fresh: req.query.refresh === '1' }),
      active: !!eventType.active,
      slug: eventType.slug,
      days: availability.days,
      // Owner-only: this route is behind requireAuth and scoped to your own event types.
      events: (availability.events || []).map(e => ({ ...e, commitmentTypeId: assignments.get(e.id) || null })),
      busy: (availability.busy || []).map(b => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() })),
      commitmentTypes: getCommitmentTypes(eventType.ownerEmail),
      calendarFetchedAt: new Date(availability.calendarFetchedAt).toISOString(),
    });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Merge days from multiple organizers: union of all slots, deduped by start time.
function mergeOrganizerDays(allDays) {
  const byDate = new Map();
  for (const days of allDays) {
    for (const day of days) {
      if (!byDate.has(day.date)) {
        byDate.set(day.date, { date: day.date, slots: [] });
      }
      const existing = byDate.get(day.date);
      const knownStarts = new Set(existing.slots.map(s => s.start));
      for (const slot of day.slots) {
        if (!knownStarts.has(slot.start)) {
          existing.slots.push(slot);
          knownStarts.add(slot.start);
        }
      }
    }
  }
  return [...byDate.values()]
    .map(d => ({ ...d, slots: d.slots.sort((a, b) => a.start.localeCompare(b.start)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

app.get('/api/book/:slug', async (req, res) => {
  const { eventType: baseEventType, oneOff, error: slugError } = resolveSlug(req.params.slug);
  if (!baseEventType) return res.status(404).json({ error: slugError });
  const { eventType, inRange } = oneOffWindow(baseEventType, oneOff);

  const durationMinutes = resolveDuration(eventType, req.query.duration);
  if (!durationMinutes) return res.status(400).json({ error: 'That meeting length is not offered' });

  const owner = findUser(eventType.ownerEmail);
  const isMulti = eventType.organizerMode === 'multiple' && eventType.organizers?.length;
  try {
    let days;
    if (isMulti) {
      const perOrg = await Promise.all(
        eventType.organizers.map(async o => {
          try {
            const { days: d } = await availabilityFor({ ...eventType, ownerEmail: o.email, colleagueEmails: [] }, { durationMinutes });
            return d;
          } catch {
            return [];
          }
        })
      );
      days = mergeOrganizerDays(perOrg);
    } else {
      ({ days } = await availabilityFor(eventType, { durationMinutes }));
    }
    days = inRange(days);
    res.json({
      eventType: publicEventType(eventType, owner?.name || 'the host', durationMinutes),
      days,
      oneOffExpiresAt: oneOff?.expiresAt || null,
    });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

app.post('/api/book/:slug', async (req, res) => {
  const { eventType: baseEventType, oneOff, error: slugError } = resolveSlug(req.params.slug);
  if (!baseEventType) return res.status(404).json({ error: slugError });
  const { eventType, inRange } = oneOffWindow(baseEventType, oneOff);

  const name = req.body.name?.trim();
  const email = req.body.email?.toLowerCase().trim();
  const notes = req.body.notes?.trim() || '';
  const start = req.body.start;

  if (!name) return res.status(400).json({ error: 'Your name is required' });
  if (!email || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'A valid email is required' });
  if (!start || Number.isNaN(Date.parse(start))) return res.status(400).json({ error: 'Pick a time slot' });

  const durationMinutes = resolveDuration(eventType, req.body.durationMinutes);
  if (!durationMinutes) return res.status(400).json({ error: 'That meeting length is not offered' });

  if (oneOff && !claimOneOff(oneOff.id)) {
    return res.status(409).json({ error: 'This one-off link is being used to book right now, or was just used.' });
  }
  let bookedId = null;
  try {
    // For multi-organizer: re-compute per-organizer availability live, pick organizer,
    // verify they are free, use their token. For single: existing behaviour.
    const isMultiOrg = eventType.organizerMode === 'multiple' && eventType.organizers?.length;
    let bookingToken, organizerEmail;
    if (isMultiOrg) {
      const perOrgDays = {};
      const perOrgTokens = {};
      await Promise.all(eventType.organizers.map(async o => {
        try {
          const result = await availabilityFor({ ...eventType, ownerEmail: o.email, colleagueEmails: [] }, { durationMinutes });
          perOrgDays[o.email] = inRange(result.days);
          perOrgTokens[o.email] = result.token;
        } catch {
          perOrgDays[o.email] = [];
        }
      }));
      // Verify at least one organizer has the slot free.
      const anyFree = eventType.organizers.some(o => slotIsAvailable(new Date(start).toISOString(), perOrgDays[o.email] || []));
      if (!anyFree) {
        return res.status(409).json({ error: 'That time was just taken. Please pick another slot.' });
      }
      organizerEmail = pickOrganizer(eventType, new Date(start).toISOString(), perOrgDays);
      if (!organizerEmail) {
        return res.status(409).json({ error: 'No organizer is available at that time.' });
      }
      bookingToken = perOrgTokens[organizerEmail];
      if (!bookingToken) {
        const orgCalendar = calendarFor(organizerEmail);
        if (!orgCalendar?.refreshToken) return res.status(409).json({ error: `Organizer ${organizerEmail} has no connected calendar.` });
        bookingToken = await accessTokenFor(organizerEmail, orgCalendar.refreshToken);
      }
    } else {
      // Re-check against the live calendar: the slot may have been taken between
      // the page loading and this submission.
      const { days, token } = await availabilityFor(eventType, { durationMinutes });
      if (!slotIsAvailable(new Date(start).toISOString(), inRange(days))) {
        return res.status(409).json({ error: 'That time was just taken. Please pick another slot.' });
      }
      bookingToken = token;
      organizerEmail = eventType.ownerEmail;
    }

    const startDate = new Date(start);
    const endDate = new Date(startDate.getTime() + durationMinutes * 60_000);
    const owner = findUser(organizerEmail);

    const manageToken = generateManageToken();
    const publicName = externalNameOf(eventType);

    // A Zoom meeting first, so its join details go out with the invite. If
    // Zoom fails the booking still stands — the guest keeps their time — and
    // the failure is recorded on the booking for the host.
    let zoom = null;
    let zoomError = null;
    if (eventType.meetingLocation === 'zoom') {
      const creds = recordingCredsFor(organizerEmail).zoom;
      if (!creds) {
        zoomError = 'Zoom is not connected on the Settings page.';
      } else {
        try {
          zoom = await zoomCreateMeeting(creds, {
            topic: `${publicName} — ${name}`,
            start: startDate,
            durationMinutes,
            timeZone: eventType.rules.timezone,
            agenda: notes,
          });
        } catch (err) {
          zoomError = err.message;
        }
      }
      if (zoomError) console.error(`[booking] Zoom meeting for ${organizerEmail} failed:`, zoomError);
    }

    const event = await createEvent(bookingToken, {
      summary: `${publicName} — ${name}`,
      description: eventDescription({
        eventTypeName: publicName,
        name,
        email,
        notes,
        manageToken,
        zoomText: zoom ? zoomInviteText(zoom) : null,
      }),
      location: zoom?.joinUrl,
      start: startDate,
      end: endDate,
      timeZone: eventType.rules.timezone,
      attendee: { email, name },
      ccEmails: eventType.ccEmails || [],
    });

    const booking = {
      id: generateId('booking'),
      manageToken,
      eventTypeId: eventType.id,
      // Internal name for the owner's list; external name for guest-facing pages.
      eventTypeName: eventType.name,
      eventTypeExternalName: publicName,
      ownerEmail: eventType.ownerEmail,
      organizerEmail,
      name,
      email,
      notes,
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      durationMinutes,
      timezone: eventType.rules.timezone,
      googleEventId: event.id || null,
      googleEventLink: event.htmlLink || null,
      ...(zoom ? { zoomMeetingId: zoom.id, zoomJoinUrl: zoom.joinUrl } : {}),
      ...(zoomError ? { zoomError } : {}),
      status: 'confirmed',
      createdAt: new Date().toISOString(),
    };
    if (oneOff) booking.oneOffLinkId = oneOff.id;
    saveBookings([...getBookings(), booking]);
    bookedId = booking.id;

    res.json({
      ok: true,
      booking: {
        start: booking.start,
        end: booking.end,
        durationMinutes,
        timezone: booking.timezone,
        name: booking.name,
        email: booking.email,
        eventTypeName: publicName,
        ownerName: owner?.name || 'the host',
        cancelUrl: cancelUrl(manageToken),
        rescheduleUrl: rescheduleUrl(manageToken),
      },
    });
  } catch (err) {
    console.error('[booking] failed:', err.message);
    res.status(err.status === 409 ? 409 : 502).json({ error: err.message });
  } finally {
    if (oneOff) settleOneOff(oneOff.id, bookedId);
  }
});


// ---------------------------------------------------------------------------
// Manage a booking from the links in the calendar invite. Authorized by the
// per-booking token in the URL — the guest has no account to sign in to.
// ---------------------------------------------------------------------------
function bookingByToken(token) {
  return getBookings().find(b => b.manageToken && b.manageToken === token);
}

function publicBooking(booking, eventType, ownerName) {
  return {
    eventTypeName:
      booking.eventTypeExternalName ||
      (eventType ? externalNameOf(eventType) : booking.eventTypeName),
    ownerName,
    name: booking.name,
    email: booking.email,
    notes: booking.notes,
    start: booking.start,
    end: booking.end,
    timezone: booking.timezone,
    durationMinutes: booking.durationMinutes || eventType?.rules.durationMinutes || null,
    status: booking.status,
  };
}

// Details for the cancel and reschedule pages. Reschedule also needs open slots.
app.get('/api/booking/:token', async (req, res) => {
  const booking = bookingByToken(req.params.token);
  if (!booking) return res.status(404).json({ error: 'This link is not valid.' });

  const eventType = getEventTypes().find(e => e.id === booking.eventTypeId);
  const owner = findUser(booking.ownerEmail);
  const payload = {
    booking: publicBooking(booking, eventType, owner?.name || 'the host'),
    days: [],
  };

  // Cancelled bookings are still viewable so the page can say so plainly.
  if (booking.status === 'cancelled' || !eventType || !eventType.active) {
    return res.json(payload);
  }

  try {
    // Ignore this booking's own slot so the current time isn't double-counted.
    const { days } = await availabilityFor(eventType, {
      ignoreBookingId: booking.id,
      // Offer alternatives at the length this meeting was booked at.
      durationMinutes: booking.durationMinutes || eventType.rules.durationMinutes,
    });
    payload.days = days;
  } catch {
    // Availability is only needed for rescheduling; cancelling still works.
  }
  res.json(payload);
});

app.post('/api/booking/:token/cancel', async (req, res) => {
  const bookings = getBookings();
  const index = bookings.findIndex(b => b.manageToken === req.params.token);
  if (index < 0) return res.status(404).json({ error: 'This link is not valid.' });

  const booking = bookings[index];
  if (booking.status === 'cancelled') {
    return res.json({ ok: true, alreadyCancelled: true });
  }

  try {
    const calendar = calendarFor(booking.ownerEmail);
    if (calendar?.refreshToken && booking.googleEventId) {
      const token = await accessTokenFor(booking.ownerEmail, calendar.refreshToken);
      await deleteEvent(token, booking.googleEventId);
    }
  } catch (err) {
    // A 404/410 means it is already gone from the calendar — still cancel ours.
    if (err.status !== 404 && err.status !== 410) {
      console.error('[booking] cancel failed:', err.message);
      return res.status(502).json({ error: err.message });
    }
  }

  // The Zoom meeting goes with it; a failure here doesn't block the cancel.
  if (booking.zoomMeetingId) {
    const creds = recordingCredsFor(booking.ownerEmail).zoom;
    if (creds) {
      await zoomDeleteMeeting(creds, booking.zoomMeetingId)
        .catch(err => console.error('[booking] Zoom delete failed:', err.message));
    }
  }

  bookings[index] = {
    ...booking,
    status: 'cancelled',
    cancelledAt: new Date().toISOString(),
    cancelledBy: 'guest',
    cancelReason: req.body?.reason?.trim() || '',
  };
  saveBookings(bookings);
  res.json({ ok: true });
});

app.post('/api/booking/:token/reschedule', async (req, res) => {
  const bookings = getBookings();
  const index = bookings.findIndex(b => b.manageToken === req.params.token);
  if (index < 0) return res.status(404).json({ error: 'This link is not valid.' });

  const booking = bookings[index];
  if (booking.status === 'cancelled') {
    return res.status(400).json({ error: 'This meeting was cancelled. Please book a new time.' });
  }

  const start = req.body.start;
  if (!start || Number.isNaN(Date.parse(start))) {
    return res.status(400).json({ error: 'Pick a new time slot' });
  }

  const eventType = getEventTypes().find(e => e.id === booking.eventTypeId);
  if (!eventType || !eventType.active) {
    return res.status(409).json({ error: 'This event type is no longer taking bookings.' });
  }

  try {
    const durationMinutes = booking.durationMinutes || eventType.rules.durationMinutes;
    const { days, token } = await availabilityFor(eventType, {
      ignoreBookingId: booking.id,
      durationMinutes,
    });
    const startIso = new Date(start).toISOString();
    if (!slotIsAvailable(startIso, days)) {
      return res.status(409).json({ error: 'That time is no longer open. Please pick another slot.' });
    }

    const startDate = new Date(startIso);
    const endDate = new Date(startDate.getTime() + durationMinutes * 60_000);

    if (booking.googleEventId) {
      await updateEventTime(token, booking.googleEventId, {
        start: startDate,
        end: endDate,
        timeZone: eventType.rules.timezone,
      });
    }
    // Same Zoom link, new time.
    if (booking.zoomMeetingId) {
      const creds = recordingCredsFor(booking.ownerEmail).zoom;
      if (creds) {
        await zoomRescheduleMeeting(creds, booking.zoomMeetingId, {
          start: startDate,
          durationMinutes,
          timeZone: eventType.rules.timezone,
        }).catch(err => console.error('[booking] Zoom reschedule failed:', err.message));
      }
    }

    bookings[index] = {
      ...booking,
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      rescheduledAt: new Date().toISOString(),
      previousStart: booking.start,
    };
    saveBookings(bookings);

    const owner = findUser(booking.ownerEmail);
    res.json({ ok: true, booking: publicBooking(bookings[index], eventType, owner?.name || 'the host') });
  } catch (err) {
    console.error('[booking] reschedule failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});


// ---------------------------------------------------------------------------
// The owner's calendar: entries in a window, labelled by commitment type, plus
// a question-answering endpoint over the same data.
// ---------------------------------------------------------------------------
// A sensible default window for browsing and for questions: last week through
// the next four.
const CALENDAR_WINDOW = { back: 7, forward: 28 };

function calendarWindow(query = {}) {
  const num = (v, fallback) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? fallback : Number(v));
  const back = Math.min(90, Math.max(0, num(query.back, CALENDAR_WINDOW.back)));
  const forward = Math.min(180, Math.max(1, num(query.forward, CALENDAR_WINDOW.forward)));
  const now = new Date();
  return {
    from: new Date(now.getTime() - back * 86400_000),
    to: new Date(now.getTime() + forward * 86400_000),
  };
}

// The timezone to read the calendar in: whichever the owner's event types use,
// else the app default.
function ownerTimezone(email) {
  const mine = getEventTypes().filter(e => e.ownerEmail === email.toLowerCase());
  return mine[0]?.rules?.timezone || 'America/Los_Angeles';
}

async function ownerEvents(req, { from, to, maxResults = 250 }) {
  const calendar = calendarFor(req.user.email);
  if (!calendar?.refreshToken) {
    const err = new Error('Connect your Google Calendar first.');
    err.status = 409;
    throw err;
  }
  const token = await accessTokenFor(req.user.email, calendar.refreshToken);
  const events = await fetchEvents(token, from, to, { maxResults });
  const commitmentTypes = getCommitmentTypes(req.user.email);
  const assignments = await labelEvents(req.user.email, events, null, commitmentTypes);
  return { events, commitmentTypes, assignments };
}

app.get('/api/calendar/events', requireAuth, async (req, res) => {
  const { from, to } = calendarWindow(req.query);
  try {
    const calendar = calendarFor(req.user.email);
    if (!calendar?.refreshToken) {
      return res.status(409).json({ error: 'Connect your Google Calendar first.' });
    }
    const token = await accessTokenFor(req.user.email, calendar.refreshToken);
    const events = await fetchEvents(token, from, to);
    const commitmentTypes = getCommitmentTypes(req.user.email);
    const timezone = ownerTimezone(req.user.email);
    const ai = await aiContext(req.user.email, events, timezone, commitmentTypes);
    const assignments = assignmentsFor(events, commitmentTypes, {
      timezone,
      ownerEmail: req.user.email,
      aiMatches: ai.aiMatches,
    });

    res.json({
      events: events.map(e => ({ ...e, commitmentTypeId: assignments.get(e.id) || null })),
      commitmentTypes,
      // For "let AI decide" types: which entries the model said match.
      aiMatches: Object.fromEntries([...ai.aiMatches].map(([id, set]) => [id, [...set]])),
      aiErrors: ai.errors,
      timezone,
      ownerEmail: req.user.email.toLowerCase(),
      from: from.toISOString(),
      to: to.toISOString(),
    });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Ask a question about the calendar. The entries are rendered into the prompt —
// the model gets titles, times, organizers, guests and responses, and nothing
// beyond the owner's own calendar.
app.post('/api/calendar/ask', requireAuth, async (req, res) => {
  const question = req.body.question?.trim();
  if (!question) return res.status(400).json({ error: 'Ask a question' });
  if (question.length > 2000) return res.status(400).json({ error: 'That question is too long' });

  const { from, to } = calendarWindow(req.body);
  try {
    const { events, commitmentTypes, assignments } = await ownerEvents(req, { from, to });
    const timezone = ownerTimezone(req.user.email);
    const context = buildCalendarContext({ events, timezone, commitmentTypes, assignments });
    const askKey = anthropicKeyFor(req.user.email);
    const answer = await askCalendar({
      question,
      context,
      history: Array.isArray(req.body.history) ? req.body.history : [],
      apiKey: askKey.key,
      email: req.user.email,
      keySource: askKey.source,
    });
    res.json({ answer, eventsConsidered: events.length, timezone });
  } catch (err) {
    console.error('[assistant] failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Commitment types — a name, a colour and rules saying which calendar entries
// belong to it. Listed in priority order: the first matching type wins.
// ---------------------------------------------------------------------------
app.get('/api/commitment-types', requireAuth, (req, res) => {
  res.json({
    commitmentTypes: getCommitmentTypes(req.user.email),
    colors: COMMITMENT_COLORS,
  });
});

app.post('/api/commitment-types', requireAuth, (req, res) => {
  const name = req.body.name?.trim();
  if (!name) return res.status(400).json({ error: 'A name is required' });
  if (req.body.mode === 'ai' && !String(req.body.description || '').trim()) {
    return res.status(400).json({ error: 'Describe the type in plain English for AI to decide by' });
  }

  const all = getCommitmentTypes();
  const mine = all.filter(t => t.ownerEmail === req.user.email.toLowerCase());
  const now = new Date().toISOString();
  const commitmentType = {
    id: generateId('ct'),
    ownerEmail: req.user.email.toLowerCase(),
    name,
    description: String(req.body.description || '').trim().slice(0, 2000),
    mode: req.body.mode === 'ai' ? 'ai' : 'rules',
    rules: sanitizeRules(req.body.rules),
    // Default to the next unused palette colour.
    color: COMMITMENT_COLORS.includes(req.body.color)
      ? req.body.color
      : COMMITMENT_COLORS[mine.length % COMMITMENT_COLORS.length],
    createdAt: now,
    updatedAt: now,
  };
  saveCommitmentTypes([...all, commitmentType]);
  res.json(withCondition(commitmentType));
});

app.put('/api/commitment-types/:id', requireAuth, (req, res) => {
  const all = getCommitmentTypes();
  const index = all.findIndex(
    t => t.id === req.params.id && t.ownerEmail === req.user.email.toLowerCase()
  );
  if (index < 0) return res.status(404).json({ error: 'Commitment type not found' });

  all[index] = {
    ...all[index],
    name: req.body.name?.trim() || all[index].name,
    rules: Array.isArray(req.body.rules) ? sanitizeRules(req.body.rules) : all[index].rules || [],
    description: typeof req.body.description === 'string'
      ? req.body.description.trim().slice(0, 2000)
      : all[index].description ?? all[index].condition ?? '',
    mode: req.body.mode === 'ai' || req.body.mode === 'rules' ? req.body.mode : all[index].mode || 'rules',
    color: COMMITMENT_COLORS.includes(req.body.color) ? req.body.color : all[index].color,
    updatedAt: new Date().toISOString(),
  };
  saveCommitmentTypes(all);
  res.json(withCondition(all[index]));
});

// Plain English -> structured rules.
app.post('/api/commitment-types/translate', requireAuth, async (req, res) => {
  const description = String(req.body.description || '').trim();
  if (!description) return res.status(400).json({ error: 'Describe the kind of entry first' });
  if (description.length > 2000) return res.status(400).json({ error: 'That description is too long' });
  try {
    const key = anthropicKeyFor(req.user.email);
    res.json(await translateToRules(description, { apiKey: key.key, email: req.user.email, keySource: key.source }));
  } catch (err) {
    console.error('[commitment-ai] translate failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Which of the given window's entries AI says match a description — the
// preview for a type set to "let AI decide", before it is saved.
app.post('/api/commitment-types/ai-preview', requireAuth, async (req, res) => {
  const description = String(req.body.description || '').trim();
  if (!description) return res.status(400).json({ error: 'Describe the kind of entry first' });
  const { from, to } = calendarWindow(req.body);
  try {
    const calendar = calendarFor(req.user.email);
    if (!calendar?.refreshToken) return res.status(409).json({ error: 'Connect your Google Calendar first.' });
    const token = await accessTokenFor(req.user.email, calendar.refreshToken);
    const events = await fetchEvents(token, from, to);
    const key = anthropicKeyFor(req.user.email);
    const { matched, error } = await aiMatches(description, events, {
      timezone: ownerTimezone(req.user.email),
      apiKey: key.key,
      email: req.user.email,
      keySource: key.source,
    });
    if (error && !matched.size) return res.status(502).json({ error });
    res.json({ matchedIds: [...matched], error });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Set the priority order of your commitment types (ids, highest first).
app.put('/api/commitment-types-order', requireAuth, (req, res) => {
  const me = req.user.email.toLowerCase();
  const all = getCommitmentTypes();
  const mine = all.filter(t => t.ownerEmail === me);
  const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  const rank = id => {
    const i = ids.indexOf(id);
    return i < 0 ? ids.length : i;
  };
  const ordered = [...mine].sort((a, b) => rank(a.id) - rank(b.id));
  saveCommitmentTypes([...all.filter(t => t.ownerEmail !== me), ...ordered]);
  res.json({ commitmentTypes: getCommitmentTypes(me) });
});

app.delete('/api/commitment-types/:id', requireAuth, (req, res) => {
  const all = getCommitmentTypes();
  const exists = all.some(
    t => t.id === req.params.id && t.ownerEmail === req.user.email.toLowerCase()
  );
  if (!exists) return res.status(404).json({ error: 'Commitment type not found' });
  saveCommitmentTypes(all.filter(t => t.id !== req.params.id));
  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// LLM cost
// ---------------------------------------------------------------------------
// Local calendar date for an instant, so daily totals line up with the user's
// idea of a day rather than UTC's.
function localDay(iso, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso));
}

app.get('/api/usage', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const domain = email.split('@')[1];
  // Org admins and platform admins can see the whole organization's spend;
  // everyone else sees their own.
  const canSeeOrg = isActiveAdmin(req) || administeredDomains(email).includes(domain);
  const scope = req.query.scope === 'org' && canSeeOrg ? 'org' : 'me';

  const timezone = ownerTimezone(email);
  const mine = usageEntries().filter(e =>
    scope === 'org' ? e.domain === domain : e.email === email
  );

  const dayCount = Math.min(365, Math.max(1, Number(req.query.days) || 90));
  const since = Date.now() - dayCount * 86400_000;
  const windowed = mine.filter(e => Date.parse(e.at) >= since);

  const dayMs = 24 * 60 * 60 * 1000;
  const last24h = windowed.filter(e => Date.parse(e.at) >= Date.now() - dayMs);

  const byDay = new Map();
  const byFeature = new Map();
  for (const entry of windowed) {
    const day = localDay(entry.at, timezone);
    const bucket = byDay.get(day) || { date: day, costUsd: 0, calls: 0, inputTokens: 0, outputTokens: 0 };
    bucket.costUsd += entry.costUsd;
    bucket.calls += 1;
    bucket.inputTokens += entry.input + entry.cacheWrite + entry.cacheRead;
    bucket.outputTokens += entry.output;
    byDay.set(day, bucket);

    const feature = byFeature.get(entry.feature) || { feature: entry.feature, costUsd: 0, calls: 0 };
    feature.costUsd += entry.costUsd;
    feature.calls += 1;
    byFeature.set(entry.feature, feature);
  }

  const sum = list => list.reduce((total, e) => total + e.costUsd, 0);

  res.json({
    scope,
    canSeeOrg,
    timezone,
    days: dayCount,
    last24h: { costUsd: sum(last24h), calls: last24h.length },
    total: { costUsd: sum(windowed), calls: windowed.length },
    daily: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byFeature: [...byFeature.values()].sort((a, b) => b.costUsd - a.costUsd),
  });
});

// ---------------------------------------------------------------------------
// Virtual assistants — a named Google account colleagues can email. The server
// reads its inbox and replies (see virtualAssistants.js).
// ---------------------------------------------------------------------------
// Platform admins manage every assistant; an org admin manages those on their
// org's domain.
function canManageAssistant(req, assistant) {
  return isActiveAdmin(req) || administeredDomains(req.user?.email).includes(assistant.ownerDomain);
}

function findManagedAssistant(req, res) {
  const assistant = getAssistants().find(a => a.id === req.params.id);
  if (!assistant || !canManageAssistant(req, assistant)) {
    res.status(404).json({ error: 'Virtual assistant not found' });
    return null;
  }
  return assistant;
}

// What the assistant knows about whoever wrote to it. Small, always-relevant
// facts (notes, timezone, the list of booking links) go in the prompt; the
// calendar is large, so the model fetches only the dates it needs, through
// tools, and only when the request calls for it.
const CALENDAR_TOOL_MAX_DAYS = 31;
const OPEN_TIMES_MAX = 30;

function renderNotes(email) {
  const notes = notesFor(email);
  if (!notes.length) return null;
  let budget = NOTES_CONTEXT_CHARS;
  const rendered = [];
  for (const note of notes) {
    const text = `- ${note.title ? `${note.title}: ` : ''}${note.body}`;
    if (text.length > budget) break;
    rendered.push(text);
    budget -= text.length;
  }
  return `Notes they have written for you (${rendered.length} of ${notes.length}):\n${rendered.join('\n')}`;
}

// "2026-11-03" in a timezone -> the instant that day starts there.
function startOfLocalDay(isoDate, timeZone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!match) return null;
  return zonedTimeToUtc(Number(match[1]), Number(match[2]), Number(match[3]), 0, timeZone);
}

function addLocalDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Inclusive local date range -> [from, to) instants, validated.
function localRange(input, timeZone, maxDays) {
  const startDate = String(input.start_date || '');
  const endDate = String(input.end_date || startDate);
  const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
  if (!isDate(startDate) || !isDate(endDate)) throw new Error('Dates must be YYYY-MM-DD.');
  const from = startOfLocalDay(startDate, timeZone);
  const to = startOfLocalDay(addLocalDays(endDate, 1), timeZone);
  if (!from || !to || Number.isNaN(to.getTime())) {
    throw new Error('Dates must be YYYY-MM-DD.');
  }
  if (to <= from) throw new Error('end_date must be on or after start_date.');
  if ((to - from) / 86400_000 > maxDays + 1) {
    throw new Error(`Ask for at most ${maxDays} days at a time.`);
  }
  return { from, to, startDate, endDate };
}

function assistantToolkit(email) {
  const calendar = calendarFor(email);
  const connected = !!calendar?.refreshToken;
  const timezone = ownerTimezone(email);
  const eventTypes = getEventTypes().filter(e => e.ownerEmail === email.toLowerCase() && e.active);
  const now = new Date();
  const fmtNow = now.toLocaleString('en-US', {
    timeZone: timezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });

  const sections = [
    `Their timezone is ${timezone}. Right now it is ${fmtNow} there (today is ${zonedParts(now, timezone).isoDate}).`,
  ];
  const notes = renderNotes(email);
  if (notes) sections.push(notes);
  if (eventTypes.length) {
    sections.push([
      'Their booking links (event types):',
      ...eventTypes.map(e => {
        const durations = (e.rules.durationOptions?.length ? e.rules.durationOptions : [e.rules.durationMinutes]).join('/');
        return `- id ${e.id}: "${externalNameOf(e)}" (they call it "${e.name}"), ${durations} min — ${PUBLIC_URL}/book/${e.slug}`;
      }),
    ].join('\n'));
  } else {
    sections.push('They have no booking links set up.');
  }
  sections.push(connected
    ? 'Their Google Calendar is connected: use the tools to look at it when the request needs it.'
    : 'They have not connected a Google Calendar to Calby, so you cannot see their calendar or open times.');

  const tools = [];
  if (connected) {
    tools.push({
      definition: {
        name: 'get_calendar_events',
        description:
          `Fetch the entries on their calendar between two dates (inclusive), in their timezone (${timezone}). ` +
          'Returns each entry with title, times, organizer, guests and their responses, location and commitment type. ' +
          `Ask only for the days the request needs; at most ${CALENDAR_TOOL_MAX_DAYS} days per call.`,
        input_schema: {
          type: 'object',
          properties: {
            start_date: { type: 'string', description: 'First day, YYYY-MM-DD' },
            end_date: { type: 'string', description: 'Last day (inclusive), YYYY-MM-DD' },
          },
          required: ['start_date', 'end_date'],
          additionalProperties: false,
        },
      },
      run: async input => {
        const { from, to, startDate, endDate } = localRange(input, timezone, CALENDAR_TOOL_MAX_DAYS);
        const token = await accessTokenFor(email, calendar.refreshToken);
        const events = await fetchEvents(token, from, to);
        const commitmentTypes = getCommitmentTypes(email);
        const assignments = await labelEvents(email, events, timezone, commitmentTypes);
        return `Calendar ${startDate} to ${endDate}:\n` +
          buildCalendarContext({ events, timezone, commitmentTypes, assignments });
      },
    });

    if (eventTypes.length) {
      tools.push({
        definition: {
          name: 'find_open_times',
          description:
            'Find the times currently open for booking on one of their booking links — the slots a visitor ' +
            'could pick right now, after their rules, calendar and colleagues are taken into account. ' +
            'Optionally limit to a date range.',
          input_schema: {
            type: 'object',
            properties: {
              event_type_id: { type: 'string', description: 'The id of the booking link, from the list in the prompt' },
              start_date: { type: 'string', description: 'Optional first day, YYYY-MM-DD' },
              end_date: { type: 'string', description: 'Optional last day (inclusive), YYYY-MM-DD' },
              duration_minutes: { type: 'integer', description: 'Optional meeting length; must be one the link offers' },
              limit: { type: 'integer', description: `How many times to return (max ${OPEN_TIMES_MAX}, default 10)` },
            },
            required: ['event_type_id'],
            additionalProperties: false,
          },
        },
        run: async input => {
          const eventType = eventTypes.find(e => e.id === input.event_type_id);
          if (!eventType) throw new Error('No booking link with that id.');
          const durationMinutes = resolveDuration(eventType, input.duration_minutes);
          if (!durationMinutes) throw new Error('That meeting length is not offered on this link.');
          const { days } = await availabilityFor(eventType, { durationMinutes, review: 'cached' });
          let slots = days.flatMap(d => d.slots);
          if (input.start_date) {
            const { from, to } = localRange(
              { start_date: input.start_date, end_date: input.end_date || input.start_date },
              timezone,
              366
            );
            slots = slots.filter(s => new Date(s.start) >= from && new Date(s.start) < to);
          }
          const limit = Math.min(OPEN_TIMES_MAX, Math.max(1, Number(input.limit) || 10));
          const fmt = iso => new Date(iso).toLocaleString('en-US', {
            timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
          });
          if (!slots.length) return `No open ${durationMinutes}-minute times on "${externalNameOf(eventType)}" in that range.`;
          return [
            `Open ${durationMinutes}-minute times on "${externalNameOf(eventType)}" (${timezone}), ` +
              `${Math.min(limit, slots.length)} of ${slots.length}:`,
            ...slots.slice(0, limit).map(s => `- ${fmt(s.start)}`),
          ].join('\n');
        },
      });
    }
  }

  return { context: sections.join('\n\n'), tools };
}

// ---------------------------------------------------------------------------
// Notes — things a user wants their virtual assistant to know. Every note goes
// into the assistant's context when that user emails or chats with it.
// ---------------------------------------------------------------------------
const NOTE_MAX_CHARS = 10_000;
const NOTES_CONTEXT_CHARS = 40_000;

function getAllNotes() {
  return readJson(NOTES_FILE, { notes: [] }).notes || [];
}

function saveAllNotes(notes) {
  writeFileSync(NOTES_FILE, JSON.stringify({ notes }, null, 2));
}

// Newest first, so if the context budget runs out it's the oldest that drop.
function notesFor(email) {
  return getAllNotes()
    .filter(n => n.ownerEmail === email.toLowerCase())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

app.get('/api/notes', requireAuth, (req, res) => {
  res.json({ notes: notesFor(req.user.email), maxChars: NOTE_MAX_CHARS });
});

app.post('/api/notes', requireAuth, (req, res) => {
  const title = req.body.title?.trim() || '';
  const body = req.body.body?.trim() || '';
  if (!body) return res.status(400).json({ error: 'Write something in the note' });
  if (body.length > NOTE_MAX_CHARS) {
    return res.status(400).json({ error: `Keep a note under ${NOTE_MAX_CHARS.toLocaleString()} characters` });
  }
  const now = new Date().toISOString();
  const note = {
    id: generateId('note'),
    ownerEmail: req.user.email.toLowerCase(),
    title: title.slice(0, 200),
    body,
    createdAt: now,
    updatedAt: now,
  };
  saveAllNotes([...getAllNotes(), note]);
  res.json(note);
});

app.put('/api/notes/:id', requireAuth, (req, res) => {
  const all = getAllNotes();
  const index = all.findIndex(n => n.id === req.params.id && n.ownerEmail === req.user.email.toLowerCase());
  if (index < 0) return res.status(404).json({ error: 'Note not found' });
  const body = req.body.body !== undefined ? String(req.body.body).trim() : all[index].body;
  if (!body) return res.status(400).json({ error: 'Write something in the note' });
  if (body.length > NOTE_MAX_CHARS) {
    return res.status(400).json({ error: `Keep a note under ${NOTE_MAX_CHARS.toLocaleString()} characters` });
  }
  all[index] = {
    ...all[index],
    title: req.body.title !== undefined ? String(req.body.title).trim().slice(0, 200) : all[index].title,
    body,
    updatedAt: new Date().toISOString(),
  };
  saveAllNotes(all);
  res.json(all[index]);
});

app.delete('/api/notes/:id', requireAuth, (req, res) => {
  const all = getAllNotes();
  const mine = all.some(n => n.id === req.params.id && n.ownerEmail === req.user.email.toLowerCase());
  if (!mine) return res.status(404).json({ error: 'Note not found' });
  saveAllNotes(all.filter(n => n.id !== req.params.id));
  res.json({ success: true });
});

const assistantDeps = {
  findUser,
  anthropicKeyFor,
  toolkit: assistantToolkit,
};

app.get('/api/virtual-assistants', requireAuth, (req, res) => {
  if (!canManageUsers(req)) return res.status(403).json({ error: 'Admin access required' });
  const assistants = getAssistants()
    .filter(a => canManageAssistant(req, a))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(publicAssistant);
  res.json({ assistants });
});

app.post('/api/virtual-assistants', requireAuth, (req, res) => {
  if (!canManageUsers(req)) return res.status(403).json({ error: 'Admin access required' });

  const firstName = req.body.firstName?.trim();
  const lastName = req.body.lastName?.trim() || '';
  const email = req.body.email?.toLowerCase().trim();
  if (!firstName) return res.status(400).json({ error: 'A first name is required' });
  if (!email || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'A valid email is required' });

  const all = getAssistants();
  if (all.some(a => a.email === email)) {
    return res.status(400).json({ error: 'There is already a virtual assistant with that email' });
  }

  // The assistant answers people on the creator's org domain: an org admin's
  // own org, or a platform admin's own domain.
  const ownerDomain = isActiveAdmin(req)
    ? req.user.email.split('@')[1].toLowerCase()
    : administeredDomains(req.user.email)[0];

  const assistant = {
    id: generateId('va'),
    firstName,
    lastName,
    email,
    ownerDomain,
    createdBy: req.user.email.toLowerCase(),
    createdAt: new Date().toISOString(),
    gmail: null,
    lastCheckedAt: null,
    lastError: null,
    activity: [],
    handledIds: [],
  };
  saveAssistants([...all, assistant]);
  res.json(publicAssistant(assistant));
});

app.put('/api/virtual-assistants/:id', requireAuth, (req, res) => {
  const assistant = findManagedAssistant(req, res);
  if (!assistant) return;
  const all = getAssistants();
  const index = all.findIndex(a => a.id === assistant.id);
  all[index] = {
    ...all[index],
    firstName: req.body.firstName?.trim() || all[index].firstName,
    lastName: req.body.lastName !== undefined ? String(req.body.lastName).trim() : all[index].lastName,
  };
  saveAssistants(all);
  res.json(publicAssistant(all[index]));
});

app.delete('/api/virtual-assistants/:id', requireAuth, (req, res) => {
  const assistant = findManagedAssistant(req, res);
  if (!assistant) return;
  saveAssistants(getAssistants().filter(a => a.id !== assistant.id));
  forgetAccessToken(tokenKey(assistant));
  res.json({ success: true });
});

// Start Google's consent screen for the assistant's own account. The admin must
// sign in there as the assistant; the callback checks that they did.
app.get('/api/virtual-assistants/:id/connect', requireAuth, (req, res) => {
  const assistant = findManagedAssistant(req, res);
  if (!assistant) return;
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(500).json({ error: 'GOOGLE_CLIENT_ID is not configured' });
  }
  if (!canSealSecrets()) {
    return res.status(500).json({ error: 'Set SESSION_SECRET on the server before connecting a mailbox.' });
  }
  const state = generateState();
  req.session.vaConnect = { state, assistantId: assistant.id };
  req.session.save(err => {
    if (err) return res.status(500).json({ error: 'Could not start the Gmail connection' });
    res.redirect(gmailConsentUrl(state, assistant.email));
  });
});

async function virtualAssistantCallback(req, res) {
  const clientUrl = process.env.CLIENT_URL || 'http://localhost:5178';
  const done = (status, detail) => {
    const params = new URLSearchParams({ va: status });
    if (detail) params.set('detail', detail);
    res.redirect(`${clientUrl}/admin?${params}`);
  };

  const { assistantId } = req.session.vaConnect;
  delete req.session.vaConnect;
  if (!req.user) return done('failed', 'Sign in to Calby first.');
  if (!req.query.code) return done('failed', req.query.error || 'Google did not return a code.');

  const assistant = getAssistants().find(a => a.id === assistantId);
  if (!assistant || !canManageAssistant(req, assistant)) return done('failed', 'Virtual assistant not found.');

  try {
    const tokens = await exchangeCode(req.query.code);
    const granted = (tokens.scope || '').split(' ');
    if (!granted.some(s => s.includes('gmail.modify'))) {
      return done('failed', 'Gmail access was not granted. Tick the Gmail permission on the consent screen.');
    }
    // Make sure the admin consented as the assistant, not as themselves.
    const { email } = await gmailProfile(tokens.access_token);
    if (email !== assistant.email) {
      return done('failed', `You signed in as ${email}, but this assistant is ${assistant.email}.`);
    }

    const all = getAssistants();
    const index = all.findIndex(a => a.id === assistantId);
    all[index] = {
      ...all[index],
      gmail: {
        refreshToken: encryptSecret(tokens.refresh_token),
        scopes: granted,
        connectedAt: new Date().toISOString(),
        connectedBy: req.user.email.toLowerCase(),
      },
      lastError: null,
    };
    saveAssistants(all);
    forgetAccessToken(tokenKey(assistant));
    startWatch(assistant.id).catch(() => {});
    done('connected');
  } catch (err) {
    console.error('[va] connect failed:', err.message);
    done('failed', err.message);
  }
}

app.delete('/api/virtual-assistants/:id/connect', requireAuth, (req, res) => {
  const assistant = findManagedAssistant(req, res);
  if (!assistant) return;
  const all = getAssistants();
  const index = all.findIndex(a => a.id === assistant.id);
  all[index] = { ...all[index], gmail: null };
  saveAssistants(all);
  forgetAccessToken(tokenKey(assistant));
  stopAssistantWatch(assistant.id).catch(() => {});
  res.json(publicAssistant(all[index]));
});

// Check the inbox now rather than waiting for the next poll.
app.post('/api/virtual-assistants/:id/check', requireAuth, async (req, res) => {
  const assistant = findManagedAssistant(req, res);
  if (!assistant) return;
  if (!assistant.gmail?.refreshToken) return res.status(409).json({ error: 'Connect Gmail first.' });
  try {
    const result = await checkAssistant(assistant.id, assistantDeps);
    const fresh = getAssistants().find(a => a.id === assistant.id);
    res.json({ result, assistant: publicAssistant(fresh) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Chat with your virtual assistant — the same prompt and context as email, so
// a chat answer is what the assistant would have emailed back.
// ---------------------------------------------------------------------------
function getChatSessions() {
  return readJson(CHAT_SESSIONS_FILE, { sessions: [] }).sessions || [];
}

function saveChatSessions(sessions) {
  writeFileSync(CHAT_SESSIONS_FILE, JSON.stringify({ sessions }, null, 2));
}

// The assistants a user may talk to: those serving their own email domain —
// the same people who could email them.
function assistantsForUser(email) {
  const domain = email.split('@')[1]?.toLowerCase();
  return getAssistants().filter(a => a.ownerDomain === domain);
}

function chatAssistantSummary(assistant) {
  return {
    id: assistant.id,
    firstName: assistant.firstName,
    lastName: assistant.lastName,
    email: assistant.email,
  };
}

function sessionSummary(session) {
  const { messages, ...rest } = session;
  return { ...rest, messageCount: messages.length };
}

function findOwnSession(req) {
  return getChatSessions().find(
    s => s.id === req.params.id && s.ownerEmail === req.user.email.toLowerCase()
  );
}

app.get('/api/chat/assistants', requireAuth, (req, res) => {
  res.json({ assistants: assistantsForUser(req.user.email).map(chatAssistantSummary) });
});

app.get('/api/chat/sessions', requireAuth, (req, res) => {
  const sessions = getChatSessions()
    .filter(s => s.ownerEmail === req.user.email.toLowerCase())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(sessionSummary);
  res.json({ sessions });
});

app.post('/api/chat/sessions', requireAuth, (req, res) => {
  const available = assistantsForUser(req.user.email);
  const assistant = available.find(a => a.id === req.body.assistantId) || available[0];
  if (!assistant) {
    return res.status(409).json({
      error: 'No virtual assistant is set up for your domain yet. An admin can add one on the Administration page.',
    });
  }
  const now = new Date().toISOString();
  const session = {
    id: generateId('chat'),
    ownerEmail: req.user.email.toLowerCase(),
    assistantId: assistant.id,
    assistantName: `${assistant.firstName} ${assistant.lastName}`.trim(),
    title: 'New chat',
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  saveChatSessions([...getChatSessions(), session]);
  res.json(session);
});

// Assistant messages keep every generated version, each with the exact trace of
// the model call that produced it. `content` mirrors the selected version, and
// is what later turns see as history.
function versionsOf(message) {
  if (Array.isArray(message.versions) && message.versions.length) return message.versions;
  return [{ content: message.content, at: message.at, trace: null }];
}

// What the client gets: traces stay on the server until asked for — they hold
// the whole prompt, calendar included, and would bloat every session load.
function publicSession(session) {
  return {
    ...session,
    messages: session.messages.map(m => {
      if (m.role !== 'assistant') return m;
      const versions = versionsOf(m);
      return {
        role: m.role,
        content: m.content,
        at: m.at,
        version: m.version ?? versions.length - 1,
        versions: versions.map(v => ({
          content: v.content,
          at: v.at,
          hasTrace: !!v.trace,
          costUsd: v.trace ? traceTotalUsd(v.trace) : null,
        })),
      };
    }),
  };
}

// One subject for the whole conversation, fixed by its first message, so the
// "email" the model sees is consistent across turns and regenerations.
function chatSubject(session, content) {
  return session.subject || content.replace(/\s+/g, ' ').slice(0, 80);
}

function chatSetup(req, res, session) {
  const assistant = assistantsForUser(req.user.email).find(a => a.id === session.assistantId);
  if (!assistant) {
    res.status(409).json({ error: 'This chat\'s virtual assistant no longer exists. Start a new chat.' });
    return null;
  }
  const keyInfo = anthropicKeyFor(req.user.email);
  if (!keyInfo.key) {
    res.status(501).json({
      error: 'No Anthropic API key is configured. An admin of your organization can add one on the Organizations page.',
    });
    return null;
  }
  return { assistant, keyInfo };
}

// Generate the assistant's answer to `content`, given the turns before it.
async function chatReply(req, { assistant, keyInfo, session, history, content }) {
  const toolkit = assistantToolkit(req.user.email);
  const user = findUser(req.user.email);
  return writeReply({
    assistant,
    sender: { email: req.user.email.toLowerCase(), name: user?.name || req.user.name || '' },
    subject: chatSubject(session, content),
    body: content,
    history,
    toolkit,
    keyInfo,
    feature: 'assistant-chat',
  });
}

// Read-modify-write one session; returns the updated session or null.
function updateChatSession(id, update) {
  const all = getChatSessions();
  const index = all.findIndex(s => s.id === id);
  if (index < 0) return null;
  all[index] = update(all[index]);
  saveChatSessions(all);
  return all[index];
}

// The assistant message at :index, and the user message it answers.
function assistantTurn(session, rawIndex) {
  const index = Number(rawIndex);
  const message = session.messages[index];
  if (!Number.isInteger(index) || message?.role !== 'assistant') return null;
  const prompt = session.messages[index - 1];
  if (prompt?.role !== 'user') return null;
  return { index, message, prompt };
}

app.get('/api/chat/sessions/:id', requireAuth, (req, res) => {
  const session = findOwnSession(req);
  if (!session) return res.status(404).json({ error: 'Chat not found' });
  res.json(publicSession(session));
});

app.delete('/api/chat/sessions/:id', requireAuth, (req, res) => {
  const session = findOwnSession(req);
  if (!session) return res.status(404).json({ error: 'Chat not found' });
  saveChatSessions(getChatSessions().filter(s => s.id !== session.id));
  res.json({ success: true });
});

app.post('/api/chat/sessions/:id/messages', requireAuth, async (req, res) => {
  const content = req.body.content?.trim();
  if (!content) return res.status(400).json({ error: 'Write a message' });
  if (content.length > 20_000) return res.status(400).json({ error: 'That message is too long' });

  const session = findOwnSession(req);
  if (!session) return res.status(404).json({ error: 'Chat not found' });
  const setup = chatSetup(req, res, session);
  if (!setup) return;

  try {
    const sentAt = new Date().toISOString();
    const { text, trace } = await chatReply(req, { ...setup, session, history: session.messages, content });
    const updated = updateChatSession(session.id, current => ({
      ...current,
      title: current.title === 'New chat' ? content.replace(/\s+/g, ' ').slice(0, 60) : current.title,
      subject: chatSubject(current, content),
      messages: [
        ...current.messages,
        { role: 'user', content, at: sentAt },
        {
          role: 'assistant',
          content: text,
          at: trace.at,
          version: 0,
          versions: [{ content: text, at: trace.at, trace }],
        },
      ],
      updatedAt: new Date().toISOString(),
    }));
    if (!updated) return res.status(404).json({ error: 'Chat was deleted' });
    res.json(publicSession(updated));
  } catch (err) {
    console.error('[chat] reply failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Generate a response again. The new version is added alongside the old ones
// and selected; earlier versions stay available.
app.post('/api/chat/sessions/:id/messages/:index/regenerate', requireAuth, async (req, res) => {
  const session = findOwnSession(req);
  if (!session) return res.status(404).json({ error: 'Chat not found' });
  const turn = assistantTurn(session, req.params.index);
  if (!turn) return res.status(400).json({ error: 'That is not an assistant response' });
  const setup = chatSetup(req, res, session);
  if (!setup) return;

  try {
    const { text, trace } = await chatReply(req, {
      ...setup,
      session,
      history: session.messages.slice(0, turn.index - 1),
      content: turn.prompt.content,
    });
    const updated = updateChatSession(session.id, current => {
      const messages = [...current.messages];
      const message = messages[turn.index];
      if (message?.role !== 'assistant') return current;
      const versions = [...versionsOf(message), { content: text, at: trace.at, trace }];
      messages[turn.index] = { ...message, content: text, at: trace.at, version: versions.length - 1, versions };
      return { ...current, messages, updatedAt: new Date().toISOString() };
    });
    if (!updated) return res.status(404).json({ error: 'Chat was deleted' });
    res.json(publicSession(updated));
  } catch (err) {
    console.error('[chat] regenerate failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// Pick which version of a response is current (and so what later turns see).
app.put('/api/chat/sessions/:id/messages/:index/version', requireAuth, (req, res) => {
  const session = findOwnSession(req);
  if (!session) return res.status(404).json({ error: 'Chat not found' });
  const turn = assistantTurn(session, req.params.index);
  if (!turn) return res.status(400).json({ error: 'That is not an assistant response' });
  const versions = versionsOf(turn.message);
  const version = Number(req.body.version);
  if (!Number.isInteger(version) || version < 0 || version >= versions.length) {
    return res.status(400).json({ error: 'No such version' });
  }
  const updated = updateChatSession(session.id, current => {
    const messages = [...current.messages];
    messages[turn.index] = { ...messages[turn.index], content: versions[version].content, version };
    return { ...current, messages };
  });
  res.json(publicSession(updated));
});

// Exactly what was sent to the model for one version of a response, and what
// came back.
app.get('/api/chat/sessions/:id/messages/:index/trace', requireAuth, (req, res) => {
  const session = findOwnSession(req);
  if (!session) return res.status(404).json({ error: 'Chat not found' });
  const turn = assistantTurn(session, req.params.index);
  if (!turn) return res.status(400).json({ error: 'That is not an assistant response' });
  const versions = versionsOf(turn.message);
  const version = req.query.version !== undefined
    ? Number(req.query.version)
    : turn.message.version ?? versions.length - 1;
  const entry = versions[version];
  if (!entry) return res.status(400).json({ error: 'No such version' });
  if (!entry.trace) {
    return res.status(404).json({ error: 'This response was generated before traces were recorded.' });
  }
  const { request, response, ...rest } = entry.trace;
  const calls = traceCalls(entry.trace).map(call => ({ ...call, cost: callCost(call) }));
  const totalUsd = calls.reduce((sum, call) => sum + call.cost.totalUsd, 0);
  res.json({ version, ...rest, calls, totalUsd });
});

// Traces from before tool use held a single call at the top level.
function traceCalls(trace) {
  return trace.calls || [{ at: trace.at, durationMs: trace.durationMs, request: trace.request, response: trace.response }];
}

// What producing one response cost: every model call in its loop.
function traceTotalUsd(trace) {
  return traceCalls(trace).reduce((sum, call) => sum + callCost(call).totalUsd, 0);
}

// What one call cost, priced exactly as the usage log prices it (Settings ›
// cost), with each kind of token shown separately.
function callCost(call) {
  const model = call.response?.model || call.request?.model;
  const usage = call.response?.usage || {};
  const part = (key) => costOf(model, { [key]: usage[key] || 0 });
  return {
    model,
    pricePerMillion: priceFor(model),
    inputUsd: part('input_tokens'),
    outputUsd: part('output_tokens'),
    cacheWriteUsd: part('cache_creation_input_tokens'),
    cacheReadUsd: part('cache_read_input_tokens'),
    totalUsd: costOf(model, usage),
  };
}

// ---------------------------------------------------------------------------
// Recordings — meetings from Avoma and Gong, and calendar meetings that had
// people in them but no recording in either.
// ---------------------------------------------------------------------------
// Both services rate-limit, and a window's recordings barely change minute to
// minute, so each user's pull is kept briefly. Refresh bypasses it.
const recordingsCache = new Map();
const RECORDINGS_TTL = 5 * 60 * 1000;

function forgetRecordings(email) {
  for (const key of recordingsCache.keys()) {
    if (key.startsWith(`${email.toLowerCase()}:`)) recordingsCache.delete(key);
  }
}

function saveUserIntegration(email, service, value) {
  const users = getUsers();
  const index = users.findIndex(u => u.email === email.toLowerCase());
  if (index < 0) return false;
  users[index] = { ...users[index], [service]: value };
  saveUsers(users);
  forgetRecordings(email);
  return true;
}

// Only the tail: unlike Anthropic keys these have no fixed prefix, so the
// leading characters would be part of the secret itself.
const lastFour = key => `…${key.slice(-4)}`;

function userIntegrations(email) {
  const user = findUser(email);
  return {
    avoma: integrationStatus(user?.avoma),
    gong: integrationStatus(user?.gong),
    zoom: integrationStatus(user?.zoom),
  };
}

app.get('/api/settings/integrations', requireAuth, (req, res) => {
  res.json(userIntegrations(req.user.email));
});

// Each key is checked against the service before it's stored.
app.put('/api/settings/avoma', requireAuth, async (req, res) => {
  if (!canSealSecrets()) return res.status(500).json({ error: 'Set SESSION_SECRET on the server before storing keys.' });
  const apiKey = req.body.apiKey?.trim();
  if (!apiKey) return res.status(400).json({ error: 'Paste an Avoma API key' });
  try {
    await avomaProbe(apiKey);
  } catch (err) {
    return res.status(400).json({
      error: err.badKey ? 'Avoma rejected that key. Check it and try again.' : `Could not verify the key — ${err.message}`,
    });
  }
  saveUserIntegration(req.user.email, 'avoma', {
    apiKey: encryptSecret(apiKey), hint: lastFour(apiKey), setAt: new Date().toISOString(),
  });
  res.json(userIntegrations(req.user.email));
});

app.put('/api/settings/gong', requireAuth, async (req, res) => {
  if (!canSealSecrets()) return res.status(500).json({ error: 'Set SESSION_SECRET on the server before storing keys.' });
  const accessKey = req.body.accessKey?.trim();
  const secretKey = req.body.secretKey?.trim();
  if (!accessKey || !secretKey) return res.status(400).json({ error: 'Paste both the Gong access key and the secret' });
  try {
    await gongProbe(accessKey, secretKey);
  } catch (err) {
    return res.status(400).json({
      error: err.badKey ? 'Gong rejected that access key and secret. Check them and try again.' : `Could not verify the keys — ${err.message}`,
    });
  }
  saveUserIntegration(req.user.email, 'gong', {
    accessKey: encryptSecret(accessKey),
    secretKey: encryptSecret(secretKey),
    hint: lastFour(accessKey),
    setAt: new Date().toISOString(),
  });
  res.json(userIntegrations(req.user.email));
});

// Zoom: a Server-to-Server OAuth app's account ID, client ID and secret, and
// which Zoom user's recordings to list (their Calby email unless they say).
app.put('/api/settings/zoom', requireAuth, async (req, res) => {
  if (!canSealSecrets()) return res.status(500).json({ error: 'Set SESSION_SECRET on the server before storing keys.' });
  const accountId = req.body.accountId?.trim();
  const clientId = req.body.clientId?.trim();
  const clientSecret = req.body.clientSecret?.trim();
  const userEmail = (req.body.userEmail?.trim() || req.user.email).toLowerCase();
  if (!accountId || !clientId || !clientSecret) {
    return res.status(400).json({ error: 'Paste the Zoom account ID, client ID and client secret' });
  }
  if (!EMAIL_RE.test(userEmail)) return res.status(400).json({ error: 'That Zoom user email is not valid' });
  try {
    await zoomProbe({ accountId, clientId, clientSecret, userEmail });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  saveUserIntegration(req.user.email, 'zoom', {
    accountId: encryptSecret(accountId),
    clientId: encryptSecret(clientId),
    clientSecret: encryptSecret(clientSecret),
    userEmail,
    hint: lastFour(clientId),
    setAt: new Date().toISOString(),
  });
  res.json(userIntegrations(req.user.email));
});

// Your own saved credentials, in full — only when you open one to edit or
// copy it, only to you, and never cached by the browser.
app.get('/api/settings/:service/credentials', requireAuth, (req, res) => {
  const creds = recordingCredsFor(req.user.email);
  const service = req.params.service;
  if (!['avoma', 'gong', 'zoom'].includes(service)) return res.status(404).json({ error: 'Unknown service' });
  if (!creds[service]) return res.status(404).json({ error: 'Not connected' });
  res.set('Cache-Control', 'no-store');
  res.json(creds[service]);
});

for (const service of ['avoma', 'gong', 'zoom']) {
  app.delete(`/api/settings/${service}`, requireAuth, (req, res) => {
    saveUserIntegration(req.user.email, service, null);
    res.json(userIntegrations(req.user.email));
  });
}

async function recordingsFor(email, days, { refresh, progress }) {
  const creds = recordingCredsFor(email);
  const key = `${email.toLowerCase()}:${days}:${creds.avoma ? 'a' : '-'}${creds.gong ? 'g' : '-'}${creds.zoom ? 'z' : '-'}`;
  const hit = recordingsCache.get(key);
  if (!refresh && hit && Date.now() - hit.fetchedAt < RECORDINGS_TTL) {
    progress(`Using recordings fetched at ${clockTime(hit.fetchedAt)} (cached)`);
    return hit;
  }
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400_000);

  const avoma = { connected: !!creds.avoma, meetings: [], error: null, truncated: false };
  const gong = { connected: !!creds.gong, meetings: [], error: null, truncated: false };
  const zoom = {
    connected: !!creds.zoom, userEmail: creds.zoom?.userEmail || null, meetings: [], error: null, truncated: false,
  };
  await Promise.all([
    creds.zoom && (async () => {
      progress('Asking Zoom for cloud recordings');
      try {
        const r = await zoomRecordings(creds.zoom, from, to, { onProgress: progress });
        zoom.meetings = r.recordings;
        zoom.truncated = r.truncated;
      } catch (err) {
        zoom.error = err.message;
      }
    })(),
    creds.avoma && (async () => {
      progress('Asking Avoma for meetings');
      try {
        const r = await avomaMeetings(creds.avoma.apiKey, from, to, { onProgress: progress });
        avoma.meetings = r.meetings;
        avoma.truncated = r.truncated;
        avoma.diagnostics = r.diagnostics;
      } catch (err) {
        avoma.error = err.message;
      }
    })(),
    creds.gong && (async () => {
      progress('Asking Gong for calls');
      try {
        const r = await gongCalls(creds.gong.accessKey, creds.gong.secretKey, from, to, { onProgress: progress });
        gong.meetings = r.calls;
        gong.truncated = r.truncated;
      } catch (err) {
        gong.error = err.message;
      }
    })(),
  ]);

  const result = { fetchedAt: Date.now(), from, to, avoma, gong, zoom };
  // Don't hold on to a failure: the next load should try again.
  if (!avoma.error && !gong.error && !zoom.error) recordingsCache.set(key, result);
  return result;
}

// Meetings a user has chosen not to be told about. "Ignore" is one meeting;
// "Always ignore" is a rule — the whole series for a recurring meeting, or
// every meeting with that title otherwise. Stored on the user record.
function ignoresFor(email) {
  const stored = findUser(email)?.recordingIgnores || {};
  return { meetings: stored.meetings || {}, rules: stored.rules || [] };
}

function saveIgnores(email, ignores) {
  const users = getUsers();
  const index = users.findIndex(u => u.email === email.toLowerCase());
  if (index < 0) return;
  users[index] = { ...users[index], recordingIgnores: ignores };
  saveUsers(users);
}

const normTitle = title => String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');

// "Always hide": the same title with the same other attendees.
const titleAndAttendees = (title, emails) =>
  `${normTitle(title)}|${[...new Set((emails || []).map(e => String(e).toLowerCase().trim()).filter(Boolean))].sort().join(',')}`;

function ruleMatches(rule, meeting) {
  if (rule.kind === 'series') return meeting.recurringEventId === rule.value;
  if (rule.kind === 'title-attendees') {
    return titleAndAttendees(meeting.title, meeting.attendees.map(a => a.email)) === rule.value;
  }
  return normTitle(meeting.title) === rule.value;
}

// Why a meeting is ignored, or null.
function ignoredBecause(meeting, ignores) {
  if (ignores.meetings[meeting.id]) return { kind: 'once', at: ignores.meetings[meeting.id].at };
  const rule = ignores.rules.find(r => ruleMatches(r, meeting));
  return rule ? { kind: 'always', ruleId: rule.id, at: rule.at } : null;
}

const clip = (value, n) => String(value || '').slice(0, n);

app.post('/api/recordings/ignore', requireAuth, (req, res) => {
  const { eventId, title, start, recurringEventId, always, match, attendeeEmails } = req.body || {};
  if (!eventId && !always) return res.status(400).json({ error: 'Which meeting?' });
  const ignores = ignoresFor(req.user.email);
  const at = new Date().toISOString();
  if (always) {
    const rule = match === 'title-attendees'
      ? {
        kind: 'title-attendees',
        value: titleAndAttendees(clip(title, 300), Array.isArray(attendeeEmails) ? attendeeEmails.slice(0, 200).map(e => clip(e, 200)) : []),
        attendees: Array.isArray(attendeeEmails) ? attendeeEmails.slice(0, 200).map(e => clip(e, 200)) : [],
      }
      : recurringEventId
        ? { kind: 'series', value: clip(recurringEventId, 300) }
        : { kind: 'title', value: normTitle(clip(title, 300)) };
    if (!rule.value || rule.value.startsWith('|')) return res.status(400).json({ error: 'That meeting has no title to match on' });
    let saved = ignores.rules.find(r => r.kind === rule.kind && r.value === rule.value);
    if (!saved) {
      saved = { id: generateId('ign'), ...rule, title: clip(title, 300), at };
      ignores.rules.push(saved);
    }
    saveIgnores(req.user.email, ignores);
    return res.json({ ok: true, rule: saved });
  }
  ignores.meetings[clip(eventId, 300)] = { title: clip(title, 300), start: clip(start, 40), at };
  saveIgnores(req.user.email, ignores);
  res.json({ ok: true, rule: null });
});

// Stop ignoring: one meeting, or remove an "always" rule.
app.delete('/api/recordings/ignore/:eventId', requireAuth, (req, res) => {
  const ignores = ignoresFor(req.user.email);
  delete ignores.meetings[req.params.eventId];
  saveIgnores(req.user.email, ignores);
  res.json({ ok: true });
});

app.delete('/api/recordings/ignore-rules/:id', requireAuth, (req, res) => {
  const ignores = ignoresFor(req.user.email);
  ignores.rules = ignores.rules.filter(r => r.id !== req.params.id);
  saveIgnores(req.user.email, ignores);
  res.json({ ok: true });
});

// What Avoma says about one meeting, read live with your own key: its
// non-content fields, and how they were read. For checking a meeting the page
// marks as recorded when it wasn't (or the reverse).
app.get('/api/recordings/avoma/:uuid', requireAuth, async (req, res) => {
  const creds = recordingCredsFor(req.user.email);
  if (!creds.avoma) return res.status(409).json({ error: 'Connect Avoma in Settings first.' });
  if (!/^[A-Za-z0-9-]{8,64}$/.test(req.params.uuid)) return res.status(400).json({ error: 'That is not an Avoma meeting id' });
  try {
    res.json(await avomaMeetingSignals(creds.avoma.apiKey, req.params.uuid));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// To-do reports — action items for you, from the summary notes Avoma and Gong
// wrote about your recorded meetings (never the transcripts).
// ---------------------------------------------------------------------------
// Notes for a finished meeting rarely change, so each is fetched once an hour.
const summaryCache = new Map();
const SUMMARY_TTL = 60 * 60 * 1000;

function cachedSummary(key) {
  const hit = summaryCache.get(key);
  return hit && Date.now() - hit.at < SUMMARY_TTL ? hit.text : undefined;
}

function todoStore() {
  const data = readJson(TODO_REPORTS_FILE, { reports: {}, saved: {} });
  return { reports: data.reports || {}, saved: data.saved || {} };
}

function writeTodoStore(store) {
  writeFileSync(TODO_REPORTS_FILE, JSON.stringify(store, null, 2));
}

function saveTodoReport(email, report) {
  const store = todoStore();
  store.reports[email.toLowerCase()] = report;
  writeTodoStore(store);
}

// The day a report was made, in its timezone: 2026-11-01.
function reportDate(report) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: report.timezone || 'UTC' }).format(new Date(report.generatedAt));
  } catch {
    return report.generatedAt.slice(0, 10);
  }
}

app.get('/api/recordings/todos', requireAuth, (req, res) => {
  res.json({ report: todoStore().reports[req.user.email.toLowerCase()] || null });
});

// Saved reports: kept until you delete them, with the items you've ticked off.
app.get('/api/recordings/todos/saved', requireAuth, (req, res) => {
  const saved = todoStore().saved[req.user.email.toLowerCase()] || [];
  res.json({ saved: [...saved].sort((a, b) => b.savedAt.localeCompare(a.savedAt)) });
});

app.post('/api/recordings/todos/saved', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const store = todoStore();
  const report = store.reports[email];
  if (!report) return res.status(404).json({ error: 'Create a to-do report first.' });
  const mine = store.saved[email] || [];
  if (mine.some(s => s.report.generatedAt === report.generatedAt)) {
    return res.status(409).json({ error: 'This report is already saved.' });
  }
  // todo-report-<date>, with -2, -3… for more than one the same day.
  const base = `todo-report-${reportDate(report)}`;
  const names = new Set(mine.map(s => s.name));
  let name = base;
  for (let n = 2; names.has(name); n += 1) name = `${base}-${n}`;
  const entry = { id: randomBytes(8).toString('hex'), name, savedAt: new Date().toISOString(), report, done: { ...(report.done || {}) } };
  store.saved[email] = [...mine, entry];
  writeTodoStore(store);
  res.json({ saved: entry });
});

// Mark a task on your latest report done (or not).
app.patch('/api/recordings/todos/done', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const store = todoStore();
  const report = store.reports[email];
  if (!report) return res.status(404).json({ error: 'No to-do report yet.' });
  const { key, done } = req.body || {};
  if (typeof key !== 'string' || !/^\d+-\d+$/.test(key)) return res.status(400).json({ error: 'Bad item key.' });
  report.done = report.done || {};
  if (done) report.done[key] = true;
  else delete report.done[key];
  writeTodoStore(store);
  res.json({ report });
});

app.patch('/api/recordings/todos/saved/:id', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const store = todoStore();
  const entry = (store.saved[email] || []).find(s => s.id === req.params.id);
  if (!entry) return res.status(404).json({ error: 'No such saved report.' });
  const { key, done } = req.body || {};
  if (typeof key !== 'string' || !/^\d+-\d+$/.test(key)) return res.status(400).json({ error: 'Bad item key.' });
  if (done) entry.done[key] = true;
  else delete entry.done[key];
  writeTodoStore(store);
  res.json({ saved: entry });
});

// Your priority for one item: high, medium, low, or ignore (hidden from the
// count and the checklist). Items are keyed "<meeting index>-<item index>".
const TODO_PRIORITIES = ['high', 'medium', 'low', 'ignore'];

function setItemPriority(report, key, priority) {
  if (typeof key !== 'string' || !/^\d+-\d+$/.test(key)) return 'Bad item key.';
  if (!TODO_PRIORITIES.includes(priority)) return 'Priority must be high, medium, low or ignore.';
  const [i, j] = key.split('-').map(Number);
  const item = report.meetings[i]?.items?.[j];
  if (!item) return 'No such item.';
  item.priority = priority;
  item.prioritySet = true;
  return null;
}

app.patch('/api/recordings/todos/priority', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const store = todoStore();
  const report = store.reports[email];
  if (!report) return res.status(404).json({ error: 'No to-do report yet.' });
  const problem = setItemPriority(report, req.body?.key, req.body?.priority);
  if (problem) return res.status(400).json({ error: problem });
  writeTodoStore(store);
  res.json({ report });
});

app.patch('/api/recordings/todos/saved/:id/priority', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const store = todoStore();
  const entry = (store.saved[email] || []).find(s => s.id === req.params.id);
  if (!entry) return res.status(404).json({ error: 'No such saved report.' });
  const problem = setItemPriority(entry.report, req.body?.key, req.body?.priority);
  if (problem) return res.status(400).json({ error: problem });
  writeTodoStore(store);
  res.json({ saved: entry });
});

app.delete('/api/recordings/todos/saved/:id', requireAuth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const store = todoStore();
  const mine = store.saved[email] || [];
  if (!mine.some(s => s.id === req.params.id)) return res.status(404).json({ error: 'No such saved report.' });
  store.saved[email] = mine.filter(s => s.id !== req.params.id);
  writeTodoStore(store);
  res.json({ ok: true });
});

app.post('/api/recordings/todos', requireAuth, async (req, res) => {
  const email = req.user.email.toLowerCase();
  const days = [1, 7, 14].includes(Number(req.body.days)) ? Number(req.body.days) : 7;
  const progress = progressFor(req);
  const keyInfo = anthropicKeyFor(email);
  if (!keyInfo.key) {
    return res.status(501).json({
      error: 'No Anthropic API key is configured. An admin of your organization can add one on the Organizations page.',
    });
  }
  const creds = recordingCredsFor(email);
  if (!creds.avoma && !creds.gong) {
    return res.status(409).json({ error: 'Connect Avoma or Gong in Settings first.' });
  }

  try {
    const recordings = await recordingsFor(email, days, { refresh: false, progress });
    const since = Date.now() - days * 86400_000;
    const inRange = r => Date.parse(r.start || '') >= since;
    // Your recorded meetings: Avoma ones it didn't say it missed, and Gong calls.
    const avoma = recordings.avoma.meetings.filter(m => m.recorded !== false && involves(m, email) && inRange(m));
    const gong = recordings.gong.meetings.filter(m => involves(m, email) && inRange(m));

    // The same meeting recorded by both becomes one entry with both notes.
    const meetings = avoma.map(m => ({ title: m.title, start: m.start, attendees: m.attendees, sources: [m] }));
    for (const call of gong) {
      const t = Date.parse(call.start);
      const twin = meetings.find(m => !m.sources.some(s => s.source === 'gong') &&
        Math.abs(Date.parse(m.start) - t) <= 10 * 60 * 1000);
      if (twin) twin.sources.push(call);
      else meetings.push({ title: call.title, start: call.start, attendees: call.attendees, sources: [call] });
    }
    meetings.sort((a, b) => a.start.localeCompare(b.start));
    if (!meetings.length) {
      return res.status(404).json({ error: `No recorded Avoma or Gong meetings with you in the last ${days === 1 ? 'day' : `${days} days`}.` });
    }

    // Summary notes: Avoma's notes per meeting, Gong's highlights in one batch.
    const avomaIds = meetings.flatMap(m => m.sources.filter(s => s.source === 'avoma').map(s => s.id));
    const gongIds = meetings.flatMap(m => m.sources.filter(s => s.source === 'gong').map(s => s.id));
    const notes = new Map();
    const errors = [];
    let done = 0;
    for (const id of avomaIds) {
      progress(`Reading Avoma's notes — ${done} of ${avomaIds.length}`);
      const key = `avoma:${id}`;
      let text = cachedSummary(key);
      if (text === undefined) {
        try {
          text = await avomaNotes(creds.avoma.apiKey, id);
          summaryCache.set(key, { at: Date.now(), text });
        } catch (err) {
          errors.push(`Avoma notes for ${id}: ${err.message}`);
          text = '';
        }
      }
      notes.set(key, text);
      done += 1;
    }
    const uncachedGong = gongIds.filter(id => cachedSummary(`gong:${id}`) === undefined);
    if (uncachedGong.length) {
      progress(`Reading Gong's highlights for ${uncachedGong.length} call${uncachedGong.length === 1 ? '' : 's'}`);
      try {
        const fetched = await gongHighlights(creds.gong.accessKey, creds.gong.secretKey, uncachedGong);
        for (const id of uncachedGong) summaryCache.set(`gong:${id}`, { at: Date.now(), text: fetched.get(id) || '' });
      } catch (err) {
        errors.push(`Gong highlights: ${err.message}`);
      }
    }
    for (const id of gongIds) notes.set(`gong:${id}`, cachedSummary(`gong:${id}`) || '');

    const withNotes = [];
    const skipped = [];
    for (const m of meetings) {
      const texts = m.sources
        .map(s => ({ source: s.source, text: notes.get(`${s.source}:${s.id}`) || '' }))
        .filter(n => n.text);
      const entry = {
        title: m.title,
        start: m.start,
        attendees: m.attendees.filter(a => a.email !== email).slice(0, 20),
        recordings: m.sources.map(s => ({ source: s.source, id: s.id, url: s.url })),
      };
      if (texts.length) withNotes.push({ ...entry, notes: texts });
      else skipped.push({ ...entry, reason: 'No summary notes yet' });
    }
    if (!withNotes.length) {
      return res.status(404).json({ error: 'None of these meetings has summary notes in Avoma or Gong yet.', skipped, errors });
    }

    progress(`Finding your action items in ${withNotes.length} meeting${withNotes.length === 1 ? '' : 's'} (AI)`);
    const user = findUser(email);
    const timezone = ownerTimezone(email);
    const result = await todoReport({
      person: { email, name: user?.name || req.user.name || '' },
      meetings: withNotes,
      timezone,
      apiKey: keyInfo.key,
      keySource: keyInfo.source,
    });

    progress('Done');
    const report = {
      generatedAt: new Date().toISOString(),
      days,
      timezone,
      meetings: withNotes.map(({ notes: _notes, ...m }, i) => ({
        ...m,
        notesFrom: _notes.map(n => n.source),
        items: result.items.filter(it => it.meetingIndex === i).map(({ meetingIndex: _i, ...it }) => it),
      })),
      skipped,
      errors,
      costUsd: costOf(result.model, result.usage),
    };
    saveTodoReport(email, report);
    res.json({ report });
  } catch (err) {
    console.error('[todos] failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Zoom-only meetings: a summary (Zoom's own AI Companion summary when there is
// one, else Claude's from the transcript), and the recording to download —
// e.g. to upload to Avoma, which has no upload API.
// ---------------------------------------------------------------------------
function zoomSummaries(email) {
  return readJson(ZOOM_SUMMARIES_FILE, { summaries: {} }).summaries?.[email.toLowerCase()] || {};
}

function saveZoomSummary(email, id, summary) {
  const all = readJson(ZOOM_SUMMARIES_FILE, { summaries: {} }).summaries || {};
  all[email.toLowerCase()] = { ...(all[email.toLowerCase()] || {}), [id]: summary };
  writeFileSync(ZOOM_SUMMARIES_FILE, JSON.stringify({ summaries: all }, null, 2));
}

// A Zoom recording of yours, from a recent pull (or a fresh 30-day one).
async function findZoomRecording(email, id) {
  const prefix = `${email.toLowerCase()}:`;
  for (const [key, entry] of recordingsCache) {
    if (!key.startsWith(prefix)) continue;
    const hit = entry.zoom?.meetings.find(r => r.id === id);
    if (hit) return hit;
  }
  const fresh = await recordingsFor(email, 30, { refresh: false, progress: () => {} });
  return fresh.zoom.meetings.find(r => r.id === id) || null;
}

app.post('/api/recordings/zoom/summary', requireAuth, async (req, res) => {
  const email = req.user.email.toLowerCase();
  const id = String(req.body.id || '');
  const creds = recordingCredsFor(email);
  if (!creds.zoom) return res.status(409).json({ error: 'Connect Zoom in Settings first.' });

  const saved = zoomSummaries(email)[id];
  if (saved && !req.body.refresh) return res.json({ summary: saved });

  const progress = progressFor(req);
  try {
    progress('Finding the recording');
    const recording = await findZoomRecording(email, id);
    if (!recording) return res.status(404).json({ error: 'That Zoom recording is not in the last 30 days.' });

    progress("Asking Zoom for its AI Companion summary");
    const zoomSummary = await zoomMeetingSummary(creds.zoom, recording.id);
    let summary;
    if (zoomSummary.text) {
      summary = { text: zoomSummary.text, source: 'zoom', at: new Date().toISOString(), costUsd: 0 };
    } else {
      progress('No Zoom summary — reading the transcript instead');
      const transcript = await zoomTranscript(creds.zoom, recording);
      if (!transcript) {
        return res.status(404).json({
          error: `Zoom has no summary (${zoomSummary.reason}) and no transcript for this recording. ` +
            'Turn on cloud recording transcripts or AI Companion summaries in Zoom.',
        });
      }
      const keyInfo = anthropicKeyFor(email);
      if (!keyInfo.key) {
        return res.status(501).json({ error: 'No Anthropic API key is configured to summarise the transcript.' });
      }
      progress('Summarising the transcript (AI)');
      const user = findUser(email);
      const result = await summarizeTranscript({
        person: { email, name: user?.name || req.user.name || '' },
        title: recording.title,
        start: recording.start,
        transcript,
        timezone: ownerTimezone(email),
        apiKey: keyInfo.key,
        keySource: keyInfo.source,
      });
      summary = {
        text: result.text,
        source: 'transcript',
        zoomSummaryUnavailable: zoomSummary.reason,
        at: new Date().toISOString(),
        costUsd: costOf(result.model, result.usage),
      };
    }
    progress('Done');
    saveZoomSummary(email, id, summary);
    res.json({ summary });
  } catch (err) {
    console.error('[zoom summary] failed:', err.message);
    res.status(502).json({ error: err.message });
  }
});

// Stream a recording file from Zoom to the browser as a download. Picks the
// best video when no file is named (speaker + shared screen, then the rest),
// else the audio.
const ZOOM_VIDEO_PREFERENCE = [
  'shared_screen_with_speaker_view', 'shared_screen_with_speaker_view(CC)', 'active_speaker',
  'shared_screen_with_gallery_view', 'gallery_view', 'shared_screen',
];

app.get('/api/recordings/zoom/download', requireAuth, async (req, res) => {
  const email = req.user.email.toLowerCase();
  const creds = recordingCredsFor(email);
  if (!creds.zoom) return res.status(409).json({ error: 'Connect Zoom in Settings first.' });
  try {
    const recording = await findZoomRecording(email, String(req.query.id || ''));
    if (!recording) return res.status(404).json({ error: 'That Zoom recording is not in the last 30 days.' });
    const videos = recording.files.filter(f => f.fileType === 'MP4');
    const file = req.query.file
      ? recording.files.find(f => f.id === req.query.file)
      : ZOOM_VIDEO_PREFERENCE.map(t => videos.find(f => f.type === t)).find(Boolean) ||
        videos[0] || recording.files.find(f => f.fileType === 'M4A');
    if (!file) return res.status(404).json({ error: 'This recording has no video or audio file.' });

    const upstream = await zoomDownload(creds.zoom, file);
    const day = String(recording.start || '').slice(0, 10);
    const name = `${recording.title} ${day}`.replace(/[^\w .-]+/g, '').trim().slice(0, 120) || 'zoom-recording';
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
    const length = upstream.headers.get('content-length');
    if (length) res.setHeader('Content-Length', length);
    res.setHeader('Content-Disposition', `attachment; filename="${name}.${file.extension || 'mp4'}"`);
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (err) {
    console.error('[zoom download] failed:', err.message);
    if (!res.headersSent) res.status(502).json({ error: err.message });
    else res.end();
  }
});

const involves = (recording, email) =>
  recording.organizer === email || recording.attendees.some(a => a.email === email);

app.get('/api/recordings', requireAuth, async (req, res) => {
  const email = req.user.email.toLowerCase();
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
  // The keys are the user's own, so they can list everything those keys can
  // see, or just the recordings they were in.
  const scope = req.query.scope === 'all' ? 'all' : 'me';
  const progress = progressFor(req);

  try {
    const recordings = await recordingsFor(email, days, { refresh: req.query.refresh === '1', progress });
    // An Avoma meeting its notetaker never recorded is not a recording.
    const all = [
      ...recordings.avoma.meetings.filter(m => m.recorded !== false),
      ...recordings.gong.meetings,
    ];

    // Calendar meetings that had people in them: timed (not all-day), already
    // over, not declined, and with at least one attendee besides you.
    let calendar = { connected: false, error: null, meetings: [] };
    const cal = calendarFor(email);
    if (cal?.refreshToken) {
      calendar.connected = true;
      progress('Reading your calendar for the same days');
      try {
        const token = await accessTokenFor(email, cal.refreshToken);
        const events = await fetchEvents(token, recordings.from, recordings.to);
        const now = Date.now();
        calendar.events = events.filter(e => Date.parse(e.start) <= now);
        calendar.meetings = events
          .filter(e => !e.allDay && Date.parse(e.end) <= now)
          .filter(e => {
            const me = e.attendees.find(a => a.self || a.email === email);
            if (me?.responseStatus === 'declined') return false;
            return e.attendees.some(a => !a.self && a.email !== email);
          })
          .map(e => {
            const matches = findRecordings(e, all, email);
            return {
              id: e.id,
              title: e.summary,
              start: e.start,
              end: e.end,
              link: e.link,
              recurringEventId: e.recurringEventId || null,
              zoomMeetingIds: e.zoomMeetingIds || [],
              organizer: e.organizer,
              attendees: e.attendees
                .filter(a => !a.self && a.email !== email)
                .map(a => ({ email: a.email, name: a.name, responseStatus: a.responseStatus })),
              recordings: matches.map(r => ({
                source: r.source, id: r.id, title: r.title, url: r.url, start: r.start,
                // Avoma didn't say whether it recorded this one.
                ...(r.source === 'avoma' && r.recorded == null ? { unconfirmed: true } : {}),
              })),
            };
          })
          .sort((a, b) => b.start.localeCompare(a.start));
      } catch (err) {
        calendar.error = err.message;
      }
    }
    // Every event in the window (started already), for "Events from your
    // calendar": meetings carry what was matched to them.
    const meetingById = new Map(calendar.meetings.map(m => [m.id, m]));
    const rawEvents = calendar.events || [];
    delete calendar.events;

    // Zoom gives no participants, so its recordings are tied to meetings by
    // time — or by Zoom meeting number, when the invite has the join link.
    const zoomMatches = matchZoomRecordings(recordings.zoom.meetings, calendar.meetings);
    const meetingsById = new Map(calendar.meetings.map(m => [m.id, m]));
    for (const r of recordings.zoom.meetings) {
      const match = zoomMatches.get(r.id);
      const meeting = match && meetingsById.get(match.meetingId);
      if (!meeting) continue;
      meeting.recordings.push({
        source: 'zoom', id: r.id, title: r.title, url: r.url, start: r.start,
        how: match.how, deltaMinutes: match.deltaMinutes,
      });
    }
    // Did Avoma or Gong record the same meeting? (Starts within 10 minutes.)
    const others = all.filter(o => o.source !== 'zoom');
    const savedSummaries = zoomSummaries(email);
    const zoomWithMatches = recordings.zoom.meetings.map(r => {
      const match = zoomMatches.get(r.id);
      const meeting = match && meetingsById.get(match.meetingId);
      const t = Date.parse(r.start || '');
      const alsoIn = [...new Set(others
        .filter(o => Math.abs(Date.parse(o.start || '') - t) <= 10 * 60 * 1000)
        .map(o => o.source))];
      return {
        ...r,
        alsoIn,
        files: r.files.map(({ downloadUrl: _url, ...f }) => f),
        summary: savedSummaries[r.id] || null,
        matchedMeeting: meeting
          ? { id: meeting.id, title: meeting.title, start: meeting.start, how: match.how, deltaMinutes: match.deltaMinutes }
          : null,
      };
    });

    progress('Done');
    const ignores = ignoresFor(email);
    const unrecorded = calendar.meetings
      .filter(m => !m.recordings.length)
      .map(m => ({ ...m, ignored: ignoredBecause(m, ignores) }));
    const visible = list => (scope === 'all' ? list : list.filter(r => involves(r, email)))
      .slice()
      .sort((a, b) => String(b.start || '').localeCompare(String(a.start || '')));
    res.json({
      days,
      scope,
      from: recordings.from.toISOString(),
      to: recordings.to.toISOString(),
      fetchedAt: new Date(recordings.fetchedAt).toISOString(),
      timezone: ownerTimezone(email),
      avoma: { ...recordings.avoma, meetings: visible(recordings.avoma.meetings) },
      gong: { ...recordings.gong, meetings: visible(recordings.gong.meetings) },
      // Zoom recordings are all your own (you hosted them), whatever the filter.
      zoom: {
        ...recordings.zoom,
        meetings: zoomWithMatches.sort((a, b) => String(b.start || '').localeCompare(String(a.start || ''))),
      },
      calendar: {
        ...calendar,
        events: rawEvents
          .map(e => {
            const meeting = meetingById.get(e.id);
            const me = e.attendees.find(a => a.self || a.email === email);
            const entry = {
              id: e.id,
              title: e.summary || '(no title)',
              start: e.start,
              end: e.end,
              allDay: !!e.allDay,
              link: e.link || null,
              recurringEventId: e.recurringEventId || null,
              declined: me?.responseStatus === 'declined',
              attendees: e.attendees
                .filter(a => !a.self && a.email !== email)
                .map(a => ({ email: a.email, name: a.name, responseStatus: a.responseStatus })),
              recordings: meeting?.recordings || [],
            };
            return { ...entry, ignored: ignoredBecause(entry, ignores) };
          })
          .sort((a, b) => b.start.localeCompare(a.start)),
        unrecorded: unrecorded.filter(m => !m.ignored),
        // Unrecorded meetings you've chosen to ignore, and why.
        ignored: unrecorded.filter(m => m.ignored),
      },
      // Your "always ignore" rules, so they can be removed even when no
      // meeting in this window matches.
      ignoreRules: ignores.rules,
    });
  } catch (err) {
    console.error('[recordings] failed:', err.message);
    res.status(err.status || 502).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Gmail push notifications (Pub/Sub → this endpoint)
// ---------------------------------------------------------------------------
app.post('/api/gmail-push', async (req, res) => {
  const secret = process.env.GMAIL_PUSH_SECRET;
  if (secret && req.query.secret !== secret) return res.status(401).end();
  // Ack immediately — Pub/Sub retries on non-2xx, so we must respond before
  // doing any async work that might fail.
  res.status(204).end();
  try {
    const data = req.body?.message?.data;
    if (!data) return;
    const { emailAddress } = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    if (emailAddress) await handlePushNotification(emailAddress, assistantDeps);
  } catch (err) {
    console.error('[va] gmail-push error:', err.message);
  }
});

// Health check
// ---------------------------------------------------------------------------
app.get('/api/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Calby server running on port ${PORT}`);
  startPolling(assistantDeps);
  if (process.env.PUBSUB_TOPIC) {
    renewWatches().catch(err => console.error('[va] initial watch renewal failed:', err.message));
    // Renew daily so watches never expire (they last ~7 days).
    setInterval(() => renewWatches().catch(err => console.error('[va] watch renewal failed:', err.message)),
      24 * 60 * 60 * 1000).unref?.();
  }
});
