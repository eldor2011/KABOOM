const { EventEmitter } = require("node:events");

class AgentOrchestrator extends EventEmitter {
  constructor({ registry, queue, heartbeat }) {
    super();
    this.registry = registry;
    this.queue = queue;
    this.heartbeat = heartbeat;
  }

  registerAgents(agents) {
    return agents.map((agent) => this.registry.register(agent));
  }

  async start() {
    await this.queue.start((task) => this.#runTask(task));
    this.heartbeat.start((beat) => this.#runHeartbeat(beat));
    this.emit("started", this.getSnapshot());
  }

  stop() {
    this.heartbeat.stop();
    this.queue.stop();
    this.emit("stopped", this.getSnapshot());
  }

  submitTask(taskInput) {
    const task = {
      id: taskInput.id || `task-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      type: taskInput.type || "generic",
      targetAgentId: taskInput.targetAgentId || null,
      payload: taskInput.payload || null,
      createdAt: new Date().toISOString()
    };

    return this.queue.enqueue(task);
  }

  getSnapshot() {
    return {
      agents: this.registry.snapshot(),
      queue: this.queue.getStats()
    };
  }

  async #runTask(task) {
    const agent = this.registry.resolve(task);

    if (!agent) {
      throw new Error("No registered agents are available to process tasks.");
    }

    this.registry.markBusy(agent.id, task.id);
    this.emit("taskAssigned", { task, agent });

    try {
      const result = await agent.run(task, {
        agent,
        registry: this.registry,
        orchestrator: this
      });

      this.registry.markIdle(agent.id);
      return {
        agentId: agent.id,
        taskId: task.id,
        output: result
      };
    } catch (error) {
      this.registry.markError(agent.id, error);
      throw error;
    }
  }

  async #runHeartbeat(beat) {
    for (const agent of this.registry.list()) {
      this.registry.updateHeartbeat(agent.id, beat.timestamp);

      if (typeof agent.onHeartbeat === "function") {
        await agent.onHeartbeat(beat, {
          agent,
          registry: this.registry,
          orchestrator: this
        });
      }
    }

    this.emit("heartbeat", {
      beat,
      agents: this.registry.snapshot()
    });
  }
}

module.exports = { AgentOrchestrator };
