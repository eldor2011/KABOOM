const { EventEmitter } = require("node:events");

class TaskQueue extends EventEmitter {
  constructor({ concurrency = 1, store = null } = {}) {
    super();
    this.concurrency = Math.max(1, concurrency);
    this.store = store;
    this.pending = [];
    this.activeTasks = new Map();
    this.completedTasks = [];
    this.failedTasks = [];
    this.activeCount = 0;
    this.completedCount = 0;
    this.failedCount = 0;
    this.running = false;
    this.handler = null;
  }

  async start(handler) {
    if (typeof handler !== "function") {
      throw new TypeError("TaskQueue.start requires a task handler function.");
    }

    this.handler = handler;
    await this.#hydrate();
    this.running = true;
    void this.#processNext();
  }

  stop() {
    this.running = false;
    void this.#persist();
  }

  enqueue(task) {
    const normalizedTask = {
      status: "queued",
      ...task
    };

    this.pending.push(normalizedTask);
    this.emit("queued", normalizedTask);
    void this.#persist();
    void this.#processNext();
    return normalizedTask;
  }

  getStats() {
    return {
      running: this.running,
      pending: this.pending.length,
      active: this.activeCount,
      completed: this.completedCount,
      failed: this.failedCount,
      concurrency: this.concurrency,
      persisted: Boolean(this.store)
    };
  }

  async #processNext() {
    if (!this.running || !this.handler) {
      return;
    }

    while (this.activeCount < this.concurrency && this.pending.length > 0) {
      const task = this.pending.shift();
      void this.#executeTask(task);
    }

    if (this.activeCount === 0 && this.pending.length === 0) {
      this.emit("idle", this.getStats());
    }
  }

  async #executeTask(task) {
    this.activeCount += 1;
    task.status = "running";
    task.startedAt = new Date().toISOString();
    this.activeTasks.set(task.id, task);
    await this.#persist();
    this.emit("started", task);

    try {
      const result = await this.handler(task);
      task.status = "completed";
      task.completedAt = new Date().toISOString();
      this.activeTasks.delete(task.id);
      this.completedTasks.push(task);
      this.completedCount += 1;
      await this.#persist();
      this.emit("completed", { task, result });
    } catch (error) {
      task.status = "failed";
      task.failedAt = new Date().toISOString();
      task.error = error.message;
      this.activeTasks.delete(task.id);
      this.failedTasks.push(task);
      this.failedCount += 1;
      await this.#persist();
      this.emit("failed", { task, error });
    } finally {
      this.activeCount -= 1;
      await this.#persist();
      void this.#processNext();
    }
  }

  async #hydrate() {
    if (!this.store) {
      return;
    }

    const snapshot = await this.store.load();
    const recoveredActiveTasks = snapshot.active.map((task) => ({
      ...task,
      status: "queued",
      recoveredFrom: "running"
    }));

    this.pending = [...snapshot.pending, ...recoveredActiveTasks];
    this.activeTasks.clear();
    this.completedTasks = snapshot.completed;
    this.failedTasks = snapshot.failed;
    this.activeCount = 0;
    this.completedCount = this.completedTasks.length;
    this.failedCount = this.failedTasks.length;
  }

  async #persist() {
    if (!this.store) {
      return;
    }

    await this.store.save({
      pending: this.pending,
      active: Array.from(this.activeTasks.values()),
      completed: this.completedTasks,
      failed: this.failedTasks
    });
  }
}

module.exports = { TaskQueue };
