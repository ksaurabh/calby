// Tests for the slot generator and the no-API-key guidance fallback.
//   node scripts/test-scheduling.mjs
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const here = dirname(fileURLToPath(import.meta.url));
const { rulesFromText, normalizeRules, generateSlots, zonedTimeToUtc, zonedParts, cleanDurations, applyDurations } =
  await import(join(here, '..', 'server', 'scheduling.js'));

let pass = 0, fail = 0;
const check = (label, cond, extra='') => { cond ? pass++ : fail++; console.log(`${cond ? '✅' : '❌'} ${label}${cond ? '' : ' — ' + extra}`); };

// --- text fallback parsing ---
let r = rulesFromText('30 minute intro calls, weekdays 9am-5pm, next 2 weeks');
check('duration 30', r.durationMinutes === 30, r.durationMinutes);
check('9am start', r.startMinute === 540, r.startMinute);
check('5pm end', r.endMinute === 1020, r.endMinute);
check('2 weeks', r.horizonWeeks === 2, r.horizonWeeks);

r = rulesFromText('60 min deep dives, afternoons only, no fridays, 24 hours notice, 15 min gap between');
check('60 min', r.durationMinutes === 60, r.durationMinutes);
check('afternoon 12-5', r.startMinute === 720 && r.endMinute === 1020, `${r.startMinute}-${r.endMinute}`);
check('no fridays', JSON.stringify(r.weekdays) === '[1,2,3,4]', r.weekdays);
check('24h notice', r.minNoticeHours === 24, r.minNoticeHours);
check('15 min buffer', r.bufferMinutes === 15, r.bufferMinutes);

// --- normalization guards ---
const bad = normalizeRules({ durationMinutes: -5, startMinute: 1200, endMinute: 600, timezone: 'Not/AZone', weekdays: [9, 'x', 3], horizonWeeks: 99 });
check('duration floored', bad.durationMinutes >= 5, bad.durationMinutes);
check('end after start', bad.endMinute > bad.startMinute, `${bad.startMinute}-${bad.endMinute}`);
check('bad tz replaced', bad.timezone === 'America/Los_Angeles', bad.timezone);
check('weekdays filtered', JSON.stringify(bad.weekdays) === '[3]', bad.weekdays);
check('horizon capped', bad.horizonWeeks === 12, bad.horizonWeeks);

// --- timezone correctness ---
const ny = zonedTimeToUtc(2026, 1, 15, 9 * 60, 'America/New_York');   // winter, EST = UTC-5
check('EST 9am = 14:00Z', ny.toISOString() === '2026-01-15T14:00:00.000Z', ny.toISOString());
const nyDst = zonedTimeToUtc(2026, 7, 15, 9 * 60, 'America/New_York'); // summer, EDT = UTC-4
check('EDT 9am = 13:00Z', nyDst.toISOString() === '2026-07-15T13:00:00.000Z', nyDst.toISOString());
const ist = zonedTimeToUtc(2026, 7, 15, 9 * 60 + 30, 'Asia/Kolkata'); // UTC+5:30
check('IST 9:30am = 04:00Z', ist.toISOString() === '2026-07-15T04:00:00.000Z', ist.toISOString());
check('weekday of 2026-07-15 is Wed', zonedParts(new Date('2026-07-15T12:00:00Z'), 'UTC').weekday === 3);

// --- slot generation ---
const rules = normalizeRules({ durationMinutes: 30, horizonWeeks: 1, timezone: 'America/New_York',
  weekdays: [1,2,3,4,5], startMinute: 540, endMinute: 660, slotIntervalMinutes: 30, bufferMinutes: 0, minNoticeHours: 0, maxPerDay: 0 });
const now = new Date('2026-01-12T05:00:00Z'); // Monday 00:00 ET
let { days } = generateSlots({ rules, busy: [], now });
check('weekdays only (5 days in a week horizon)', days.length === 5, days.length);
check('4 slots/day for 9-11 at 30 min', days[0].slots.length === 4, days[0].slots.length);
check('first slot is 14:00Z (9am EST)', days[0].slots[0].start === '2026-01-12T14:00:00.000Z', days[0].slots[0].start);

// busy blocks one slot
({ days } = generateSlots({ rules, busy: [{ start: new Date('2026-01-12T14:00:00Z'), end: new Date('2026-01-12T14:30:00Z') }], now }));
check('busy removes exactly one slot', days[0].slots.length === 3, days[0].slots.length);
check('9:30 survives', days[0].slots[0].start === '2026-01-12T14:30:00.000Z', days[0].slots[0].start);

