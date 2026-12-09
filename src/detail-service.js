// Thin on-demand floor-detail transport. The server honors ?delay for the
// intentional slow-response race used by the rehearsal and benchmark.
export async function fetchFloorDetail(floor, options = {}) {
  const { delay = 0, fail = false, signal, fetchImpl = globalThis.fetch } = options;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is unavailable');
  }

  const query = new URLSearchParams({ floor: String(floor) });
  if (delay > 0) query.set('delay', String(delay));
  if (fail) query.set('fail', '1');

  const response = await fetchImpl(`/api/floors/${floor}/detail?${query.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
    cache: 'no-store'
  });

  if (!response.ok) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
    const error = new Error(`Floor detail HTTP ${response.status} ${detail.slice(0, 120)}`);
    error.status = response.status;
    throw error;
  }

  return response.json();
}
