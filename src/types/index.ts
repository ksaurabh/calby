import type { CommitmentRule } from '../../shared/commitmentRules';
export type { CommitmentRule, RuleCondition } from '../../shared/commitmentRules';

export type Role = 'user' | 'admin' | 'super_admin';

export interface User {
  id: string;
  email: string;
  name: string;
  picture?: string;
  domain?: string;
  role: Role;
  createdAt?: string;
  createdBy?: string;
  lastLoginAt?: string | null;
}

export interface VirtualAssistantActivity {
  at: string;
  status: 'replied' | 'ignored' | 'error';
  from?: string;
  subject?: string;
  detail?: string;
}

export interface VirtualAssistant {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  ownerDomain: string;
  createdBy: string;
  createdAt: string;
  connected: boolean;
  connectedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  activity: VirtualAssistantActivity[];
}

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatAssistant {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}

export interface AssistantChatVersion {
  content: string;
  at: string;
  hasTrace: boolean;
  /** What generating this version cost (all model calls); null if not recorded. */
  costUsd: number | null;
}

export interface AssistantChatMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  /** Assistant responses only: every generated version, and which is shown. */
  version?: number;
  versions?: AssistantChatVersion[];
}

/** Exactly what was sent to the model for one call, and what came back. */
export interface LlmCall {
  at: string;
  durationMs: number;
  request: {
    model: string;
    max_tokens: number;
    system: { type: string; text: string; cache_control?: unknown }[];
    messages: { role: string; content: unknown }[];
    tools?: { name: string; description: string; input_schema: unknown }[];
    tool_choice?: unknown;
  };
  response: {
    id: string;
    model: string;
    stop_reason: string | null;
    usage: Record<string, unknown>;
    content: unknown[];
  };
  cost: {
    model: string;
    pricePerMillion: { input: number; output: number };
    inputUsd: number;
    outputUsd: number;
    cacheWriteUsd: number;
    cacheReadUsd: number;
    totalUsd: number;
  };
}

/** Every model call made to produce one chat response, in order. */
export interface LlmTrace {
  version: number;
  at: string;
  durationMs: number;
  keySource: string | null;
  calls: LlmCall[];
  totalUsd: number;
}