// buffer extends the block
const buffered = { ...rules, bufferMinutes: 30 };
({ days } = generateSlots({ rules: buffered, busy: [{ start: new Date('2026-01-12T14:00:00Z'), end: new Date('2026-01-12T14:30:00Z') }], now }));
check('30 min buffer removes two more', days[0].slots.length === 2, days[0].slots.length);

// min notice
({ days } = generateSlots({ rules: { ...rules, minNoticeHours: 24 }, busy: [], now }));
check('24h notice drops the first day', days[0].date !== '2026-01-12', days[0].date);

// already-booked slot
({ days } = generateSlots({ rules, busy: [], now, takenStarts: ['2026-01-12T14:00:00.000Z'] }));
check('taken slot excluded', days[0].slots[0].start === '2026-01-12T14:30:00.000Z', days[0].slots[0].start);

// maxPerDay
({ days } = generateSlots({ rules: { ...rules, maxPerDay: 2 }, busy: [], now }));
check('maxPerDay caps slots', days[0].slots.length === 2, days[0].slots.length);

// DST spring-forward day: America/New_York, 2026-03-08
const dstRules = normalizeRules({ ...rules, timezone: 'America/New_York', startMinute: 540, endMinute: 660, weekdays: [0,1,2,3,4,5,6] });
({ days } = generateSlots({ rules: dstRules, busy: [], now: new Date('2026-03-08T05:00:00Z') }));
const dstDay = days.find(d => d.date === '2026-03-08');
check('DST day 9am ET = 13:00Z (EDT)', dstDay?.slots[0].start === '2026-03-08T13:00:00.000Z', dstDay?.slots[0].start);

// --- the grid and the explanation must agree, always ---
// Every candidate the generator considered carries a diagnosis; a slot is
// offered exactly when that diagnosis has no reasons against it.
const conflictRules = normalizeRules({
  durationMinutes: 30, horizonWeeks: 1, timezone: 'America/New_York', weekdays: [1,2,3,4,5],
  startMinute: 540, endMinute: 1020, slotIntervalMinutes: 30, bufferMinutes: 15,
  minNoticeHours: 2, maxPerDay: 3,
});
const conflictEvent = {
  id: 'ev', summary: 'Acme <> AirMDR',
  start: '2026-01-12T15:00:00Z', end: '2026-01-12T16:00:00Z',
};
const result = generateSlots({
  rules: conflictRules,
  busy: [{ start: new Date(conflictEvent.start), end: new Date(conflictEvent.end) }],
  now: new Date('2026-01-12T05:00:00Z'),
  takenStarts: ['2026-01-12T14:00:00.000Z'],
  events: [conflictEvent],
  assignments: new Map([['ev', 'ct-1']]),
  commitmentTypes: [{ id: 'ct-1', name: 'Customer calls' }],
  drops: [{ start: '2026-01-13T14:00:00.000Z', reason: 'right after a customer call' }],
});
const offered = new Set(result.days.flatMap(d => d.slots.map(s => s.start)));
let mismatches = 0;
for (const [iso, diagnosis] of result.diagnoses) {
  if (diagnosis.open !== offered.has(iso)) mismatches++;
}
check('every diagnosis agrees with the grid', mismatches === 0, `${mismatches} disagreements`);
check('offered slots have no reasons',
  [...offered].every(iso => result.diagnoses.get(iso).reasons.length === 0));
check('a dropped slot is closed and says why',
  result.diagnoses.get('2026-01-13T14:00:00.000Z')?.reasons.some(r => r.code === 'dropped-by-review'),
  JSON.stringify(result.diagnoses.get('2026-01-13T14:00:00.000Z')?.reasons));
check('a taken slot is closed and says why',
  result.diagnoses.get('2026-01-12T14:00:00.000Z')?.reasons.some(r => r.code === 'already-booked'));
check('the conflicting slot names the meeting',
  result.diagnoses.get('2026-01-12T15:00:00.000Z')?.reasons.some(r => r.detail.includes('Acme')));

