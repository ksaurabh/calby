import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { durationsOf } from '../../utils/durations';
import { OneOffLinks } from './OneOffLinks';
import type { CalendarStatus, Colleague, CommitmentType, EventType, EventTypeDurations, MeetingLocation, Organizer } from '../../types';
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

function rulesSummary(eventType: EventType, verbose = false) {
  const r = eventType.rules;
  const days = r.weekdays.length === 7 ? 'every day' : r.weekdays.map(d => DAY_NAMES[d]).join(', ');
  const lengths = r.durationOptions?.length ? r.durationOptions : [r.durationMinutes];
  const parts = verbose ? [
    `${lengths.join(' / ')} min`,
    days,
    `${minutesToLabel(r.startMinute)}–${minutesToLabel(r.endMinute)} ${r.timezone}`,
    `${r.horizonWeeks} week${r.horizonWeeks === 1 ? '' : 's'} ahead`,
  ] : [
    `${lengths.join('/')}m`,
    days,
    `${minutesToLabel(r.startMinute)}–${minutesToLabel(r.endMinute)} ${r.timezone}`,
    `${r.horizonWeeks}wk`,
  ];
  if (r.minNoticeHours) parts.push(verbose ? `${r.minNoticeHours}h notice` : `${r.minNoticeHours}h notice`);
  if (r.bufferMinutes) parts.push(verbose ? `${r.bufferMinutes} min buffer` : `${r.bufferMinutes}m buffer`);
  if (r.maxPerDay) parts.push(`max ${r.maxPerDay}/day`);
  return parts.join(' · ');
}

// --- Icons ---
const IconGrid = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
    <rect x="1" y="1" width="6" height="6" rx="1"/><rect x="9" y="1" width="6" height="6" rx="1"/>
    <rect x="1" y="9" width="6" height="6" rx="1"/><rect x="9" y="9" width="6" height="6" rx="1"/>
  </svg>
);
const IconList = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
    <rect x="1" y="2" width="14" height="2.5" rx="1"/><rect x="1" y="6.75" width="14" height="2.5" rx="1"/>
    <rect x="1" y="11.5" width="14" height="2.5" rx="1"/>
  </svg>
);

