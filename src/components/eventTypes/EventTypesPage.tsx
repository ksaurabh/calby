import { useCallback, useEffect, useState } from 'react';
import { OneOffLinks } from './OneOffLinks';
import type { CalendarStatus, Colleague, CommitmentType, EventType, MeetingLocation, Organizer } from '../../types';
import { api } from '../../utils/api';
import { navigate } from '../../utils/navigate';
import { useLinkFont } from '../../utils/preferences';
import { Button, Modal } from '../common';
import { EventTypeForm } from './EventTypeForm';

type OrganizerSlot = { email: string; name: string; slots7: number; slots14: number; error?: string };
type SlotCounts = Record<string, { organizers: OrganizerSlot[]; loaded: boolean; error?: string }>;

const API_URL = import.meta.env.VITE_API_URL || '';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function minutesToLabel(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h < 12 ? 'am' : 'pm';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour12}:${String(m).padStart(2, '0')}${suffix}` : `${hour12}${suffix}`;
}

/** A plain-English readback of what the agent understood, so it can be checked. */
function rulesSummary(eventType: EventType) {
  const r = eventType.rules;
  const days = r.weekdays.length === 7 ? 'every day' : r.weekdays.map(d => DAY_NAMES[d]).join(', ');
  const lengths = r.durationOptions?.length ? r.durationOptions : [r.durationMinutes];
  const parts = [
    `${lengths.join(' / ')} min`,
    days,
    `${minutesToLabel(r.startMinute)}–${minutesToLabel(r.endMinute)} ${r.timezone}`,
    `${r.horizonWeeks} week${r.horizonWeeks === 1 ? '' : 's'} ahead`,
  ];
  if (r.minNoticeHours) parts.push(`${r.minNoticeHours}h notice`);
  if (r.bufferMinutes) parts.push(`${r.bufferMinutes} min buffer`);
  if (r.maxPerDay) parts.push(`max ${r.maxPerDay}/day`);
  return parts.join(' · ');
}

export function EventTypesPage() {
  const linkFont = useLinkFont().className;
  const [eventTypes, setEventTypes] = useState<EventType[]>([]);
  const [calendar, setCalendar] = useState<CalendarStatus | null>(null);
  const [commitmentTypes, setCommitmentTypes] = useState<CommitmentType[]>([]);
  const [colleagues, setColleagues] = useState<Colleague[]>([]);
  const [zoomConnected, setZoomConnected] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<EventType | null>(null);
  // Cloning: the form starts from this event type but saves as a new one.
  const [cloneOf, setCloneOf] = useState<EventType | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [slotCounts, setSlotCounts] = useState<SlotCounts>({});

  const load = useCallback(async () => {
    try {
      const [{ eventTypes }, status, commitments, team, integrations] = await Promise.all([
        api.listEventTypes(),
        api.calendarStatus(),
        api.listCommitmentTypes(),
        api.listColleagues(),
        api.integrations().catch(() => null),
      ]);
      setEventTypes(eventTypes);
      setCalendar(status);
      setCommitmentTypes(commitments.commitmentTypes);
      setColleagues(team.colleagues);
      setZoomConnected(!!integrations?.zoom.connected);
      // Load slot counts in the background — don't block render.
      for (const et of eventTypes) {
        api.organizerSlots(et.id)
          .then(data => setSlotCounts(prev => ({ ...prev, [et.id]: { organizers: data.organizers, loaded: true } })))
          .catch(err => setSlotCounts(prev => ({ ...prev, [et.id]: { organizers: [], loaded: true, error: (err as Error).message } })));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Initial load; state settles once the fetches resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();

    // The calendar connect flow returns here with a status in the query string.
    const params = new URLSearchParams(window.location.search);
    const result = params.get('calendar');
    if (result) {
      setNotice(
        result === 'connected'
          ? 'Google Calendar connected.'
          : 'Could not connect Google Calendar. Please try again.'
      );
      window.history.replaceState({}, '', '/event-types');
    }
  }, [load]);

  const bookingUrl = (eventType: EventType) => `${window.location.origin}/book/${eventType.slug}`;

  const copyLink = async (eventType: EventType) => {
    const url = bookingUrl(eventType);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(eventType.id);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      window.prompt('Copy this booking link:', url);
    }
  };

  const closeForm = () => {
    setShowForm(false);
    setEditing(null);
    setCloneOf(null);
  };

  const startClone = (eventType: EventType) => {
    setEditing(null);
    setCloneOf({
      ...eventType,
      name: `${eventType.name} (copy)`,
      externalName: eventType.externalName && eventType.externalName !== eventType.name
        ? eventType.externalName
        : '',
    });
    setShowForm(true);
  };

  const handleSubmit = async (values: {
    name: string;
    externalName: string;
    description: string;
    guidance: string;
    timezone: string;
    bookOverCommitmentTypeIds: string[];
    colleagueEmails: string[];
    meetingLocation: MeetingLocation;
    organizerMode: 'single' | 'multiple';
    organizers: Organizer[];
    ccEmails: string[];
  }) => {
    if (editing) {
      await api.updateEventType(editing.id, values);
    } else {
      await api.createEventType(values);
    }
    closeForm();
    await load();
  };

  const toggleActive = async (eventType: EventType) => {
    await api.updateEventType(eventType.id, { active: !eventType.active });
    await load();
  };

  const remove = async (eventType: EventType) => {
    if (!window.confirm(`Delete "${eventType.name}"? Its booking link will stop working.`)) return;
    await api.deleteEventType(eventType.id);
    await load();
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect Google Calendar? Booking pages will stop working until you reconnect.')) return;
    await api.disconnectCalendar();
    await load();
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Event types</h1>
          <p className="text-sm text-gray-500 mt-1">
            Describe your availability in plain English; share the link; people book real
            time on your calendar.
          </p>
        </div>
        <Button onClick={() => { setEditing(null); setCloneOf(null); setShowForm(true); }} disabled={!calendar?.connected}>
          + New event type
        </Button>
      </div>

      {notice && <div className="rounded-lg bg-green-50 text-green-800 px-4 py-3 text-sm mb-4">{notice}</div>}
      {error && <div className="rounded-lg bg-red-50 text-red-700 px-4 py-3 text-sm mb-4">{error}</div>}

      {/* Calendar connection */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6 flex items-center justify-between gap-4">
        <div>
          <h2 className="font-medium text-gray-900">Google Calendar</h2>
          <p className="text-sm text-gray-500 mt-1">
            {calendar?.connected
              ? 'Connected — availability comes from your primary calendar, and bookings are written to it.'
              : 'Connect your calendar so the agent can read your free time and create invites.'}
          </p>
        </div>
        {calendar?.connected ? (
          <Button variant="secondary" onClick={disconnect}>Disconnect</Button>
        ) : (
          <Button onClick={() => { window.location.href = `${API_URL}/api/calendar/connect`; }}>
            Connect calendar
          </Button>
        )}
      </div>

      {loading ? (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-500">Loading…</div>
      ) : eventTypes.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
          <div className="text-4xl mb-3">🗓</div>
          <h2 className="font-medium text-gray-900">No event types yet</h2>
          <p className="text-sm text-gray-500 mt-1">
            {calendar?.connected
              ? 'Create one to get a shareable booking link.'
              : 'Connect your Google Calendar first.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {eventTypes.map(eventType => (
            <div key={eventType.id} className="bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-gray-900">{eventType.name}</h3>
                    {!eventType.active && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">paused</span>
                    )}
                  </div>
                  {eventType.externalName && eventType.externalName !== eventType.name && (
                    <p className="text-xs text-gray-500 mt-0.5">
                      Guests see: <span className="text-gray-700">{eventType.externalName}</span>
                    </p>
                  )}
                  {eventType.description && (
                    <p className="text-sm text-gray-600 mt-1">{eventType.description}</p>
                  )}
                  <p className="text-sm text-gray-500 mt-2 italic">“{eventType.guidance}”</p>
                  <p className="text-xs text-gray-500 mt-2">
                    <span className="font-medium text-gray-700">Agent read this as:</span>{' '}
                    {rulesSummary(eventType)}
                    {eventType.rulesSource === 'text' && (
                      <span className="text-amber-600"> · parsed without the model</span>
                    )}
                  </p>
                  {eventType.rules.summary && (
                    <p className="text-xs text-gray-500 mt-1">{eventType.rules.summary}</p>
                  )}
                  {eventType.bookOverCommitmentTypeIds?.length > 0 && (
                    <p className="text-xs text-gray-500 mt-1 flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-gray-700">OK to book over:</span>
                      {eventType.bookOverCommitmentTypeIds.map(id => {
                        const type = commitmentTypes.find(t => t.id === id);
                        if (!type) return null;
                        return (
                          <span
                            key={id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border"
                            style={{ backgroundColor: `${type.color}18`, borderColor: type.color }}
                          >
                            {type.name}
                          </span>
                        );
                      })}
                    </p>
                  )}
                  {eventType.colleagueEmails?.length > 0 && (
                    <p className="text-xs text-gray-500 mt-1 flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-gray-700">Also has to be free:</span>
                      {eventType.colleagueEmails.map(email => (
                        <span
                          key={email}
                          className="inline-flex items-center px-2 py-0.5 rounded-full border border-gray-300 bg-gray-50"
                        >
                          {colleagues.find(c => c.email === email)?.name || email}
                        </span>
                      ))}
                    </p>
                  )}
                  {(() => {
                    const sc = slotCounts[eventType.id];
                    if (!sc?.loaded) return (
                      <p className="text-xs text-gray-400 mt-1">Loading slot counts…</p>
                    );
                    if (sc.error) return null;
                    if (sc.organizers.length === 0) return null;
                    const isMulti = eventType.organizerMode === 'multiple' && sc.organizers.length > 1;
                    return (
                      <div className="mt-1 space-y-0.5">
                        {isMulti ? sc.organizers.map(o => (
                          <p key={o.email} className="text-xs text-gray-500">
                            <span className="font-medium text-gray-700">{o.name || o.email}:</span>{' '}
                            {o.error
                              ? <span className="text-amber-600">{o.error}</span>
                              : <>{o.slots7} open next 7d &middot; {o.slots14} next 14d</>
                            }
                          </p>
                        )) : (
                          <p className="text-xs text-gray-500">
                            {sc.organizers[0]?.error
                              ? <span className="text-amber-600">{sc.organizers[0].error}</span>
                              : <>{sc.organizers[0]?.slots7 ?? 0} open slots next 7 days &middot; {sc.organizers[0]?.slots14 ?? 0} next 14 days</>
                            }
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  <Button variant="ghost" onClick={() => navigate(`/preview/${eventType.id}`)}>
                    Preview slots
                  </Button>
                  <Button variant="ghost" onClick={() => { setCloneOf(null); setEditing(eventType); setShowForm(true); }}>Edit</Button>
                  <Button variant="ghost" onClick={() => startClone(eventType)}>Clone</Button>
                  <Button variant="ghost" onClick={() => toggleActive(eventType)}>
                    {eventType.active ? 'Pause' : 'Resume'}
                  </Button>
                  <Button variant="ghost" onClick={() => remove(eventType)}>Delete</Button>
                </div>
              </div>

              <div className="mt-4 flex items-center gap-2 border-t border-gray-100 pt-4">
                <code className={`flex-1 truncate ${linkFont} text-xs bg-gray-50 rounded-lg px-3 py-2 text-gray-700`}>
                  {bookingUrl(eventType)}
                </code>
                <Button variant="secondary" onClick={() => copyLink(eventType)}>
                  {copied === eventType.id ? 'Copied' : 'Copy link'}
                </Button>
                <Button variant="secondary" onClick={() => navigate(`/quick-preview/${eventType.id}`)}>
                  Quick preview
                </Button>
                <a
                  href={`/book/${eventType.slug}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm text-blue-600 hover:text-blue-800 px-2"
                >
                  Open
                </a>
              </div>
              <OneOffLinks eventTypeId={eventType.id} />
            </div>
          ))}
        </div>
      )}

      <Modal
        isOpen={showForm}
        onClose={closeForm}
        title={editing ? 'Edit event type' : cloneOf ? `Clone “${cloneOf.name.replace(/ \(copy\)$/, '')}”` : 'New event type'}
      >
        <EventTypeForm
          key={editing?.id || (cloneOf ? `clone-${cloneOf.id}` : 'new')}
          eventType={editing || cloneOf || undefined}
          asNew={!editing}
          commitmentTypes={commitmentTypes}
          colleagues={colleagues}
          zoomConnected={zoomConnected}
          onSubmit={handleSubmit}
          onCancel={closeForm}
        />
      </Modal>

    </div>
  );
}
