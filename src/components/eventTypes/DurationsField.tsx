import { useState } from 'react';
import type { EventTypeDurations } from '../../types';
import { lengthLabel } from '../../utils/durations';


const PRESET_LENGTHS = [15, 30, 45, 60];


/**
 * The meeting lengths on offer: preset lengths to toggle, custom ones to add,
 * and one marked as the default the booking page starts on.
 */
export function DurationsField({ value, onChange, label = 'Meeting lengths', hint }: {
  value: EventTypeDurations;
  onChange: (next: EventTypeDurations) => void;
  label?: string;
  hint?: string;
}) {
  const [custom, setCustom] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const shown = [...new Set([...PRESET_LENGTHS, ...value.options])].sort((a, b) => a - b);

  const set = (options: number[], preferredDefault = value.default) => {
    const sorted = [...new Set(options)].sort((a, b) => a - b);
    onChange({ options: sorted, default: sorted.includes(preferredDefault) ? preferredDefault : sorted[0] });
  };

  const toggle = (minutes: number) => {
    if (value.options.includes(minutes)) {
      if (value.options.length === 1) return; // at least one length stays on offer
      set(value.options.filter(m => m !== minutes));
    } else {
      set([...value.options, minutes]);
    }
  };

  const addCustom = () => {
    const minutes = Number(custom.trim());
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480) {
      setCustomError('Enter whole minutes between 5 and 480.');
      return;
    }
    setCustomError(null);
    setCustom('');
    set([...value.options, minutes]);
  };

  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      <div className="flex flex-wrap gap-2">
        {shown.map(minutes => {
          const on = value.options.includes(minutes);
          const isDefault = on && value.default === minutes;
          return (
            <span
              key={minutes}
              className={`inline-flex items-center rounded-lg border text-sm ${
                on ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300 text-gray-600'
              }`}
            >
              <button
                type="button"
                onClick={() => toggle(minutes)}
                className="px-3 py-1.5"
                title={on ? 'Offered — click to remove' : 'Click to offer this length'}
              >
                {on ? '✓ ' : ''}{lengthLabel(minutes)}
              </button>
              {on && (
                <button
                  type="button"
                  onClick={() => onChange({ ...value, default: minutes })}
                  className={`pr-2 text-xs ${isDefault ? 'font-semibold text-blue-700' : 'text-gray-400 hover:text-blue-700'}`}
                  title={isDefault ? 'The booking page starts on this length' : 'Make this the default'}
                >
                  {isDefault ? '★ default' : '☆'}
                </button>
              )}
            </span>
          );
        })}
        <span className="inline-flex items-center gap-1">
          <input
            type="number"
            min={5}
            max={480}
            value={custom}
            onChange={e => setCustom(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }}
            placeholder="Other (min)"
            className="w-28 rounded-lg border border-gray-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
          />
          <button
            type="button"
            onClick={addCustom}
            className="px-2 py-1.5 text-sm text-blue-600 hover:text-blue-800"
          >
            + Add
          </button>
        </span>
      </div>
      {customError && <p className="text-xs text-red-600 mt-1">{customError}</p>}
      <p className="text-xs text-gray-500 mt-1">
        {hint ?? 'People booking start on the ★ default and can switch to any other length offered.'}
      </p>
    </div>
  );
}
