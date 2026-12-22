import type {
  ZoomSummary,
  TodoReport,
  SavedTodoReport,
  OneOffLink,
  TodoPriority,
  IgnoreRule,
  IntegrationStatus,
  AttendedMeeting,
  CalendarEntry,
  RecordingSource,
  AssistantChatSession,
  AssistantChatSummary,
  ChatAssistant,
  LlmTrace,
  Note,
  Booking,
  CalendarEvent,
  CalendarStatus,
  Colleague,
  ChatMessage,
  ColleagueCalendar,
  CommitmentRule,
  CommitmentType,
  CommitmentTypeInput,
  EventType,
  EventTypeDurations,
  EventTypeInput,
  ManagedBooking,
  Org,
  OrgInput,
  PublicEventType,
  Role,
  SchedulingRules,
  SlotDay,
  User,
  VirtualAssistant,
} from '../types';

const API_URL = import.meta.env.VITE_API_URL || '';

/** A proposed guidance edit that would let one time be booked, checked by the server. */
export interface GuidanceSuggestion {
  guidance: string;
  change: string;
  readAs: string;
  /** The guidance no longer stands in the way of the time. */
  verified: boolean;
  /** The time would actually be offered (nothing else blocks it either). */
  opensSlot: boolean;
  remainingReasons: { code: string; detail: string }[];
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || 'Request failed');
  }

  return response.json();
}

