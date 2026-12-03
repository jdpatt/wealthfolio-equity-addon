import type { KeyValueStore } from "equity-core";

/** Structural subset of `ctx.api.storage` (string-only, async). */
export interface HostStorage {
  get(key: string): Promise<string | null | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Adapts the host storage API to equity-core's KeyValueStore (undefined is normalised to null). */
export function makeKv(storage: HostStorage): KeyValueStore {
  return {
    async get(key) {
      const v = await storage.get(key);
      return v === undefined || v === null ? null : v;
    },
    set: (key, value) => storage.set(key, value),
    delete: (key) => storage.delete(key),
  };
}
