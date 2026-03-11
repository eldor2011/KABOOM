const fs = require("node:fs/promises");
const path = require("node:path");

class MemoryStore {
  constructor({ filePath, logger }) {
    this.filePath = path.resolve(filePath);
    this.logger = logger;
    this.writeChain = Promise.resolve();
    this.entries = new Map();
  }

  async init() {
    const snapshot = await this.#loadSnapshot();
    this.entries = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
    this.logger.info(`memory initialized with ${this.entries.size} entries`);
  }

  async add(entry) {
    const memoryEntry = normalizeEntry(entry);
    this.entries.set(memoryEntry.id, memoryEntry);
    await this.#saveSnapshot();
    this.logger.info(`memory add ${memoryEntry.id}`, {
      type: memoryEntry.type,
      agent: memoryEntry.agent
    });
    return { ...memoryEntry };
  }

  async update(id, updater) {
    const currentEntry = this.entries.get(id);

    if (!currentEntry) {
      this.logger.info(`memory update ${id}`, { found: false });
      return null;
    }

    const nextEntryInput =
      typeof updater === "function" ? updater({ ...currentEntry }) : { ...currentEntry, ...updater };
    const nextEntry = normalizeEntry({
      ...currentEntry,
      ...nextEntryInput,
      id: currentEntry.id,
      createdAt: currentEntry.createdAt
    });

    this.entries.set(id, nextEntry);
    await this.#saveSnapshot();
    this.logger.info(`memory update ${id}`, {
      found: true,
      type: nextEntry.type,
      agent: nextEntry.agent
    });
    return { ...nextEntry };
  }

  async list(filter = {}) {
    const filteredEntries = Array.from(this.entries.values()).filter((entry) =>
      matchesFilter(entry, filter)
    );

    this.logger.info("memory list", {
      count: filteredEntries.length,
      filter
    });

    return filteredEntries
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((entry) => ({ ...entry }));
  }

  async getById(id) {
    const entry = this.entries.get(id) || null;
    this.logger.info(`memory getById ${id}`, { found: Boolean(entry) });
    return entry ? { ...entry } : null;
  }

  async findByType(type) {
    const filteredEntries = Array.from(this.entries.values())
      .filter((entry) => entry.type === type)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((entry) => ({ ...entry }));

    this.logger.info(`memory findByType ${type}`, { count: filteredEntries.length });
    return filteredEntries;
  }

  async #loadSnapshot() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });

    try {
      await fs.access(this.filePath);
    } catch {
      await this.#writeSnapshot(createEmptySnapshot());
    }

    const raw = await fs.readFile(this.filePath, "utf8");

    if (!raw.trim()) {
      return createEmptySnapshot();
    }

    return normalizeSnapshot(JSON.parse(raw));
  }

  async #saveSnapshot() {
    await this.#writeSnapshot({
      entries: Array.from(this.entries.values())
    });
  }

  async #writeSnapshot(snapshot) {
    const nextSnapshot = normalizeSnapshot(snapshot);

    this.writeChain = this.writeChain.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      await fs.writeFile(tempPath, `${JSON.stringify(nextSnapshot, null, 2)}\n`, "utf8");
      await fs.rename(tempPath, this.filePath);
    });

    return this.writeChain;
  }
}

function normalizeSnapshot(snapshot) {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: Array.isArray(snapshot?.entries)
      ? snapshot.entries.map((entry) => normalizeEntry(entry))
      : []
  };
}

function normalizeEntry(entry) {
  return {
    id: entry?.id || createMemoryId(),
    type: String(entry?.type || "generic"),
    agent: String(entry?.agent || "unknown"),
    createdAt: entry?.createdAt || new Date().toISOString(),
    tags: Array.isArray(entry?.tags) ? entry.tags.map((tag) => String(tag)) : [],
    payload: isPlainObject(entry?.payload) ? entry.payload : {}
  };
}

function createEmptySnapshot() {
  return normalizeSnapshot({});
}

function createMemoryId() {
  return `memory-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function matchesFilter(entry, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (value === undefined) {
      return true;
    }

    if (key === "tags" && Array.isArray(value)) {
      return value.every((tag) => entry.tags.includes(tag));
    }

    return entry[key] === value;
  });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

module.exports = { MemoryStore };
