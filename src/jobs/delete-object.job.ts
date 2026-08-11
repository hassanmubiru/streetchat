import { getStorage } from '../infra/storage.js';
import { getLogger } from '../core/logger.js';

export interface DeleteObjectPayload {
  keys: string[];
}

/** Delete one or more objects from object storage (best-effort, idempotent). */
export async function handleDeleteObject(payload: unknown): Promise<void> {
  const p = payload as DeleteObjectPayload;
  if (!p || !Array.isArray(p.keys) || p.keys.length === 0) return;
  const storage = getStorage();
  for (const key of p.keys) {
    try {
      await storage.delete(key);
    } catch (err) {
      getLogger().warn('object deletion failed', { key, err: (err as Error).message });
    }
  }
}