// --- Compact card action menu ---
function CardMenu({
  eventType,
  onEdit,
  onClone,
  onToggleActive,
  onDelete,
  onCopyLink,
  onPreview,
}: {
  eventType: EventType;
  onEdit: () => void;
  onClone: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
  onCopyLink: () => void;
  onPreview: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div ref={ref} className="relative" onClick={e => e.stopPropagation()}>
      <button
        className="w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-700 text-base leading-none"
        onClick={() => setOpen(o => !o)}
        title="Actions"
      >
        &middot;&middot;&middot;
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-30 bg-white border border-gray-200 rounded-lg shadow-lg py-1 min-w-36 text-sm">
          {[
            ['Edit', onEdit],
            ['Clone', onClone],
            [eventType.active ? 'Pause' : 'Resume', onToggleActive],
            ['Copy link', onCopyLink],
            ['Preview slots', onPreview],
            ['Delete', onDelete],
          ].map(([label, fn]) => (
            <button
              key={label as string}
              className={`block w-full text-left px-3 py-1.5 hover:bg-gray-50 ${label === 'Delete' ? 'text-red-600' : 'text-gray-700'}`}
              onClick={() => { setOpen(false); (fn as () => void)(); }}
            >
              {label as string}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Compact card ---
function CompactCard({
  eventType,
  commitmentTypes,
  isDragging,
  isDragOver,
  isSelected,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onClick,
  onEdit,
  onClone,
  onToggleActive,
  onDelete,
  onCopyLink,
  onPreview,
}: {
  eventType: EventType;
  commitmentTypes: CommitmentType[];
  isDragging: boolean;
  isDragOver: boolean;
  isSelected: boolean;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
  onDragEnd: () => void;
  onClick: () => void;
  onEdit: () => void;
  onClone: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
  onCopyLink: () => void;
  onPreview: () => void;
}) {
  const bookOver = (eventType.bookOverCommitmentTypeIds || [])
    .map(id => commitmentTypes.find(t => t.id === id))
    .filter(Boolean) as CommitmentType[];

  return (
    <div
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onClick={onClick}
      className={[
        'group relative bg-white rounded-lg border p-3 transition-all cursor-pointer',
        isDragging ? 'opacity-30' : '',
        isSelected ? 'border-blue-500 ring-2 ring-blue-100' : isDragOver ? 'border-blue-400 ring-2 ring-blue-200' : 'border-gray-200 hover:border-gray-300 hover:shadow-sm',
      ].join(' ')}
    >
      {/* Row 1: drag handle + title + status + menu */}
      <div className="flex items-start gap-1 mb-1">
        {/* Drag handle — only this triggers drag */}
        <div
          draggable
          onDragStart={e => { e.stopPropagation(); onDragStart(); }}
          className="shrink-0 mt-0.5 cursor-grab text-gray-300 hover:text-gray-500 select-none"
          onClick={e => e.stopPropagation()}
          title="Drag to reorder"
        >
          <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
            <circle cx="2.5" cy="2.5" r="1.5"/><circle cx="7.5" cy="2.5" r="1.5"/>
            <circle cx="2.5" cy="7" r="1.5"/><circle cx="7.5" cy="7" r="1.5"/>
            <circle cx="2.5" cy="11.5" r="1.5"/><circle cx="7.5" cy="11.5" r="1.5"/>
          </svg>
        </div>
        <h3 className="flex-1 min-w-0 text-sm font-semibold text-gray-900 leading-tight truncate">
          {eventType.name}
        </h3>
        {!eventType.active && (
          <span className="shrink-0 text-[10px] px-1.5 py-0 rounded-full bg-gray-100 text-gray-400 mt-0.5">paused</span>
        )}
        <div className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity -mt-0.5 -mr-0.5" onClick={e => e.stopPropagation()}>
          <CardMenu
            eventType={eventType}
            onEdit={onEdit}
            onClone={onClone}
            onToggleActive={onToggleActive}
            onDelete={onDelete}
            onCopyLink={onCopyLink}
            onPreview={onPreview}
          />
        </div>
      </div>

      {/* Rows 2-3: rules summary */}
      <p className="text-xs text-gray-500 leading-snug line-clamp-2 mb-1">
        {rulesSummary(eventType)}
        {eventType.rulesSource === 'text' && <span className="text-amber-500"> *</span>}
      </p>

      {/* Rows 4-5: book over */}
      {bookOver.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 mt-1">
          <span className="text-[10px] text-gray-400 leading-none">books over</span>
          {bookOver.map(t => (
            <span
              key={t.id}
              className="inline-flex items-center gap-0.5 text-[10px] leading-none px-1.5 py-0.5 rounded-full border"
              style={{ backgroundColor: `${t.color}18`, borderColor: `${t.color}80`, color: t.color }}
            >
              {t.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Detail panel (shown to the right when a compact card is selected) ---
function DetailPanel({
  eventType,
  commitmentTypes,
  colleagues,
  linkFont,
  slotCounts,
  copied,
  onClose,
  onEdit,
  onClone,
  onToggleActive,
  onDelete,
  onCopyLink,
  onPreview,
  onQuickPreview,
}: {
  eventType: EventType;
  commitmentTypes: CommitmentType[];
  colleagues: Colleague[];
  linkFont: string;
  slotCounts: SlotCounts;
  copied: string | null;
  onClose: () => void;
  onEdit: () => void;
  onClone: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
  onCopyLink: () => void;
  onPreview: () => void;
  onQuickPreview: () => void;
}) {
  const bookingUrl = `${window.location.origin}/book/${eventType.slug}`;
  const sc = slotCounts[eventType.id];
  const bookOver = (eventType.bookOverCommitmentTypeIds || [])
    .map(id => commitmentTypes.find(t => t.id === id)).filter(Boolean) as CommitmentType[];

  return (
    <div className="bg-white rounded-xl border border-gray-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 220px)' }}>
      {/* Header */}
      <div className="flex items-start gap-2 px-4 pt-4 pb-3 border-b border-gray-100 shrink-0">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-semibold text-gray-900 text-sm leading-tight">{eventType.name}</h2>
            {!eventType.active && <span className="text-xs px-2 py-0 rounded-full bg-gray-100 text-gray-400">paused</span>}
          </div>
          {eventType.externalName && eventType.externalName !== eventType.name && (
            <p className="text-xs text-gray-500 mt-0.5">Guests see: <span className="text-gray-700">{eventType.externalName}</span></p>
          )}
        </div>
        <button onClick={onClose} className="shrink-0 w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 text-lg leading-none mt-0.5">&times;</button>
      </div>

      {/* Scrollable body */}
      <div className="overflow-y-auto flex-1 px-4 py-3 space-y-3 text-xs">

        {/* Description */}
        {eventType.description && (
          <p className="text-gray-600">{eventType.description}</p>
        )}

        {/* Guidance */}
        <div>
          <p className="text-gray-400 uppercase tracking-wide font-medium text-[10px] mb-0.5">Guidance</p>
          <p className="text-gray-700 italic">"{eventType.guidance}"</p>
        </div>

        {/* Rules */}
        <div>
          <p className="text-gray-400 uppercase tracking-wide font-medium text-[10px] mb-0.5">Agent read this as</p>
          <p className="text-gray-700 leading-relaxed">{rulesSummary(eventType, true)}</p>
          {eventType.rulesSource === 'text' && <p className="text-amber-600 mt-0.5">Parsed without the model</p>}
          {eventType.rules.summary && <p className="text-gray-500 mt-0.5">{eventType.rules.summary}</p>}
        </div>

        {/* Book over */}
        {bookOver.length > 0 && (
          <div>
            <p className="text-gray-400 uppercase tracking-wide font-medium text-[10px] mb-1">OK to book over</p>
            <div className="flex flex-wrap gap-1">
              {bookOver.map(t => (
                <span key={t.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs"
                  style={{ backgroundColor: `${t.color}18`, borderColor: t.color, color: t.color }}>
                  {t.name}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Colleagues */}
        {eventType.colleagueEmails?.length > 0 && (
          <div>
            <p className="text-gray-400 uppercase tracking-wide font-medium text-[10px] mb-1">Also has to be free</p>
            <div className="flex flex-wrap gap-1">
              {eventType.colleagueEmails.map(email => (
                <span key={email} className="inline-flex items-center px-2 py-0.5 rounded-full border border-gray-300 bg-gray-50 text-gray-700">
                  {colleagues.find(c => c.email === email)?.name || email}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Slot counts */}
        {sc && (
          <div>
            <p className="text-gray-400 uppercase tracking-wide font-medium text-[10px] mb-1">Open slots</p>
            {!sc.loaded ? (
              <p className="text-gray-400">Loading…</p>
            ) : sc.error ? null : (
              <div className="space-y-0.5">
                {(eventType.organizerMode === 'multiple' && sc.organizers.length > 1 ? sc.organizers : sc.organizers.slice(0, 1)).map(o => (
                  <p key={o.email} className="text-gray-700">
                    {eventType.organizerMode === 'multiple' && sc.organizers.length > 1 && (
                      <span className="text-gray-500">{o.name || o.email}: </span>
                    )}
                    {o.error
                      ? <span className="text-amber-600">{o.error}</span>
                      : <><span className="font-medium">{o.slots7}</span> next 7 days &middot; <span className="font-medium">{o.slots14}</span> next 14 days</>
                    }
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Booking URL */}
        <div>
          <p className="text-gray-400 uppercase tracking-wide font-medium text-[10px] mb-1">Booking link</p>
          <code className={`block truncate ${linkFont} bg-gray-50 rounded px-2 py-1.5 text-gray-700`}>{bookingUrl}</code>
        </div>
      </div>

      {/* Action bar */}
      <div className="shrink-0 border-t border-gray-100 px-3 py-2 flex flex-wrap gap-1.5">
        {[
          ['Edit', onEdit, ''],
          ['Clone', onClone, ''],
          [eventType.active ? 'Pause' : 'Resume', onToggleActive, ''],
          [copied === eventType.id ? 'Copied' : 'Copy link', onCopyLink, ''],
          ['Preview', onPreview, ''],
          ['Quick preview', onQuickPreview, ''],
        ].map(([label, fn, cls]) => (
          <button key={label as string}
            className={`text-xs px-2.5 py-1 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 ${cls as string}`}
            onClick={fn as () => void}>
            {label as string}
          </button>
        ))}
        <button
          className="text-xs px-2.5 py-1 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 ml-auto"
          onClick={onDelete}>
          Delete
        </button>
      </div>

      {/* One-off links */}
      <div className="shrink-0 border-t border-gray-100 px-4 pb-3">
        <OneOffLinks eventTypeId={eventType.id} baseDurations={durationsOf(eventType)} />
      </div>
    </div>
  );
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
  const [cloneOf, setCloneOf] = useState<EventType | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [slotCounts, setSlotCounts] = useState<SlotCounts>({});

  // View toggle: compact (default) or expanded list
  const [view, setView] = useState<'compact' | 'expanded'>(() =>
    (localStorage.getItem('et-view') as 'compact' | 'expanded') || 'compact'
  );

  // Selected card for detail panel
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Inline clone form (shown in right panel instead of modal)
  const [cloningOf, setCloningOf] = useState<EventType | null>(null);

  // Drag-to-reorder
  const [order, setOrder] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('et-order') || '[]'); } catch { return []; }
  });
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  // Folders (compact view only, localStorage-persisted)
  const [folders, setFolders] = useState<{ id: string; name: string }[]>(() => {
    try { return JSON.parse(localStorage.getItem('et-folders') || '[]'); } catch { return []; }
  });
  const [assignments, setAssignments] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('et-assignments') || '{}'); } catch { return {}; }
  });
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingFolderValue, setRenamingFolderValue] = useState('');
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);

  const sortedEventTypes = useMemo(() => {
    if (!order.length) return eventTypes;
    const idx = new Map(order.map((id, i) => [id, i]));
    return [...eventTypes].sort((a, b) => (idx.get(a.id) ?? 9999) - (idx.get(b.id) ?? 9999));
  }, [eventTypes, order]);

  const selected = useMemo(() => sortedEventTypes.find(e => e.id === selectedId) ?? null, [sortedEventTypes, selectedId]);

  const grouped = useMemo(() => {
    if (!folders.length) return null;
    const byFolder: Record<string, EventType[]> = {};
    for (const f of folders) byFolder[f.id] = [];
    const unassigned: EventType[] = [];
    for (const et of sortedEventTypes) {
      const fid = assignments[et.id];
      if (fid && byFolder[fid]) byFolder[fid].push(et);
      else unassigned.push(et);
    }
    return { byFolder, unassigned };
  }, [sortedEventTypes, assignments, folders]);

  const reorderById = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const ids = sortedEventTypes.map(e => e.id);
    const fi = ids.indexOf(fromId);
    const ti = ids.indexOf(toId);
    if (fi < 0 || ti < 0) return;
    ids.splice(fi, 1);
    ids.splice(ti, 0, fromId);
    setOrder(ids);
    localStorage.setItem('et-order', JSON.stringify(ids));
  };

  const saveFolders = (f: typeof folders) => { setFolders(f); localStorage.setItem('et-folders', JSON.stringify(f)); };
  const saveAssignments = (a: typeof assignments) => { setAssignments(a); localStorage.setItem('et-assignments', JSON.stringify(a)); };

  const createFolder = () => {
    const id = crypto.randomUUID();
    saveFolders([...folders, { id, name: 'New folder' }]);
    setRenamingFolderId(id);
    setRenamingFolderValue('New folder');
  };

  const renameFolder = (id: string, name: string) => {
    saveFolders(folders.map(f => f.id === id ? { ...f, name } : f));
    setRenamingFolderId(null);
  };

  const deleteFolder = (id: string) => {
    const count = Object.values(assignments).filter(fid => fid === id).length;
    if (count > 0 && !window.confirm(`Delete folder? ${count} event type${count === 1 ? '' : 's'} will be moved to Uncategorized.`)) return;
    const next = { ...assignments };
    for (const eid of Object.keys(next)) { if (next[eid] === id) delete next[eid]; }
    saveAssignments(next);
    saveFolders(folders.filter(f => f.id !== id));
  };

  const assignToFolder = (eventTypeId: string, folderId: string | null) => {
    const next = { ...assignments };
    if (folderId) next[eventTypeId] = folderId;
    else delete next[eventTypeId];
    saveAssignments(next);
  };

  const switchView = (v: 'compact' | 'expanded') => {
    setView(v);
    localStorage.setItem('et-view', v);
  };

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
    load();
    const params = new URLSearchParams(window.location.search);
    const result = params.get('calendar');
    if (result) {
      setNotice(result === 'connected' ? 'Google Calendar connected.' : 'Could not connect Google Calendar. Please try again.');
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

  const closeForm = () => { setShowForm(false); setEditing(null); setCloneOf(null); };

  const startClone = (eventType: EventType) => {
    // In compact view: show inline in the right panel; in expanded: use modal
    if (view === 'compact') {
      setSelectedId(null);
      setCloningOf({
        ...eventType,
        name: `${eventType.name} (copy)`,
        externalName: eventType.externalName && eventType.externalName !== eventType.name ? eventType.externalName : '',
      });
    } else {
      setEditing(null);
      setCloneOf({
        ...eventType,
        name: `${eventType.name} (copy)`,
        externalName: eventType.externalName && eventType.externalName !== eventType.name ? eventType.externalName : '',
      });
      setShowForm(true);
    }
  };

  const handleSubmit = async (values: {
    name: string; externalName: string; description: string; guidance: string; timezone: string;
    bookOverCommitmentTypeIds: string[]; colleagueEmails: string[]; meetingLocation: MeetingLocation;
    organizerMode: 'single' | 'multiple'; organizers: Organizer[]; ccEmails: string[];
    durations: EventTypeDurations;
  }) => {
    if (editing) {
      const editedId = editing.id;
      await api.updateEventType(editedId, values);
      closeForm();
      await load();
      if (view === 'compact') setSelectedId(editedId);
    } else {
      await api.createEventType(values);
      closeForm();
      await load();
    }
  };

  const handleCloneSubmit = async (values: Parameters<typeof handleSubmit>[0]) => {
    const newEt = await api.createEventType(values);
    setCloningOf(null);
    await load();
    setSelectedId(newEt.id);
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

  const openEdit = (eventType: EventType) => {
    setCloneOf(null);
    setCloningOf(null);
    setEditing(eventType);
    if (view === 'compact') setSelectedId(null);
    else setShowForm(true);
  };

  const renderCard = (et: EventType, targetFolderId: string | null) => (
    <CompactCard
      key={et.id}
      eventType={et}
      commitmentTypes={commitmentTypes}
      isDragging={dragId === et.id}
      isDragOver={dragOverId === et.id}
      isSelected={selectedId === et.id}
      onDragStart={() => setDragId(et.id)}
      onDragOver={e => { e.preventDefault(); if (dragOverId !== et.id) setDragOverId(et.id); }}
      onDrop={() => {
        if (dragId) {
          if ((assignments[dragId] ?? null) !== targetFolderId) assignToFolder(dragId, targetFolderId);
          reorderById(dragId, et.id);
        }
        setDragId(null); setDragOverId(null); setDragOverFolderId(null);
      }}
      onDragEnd={() => { setDragId(null); setDragOverId(null); setDragOverFolderId(null); }}
      onClick={() => setSelectedId(id => id === et.id ? null : et.id)}
      onEdit={() => openEdit(et)}
      onClone={() => startClone(et)}
      onToggleActive={() => toggleActive(et)}
      onDelete={() => remove(et)}
      onCopyLink={() => copyLink(et)}
      onPreview={() => navigate(`/preview/${et.id}`)}
    />
  );

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Event types</h1>
          <p className="text-sm text-gray-500 mt-1">
            Describe your availability in plain English; share the link; people book real time on your calendar.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* View toggle */}
          <div className="flex rounded-lg border border-gray-200 overflow-hidden">
            <button
              onClick={() => switchView('compact')}
              className={`px-2.5 py-1.5 ${view === 'compact' ? 'bg-gray-900 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}
              title="Compact grid"
            >
              <IconGrid />
            </button>
            <button
              onClick={() => switchView('expanded')}
              className={`px-2.5 py-1.5 border-l border-gray-200 ${view === 'expanded' ? 'bg-gray-900 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}
              title="Expanded list"
            >
              <IconList />
            </button>
          </div>
          {view === 'compact' && (
            <Button variant="ghost" onClick={createFolder}>+ New folder</Button>
          )}
          <Button onClick={() => { setEditing(null); setCloneOf(null); setShowForm(true); }} disabled={!calendar?.connected}>
            + New event type
          </Button>
        </div>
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
          <Button onClick={() => { window.location.href = `${API_URL}/api/calendar/connect`; }}>Connect calendar</Button>
        )}
      </div>

      {loading ? (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-500">Loading…</div>
      ) : eventTypes.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
          <div className="text-4xl mb-3">🗓</div>
          <h2 className="font-medium text-gray-900">No event types yet</h2>
          <p className="text-sm text-gray-500 mt-1">
            {calendar?.connected ? 'Create one to get a shareable booking link.' : 'Connect your Google Calendar first.'}
          </p>
        </div>
      ) : view === 'compact' ? (
        /* ── Compact grid + optional detail panel ── */
        <div className="grid grid-cols-3 gap-3 items-start">
          {/* Cards column — col-1 when panel open */}
          <div className={(editing || cloningOf || selected) ? 'col-span-1' : 'col-span-3'}>
            {folders.length > 0 ? (
              <div className="space-y-5">
                {folders.map(folder => {
                  const folderCards = grouped!.byFolder[folder.id] || [];
                  const isOver = dragOverFolderId === folder.id;
                  return (
                    <div key={folder.id} className="group/folder">
                      {/* Folder header — also a drop zone */}
                      <div
                        className={`flex items-center gap-1.5 mb-2 px-2 py-1 -mx-2 rounded-lg transition-colors ${isOver ? 'bg-blue-50 ring-1 ring-blue-200' : ''}`}
                        onDragOver={e => { e.preventDefault(); setDragOverFolderId(folder.id); }}
                        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null); }}
                        onDrop={() => {
                          if (dragId && (assignments[dragId] ?? null) !== folder.id) assignToFolder(dragId, folder.id);
                          setDragId(null); setDragOverId(null); setDragOverFolderId(null);
                        }}
                      >
                        <svg width="14" height="12" viewBox="0 0 16 14" fill="currentColor" className="shrink-0 text-amber-400">
                          <path d="M0 3a2 2 0 012-2h4l2 2h6a2 2 0 012 2v7a2 2 0 01-2 2H2a2 2 0 01-2-2V3z"/>
                        </svg>
                        {renamingFolderId === folder.id ? (
                          <input
                            className="flex-1 min-w-0 text-sm font-semibold text-gray-800 bg-transparent border-b border-blue-400 outline-none"
                            value={renamingFolderValue}
                            onChange={e => setRenamingFolderValue(e.target.value)}
                            onBlur={() => renameFolder(folder.id, renamingFolderValue.trim() || folder.name)}
                            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                            autoFocus
                            onClick={e => e.stopPropagation()}
                          />
                        ) : (
                          <span className="flex-1 min-w-0 text-sm font-semibold text-gray-800 truncate select-none">
                            {folder.name}
                          </span>
                        )}
                        <span className="text-xs text-gray-400 shrink-0">({folderCards.length})</span>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover/folder:opacity-100 transition-opacity">
                          <button
                            className="p-1 rounded text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                            title="Rename"
                            onClick={() => { setRenamingFolderId(folder.id); setRenamingFolderValue(folder.name); }}
                          >
                            <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor">
                              <path d="M9.293.707a1 1 0 011.414 1.414L3.5 9.328l-2.5.672.672-2.5L9.293.707z"/>
                            </svg>
                          </button>
                          <button
                            className="p-1 rounded text-gray-400 hover:text-red-500 hover:bg-red-50"
                            title="Delete folder"
                            onClick={() => deleteFolder(folder.id)}
                          >
                            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                              <path d="M1.5 3h9M4.5 3V1.5h3V3M3 3l.75 7.5h4.5L9 3"/>
                            </svg>
                          </button>
                        </div>
                      </div>
                      {/* Cards or empty drop zone */}
                      {folderCards.length === 0 ? (
                        <div
                          className={`border-2 border-dashed rounded-xl p-4 text-center text-xs transition-colors ${isOver ? 'border-blue-300 bg-blue-50 text-blue-500' : 'border-gray-200 text-gray-400'}`}
                          onDragOver={e => { e.preventDefault(); setDragOverFolderId(folder.id); }}
                          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null); }}
                          onDrop={() => {
                            if (dragId) assignToFolder(dragId, folder.id);
                            setDragId(null); setDragOverId(null); setDragOverFolderId(null);
                          }}
                        >
                          Drop event types here
                        </div>
                      ) : (
                        <div className={(editing || cloningOf || selected) ? 'space-y-2' : 'grid grid-cols-3 gap-2'}>
                          {folderCards.map(et => renderCard(et, folder.id))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {/* Uncategorized */}
                {grouped!.unassigned.length > 0 && (
                  <div>
                    <div
                      className={`flex items-center gap-1.5 mb-2 px-2 py-1 -mx-2 rounded-lg transition-colors ${dragOverFolderId === '__unassigned' ? 'bg-gray-50 ring-1 ring-gray-200' : ''}`}
                      onDragOver={e => { e.preventDefault(); setDragOverFolderId('__unassigned'); }}
                      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverFolderId(null); }}
                      onDrop={() => {
                        if (dragId && (assignments[dragId] ?? null) !== null) assignToFolder(dragId, null);
                        setDragId(null); setDragOverId(null); setDragOverFolderId(null);
                      }}
                    >
                      <svg width="14" height="12" viewBox="0 0 16 14" fill="currentColor" className="shrink-0 text-gray-300">
                        <path d="M0 3a2 2 0 012-2h4l2 2h6a2 2 0 012 2v7a2 2 0 01-2 2H2a2 2 0 01-2-2V3z"/>
                      </svg>
                      <span className="flex-1 text-sm font-semibold text-gray-500 select-none">Uncategorized</span>
                      <span className="text-xs text-gray-400">({grouped!.unassigned.length})</span>
                    </div>
                    <div className={(editing || cloningOf || selected) ? 'space-y-2' : 'grid grid-cols-3 gap-2'}>
                      {grouped!.unassigned.map(et => renderCard(et, null))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* No folders — flat grid */
              <div className={(editing || cloningOf || selected) ? 'space-y-3' : 'grid grid-cols-3 gap-3'}>
                {sortedEventTypes.map(et => renderCard(et, null))}
              </div>
            )}
          </div>
          {(editing || cloningOf || selected) && (
            <div className="col-span-2 sticky top-4">
              {editing ? (
                <div className="bg-white rounded-xl border border-gray-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 220px)' }}>
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 shrink-0">
                    <h2 className="font-semibold text-sm text-gray-900">Edit &ldquo;{editing.name}&rdquo;</h2>
                    <button
                      className="w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 text-lg leading-none"
                      onClick={() => { setEditing(null); setSelectedId(editing.id); }}
                    >&times;</button>
                  </div>
                  <div className="overflow-y-auto flex-1 p-4">
                    <EventTypeForm
                      key={`edit-${editing.id}`}
                      eventType={editing}
                      asNew={false}
                      commitmentTypes={commitmentTypes}
                      colleagues={colleagues}
                      zoomConnected={zoomConnected}
                      onSubmit={handleSubmit}
                      onCancel={() => { setEditing(null); setSelectedId(editing.id); }}
                    />
                  </div>
                </div>
              ) : cloningOf ? (
                <div className="bg-white rounded-xl border border-gray-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 220px)' }}>
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 shrink-0">
                    <h2 className="font-semibold text-sm text-gray-900">
                      Clone &ldquo;{cloningOf.name.replace(/ \(copy\)$/, '')}&rdquo;
                    </h2>
                    <button
                      className="w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 text-lg leading-none"
                      onClick={() => setCloningOf(null)}
                    >&times;</button>
                  </div>
                  <div className="overflow-y-auto flex-1 p-4">
                    <EventTypeForm
                      key={`clone-${cloningOf.id}`}
                      eventType={cloningOf}
                      asNew
                      commitmentTypes={commitmentTypes}
                      colleagues={colleagues}
                      zoomConnected={zoomConnected}
                      onSubmit={handleCloneSubmit}
                      onCancel={() => setCloningOf(null)}
                    />
                  </div>
                </div>
              ) : selected ? (
                <DetailPanel
                  eventType={selected}
                  commitmentTypes={commitmentTypes}
                  colleagues={colleagues}
                  linkFont={linkFont}
                  slotCounts={slotCounts}
                  copied={copied}
                  onClose={() => setSelectedId(null)}
                  onEdit={() => openEdit(selected)}
                  onClone={() => startClone(selected)}
                  onToggleActive={() => toggleActive(selected)}
                  onDelete={() => remove(selected)}
                  onCopyLink={() => copyLink(selected)}
                  onPreview={() => navigate(`/preview/${selected.id}`)}
                  onQuickPreview={() => navigate(`/quick-preview/${selected.id}`)}
                />
              ) : null}
            </div>
          )}
        </div>
      ) : (
        /* ── Expanded list (original layout) ── */
        <div className="space-y-4">
          {sortedEventTypes.map(eventType => (
            <div
              key={eventType.id}
              onDragOver={e => { e.preventDefault(); setDragOverId(eventType.id); }}
              onDrop={() => { if (dragId) reorderById(dragId, eventType.id); setDragId(null); setDragOverId(null); }}
              onDragEnd={() => { setDragId(null); setDragOverId(null); }}
              className={[
                'bg-white rounded-xl border p-5',
                dragId === eventType.id ? 'opacity-30' : '',
                dragOverId === eventType.id ? 'border-blue-400 ring-2 ring-blue-200' : 'border-gray-200',
              ].join(' ')}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <div
                      draggable
                      onDragStart={e => { e.stopPropagation(); setDragId(eventType.id); }}
                      className="shrink-0 cursor-grab text-gray-300 hover:text-gray-500 select-none"
                      title="Drag to reorder"
                    >
                      <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                        <circle cx="2.5" cy="2.5" r="1.5"/><circle cx="7.5" cy="2.5" r="1.5"/>
                        <circle cx="2.5" cy="7" r="1.5"/><circle cx="7.5" cy="7" r="1.5"/>
                        <circle cx="2.5" cy="11.5" r="1.5"/><circle cx="7.5" cy="11.5" r="1.5"/>
                      </svg>
                    </div>
                    <h3 className="font-semibold text-gray-900">{eventType.name}</h3>
                    {!eventType.active && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">paused</span>
                    )}
                  </div>
                  {eventType.externalName && eventType.externalName !== eventType.name && (
                    <p className="text-xs text-gray-500 mt-0.5">Guests see: <span className="text-gray-700">{eventType.externalName}</span></p>
                  )}
                  {eventType.description && <p className="text-sm text-gray-600 mt-1">{eventType.description}</p>}
                  <p className="text-sm text-gray-500 mt-2 italic">"{eventType.guidance}"</p>
                  <p className="text-xs text-gray-500 mt-2">
                    <span className="font-medium text-gray-700">Agent read this as:</span>{' '}
                    {rulesSummary(eventType)}
                    {eventType.rulesSource === 'text' && <span className="text-amber-600"> · parsed without the model</span>}
                  </p>
                  {eventType.rules.summary && <p className="text-xs text-gray-500 mt-1">{eventType.rules.summary}</p>}
                  {eventType.bookOverCommitmentTypeIds?.length > 0 && (
                    <p className="text-xs text-gray-500 mt-1 flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-gray-700">OK to book over:</span>
                      {eventType.bookOverCommitmentTypeIds.map(id => {
                        const type = commitmentTypes.find(t => t.id === id);
                        if (!type) return null;
                        return (
                          <span key={id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border"
                            style={{ backgroundColor: `${type.color}18`, borderColor: type.color }}>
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
                        <span key={email} className="inline-flex items-center px-2 py-0.5 rounded-full border border-gray-300 bg-gray-50">
                          {colleagues.find(c => c.email === email)?.name || email}
                        </span>
                      ))}
                    </p>
                  )}
                  {(() => {
                    const sc = slotCounts[eventType.id];
                    if (!sc?.loaded) return <p className="text-xs text-gray-400 mt-1">Loading slot counts…</p>;
                    if (sc.error || !sc.organizers.length) return null;
                    const isMulti = eventType.organizerMode === 'multiple' && sc.organizers.length > 1;
                    return (
                      <div className="mt-1 space-y-0.5">
                        {isMulti ? sc.organizers.map(o => (
                          <p key={o.email} className="text-xs text-gray-500">
                            <span className="font-medium text-gray-700">{o.name || o.email}:</span>{' '}
                            {o.error ? <span className="text-amber-600">{o.error}</span>
                              : <>{o.slots7} open next 7d &middot; {o.slots14} next 14d</>}
                          </p>
                        )) : (
                          <p className="text-xs text-gray-500">
                            {sc.organizers[0]?.error
                              ? <span className="text-amber-600">{sc.organizers[0].error}</span>
                              : <>{sc.organizers[0]?.slots7 ?? 0} open slots next 7 days &middot; {sc.organizers[0]?.slots14 ?? 0} next 14 days</>}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  <Button variant="ghost" onClick={() => navigate(`/preview/${eventType.id}`)}>Preview slots</Button>
                  <Button variant="ghost" onClick={() => openEdit(eventType)}>Edit</Button>
                  <Button variant="ghost" onClick={() => startClone(eventType)}>Clone</Button>
                  <Button variant="ghost" onClick={() => toggleActive(eventType)}>{eventType.active ? 'Pause' : 'Resume'}</Button>
                  <Button variant="ghost" onClick={() => remove(eventType)}>Delete</Button>
                </div>
              </div>
              <div className="mt-4 flex items-center gap-2 border-t border-gray-100 pt-4">
                <code className={`flex-1 truncate ${linkFont} bg-gray-50 rounded-lg px-3 py-2 text-gray-700`}>
                  {bookingUrl(eventType)}
                </code>
                <Button variant="secondary" onClick={() => copyLink(eventType)}>
                  {copied === eventType.id ? 'Copied' : 'Copy link'}
                </Button>
                <Button variant="secondary" onClick={() => navigate(`/quick-preview/${eventType.id}`)}>Quick preview</Button>
                <a href={`/book/${eventType.slug}`} target="_blank" rel="noreferrer"
                  className="text-sm text-blue-600 hover:text-blue-800 px-2">Open</a>
              </div>
              <OneOffLinks eventTypeId={eventType.id} baseDurations={durationsOf(eventType)} />
            </div>
          ))}
        </div>
      )}

      <Modal
        isOpen={showForm}
        onClose={closeForm}
        title={editing ? 'Edit event type' : cloneOf ? `Clone "${cloneOf.name.replace(/ \(copy\)$/, '')}"` : 'New event type'}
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
