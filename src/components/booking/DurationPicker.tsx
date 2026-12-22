interface DurationPickerProps {
  options: number[];
  /** Listed first; the rest follow shortest to longest. */
  defaultMinutes?: number;
  value: number;
  onChange: (minutes: number) => void;
}

function label(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} hr` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

/** Shown only when the event type offers more than one meeting length. */
export function DurationPicker({ options, defaultMinutes, value, onChange }: DurationPickerProps) {
  if (options.length < 2) return null;
  const ordered = defaultMinutes && options.includes(defaultMinutes)
    ? [defaultMinutes, ...options.filter(m => m !== defaultMinutes)]
    : options;

  return (
    <div>
      <div className="text-sm text-gray-600 mb-2">⏱ Length</div>
      <div className="flex items-center gap-2 flex-wrap">
        {ordered.map(minutes => (
          <button
            key={minutes}
            type="button"
            onClick={() => onChange(minutes)}
            className={`text-sm px-3 py-1.5 rounded-lg border transition-colors ${
              value === minutes
                ? 'border-blue-600 bg-blue-600 text-white'
                : 'border-gray-300 text-gray-700 hover:border-blue-500 hover:bg-blue-50'
            }`}
          >
            {label(minutes)}
          </button>
        ))}
      </div>
    </div>
  );
}
