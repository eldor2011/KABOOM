const fs = require("node:fs/promises");
const path = require("node:path");

class JsonTaskStore {
  constructor({ filePath }) {
    this.filePath = path.resolve(filePath);
    this.writeChain = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });

    try {
      await fs.access(this.filePath);
    } catch {
      await this.save(createEmptySnapshot());
    }
  }

  async load() {
    await this.init();
    const raw = await fs.readFile(this.filePath, "utf8");

    if (!raw.trim()) {
      return createEmptySnapshot();
    }

    const parsed = JSON.parse(raw);
    return normalizeSnapshot(parsed);
  }

  async save(snapshot) {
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
    pending: Array.isArray(snapshot?.pending) ? snapshot.pending : [],
    active: Array.isArray(snapshot?.active) ? snapshot.active : [],
    completed: Array.isArray(snapshot?.completed) ? snapshot.completed : [],
    failed: Array.isArray(snapshot?.failed) ? snapshot.failed : []
  };
}

function createEmptySnapshot() {
  return normalizeSnapshot({});
}

module.exports = { JsonTaskStore };
