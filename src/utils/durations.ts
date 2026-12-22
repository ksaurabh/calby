import type { EventType, EventTypeDurations } from '../types';

/** The lengths an event type offers now, whether picked on the form or read from its guidance. */
export function durationsOf(eventType: EventType): EventTypeDurations {
  if (eventType.durations) return eventType.durations;
  const options = eventType.rules.durationOptions?.length ? eventType.rules.durationOptions : [eventType.rules.durationMinutes];
  return { options, default: eventType.rules.durationMinutes };
}

/** 45 → "45m", 90 → "1h 30m". */
export function lengthLabel(minutes: number) {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  return minutes % 60 ? `${h}h ${minutes % 60}m` : `${h}h`;
}
