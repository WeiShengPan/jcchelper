const folderDatabase = 'jcc.project-data.v1';
const folderStore = 'directory';
const folderKey = 'data';

export const projectFiles = { catalog: 'catalog.json', lineups: 'lineups.json' };
export const emptyArchive = () => ({ schema: 1, lineups: [], deleted: [] });

export function parseArchive(value) {
  if (Array.isArray(value)) value = { ...emptyArchive(), lineups: value };
  if (value?.schema !== 1 || !Array.isArray(value.lineups) || !Array.isArray(value.deleted) ||
    value.lineups.some(entry => !entry || typeof entry.id !== 'string' || typeof entry.updatedAt !== 'string' ||
      typeof entry.season !== 'string' || typeof entry.label !== 'string' || !Array.isArray(entry.lineup?.board) ||
      entry.lineup.board.some(unit => unit !== null && typeof unit?.hero !== 'string')) ||
    value.deleted.some(entry => !entry || typeof entry.id !== 'string' || typeof entry.updatedAt !== 'string')) {
    throw new Error('lineups.json 格式无法识别');
  }
  return value;
}

export function mergeArchives(...archives) {
  const lineups = new Map();
  const deleted = new Map();
  for (const archive of archives) {
    for (const [entries, target] of [[archive.lineups, lineups], [archive.deleted, deleted]]) {
      for (const entry of entries) {
        if (!target.has(entry.id) || target.get(entry.id).updatedAt < entry.updatedAt) target.set(entry.id, entry);
      }
    }
  }
  const newestFirst = (first, second) => second.updatedAt.localeCompare(first.updatedAt) || first.id.localeCompare(second.id);
  return {
    schema: 1,
    lineups: [...lineups.values()].filter(entry => !deleted.has(entry.id) || deleted.get(entry.id).updatedAt < entry.updatedAt).sort(newestFirst),
    deleted: [...deleted.values()].sort(newestFirst),
  };
}

export async function readProjectJson(directory, filename) {
  try {
    const file = await (await directory.getFileHandle(filename)).getFile();
    return JSON.parse(await file.text());
  } catch (error) {
    if (error.name === 'NotFoundError') return undefined;
    if (error instanceof SyntaxError) throw new Error(`${filename} 格式无法识别`);
    throw error;
  }
}

export async function writeProjectJson(directory, filename, value) {
  const file = await directory.getFileHandle(filename, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(`${JSON.stringify(value, null, 2)}\n`);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
}

let pendingFileOperation = Promise.resolve();
export function withProjectLock(operation) {
  const run = () => navigator.locks ? navigator.locks.request('jcc-project-data', operation) : operation();
  const scheduled = pendingFileOperation.then(run);
  pendingFileOperation = scheduled.catch(() => {});
  return scheduled;
}

export async function projectDirectoryPreference(directory) {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open(folderDatabase, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(folderStore);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('浏览器目录记录暂不可用'));
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(folderStore, directory ? 'readwrite' : 'readonly');
      const store = transaction.objectStore(folderStore);
      const request = directory ? store.put(directory, folderKey) : store.get(folderKey);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}
