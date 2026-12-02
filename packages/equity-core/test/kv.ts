import type { KeyValueStore } from "../src/index.js";

/** In-memory KV fake. Values are stored as given (the repository passes JSON strings). */
export class MemoryKv implements KeyValueStore {
  readonly map = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.map.set(key, value);
  }
  async delete(key: string) {
    this.map.delete(key);
  }
}

/** Throws on the Nth `set` of `failKey` (1-based), simulating a crash between record and index writes. */
export class FlakyKv extends MemoryKv {
  private seen = 0;
  constructor(
    private readonly failKey: string,
    private readonly failOn: number,
  ) {
    super();
  }
  override async set(key: string, value: string) {
    if (key === this.failKey && ++this.seen === this.failOn) throw new Error("simulated crash");
    return super.set(key, value);
  }
}
