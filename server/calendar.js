// Google Calendar access for booking pages.
//
// Sign-in (passport) only asks for profile/email. Calendar access is a separate,
// explicit consent step so users aren't forced to hand over their calendar just
// to log in. The connect flow lives under /api/ so it needs no extra nginx rule.
import { randomBytes } from 'crypto';

const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

// Where Google sends the user back after the calendar consent screen. Must be
// registered as an Authorized redirect URI on the OAuth client.
export function calendarRedirectUri() {
  if (process.env.GOOGLE_CALENDAR_REDIRECT_URI) {
    return process.env.GOOGLE_CALENDAR_REDIRECT_URI;
  }
  const base = process.env.CLIENT_URL || 'http://localhost:5178';
  return `${base.replace(/\/+$/, '')}/api/calendar/callback`;
}

export function consentUrl(state) {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID || '',
    redirect_uri: calendarRedirectUri(),
    response_type: 'code',
    scope: CALENDAR_SCOPES.join(' '),
    // offline + consent so we always come back with a refresh token, including
    // for users who granted access once before.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${OAUTH_AUTH_URL}?${params}`;
}

export function generateState() {
  return randomBytes(16).toString('hex');
}

async function tokenRequest(body) {
  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error_description || data.error || `Google token error (${res.status})`);
  }
  return data;
}

// Exchange the one-time code for a refresh token.
export async function exchangeCode(code) {
  const data = await tokenRequest({
    code,
    client_id: process.env.GOOGLE_CLIENT_ID || '',
    client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirect_uri: calendarRedirectUri(),
    grant_type: 'authorization_code',
  });
  if (!data.refresh_token) {
    throw new Error('Google did not return a refresh token. Try disconnecting the app at myaccount.google.com/permissions and connecting again.');
  }
  return data;
}

// Access tokens are short-lived; keep them in memory keyed by user email.
const accessTokens = new Map();

export async function accessTokenFor(email, refreshToken) {
  const cached = accessTokens.get(email);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const data = await tokenRequest({
    refresh_token: refreshToken,
    client_id: process.env.GOOGLE_CLIENT_ID || '',
    client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
    grant_type: 'refresh_token',
  });
  const token = data.access_token;
  accessTokens.set(email, {
    token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  });
  return token;
}

export function forgetAccessToken(email) {
  accessTokens.delete(email);
}

