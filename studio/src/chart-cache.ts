import type { BarPage } from './data';

type Snapshot = { page: BarPage; updated: number; fullAt: number };
const RECENT_LIMIT = 12;
const DISK_MAX_AGE = 24 * 60 * 60 * 1000;
const memory = new Map<string, Snapshot>();
const requests = new Map<string, Promise<BarPage>>();
let opening: Promise<IDBDatabase | undefined> | undefined;

function database() {
  if (!opening) opening = new Promise(resolve => {
    if (!globalThis.indexedDB) { opening = undefined; resolve(undefined); return; }
    try {
      const request = indexedDB.open('crocodile-studio-charts', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('snapshots').createIndex('updated', 'updated');
      };
      request.onerror = request.onblocked = () => { opening = undefined; resolve(undefined); };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = undefined; };
        resolve(db);
      };
    } catch {
      opening = undefined;
      resolve(undefined);
    }
  });
  return opening;
}

export function chartSnapshot(key: string) {
  return memory.get(key);
}

export function rememberChart(key: string, snapshot: Snapshot, persist = false) {
  const current = memory.get(key);
  if (current && (current.updated > snapshot.updated ||
    (current.page.observedAt ?? 0) > (snapshot.page.observedAt ?? 0))) return;
  memory.delete(key);
  memory.set(key, snapshot);
  const oldest = memory.keys().next().value;
  if (memory.size > RECENT_LIMIT && oldest !== undefined) memory.delete(oldest);
  if (!persist || !snapshot.page.bars.length) return;
  void database().then(db => {
    if (!db) return;
    const tx = db.transaction('snapshots', 'readwrite');
    tx.onerror = tx.onabort = () => undefined;
    const store = tx.objectStore('snapshots');
    store.put(snapshot, key);
    const cursor = store.index('updated').openCursor(null, 'prev');
    let count = 0;
    cursor.onerror = () => undefined;
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      if (++count > RECENT_LIMIT || (typeof row.key === 'number' && row.key < Date.now() - DISK_MAX_AGE)) row.delete();
      row.continue();
    };
  }).catch(() => undefined);
}

export async function restoreChart(key: string) {
  const db = await database();
  if (!db) return undefined;
  return new Promise<Snapshot | undefined>(resolve => {
    const tx = db.transaction('snapshots');
    tx.onerror = tx.onabort = () => resolve(undefined);
    const request = tx.objectStore('snapshots').get(key);
    request.onsuccess = () => {
      const snapshot = request.result as Snapshot | undefined;
      resolve(snapshot && snapshot.updated > Date.now() - DISK_MAX_AGE && snapshot.page?.bars?.length
        ? snapshot : undefined);
    };
    request.onerror = () => resolve(undefined);
  }).catch(() => undefined);
}

export function sharedChartRequest(key: string, load: () => Promise<BarPage>) {
  const pending = requests.get(key);
  if (pending) return pending;
  const request = load().finally(() => { requests.delete(key); });
  requests.set(key, request);
  return request;
}
