const fs = require("node:fs/promises");
const path = require("node:path");

class GoalManager {
  constructor({ filePath, taskQueue, eventBus, logger }) {
    this.filePath = path.resolve(filePath);
    this.taskQueue = taskQueue;
    this.eventBus = eventBus;
    this.logger = logger;
    this.writeChain = Promise.resolve();
    this.goals = new Map();
    this.subscribed = false;
  }

  async init() {
    const snapshot = await this.#loadSnapshot();
    this.goals = new Map(snapshot.goals.map((goal) => [goal.id, goal]));

    if (!this.subscribed) {
      this.#bindEvents();
      this.subscribed = true;
    }
  }

  async createGoal(description, metadata = {}) {
    if (typeof description !== "string" || description.trim() === "") {
      throw new TypeError("GoalManager.createGoal requires a non-empty description.");
    }

    const goal = {
      id: createGoalId(),
      description: description.trim(),
      status: "queued",
      createdAt: new Date().toISOString(),
      metadata: isPlainObject(metadata) ? metadata : {}
    };

    this.goals.set(goal.id, goal);
    await this.#saveSnapshot();

    const queuedTask = this.taskQueue.enqueue({
      id: `task-${goal.id}`,
      type: "goal",
      targetAgentId: "planner",
      payload: {
        goalId: goal.id,
        goal: goal.description,
        metadata: goal.metadata,
        workflow: {
          goalId: goal.id,
          rootTaskId: `task-${goal.id}`,
          depth: 0,
          totalTasks: 1,
          taskCounts: {
            goal: 1
          }
        }
      }
    });

    this.logger.info(`created goal ${goal.id}`, {
      description: goal.description,
      taskId: queuedTask.id
    });

    return { ...goal };
  }

  async listGoals() {
    return Array.from(this.goals.values())
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((goal) => ({ ...goal }));
  }

  async getGoal(goalId) {
    const goal = this.goals.get(goalId);
    return goal ? { ...goal } : null;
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
      goals: Array.from(this.goals.values())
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

  #bindEvents() {
    this.eventBus.on("task_started", async ({ task }) => {
      if (task.type !== "goal") {
        return;
      }

      await this.#updateGoalStatus(extractGoalId(task), "running");
    });

    this.eventBus.on("task_completed", async ({ task }) => {
      if (task.type !== "goal") {
        return;
      }

      await this.#updateGoalStatus(extractGoalId(task), "completed");
    });

    this.eventBus.on("task_failed", async ({ task }) => {
      if (task.type !== "goal") {
        return;
      }

      await this.#updateGoalStatus(extractGoalId(task), "failed");
    });
  }

  async #updateGoalStatus(goalId, status) {
    if (!goalId) {
      return;
    }

    const goal = this.goals.get(goalId);

    if (!goal || goal.status === status) {
      return;
    }

    goal.status = status;
    await this.#saveSnapshot();
    this.logger.info(`updated goal ${goal.id} status`, { status });
  }
}

function normalizeSnapshot(snapshot) {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    goals: Array.isArray(snapshot?.goals)
      ? snapshot.goals.map((goal) => ({
          id: goal.id,
          description: goal.description,
          status: goal.status || "queued",
          createdAt: goal.createdAt || new Date().toISOString(),
          metadata: isPlainObject(goal.metadata) ? goal.metadata : {}
        }))
      : []
  };
}

function createEmptySnapshot() {
  return normalizeSnapshot({});
}

function createGoalId() {
  return `goal-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function extractGoalId(task) {
  return task?.payload?.goalId || null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

module.exports = { GoalManager };
