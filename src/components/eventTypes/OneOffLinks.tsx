import { useEffect, useState } from 'react';
import type { EventTypeDurations, OneOffLink } from '../../types';
import { api } from '../../utils/api';
import { useLinkFont } from '../../utils/preferences';
import { Button } from '../common';
import { DurationsField } from './DurationsField';
import { lengthLabel } from '../../utils/durations';

const smallButton = '!px-2 !py-1 text-xs';
const linkUrl = (slug: string) => `${window.location.origin}/book/${slug}`;
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * One-off links for an event type: each works for a single booking and
 * expires two weeks after it's made. Each has a short description of who
 * it's for.
 */
export function OneOffLinks({ eventTypeId, baseDurations }: {
  eventTypeId: string;
  /** The event type's own lengths, the starting point for a link's custom ones. */
  baseDurations: EventTypeDurations;
}) {
  const linkFont = useLinkFont().className;
  const [links, setLinks] = useState<OneOffLink[]>([]);
  const [asking, setAsking] = useState(false);
  const [description, setDescription] = useState('');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  // Custom lengths for this link, or null to use the event type's.
  const [durations, setDurations] = useState<EventTypeDurations | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.oneOffLinks(eventTypeId).then(r => setLinks(r.links)).catch(() => {});
  }, [eventTypeId]);

  const copy = async (link: OneOffLink) => {
    try {
      await navigator.clipboard.writeText(linkUrl(link.slug));
      setCopied(link.id);
      window.setTimeout(() => setCopied(c => (c === link.id ? null : c)), 2000);
    } catch {
      setError('Your browser blocked copying to the clipboard.');
    }
  };

  const generate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { link } = await api.createOneOffLink(eventTypeId, description.trim(), {
        rangeStart: rangeStart || undefined,
        rangeEnd: rangeEnd || undefined,
        durations: durations || undefined,
      });
      setLinks(list => [link, ...list]);
      setDescription('');
      setRangeStart('');
      setRangeEnd('');
      setDurations(null);
      setAsking(false);
      await copy(link);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (link: OneOffLink) => {
    const what = link.description ? `the one-off link for "${link.description}"` : 'this one-off link';
    const warning = link.state === 'open' ? " Anyone you sent it to won't be able to book with it." : '';
    if (!window.confirm(`Delete ${what}?${warning}`)) return;
    setError(null);
    try {
      await api.deleteOneOffLink(eventTypeId, link.id);
      setLinks(list => list.filter(l => l.id !== link.id));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="mt-3">
      {asking ? (
        <form onSubmit={generate} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="flex-1 min-w-48 rounded-lg border border-gray-300 px-3 py-1.5 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
              placeholder={'Short description, e.g. “Jane Doe at Acme — pricing follow-up”'}
              value={description}
              onChange={e => setDescription(e.target.value)}
              maxLength={120}
              autoFocus
              required
            />
            <Button type="submit" className={smallButton} disabled={busy || !description.trim()}>
              {busy ? 'Generating…' : 'Generate'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className={smallButton}
              onClick={() => { setAsking(false); setDescription(''); setRangeStart(''); setRangeEnd(''); setDurations(null); setError(null); }}
            >
              Cancel
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
            <span>Show slots from</span>
            <input
              type="date"
              className="rounded border border-gray-300 px-2 py-1 text-xs focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
              value={rangeStart}
              onChange={e => setRangeStart(e.target.value)}
              max={rangeEnd || undefined}
            />
            <span>to</span>
            <input
              type="date"
              className="rounded border border-gray-300 px-2 py-1 text-xs focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
              value={rangeEnd}
              onChange={e => setRangeEnd(e.target.value)}
              min={rangeStart || undefined}
            />
            <span className="text-gray-400">(optional — leave blank to use the event type's full horizon)</span>
          </div>
          <label className="flex items-center gap-2 text-xs text-gray-500 cursor-pointer">
            <input
              type="checkbox"
              checked={!!durations}
              onChange={e => setDurations(e.target.checked ? baseDurations : null)}
            />
            Custom meeting lengths for this link
            {!durations && (
              <span className="text-gray-400">
                (uses the event type's: {baseDurations.options.map(lengthLabel).join(', ')})
              </span>
            )}
          </label>
          {durations && (
            <DurationsField
              value={durations}
              onChange={setDurations}
              label="Meeting lengths for this link"
              hint="Only this link offers these. The person booking starts on the ★ default and can switch."
            />
          )}
        </form>
      ) : (
        <div className="flex items-center gap-2">
          <Button variant="ghost" className={smallButton} onClick={() => setAsking(true)}>
            + Generate a one-off link
          </Button>
          <span className="text-xs text-gray-400">Works for one booking; expires after 2 weeks.</span>
        </div>
      )}
      {error && <div className="mt-2 rounded-lg bg-red-50 text-red-700 px-3 py-2 text-xs">{error}</div>}
      {links.length > 0 && (
        <ul className="mt-2 space-y-1">
          {links.map(link => (
            <li key={link.id} className={`flex items-center gap-2 text-xs ${link.state === 'open' ? '' : 'opacity-60'}`}>
              <span className="w-56 shrink-0 truncate text-gray-800 font-medium" title={link.description}>
                {link.description || <span className="text-gray-400 font-normal italic">no description</span>}
              </span>
              <code className={`flex-1 min-w-0 truncate ${linkFont} bg-gray-50 rounded px-2 py-1 text-gray-700 ${link.state === 'open' ? '' : 'line-through'}`}>
                {linkUrl(link.slug)}
              </code>
              <span className="shrink-0 text-gray-500 text-nowrap">
                {link.durations && (
                  <span className="mr-2">{link.durations.options.map(lengthLabel).join('/')}</span>
                )}
                {link.rangeStart && link.rangeEnd && (
                  <span className="mr-2">{shortDate(link.rangeStart)}–{shortDate(link.rangeEnd)}</span>
                )}
                {link.state === 'open' && `expires ${shortDate(link.expiresAt)}`}
                {link.state === 'used' && `used ${link.usedAt ? shortDate(link.usedAt) : ''}`}
                {link.state === 'expired' && `expired ${shortDate(link.expiresAt)}`}
              </span>
              {link.state === 'open' && (
                <Button variant="ghost" className={smallButton} onClick={() => copy(link)}>
                  {copied === link.id ? 'Copied' : 'Copy'}
                </Button>
              )}
              <Button variant="ghost" className={`${smallButton} text-red-600 hover:text-red-700`} onClick={() => remove(link)}>
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
