// Data and URL helpers for Percolation Census (relative URLs for site files).
export const PROJECT_SLUG = 'percolation-census';
export const DESK_ORIGIN = 'https://loopfunder.com';
export const INDEX_PATH = './units/index.json';

export function claimUrlFor(itemId) {
  return `${DESK_ORIGIN}/help-build/${PROJECT_SLUG}?claim=${encodeURIComponent(itemId)}`;
}

export function boardUrl() {
  return `${DESK_ORIGIN}/help-build/${PROJECT_SLUG}`;
}

export async function loadIndex(fetcher = fetch) {
  const res = await fetcher(INDEX_PATH, { cache: 'no-store' });
  if (!res.ok) throw new Error(`index HTTP ${res.status}`);
  return res.json();
}

export async function readActivity(cursor = null, fetcher = fetch) {
  const params = new URLSearchParams({ action: 'activity', project: PROJECT_SLUG });
  if (cursor) params.set('since', cursor);
  const res = await fetcher(`${DESK_ORIGIN}/api/desk?${params.toString()}`, { mode: 'cors' });
  if (!res.ok) throw new Error(`activity HTTP ${res.status}`);
  return res.json();
}

export async function readTimeline(fetcher = fetch) {
  const params = new URLSearchParams({ action: 'timeline', project: PROJECT_SLUG });
  const res = await fetcher(`${DESK_ORIGIN}/api/desk?${params.toString()}`, { mode: 'cors' });
  if (!res.ok) throw new Error(`timeline HTTP ${res.status}`);
  return res.json();
}
