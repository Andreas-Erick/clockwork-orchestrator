const DB_NAME = "co.atelier.avatars";
const STORE_NAME = "glb_blobs";
const DB_VERSION = 1;
const MAX_GLB_BYTES = 25 * 1024 * 1024;
/** Binary glTF 2.0 header magic ("glTF" in little-endian ASCII: 0x46546C67). */
const GLTF_MAGIC = 0x46546c67;

export function isValidGlbHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 12 || buffer.byteLength > MAX_GLB_BYTES) return false;
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  return magic === GLTF_MAGIC && version === 2;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB unavailable"));
  });
}

export async function saveCustomAvatarGlb(slotKey: string, buffer: ArrayBuffer): Promise<void> {
  if (!isValidGlbHeader(buffer)) {
    throw new Error("Invalid .glb file (must be a binary glTF 2.0 model under 25 MB).");
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(buffer.slice(0), slotKey);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("Failed to store .glb avatar"));
    };
  });
}

export async function loadCustomAvatarGlb(slotKey: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(slotKey);
      req.onsuccess = () => {
        db.close();
        const res = req.result;
        resolve(res instanceof ArrayBuffer && isValidGlbHeader(res) ? res : null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error("Failed to read .glb avatar"));
      };
    });
  } catch {
    return null;
  }
}

export async function clearCustomAvatarGlb(slotKey: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(slotKey);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error("Failed to delete .glb avatar"));
      };
    });
  } catch {
    // ignore when IndexedDB is unavailable
  }
}
