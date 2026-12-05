import { normalizeName } from "./alexaParser.js";

const DAY = 86_400_000;

// SQLite datetime('now') is UTC, despite its timezone-less representation.
function timestamp(value) {
  return new Date(/^[\d-]+ [\d:]+$/.test(value) ? value.replace(" ", "T") + "Z" : value).getTime();
}

export function buildShoppingSuggestions(trips, currentItems, now = new Date()) {
  const currentTime = new Date(now).getTime();
  const history = trips.filter((trip) => {
    const time = timestamp(trip.finished_at);
    return time >= currentTime - 180 * DAY && time <= currentTime;
  }).sort((a, b) => timestamp(a.finished_at) - timestamp(b.finished_at));
  const purchases = new Map();
  for (const trip of history) {
    const time = timestamp(trip.finished_at);
    for (const item of trip.items) {
      const name = normalizeName(item.name);
      if (!name) continue;
      const entry = purchases.get(name) || { dates: new Set() };
      entry.dates.add(new Date(time).toISOString().slice(0, 10));
      entry.time = time;
      entry.item = item;
      purchases.set(name, entry);
    }
  }
  const suggestions = [];
  const currentNames = new Set(currentItems.map((item) => normalizeName(item.name)));
  for (const [name, entry] of purchases) {
    const dates = [...entry.dates].sort();
    if (dates.length < 2 || currentNames.has(name)) continue;
    const intervals = dates.slice(1).map((date, i) => (timestamp(date) - timestamp(dates[i])) / DAY).sort((a, b) => a - b);
    const middle = Math.floor(intervals.length / 2);
    const intervalDays = intervals.length % 2 ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2;
    const dueTime = entry.time + intervalDays * DAY;
    // Do not suggest distant purchases: show overdue or due in the next fortnight.
    if (dueTime > currentTime + 14 * DAY) continue;
    suggestions.push({ name: entry.item.name.trim(), quantity: entry.item.quantity, unit: entry.item.unit,
      purchaseCount: dates.length, lastPurchasedAt: new Date(entry.time).toISOString(),
      intervalDays, dueAt: new Date(dueTime).toISOString(), due: dueTime <= currentTime,
      estimatedUnitPrice: entry.item.unit_price ?? null });
  }
  suggestions.sort((a, b) => Number(b.due) - Number(a.due)
    || b.purchaseCount - a.purchaseCount
    || a.dueAt.localeCompare(b.dueAt)
    || a.name.localeCompare(b.name));
  return { windowDays: 180, historyTrips: history.length, suggestions };
}