export const api = {
  // Session
  setActiveRole: (role: Role) =>
    request<{ ok: boolean; role: Role; actualRole: Role }>('/api/session/role', {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),

  // Calendar connection
  calendarStatus: () => request<CalendarStatus>('/api/calendar/status'),

  disconnectCalendar: () =>
    request<{ connected: boolean }>('/api/calendar/connect', { method: 'DELETE' }),

  // The owner's own calendar, labelled by commitment type
  calendarEvents: (window?: { back: number; forward: number }) =>
    request<{
      events: CalendarEvent[];
      commitmentTypes: CommitmentType[];
      /** "Let AI decide" types: type id -> ids of matching entries. */
      aiMatches: Record<string, string[]>;
      aiErrors: string[];
      timezone: string;
      ownerEmail: string;
      from: string;
      to: string;
    }>(`/api/calendar/events${window ? `?back=${window.back}&forward=${window.forward}` : ''}`),

  askCalendar: (question: string, history: ChatMessage[]) =>
    request<{ answer: string; eventsConsidered: number; timezone: string }>('/api/calendar/ask', {
      method: 'POST',
      body: JSON.stringify({ question, history }),
    }),

  // LLM cost
  usage: (scope: 'me' | 'org' = 'me') =>
    request<{
      scope: 'me' | 'org';
      canSeeOrg: boolean;
      timezone: string;
      days: number;
      last24h: { costUsd: number; calls: number };
      total: { costUsd: number; calls: number };
      daily: { date: string; costUsd: number; calls: number; inputTokens: number; outputTokens: number }[];
      byFeature: { feature: string; costUsd: number; calls: number }[];
    }>(`/api/usage?scope=${scope}`),

  // Commitment types
  listCommitmentTypes: () =>
    request<{ commitmentTypes: CommitmentType[]; colors: string[] }>('/api/commitment-types'),

  createCommitmentType: (data: CommitmentTypeInput) =>
    request<CommitmentType>('/api/commitment-types', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateCommitmentType: (id: string, data: Partial<CommitmentTypeInput>) =>
    request<CommitmentType>(`/api/commitment-types/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  translateRules: (description: string) =>
    request<{ rules: CommitmentRule[] }>('/api/commitment-types/translate', {
      method: 'POST',
      body: JSON.stringify({ description }),
    }),

  aiPreview: (description: string, window: { back: number; forward: number }) =>
    request<{ matchedIds: string[]; error: string | null }>('/api/commitment-types/ai-preview', {
      method: 'POST',
      body: JSON.stringify({ description, ...window }),
    }),

  reorderCommitmentTypes: (ids: string[]) =>
    request<{ commitmentTypes: CommitmentType[] }>('/api/commitment-types-order', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),

  deleteCommitmentType: (id: string) =>
    request<{ success: boolean }>(`/api/commitment-types/${id}`, { method: 'DELETE' }),

  // Event types
  // Colleagues on your domain, for checking their availability too
  listColleagues: () => request<{ colleagues: Colleague[] }>('/api/colleagues'),

  listEventTypes: () => request<{ eventTypes: EventType[] }>('/api/event-types'),

  createEventType: (data: EventTypeInput) =>
    request<EventType>('/api/event-types', { method: 'POST', body: JSON.stringify(data) }),

  updateEventType: (id: string, data: Partial<EventTypeInput>) =>
    request<EventType>(`/api/event-types/${id}`, { method: 'PUT', body: JSON.stringify(data) }),

  deleteEventType: (id: string) =>
    request<{ success: boolean }>(`/api/event-types/${id}`, { method: 'DELETE' }),

  organizerSlots: (eventTypeId: string) =>
    request<{
      organizers: Array<{ email: string; name: string; slots7: number; slots14: number; error?: string }>;
    }>(`/api/event-types/${eventTypeId}/organizer-slots`),

  // Steps a slow request has gone through so far (see progressId params).
  progress: (id: string) =>
    request<{ steps: { message: string; offsetMs: number }[]; elapsedMs: number }>(
      `/api/progress/${encodeURIComponent(id)}`
    ),

  // The owner's preview. `guidance` previews unsaved guidance; `refresh`
  // re-reads the calendar from Google instead of using the recent copy.
  eventTypeAvailability: (
    id: string,
    options: { durationMinutes?: number; guidance?: string; refresh?: boolean } = {},
    progressId?: string
  ) =>
    request<{
      days: SlotDay[];
      rules: SchedulingRules;
      guidance: string;
      draft: boolean;
      events: CalendarEvent[];
      commitmentTypes: CommitmentType[];
      durationMinutes: number;
      reviewNote: string | null;
      drops: { start: string; reason: string }[];
      calendarFetchedAt: string;
    }>(
      `/api/event-types/${id}/availability${progressId ? `?progress=${encodeURIComponent(progressId)}` : ''}`,
      { method: 'POST', body: JSON.stringify(options) }
    ),

  // What the public link shows, plus your calendar — fast, from the recent copy.
  quickPreview: (id: string, options: { durationMinutes?: number; refresh?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (options.durationMinutes) q.set('duration', String(options.durationMinutes));
    if (options.refresh) q.set('refresh', '1');
    const qs = q.toString();
    return request<{
      eventType: PublicEventType;
      active: boolean;
      slug: string;
      days: SlotDay[];
      events: CalendarEvent[];
      busy: { start: string; end: string }[];
      colleagues: ColleagueCalendar[];
      commitmentTypes: CommitmentType[];
      calendarFetchedAt: string;
    }>(`/api/event-types/${id}/quick-preview${qs ? `?${qs}` : ''}`);
  },

  oneOffLinks: (eventTypeId: string) =>
    request<{ links: OneOffLink[] }>(`/api/event-types/${eventTypeId}/one-off-links`),

  createOneOffLink: (
    eventTypeId: string,
    description: string,
    options?: { rangeStart?: string; rangeEnd?: string; durations?: EventTypeDurations },
  ) =>
    request<{ link: OneOffLink }>(`/api/event-types/${eventTypeId}/one-off-links`, {
      method: 'POST',
      body: JSON.stringify({ description, ...options }),
    }),

  deleteOneOffLink: (eventTypeId: string, linkId: string) =>
    request<{ ok: boolean }>(`/api/event-types/${eventTypeId}/one-off-links/${encodeURIComponent(linkId)}`, {
      method: 'DELETE',
    }),

  listBookings: () => request<{ bookings: Booking[] }>('/api/bookings'),

  suggestSlots: (
    eventTypeId: string,
    options: {
      count: number;
      fromBusinessDay: number;
      toBusinessDay: number;
      durationMinutes: number;
      guidance?: string;
    }
  ) =>
    request<{
      slots: { start: string; end: string }[];
      consideredDays: string[];
      totalAvailable: number;
      count: number;
      fromBusinessDay: number;
      toBusinessDay: number;
      durationMinutes: number;
      timezone: string;
    }>(`/api/event-types/${eventTypeId}/suggest-slots`, {
      method: 'POST',
      body: JSON.stringify(options),
    }),

  explainSlot: (eventTypeId: string, start: string, durationMinutes: number, guidance?: string) =>
    request<{
      start: string;
      durationMinutes: number;
      open: boolean;
      reasons: { code: string; detail: string }[];
      explanation: string;
      explained: boolean;
      fixableByGuidance: boolean;
      suggestion: GuidanceSuggestion | null;
      guidance: string;
      draft: boolean;
      readAs: string;
      calendarFetchedAt: string;
    }>(`/api/event-types/${eventTypeId}/slot-explanation`, {
      method: 'POST',
      body: JSON.stringify({ start, durationMinutes, guidance }),
    }),

  // Public booking page (no authentication)
  bookingPage: (slug: string, durationMinutes?: number) =>
    request<{ eventType: PublicEventType; days: SlotDay[]; oneOffExpiresAt?: string | null }>(
      `/api/book/${slug}${durationMinutes ? `?duration=${durationMinutes}` : ''}`
    ),

  book: (
    slug: string,
    data: { start: string; name: string; email: string; notes: string; durationMinutes: number }
  ) =>
    request<{
      ok: boolean;
      booking: {
        start: string; end: string; timezone: string; name: string; email: string;
        eventTypeName: string; ownerName: string; cancelUrl: string; rescheduleUrl: string;
      };
    }>(`/api/book/${slug}`, { method: 'POST', body: JSON.stringify(data) }),

  // Manage an existing booking from the links in the calendar invite
  managedBooking: (token: string) =>
    request<{ booking: ManagedBooking; days: SlotDay[] }>(`/api/booking/${token}`),

  cancelBooking: (token: string, reason: string) =>
    request<{ ok: boolean; alreadyCancelled?: boolean }>(`/api/booking/${token}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  rescheduleBooking: (token: string, start: string) =>
    request<{ ok: boolean; booking: ManagedBooking }>(`/api/booking/${token}/reschedule`, {
      method: 'POST',
      body: JSON.stringify({ start }),
    }),

  // Orgs
  listOrgs: () => request<{ orgs: Org[] }>('/api/orgs'),

  createOrg: (org: OrgInput) =>
    request<Org>('/api/orgs', { method: 'POST', body: JSON.stringify(org) }),

  updateOrg: (id: string, updates: Partial<OrgInput>) =>
    request<Org>(`/api/orgs/${id}`, { method: 'PUT', body: JSON.stringify(updates) }),

  deleteOrg: (id: string) =>
    request<{ success: boolean }>(`/api/orgs/${id}`, { method: 'DELETE' }),

  setOrgAnthropicKey: (id: string, apiKey: string) =>
    request<Org>(`/api/orgs/${id}/anthropic-key`, {
      method: 'PUT',
      body: JSON.stringify({ apiKey }),
    }),

  removeOrgAnthropicKey: (id: string) =>
    request<Org>(`/api/orgs/${id}/anthropic-key`, { method: 'DELETE' }),

  // Your own Avoma and Gong connections
  integrations: () =>
    request<{ avoma: IntegrationStatus; gong: IntegrationStatus; zoom: IntegrationStatus }>('/api/settings/integrations'),

  setAvoma: (apiKey: string) =>
    request<{ avoma: IntegrationStatus; gong: IntegrationStatus; zoom: IntegrationStatus }>('/api/settings/avoma', {
      method: 'PUT',
      body: JSON.stringify({ apiKey }),
    }),

  setGong: (accessKey: string, secretKey: string) =>
    request<{ avoma: IntegrationStatus; gong: IntegrationStatus; zoom: IntegrationStatus }>('/api/settings/gong', {
      method: 'PUT',
      body: JSON.stringify({ accessKey, secretKey }),
    }),

  setZoom: (creds: { accountId: string; clientId: string; clientSecret: string; userEmail: string }) =>
    request<{ avoma: IntegrationStatus; gong: IntegrationStatus; zoom: IntegrationStatus }>('/api/settings/zoom', {
      method: 'PUT',
      body: JSON.stringify(creds),
    }),

  // Your saved credentials in full, to edit or copy them
  integrationCredentials: (service: 'avoma' | 'gong' | 'zoom') =>
    request<Record<string, string>>(`/api/settings/${service}/credentials`),

  removeIntegration: (service: 'avoma' | 'gong' | 'zoom') =>
    request<{ avoma: IntegrationStatus; gong: IntegrationStatus; zoom: IntegrationStatus }>(`/api/settings/${service}`, { method: 'DELETE' }),

  // Recordings from Avoma and Gong, and calendar meetings without one
  recordings: (options: { days: number; scope: 'me' | 'all'; refresh?: boolean }, progressId?: string) =>
    request<{
      days: number;
      scope: 'me' | 'all';
      from: string;
      to: string;
      fetchedAt: string;
      timezone: string;
      avoma: RecordingSource;
      gong: RecordingSource;
      zoom: RecordingSource;
      calendar: {
        connected: boolean;
        error: string | null;
        meetings: AttendedMeeting[];
        unrecorded: AttendedMeeting[];
        ignored: AttendedMeeting[];
        /** Every event in the window that has started. */
        events?: CalendarEntry[];
      };
      ignoreRules: IgnoreRule[];
    }>(`/api/recordings?${new URLSearchParams({
      days: String(options.days),
      scope: options.scope,
      ...(options.refresh ? { refresh: '1' } : {}),
      ...(progressId ? { progress: progressId } : {}),
    })}`),

  // What Avoma says about one meeting (live), to check its recorded status
  avomaMeeting: (uuid: string) =>
    request<{
      signals: Record<string, string | number | boolean | null>;
      recorded: boolean | null;
      reason: string;
    }>(`/api/recordings/avoma/${encodeURIComponent(uuid)}`),

  // Zoom-only meetings: a summary, and the recording file
  zoomSummary: (id: string, refresh = false, progressId?: string) =>
    request<{ summary: ZoomSummary }>(
      `/api/recordings/zoom/summary${progressId ? `?progress=${encodeURIComponent(progressId)}` : ''}`,
      { method: 'POST', body: JSON.stringify({ id, refresh }) }
    ),

  zoomDownloadUrl: (id: string) => `${API_URL}/api/recordings/zoom/download?id=${encodeURIComponent(id)}`,

  // To-do report from your recorded meetings' summary notes
  todoReport: () => request<{ report: TodoReport | null }>('/api/recordings/todos'),

  createTodoReport: (days: number, progressId?: string) =>
    request<{ report: TodoReport }>(
      `/api/recordings/todos${progressId ? `?progress=${encodeURIComponent(progressId)}` : ''}`,
      { method: 'POST', body: JSON.stringify({ days }) }
    ),

  savedTodoReports: () => request<{ saved: SavedTodoReport[] }>('/api/recordings/todos/saved'),

  saveTodoReport: () =>
    request<{ saved: SavedTodoReport }>('/api/recordings/todos/saved', { method: 'POST' }),

  markLatestTodo: (key: string, done: boolean) =>
    request<{ report: TodoReport }>('/api/recordings/todos/done', {
      method: 'PATCH',
      body: JSON.stringify({ key, done }),
    }),

  markTodo: (id: string, key: string, done: boolean) =>
    request<{ saved: SavedTodoReport }>(`/api/recordings/todos/saved/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ key, done }),
    }),

  setTodoPriority: (key: string, priority: TodoPriority) =>
    request<{ report: TodoReport }>('/api/recordings/todos/priority', {
      method: 'PATCH',
      body: JSON.stringify({ key, priority }),
    }),

  setSavedTodoPriority: (id: string, key: string, priority: TodoPriority) =>
    request<{ saved: SavedTodoReport }>(`/api/recordings/todos/saved/${encodeURIComponent(id)}/priority`, {
      method: 'PATCH',
      body: JSON.stringify({ key, priority }),
    }),

  deleteSavedTodoReport: (id: string) =>
    request<{ ok: boolean }>(`/api/recordings/todos/saved/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Meetings you don't want flagged as unrecorded
  ignoreMeeting: (meeting: {
    eventId: string;
    title: string;
    start: string;
    recurringEventId: string | null;
    always: boolean;
    /** "Always hide": match on title plus these attendees instead. */
    match?: 'title-attendees';
    attendeeEmails?: string[];
  }) =>
    request<{ ok: boolean; rule: IgnoreRule | null }>('/api/recordings/ignore', {
      method: 'POST',
      body: JSON.stringify(meeting),
    }),

  unignoreMeeting: (eventId: string) =>
    request<{ ok: boolean }>(`/api/recordings/ignore/${encodeURIComponent(eventId)}`, { method: 'DELETE' }),

  removeIgnoreRule: (id: string) =>
    request<{ ok: boolean }>(`/api/recordings/ignore-rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Users
  listUsers: () =>
    request<{ users: User[]; scopedToDomains: string[] | null }>('/api/users'),

  createUser: (data: { email: string; name: string }) =>
    request<User & { canSignIn: boolean }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  deleteUser: (email: string) =>
    request<{ success: boolean; releasedOrgs: boolean }>(
      `/api/users/${encodeURIComponent(email)}`,
      { method: 'DELETE' }
    ),

  setUserRole: (email: string, role: 'user' | 'admin') =>
    request<User>(`/api/users/${encodeURIComponent(email)}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),

  // Notes — context for your virtual assistant
  listNotes: () => request<{ notes: Note[]; maxChars: number }>('/api/notes'),

  createNote: (data: { title: string; body: string }) =>
    request<Note>('/api/notes', { method: 'POST', body: JSON.stringify(data) }),

  updateNote: (id: string, data: { title?: string; body?: string }) =>
    request<Note>(`/api/notes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),

  deleteNote: (id: string) =>
    request<{ success: boolean }>(`/api/notes/${id}`, { method: 'DELETE' }),

  // Chat with your virtual assistant
  chatAssistants: () => request<{ assistants: ChatAssistant[] }>('/api/chat/assistants'),

  listChatSessions: () => request<{ sessions: AssistantChatSummary[] }>('/api/chat/sessions'),

  createChatSession: (assistantId?: string) =>
    request<AssistantChatSession>('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ assistantId }),
    }),

  chatSession: (id: string) => request<AssistantChatSession>(`/api/chat/sessions/${id}`),

  deleteChatSession: (id: string) =>
    request<{ success: boolean }>(`/api/chat/sessions/${id}`, { method: 'DELETE' }),

  regenerateChatMessage: (id: string, index: number) =>
    request<AssistantChatSession>(`/api/chat/sessions/${id}/messages/${index}/regenerate`, {
      method: 'POST',
    }),

  selectChatVersion: (id: string, index: number, version: number) =>
    request<AssistantChatSession>(`/api/chat/sessions/${id}/messages/${index}/version`, {
      method: 'PUT',
      body: JSON.stringify({ version }),
    }),

  chatTrace: (id: string, index: number, version: number) =>
    request<LlmTrace>(`/api/chat/sessions/${id}/messages/${index}/trace?version=${version}`),

  sendChatMessage: (id: string, content: string) =>
    request<AssistantChatSession>(`/api/chat/sessions/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  // Virtual assistants
  listVirtualAssistants: () =>
    request<{ assistants: VirtualAssistant[] }>('/api/virtual-assistants'),

  createVirtualAssistant: (data: { firstName: string; lastName: string; email: string }) =>
    request<VirtualAssistant>('/api/virtual-assistants', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  deleteVirtualAssistant: (id: string) =>
    request<{ success: boolean }>(`/api/virtual-assistants/${id}`, { method: 'DELETE' }),

  disconnectVirtualAssistant: (id: string) =>
    request<VirtualAssistant>(`/api/virtual-assistants/${id}/connect`, { method: 'DELETE' }),

  checkVirtualAssistant: (id: string) =>
    request<{
      result: { checked?: number; replied?: number; error?: string; skipped?: string; limited?: boolean };
      assistant: VirtualAssistant;
    }>(`/api/virtual-assistants/${id}/check`, { method: 'POST' }),

  // Domains
  listDomains: () => request<{ domains: string[]; alwaysAllowed: string[] }>('/api/domains'),

  addDomain: (domain: string) =>
    request<{ domains: string[]; alwaysAllowed: string[] }>('/api/domains', {
      method: 'POST',
      body: JSON.stringify({ domain }),
    }),

  removeDomain: (domain: string) =>
    request<{ domains: string[]; alwaysAllowed: string[] }>(
      `/api/domains/${encodeURIComponent(domain)}`,
      { method: 'DELETE' }
    ),
};
