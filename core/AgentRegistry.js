const { EventEmitter } = require("node:events");

class AgentRegistry extends EventEmitter {
  constructor() {
    super();
    this.agents = new Map();
  }

  register(agent) {
    if (!agent || !agent.id) {
      throw new TypeError("AgentRegistry.register requires an agent with an id.");
    }

    if (typeof agent.run !== "function") {
      throw new TypeError(`Agent "${agent.id}" is missing a run function.`);
    }

    const normalizedAgent = {
      status: "idle",
      lastHeartbeatAt: null,
      activeTaskId: null,
      capabilities: [],
      ...agent
    };

    this.agents.set(normalizedAgent.id, normalizedAgent);
    this.emit("registered", normalizedAgent);
    return normalizedAgent;
  }

  get(agentId) {
    return this.agents.get(agentId) || null;
  }

  list() {
    return Array.from(this.agents.values()).sort((left, right) =>
      left.id.localeCompare(right.id)
    );
  }

  resolve(task) {
    if (task.targetAgentId) {
      const directAgent = this.get(task.targetAgentId);

      if (!directAgent) {
        throw new Error(`Target agent "${task.targetAgentId}" is not registered.`);
      }

      return directAgent;
    }

    const fallback = this.list();
    const matchedAgent = fallback.find((agent) => {
      const capabilities = agent.capabilities || [];
      return capabilities.includes(task.type) || capabilities.includes("*");
    });

    return matchedAgent || fallback[0] || null;
  }

  markBusy(agentId, taskId) {
    const agent = this.get(agentId);

    if (!agent) {
      return null;
    }

    agent.status = "busy";
    agent.activeTaskId = taskId;
    return agent;
  }

  markIdle(agentId) {
    const agent = this.get(agentId);

    if (!agent) {
      return null;
    }

    agent.status = "idle";
    agent.activeTaskId = null;
    return agent;
  }

  markError(agentId, error) {
    const agent = this.get(agentId);

    if (!agent) {
      return null;
    }

    agent.status = "error";
    agent.activeTaskId = null;
    agent.lastError = error.message;
    return agent;
  }

  updateHeartbeat(agentId, timestamp) {
    const agent = this.get(agentId);

    if (!agent) {
      return null;
    }

    agent.lastHeartbeatAt = timestamp;

    if (agent.status !== "busy") {
      agent.status = "idle";
    }

    this.emit("heartbeat", agent);
    return agent;
  }

  snapshot() {
    return this.list().map((agent) => ({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      status: agent.status,
      capabilities: agent.capabilities,
      lastHeartbeatAt: agent.lastHeartbeatAt,
      activeTaskId: agent.activeTaskId,
      sourceDir: agent.sourceDir
    }));
  }
}

module.exports = { AgentRegistry };
