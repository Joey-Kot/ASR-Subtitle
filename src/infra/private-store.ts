// Chrome 116 exposes setAccessLevel on session, but not on local.
// Keep durable data in extension-origin IndexedDB on those versions.
// The non-sensitive marker keeps the same store after a browser upgrade.
const marker = 'useExtensionDatabase'
let db: Promise<IDBDatabase> | undefined
function database() {
  if (!db)
    db = new Promise<IDBDatabase>((ok, fail) => {
      const req = indexedDB.open('asr-subtitle-settings', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('settings')
      req.onsuccess = () => ok(req.result)
      req.onerror = () => fail(req.error)
    })
  return db
}
async function access<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T) {
  const opened = await database()
  return new Promise<T>((ok, fail) => {
    const tx = opened.transaction('settings', mode)
    const result = work(tx.objectStore('settings'))
    tx.oncomplete = () => ok(result())
    tx.onabort = () => fail(tx.error)
  })
}
const extensionDatabase = {
  get(key: string) {
    return access('readonly', (store) => {
      const req = store.get(key)
      return () => ({ [key]: req.result })
    })
  },
  set(items: Record<string, unknown>) {
    return access('readwrite', (store) => {
      for (const [k, v] of Object.entries(items)) store.put(v, k)
      return () => {}
    })
  },
  remove(keys: string | string[]) {
    return access('readwrite', (store) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k)
      return () => {}
    })
  },
}
export async function restrict() {
  const { local, session } = chrome.storage
  await session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  if (typeof local.setAccessLevel === 'function')
    await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  else await local.set({ [marker]: true })
}
export async function localStore() {
  const local = chrome.storage.local
  if (typeof local.setAccessLevel !== 'function' || (await local.get(marker))[marker] === true)
    return extensionDatabase
  return local
}
