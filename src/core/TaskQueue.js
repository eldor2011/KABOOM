const { EventEmitter } = require("node:events");

class TaskQueue extends EventEmitter {
  constructor({ concurrency = 1 } = {}) {
    super();
    this.concurrency = Math.max(1, concurrency);
    this.pending = [];
    this.activeCount = 0;
    this.completedCount = 0;
    this.failedCount = 0;
    this.running = false;
    this.handler = null;
  }

  start(handler) {
    if (typeof handler !== "function") {
      throw new TypeError("TaskQueue.start requires a task handler function.");
    }

    this.handler = handler;
    this.running = true;
    void this.#processNext();
  }

  stop() {
    this.running = false;
  }

  enqueue(task) {
    const normalizedTask = {
      status: "queued",
      ...task
    };

    this.pending.push(normalizedTask);
    this.emit("queued", normalizedTask);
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
      concurrency: this.concurrency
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
    this.emit("started", task);

    try {
      const result = await this.handler(task);
      task.status = "completed";
      task.completedAt = new Date().toISOString();
      this.completedCount += 1;
      this.emit("completed", { task, result });
    } catch (error) {
      task.status = "failed";
      task.failedAt = new Date().toISOString();
      task.error = error.message;
      this.failedCount += 1;
      this.emit("failed", { task, error });
    } finally {
      this.activeCount -= 1;
      void this.#processNext();
    }
  }
}

module.exports = { TaskQueue };
