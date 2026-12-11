export const RANGES = [
  [1, "Today"],
  [7, "7 days"],
  [30, "30 days"],
] as const;
export type RangeDays = (typeof RANGES)[number][0];

// Local midnight at the start of a range that ends today.
export function rangeStart(now: Date, days: RangeDays): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