// --- a colleague's busy time closes the slot, and says whose ---
// Only their free/busy is known, so the reason names the person, never a title.
const withColleague = generateSlots({
  rules,
  busy: [],
  now,
  colleagues: [
    { email: 'sam@example.com', name: 'Sam', busy: [{ start: new Date('2026-01-12T14:00:00Z'), end: new Date('2026-01-12T14:30:00Z') }] },
  ],
});
const colleagueSlots = withColleague.days.find(d => d.date === '2026-01-12')?.slots.map(s => s.start) || [];
check('a colleague being busy removes the slot',
  !colleagueSlots.includes('2026-01-12T14:00:00.000Z'), colleagueSlots.join(', '));
check('the closed slot names the colleague',
  withColleague.diagnoses.get('2026-01-12T14:00:00.000Z')?.reasons.some(
    r => r.code === 'colleague-busy' && r.detail.includes('Sam')
  ));

// A colleague whose calendar can't be read blocks rather than silently letting
// someone book over them.
const unreadable = generateSlots({
  rules,
  busy: [],
  now,
  colleagues: [{ email: 'sam@example.com', name: 'Sam', busy: [], error: 'token expired' }],
});
check('an unreadable colleague calendar offers nothing', unreadable.days.length === 0, unreadable.days.length);

// Out of office: an all-day "OOO" entry (which Google reports as free) blocks
// every slot that day, and booking over it is never allowed.
{
  const first = generateSlots({ rules, busy: [], now });
  const day = first.days[0].date;
  const next = new Date(`${day}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  const ooo = { id: 'ooo1', summary: 'OOO', allDay: true, start: day, end: next.toISOString().slice(0, 10) };
  const withOoo = generateSlots({ rules, busy: [], now, events: [ooo] });
  check('all-day OOO day offers no slots', !withOoo.days.some(d => d.date === day), day);
  check('all-day OOO leaves other days open', withOoo.days.length > 0, withOoo.days.length);
  const bookOverIt = generateSlots({
    rules, busy: [], now, events: [ooo], assignments: new Map([['ooo1', 't1']]), bookOver: ['t1'],
  });
  check('OOO blocks even if its type is book-over', !bookOverIt.days.some(d => d.date === day), day);
  const googleKind = { id: 'g1', summary: 'Away', kind: 'outOfOffice', allDay: false,
    start: first.days[0].slots[0].start, end: first.days[0].slots[0].end };
  const g = generateSlots({ rules, busy: [], now, events: [googleKind] });
  check("Google 'outOfOffice' entry blocks its slot",
    !g.days.some(d => d.slots.some(s => s.start === googleKind.start)));
  const plain = { id: 'b1', summary: "Mom's birthday", allDay: true, start: day, end: next.toISOString().slice(0, 10) };
  check('ordinary all-day entry does not block',
    generateSlots({ rules, busy: [], now, events: [plain] }).days.some(d => d.date === day));
}

// Meeting lengths picked on the form override the guidance's.
{
  check('no durations picked → null', cleanDurations(null) === null);
  const d = cleanDurations({ options: [60, 15, 15, 'x', 2, 30, 90], default: 30 });
  check('durations cleaned and sorted', JSON.stringify(d.options) === '[15,30,60,90]', JSON.stringify(d));
  check('default kept', d.default === 30, d.default);
  check('bad default → shortest', cleanDurations({ options: [45, 60], default: 20 }).default === 45);
  const guided = normalizeRules({ durationMinutes: 60, durationOptions: [60], timezone: 'America/New_York', summary: 'S' });
  const applied = applyDurations(guided, { options: [15, 30, 45, 60], default: 45 });
  check('applied options', JSON.stringify(applied.durationOptions) === '[15,30,45,60]', applied.durationOptions);
  check('applied default', applied.durationMinutes === 45, applied.durationMinutes);
  check('grid follows shortest length', applied.slotIntervalMinutes === 15, applied.slotIntervalMinutes);
  check('summary kept', applied.summary === 'S');
  const hourly = normalizeRules({ durationMinutes: 30, slotIntervalMinutes: 60, timezone: 'America/New_York' });
  check("guidance's own grid kept", applyDurations(hourly, { options: [15, 30], default: 15 }).slotIntervalMinutes === 60);
  const slots45 = generateSlots({ rules: applied, busy: [], now, durationMinutes: 45 });
  check('booking a non-default length works', slots45.days.length > 0 &&
    (Date.parse(slots45.days[0].slots[0].end) - Date.parse(slots45.days[0].slots[0].start)) === 45 * 60_000);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