async function calendarFetch(token, path, options = {}) {
  const res = await fetch(`${CALENDAR_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    let message = `Google Calendar error (${res.status})`;
    try { message = JSON.parse(text).error?.message || message; } catch { /* keep default */ }
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : {};
}

// Busy intervals on the primary calendar between two instants.
export async function fetchBusy(token, timeMin, timeMax) {
  const data = await calendarFetch(token, '/freeBusy', {
    method: 'POST',
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      items: [{ id: 'primary' }],
    }),
  });
  const busy = data.calendars?.primary?.busy || [];
  return busy.map(b => ({ start: new Date(b.start), end: new Date(b.end) }));
}

// Busy intervals for other people's calendars, read with the caller's own
// token — the same free/busy Google Calendar shows them when they look up a
// colleague. Each email maps to { busy } or { error } (e.g. not shared).
export async function fetchBusyFor(token, emails, timeMin, timeMax) {
  const out = new Map();
  if (!emails.length) return out;
  const data = await calendarFetch(token, '/freeBusy', {
    method: 'POST',
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      items: emails.map(id => ({ id })),
    }),
  });
  for (const email of emails) {
    const cal = data.calendars?.[email];
    if (!cal) out.set(email, { error: 'not returned by Google' });
    else if (cal.errors?.length) {
      const reason = cal.errors[0].reason;
      out.set(email, {
        error: reason === 'notFound' ? 'their free/busy isn\u2019t visible to you' : reason || 'unreadable',
      });
    } else {
      out.set(email, { busy: (cal.busy || []).map(b => ({ start: new Date(b.start), end: new Date(b.end) })) });
    }
  }
  return out;
}

// Zoom meeting numbers mentioned in an invite — the join link usually sits in
// the location, the description or the conference details. Used to tie a Zoom
// recording to the calendar meeting it came from.
function zoomMeetingIds(e) {
  const text = [
    e.location,
    e.description,
    ...(e.conferenceData?.entryPoints || []).map(p => p.uri),
  ].filter(Boolean).join(' ');
  const ids = new Set();
  for (const m of text.matchAll(/zoom\.us\/(?:j|my|w|s)\/(\d{9,12})/gi)) ids.add(m[1]);
  for (const m of text.matchAll(/meeting id[:\s]*([\d ]{9,15})/gi)) ids.add(m[1].replace(/\s/g, ''));
  return [...ids];
}

// The owner's actual events in a window — titles included, for their own
// availability preview. The public booking page never sees these.
// `calendarId` defaults to your own; another person's email reads their calendar
// as you can see it (Google refuses when they share only free/busy).
export async function fetchEvents(token, timeMin, timeMax, { maxResults = 250, calendarId = 'primary' } = {}) {
  const params = new URLSearchParams({
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
    singleEvents: 'true',      // expand recurring events into instances
    orderBy: 'startTime',
    maxResults: String(maxResults),
  });
  const data = await calendarFetch(token, `/calendars/${encodeURIComponent(calendarId)}/events?${params}`);
  return (data.items || [])
    .filter(e => e.status !== 'cancelled')
    .map(e => ({
      id: e.id,
      summary: e.summary || '(no title)',
      // All-day events carry `date` instead of `dateTime`.
      allDay: !e.start?.dateTime,
      // Google's own kind: 'default', 'outOfOffice', 'focusTime', 'workingLocation'…
      kind: e.eventType || 'default',
      start: e.start?.dateTime || e.start?.date || null,
      end: e.end?.dateTime || e.end?.date || null,
      location: e.location || '',
      // Who put it in the calendar, and who was invited.
      organizer: e.organizer
        ? { email: e.organizer.email || '', name: e.organizer.displayName || '', self: !!e.organizer.self }
        : null,
      creator: e.creator
        ? { email: e.creator.email || '', name: e.creator.displayName || '', self: !!e.creator.self }
        : null,
      attendees: (e.attendees || []).map(a => ({
        email: a.email || '',
        name: a.displayName || '',
        responseStatus: a.responseStatus || 'needsAction',
        organizer: !!a.organizer,
        self: !!a.self,
        optional: !!a.optional,
      })),
      // "Show as" in Google Calendar: free entries don't block your time.
      showAs: e.transparency === 'transparent' ? 'free' : 'busy',
      // Your own reply, when you were invited (accepted, declined, tentative, needsAction).
      myResponse: (e.attendees || []).find(a => a.self)?.responseStatus || null,
      recurring: !!e.recurringEventId,
      // The series a recurring instance belongs to.
      recurringEventId: e.recurringEventId || null,
      zoomMeetingIds: zoomMeetingIds(e),
      link: e.htmlLink || null,
    }))
    .filter(e => e.start && e.end);
}

// Move an existing meeting. sendUpdates=all re-notifies both parties.
export async function updateEventTime(token, eventId, { start, end, timeZone }) {
  return calendarFetch(token, `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
    method: 'PATCH',
    body: JSON.stringify({
      start: { dateTime: start.toISOString(), timeZone },
      end: { dateTime: end.toISOString(), timeZone },
    }),
  });
}

// Remove the meeting and tell the guest it's off.
export async function deleteEvent(token, eventId) {
  return calendarFetch(token, `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
    method: 'DELETE',
  });
}

// Create the meeting and invite the person who booked. sendUpdates=all makes
// Google email both parties.
export async function createEvent(token, { summary, description, location, start, end, timeZone, attendee, ccEmails = [] }) {
  const attendees = [];
  if (attendee) attendees.push({ email: attendee.email, displayName: attendee.name || undefined });
  for (const cc of ccEmails) attendees.push({ email: cc });
  return calendarFetch(token, '/calendars/primary/events?sendUpdates=all', {
    method: 'POST',
    body: JSON.stringify({
      summary,
      description,
      ...(location ? { location } : {}),
      start: { dateTime: start.toISOString(), timeZone },
      end: { dateTime: end.toISOString(), timeZone },
      attendees,
      reminders: { useDefault: true },
    }),
  });
}