export interface AssistantChatSummary {
  id: string;
  assistantId: string;
  assistantName: string;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AssistantChatSession extends Omit<AssistantChatSummary, 'messageCount'> {
  messages: AssistantChatMessage[];
}

/** One of your own recording connections (Avoma, Gong). */
export interface IntegrationStatus {
  connected: boolean;
  hint?: string;
  setAt?: string | null;
  /** Zoom: whose recordings are listed. */
  userEmail?: string;
}

export type RecordingSourceName = 'avoma' | 'gong' | 'zoom';

/** A meeting recording from Avoma or Gong. */
export interface Recording {
  source: RecordingSourceName;
  id: string;
  title: string;
  start: string | null;
  end: string | null;
  url: string;
  organizer: string;
  attendees: { email: string; name: string; affiliation?: string }[];
  /** Avoma only: whether its notetaker recorded it; null when Avoma doesn't say. */
  recorded?: boolean | null;
  /** Avoma only: the signal that decided `recorded`, and its non-content fields. */
  reason?: string;
  signals?: Record<string, string | number | boolean | null>;
  state?: string;
  /** Zoom only. */
  meetingNumber?: string | null;
  durationMin?: number | null;
  /** Zoom only: other services that recorded the same meeting. */
  alsoIn?: RecordingSourceName[];
  /** Zoom only: the recording's files (video, audio, transcript…). */
  files?: { id: string; type: string; fileType: string; extension: string; size: number }[];
  /** Zoom only: a summary made earlier, if any. */
  summary?: ZoomSummary | null;
  /** Zoom only: the calendar meeting this recording was tied to, and how. */
  matchedMeeting?: { id: string; title: string; start: string; how: 'meeting number' | 'time'; deltaMinutes: number } | null;
}

/** A calendar meeting that had other people in it, and its recordings. */
export interface AttendedMeeting {
  id: string;
  title: string;
  start: string;
  end: string;
  link: string | null;
  attendees: { email: string; name: string; responseStatus: string }[];
  recordings: {
    source: RecordingSourceName;
    id: string;
    title: string;
    url: string;
    start: string | null;
    /** Zoom only: matched by meeting number or by time. */
    how?: 'meeting number' | 'time';
    /** Avoma only: it didn't say whether it recorded this. */
    unconfirmed?: boolean;
    deltaMinutes?: number;
  }[];
  /** The recurring series this is an instance of, if any. */
  recurringEventId: string | null;
  /** Set when you've chosen to ignore it: just this one, or by an "always" rule. */
  ignored?: { kind: 'once' | 'always'; ruleId?: string; at: string } | null;
}

/** Any event on your calendar in the window, for "Events from your calendar". */
export interface CalendarEntry extends AttendedMeeting {
  allDay: boolean;
  declined: boolean;
}

/** A Zoom-only meeting's summary: Zoom's own, or Claude's from the transcript. */
export interface ZoomSummary {
  text: string;
  source: 'zoom' | 'transcript';
  zoomSummaryUnavailable?: string;
  at: string;
  costUsd: number;
}

export type TodoPriority = 'high' | 'medium' | 'low' | 'ignore';

/** Action items for you, from Avoma notes and Gong highlights. */
export interface TodoItem {
  task: string;
  due: string | null;
  /** 'ignore' is yours to set: hidden from the count and the checklist. */
  priority: TodoPriority;
  /** True once you've set the priority yourself (otherwise it's the model's guess). */
  prioritySet?: boolean;
  /** low when ownership was inferred ("we'll send…"). */
  confidence: 'high' | 'low';
  evidence: string;
}

export interface TodoReportMeeting {
  title: string;
  start: string;
  attendees: { email: string; name: string }[];
  recordings: { source: RecordingSourceName; id: string; url: string }[];
  notesFrom?: RecordingSourceName[];
  items?: TodoItem[];
  reason?: string;
}

export interface TodoReport {
  generatedAt: string;
  days: number;
  timezone: string;
  meetings: TodoReportMeeting[];
  skipped: TodoReportMeeting[];
  errors: string[];
  costUsd: number;
  /** Tasks you've marked done, keyed "<meeting index>-<item index>". */
  done?: Record<string, boolean>;
}

/** A to-do report you saved, named todo-report-<date>. */
export interface SavedTodoReport {
  id: string;
  name: string;
  savedAt: string;
  report: TodoReport;
  /** Ticked-off items, keyed "<meeting index>-<item index>". */
  done: Record<string, boolean>;
}

/** "Always ignore": a recurring series, or every meeting with a title. */
export interface IgnoreRule {
  id: string;
  /** title-attendees: "Always hide" — same title, same other attendees. */
  kind: 'series' | 'title' | 'title-attendees';
  value: string;
  /** title-attendees only: the attendees it matches on. */
  attendees?: string[];
  title: string;
  at: string;
}

export interface RecordingSource {
  connected: boolean;
  /** Zoom: whose recordings these are. */
  userEmail?: string | null;
  /** Avoma: field names and enum-like values it returned, to see how it marks recordings. */
  diagnostics?: { fields: string[]; values: Record<string, Record<string, number>> };
  meetings: Recording[];
  error: string | null;
  truncated: boolean;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
  domain: string;
  /** An org key covers everyone on the org's domain. Never returned in full. */
  hasAnthropicKey?: boolean;
  anthropicKeyHint?: string | null;
  anthropicKeySetBy?: string | null;
  anthropicKeySetAt?: string | null;
  /** First person on the org's domain to sign in after it was created. */
  adminEmail: string | null;
  adminClaimedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrgInput {
  name: string;
  domain?: string;
}

export interface SchedulingRules {
  /** Default length; durationOptions holds everything on offer. */
  durationMinutes: number;
  durationOptions: number[];
  horizonWeeks: number;
  timezone: string;
  /** 0 = Sunday … 6 = Saturday */
  weekdays: number[];
  startMinute: number;
  endMinute: number;
  slotIntervalMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  maxPerDay: number;
  summary: string;
}

export interface Organizer {
  email: string;
  /** Relative booking weight; 1 = equal share (round-robin). */
  weight: number;
}

export interface EventType {
  id: string;
  ownerEmail: string;
  /** Internal name — only the owner sees this. */
  name: string;
  /** Public name shown on the booking page and in the invite. */
  externalName: string;
  description: string;
  /** Plain-text availability guidance, read by the scheduling agent. */
  guidance: string;
  /** The 16-character public part of the booking URL. */
  slug: string;
  /** Commitment types whose entries may be booked over. */
  bookOverCommitmentTypeIds: string[];
  /** Colleagues who must also be free for a slot to be offered. */
  colleagueEmails: string[];
  /** "zoom" creates a Zoom meeting for each booking and puts it in the invite. */
  meetingLocation?: MeetingLocation;
  /** 'single' = owner only (default); 'multiple' = round-robin / weighted pool. */
  organizerMode: 'single' | 'multiple';
  /** Ordered list of organizers for multi-organizer mode. */
  organizers: Organizer[];
  /** Extra email addresses added as CC attendees on every booking. */
  ccEmails: string[];
  /** Meeting lengths picked on the form; null means the guidance decides. */
  durations?: EventTypeDurations | null;
  rules: SchedulingRules;
  rulesSource: 'claude' | 'text';
  rulesUpdatedAt: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EventTypeDurations {
  /** Every length on offer, in minutes. */
  options: number[];
  /** The one the booking page starts on. */
  default: number;
}

export interface EventTypeInput {
  name: string;
  externalName?: string;
  description?: string;
  guidance: string;
  active?: boolean;
  timezone?: string;
  bookOverCommitmentTypeIds?: string[];
  colleagueEmails?: string[];
  meetingLocation?: MeetingLocation;
  organizerMode?: 'single' | 'multiple';
  organizers?: Organizer[];
  ccEmails?: string[];
  durations?: EventTypeDurations | null;
}

export type MeetingLocation = 'none' | 'zoom';

/** A colleague checked by an event type, as the quick preview shows them. */
export interface ColleagueCalendar {
  email: string;
  name: string;
  /** Why their calendar couldn't be read, if it couldn't. */
  error: string | null;
  /** What decides the slots. */
  busy: { start: string; end: string }[];
  /** Their entries as you can see them in Google Calendar; null if they share only free/busy. */
  events: { id: string; summary: string | null; start: string; end: string; allDay: boolean }[] | null;
}

/** Someone else on your domain whose calendar an event type can also check. */
export interface Colleague {
  email: string;
  name: string;
  picture?: string | null;
  /** Signed in to Calby with their calendar connected (otherwise their free/busy is read as you see it). */
  calendarConnected: boolean;
}

export interface Slot {
  start: string;
  end: string;
}

export interface SlotDay {
  date: string;
  slots: Slot[];
}

/** An event already on the owner's calendar. Owner-only — never sent publicly. */
export interface CalendarEvent {
  id: string;
  summary: string;
  allDay: boolean;
  start: string;
  end: string;
  location?: string;
  organizer?: EventPerson | null;
  creator?: EventPerson | null;
  attendees?: EventAttendee[];
  recurring?: boolean;
  link?: string | null;
  /** Google Calendar's "Show as": a free entry doesn't block time. */
  showAs?: 'free' | 'busy';
  /** Your reply, when invited. */
  myResponse?: 'accepted' | 'declined' | 'tentative' | 'needsAction' | null;
  /** Which commitment type this entry was judged to satisfy, if any. */
  commitmentTypeId?: string | null;
}

export interface EventAttendee {
  email: string;
  name: string;
  responseStatus: string;
  organizer: boolean;
  self: boolean;
  optional: boolean;
}

export interface EventPerson {
  email: string;
  name: string;
  self: boolean;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * A kind of calendar entry, plus a colour. Entries are labelled by `rules`
 * (any rule whose conditions all hold) or, in "ai" mode, by a model reading
 * `description`. Types are listed in priority order.
 */
export interface CommitmentType {
  id: string;
  ownerEmail: string;
  name: string;
  /** What it means, in plain English. */
  description: string;
  mode: 'rules' | 'ai';
  rules: CommitmentRule[];
  /** Plain-English meaning used by the slot review and the assistant. */
  condition: string;
  color: string;
  createdAt: string;
  updatedAt: string;
}

export interface CommitmentTypeInput {
  name: string;
  description: string;
  mode: 'rules' | 'ai';
  rules: CommitmentRule[];
  color?: string;
}

export interface PublicEventType {
  name: string;
  description: string;
  ownerName: string;
  durationMinutes: number;
  /** The event type's default length; listed first in the picker. */
  defaultDurationMinutes?: number;
  durationOptions: number[];
  /** The host's timezone, offered as a shortcut in the timezone picker. */
  timezone: string;
  availabilitySummary: string;
  /** "zoom" when the meeting happens on Zoom. */
  location?: 'zoom' | null;
}

export interface Booking {
  id: string;
  eventTypeId: string;
  /** Internal name, for the owner's own list. */
  eventTypeName: string;
  eventTypeExternalName?: string;
  name: string;
  email: string;
  notes: string;
  start: string;
  end: string;
  durationMinutes?: number;
  timezone: string;
  googleEventLink: string | null;
  status: string;
  createdAt: string;
  /** Guest-facing links, also written into the calendar invite. */
  cancelUrl: string | null;
  rescheduleUrl: string | null;
}

/** What a cancel/reschedule page may see, addressed by the manage token. */
export interface ManagedBooking {
  eventTypeName: string;
  ownerName: string;
  name: string;
  email: string;
  notes: string;
  start: string;
  end: string;
  timezone: string;
  durationMinutes: number | null;
  status: string;
}

export interface CalendarStatus {
  connected: boolean;
  connectedAt: string | null;
  scopes: string[];
}

/** A link to an event type that works for one booking and expires after two weeks. */
export interface OneOffLink {
  id: string;
  slug: string;
  /** Who or what it's for, in your words. */
  description: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  state: 'open' | 'used' | 'expired';
  /** Optional date range (YYYY-MM-DD) restricting which slots are shown. */
  rangeStart?: string | null;
  rangeEnd?: string | null;
  /** Meeting lengths for this link only; null means the event type's. */
  durations?: EventTypeDurations | null;
}
