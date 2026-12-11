import { useEffect, useState } from "react";
import { api, type ActivityPeriods } from "./api";
import { formatDuration, rangeStart, RANGES, type RangeDays } from "./historyFormat";
import { ACTIVITIES } from "./predictions";

const REFRESH_MS = 10_000;
const VISIBLE_PERIODS = 10;

// `live`: the tracker is connected, so keep refreshing.
// `refreshKey`: any change of value reloads the data.
export function ActivityHistory({ live, refreshKey }: { live: boolean; refreshKey: unknown }) {
  const [days, setDays] = useState<RangeDays>(1);
  const [data, setData] = useState<ActivityPeriods | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    async function load() {
      const now = new Date();
      const from = encodeURIComponent(rangeStart(now, days).toISOString());
      const to = encodeURIComponent(now.toISOString());
      try {
        const result = await api<ActivityPeriods>(`/activity/periods?from=${from}&to=${to}`);
        if (!active) return;
        setData(result);
        setError("");
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load activity history.");
      }
    }
    void load();
    const timer = live ? window.setInterval(() => void load(), REFRESH_MS) : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [days, live, refreshKey]);

  const totals = data?.totals ?? {};
  const names = [
    ...ACTIVITIES,
    ...Object.keys(totals).filter((name) => !(ACTIVITIES as readonly string[]).includes(name)),
  ];
  const longest = Math.max(1, ...Object.values(totals));
  const periods = data?.periods.slice(0, VISIBLE_PERIODS) ?? [];

  return (
    <section className="mb-6 rounded-2xl border border-[#e3e8e4] bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-bold">Time spent per activity</h2>
        <div role="group" aria-label="Time range" className="flex gap-1">
          {RANGES.map(([value, label]) => (
            <button
              key={value}
              aria-pressed={days === value}
              onClick={() => {
                setDays(value);
                setData(null);
              }}
              className={`rounded-lg px-3 py-2 text-sm ${days === value ? "bg-[#214f39] font-semibold text-white" : "bg-[#f2f5f2] text-[#405048]"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-800">{error}</p>}
      {!data ? (
        !error && <p className="mt-4 text-sm text-[#748078]">Loading activity history...</p>
      ) : periods.length === 0 ? (
        <p className="mt-4 text-sm text-[#748078]">
          No activity recorded in this period. Connect your tracker to start recording.
        </p>
      ) : (
        <>
          <ul className="mt-5 space-y-3">
            {names.map((name) => {
              const seconds = totals[name] ?? 0;
              return (
                <li
                  key={name}
                  title={`${name}: ${formatDuration(seconds)}`}
                  className="grid grid-cols-[5.5rem_1fr_6rem] items-center gap-3 text-sm"
                >
                  <span className="text-[#405048]">{name}</span>
                  <span className="h-3">
                    <span
                      className="block h-full rounded-r-[4px] bg-[#214f39]"
                      style={{ width: `${(seconds / longest) * 100}%` }}
                    />
                  </span>
                  <span className="text-right font-semibold tabular-nums">{formatDuration(seconds)}</span>
                </li>
              );
            })}
          </ul>
          <h3 className="mt-7 text-sm font-bold">Recent activity</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-[#748078]">
                <tr>
                  <th className="py-2 pr-3 font-medium">Activity</th>
                  <th className="py-2 pr-3 font-medium">Started</th>
                  <th className="py-2 pr-3 font-medium">Ended</th>
                  <th className="py-2 text-right font-medium">Duration</th>
                </tr>
              </thead>
              <tbody>
                {periods.map((period) => (
                  <tr key={period.startedAt} className="border-t border-[#e7ebe8]">
                    <td className="py-2 pr-3 font-semibold">{period.activity}</td>
                    <td className="py-2 pr-3">{formatTime(period.startedAt, days > 1)}</td>
                    <td className="py-2 pr-3">{formatTime(period.endedAt, days > 1)}</td>
                    <td className="py-2 text-right tabular-nums">{formatDuration(period.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="mt-4 text-xs text-[#748078]">
        Only time with the tracker connected is counted. History is kept for 30 days and is not shared with administrators.
      </p>
    </section>
  );
}

function formatTime(value: string, withDate: boolean) {
  const date = new Date(value);
  const time = date.toLocaleTimeString();
  return withDate ? `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}` : time;
}
