const { EventEmitter } = require("node:events");

const SOURCE_REQUIRED_TASK_TYPES = new Set([
  "critique_analysis",
  "prioritize_improvements",
  "create_proposal",
  "decompose_recommendation"
]);
const WORKFLOW_LIMITS = {
  maxDepth: 12,
  maxTotalTasks: 24,
  maxRepeatsPerTaskType: 2
};

class AgentOrchestrator extends EventEmitter {
  constructor({ registry, queue, heartbeat, eventBus, logger, memory }) {
    super();
    this.registry = registry;
    this.queue = queue;
    this.heartbeat = heartbeat;
    this.eventBus = eventBus;
    this.logger = logger;
    this.memory = memory;
    this.#bindQueueEvents();
  }

  registerAgents(agents) {
    return agents.map((agent) => {
      const registeredAgent = this.registry.register(agent);

      if (typeof registeredAgent.subscribe === "function") {
        registeredAgent.subscribe(this.#createAgentContext(registeredAgent));
      }

      void this.eventBus.emit("agent_registered", {
        agentId: registeredAgent.id,
        name: registeredAgent.name
      });

      return registeredAgent;
    });
  }

  async start() {
    await this.queue.start((task) => this.#runTask(task));
    this.heartbeat.start((beat) => this.#runHeartbeat(beat));
    await this.eventBus.emit("runtime_started", this.getSnapshot());
    this.emit("started", this.getSnapshot());
  }

  stop() {
    this.heartbeat.stop();
    this.queue.stop();
    void this.eventBus.emit("runtime_stopped", this.getSnapshot());
    this.emit("stopped", this.getSnapshot());
  }

  submitTask(taskInput, options = {}) {
    const payload = this.#normalizeTaskPayload(taskInput, options.parentTask || null);
    const task = {
      id: taskInput.id || `task-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      type: taskInput.type || "generic",
      targetAgentId: taskInput.targetAgentId || null,
      payload,
      createdAt: new Date().toISOString()
    };

    const validation = this.#validateTaskInput(task);

    if (!validation.valid) {
      this.logger.warn(`skipping ${task.type} enqueue: ${validation.reason}`, {
        targetAgentId: task.targetAgentId,
        taskId: task.id
      });

      return {
        ...task,
        skipped: true,
        reason: validation.reason
      };
    }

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
    await this.eventBus.emit("task_assigned", {
      task,
      agentId: agent.id
    });
    this.emit("taskAssigned", { task, agent });

    try {
      const result = await agent.run(task, this.#createAgentContext(agent, { task }));

      this.registry.markIdle(agent.id);
      await this.eventBus.emit("task_completed", {
        task,
        agentId: agent.id,
        result
      });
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
        await agent.onHeartbeat(beat, this.#createAgentContext(agent, { beat }));
      }
    }

    await this.eventBus.emit("heartbeat", {
      beat,
      agents: this.registry.snapshot()
    });
    this.emit("heartbeat", {
      beat,
      agents: this.registry.snapshot()
    });
  }

  #createAgentContext(agent, extra = {}) {
    const taskQueue = {
      enqueue: (taskInput) => this.submitTask(taskInput, { parentTask: extra.task || null }),
      getStats: () => this.queue.getStats()
    };
    const baseContext = {
      taskQueue,
      eventBus: this.eventBus,
      logger: this.logger.forAgent(agent.name || agent.id),
      registry: this.registry,
      memory: this.memory,
      // Backward-compatible fields used by existing agents.
      agent,
      orchestrator: this,
    };

    return {
      ...baseContext,
      ...extra
    };
  }

  #bindQueueEvents() {
    this.queue.on("queued", (task) => {
      void this.eventBus.emit("task_queued", { task });
    });

    this.queue.on("started", (task) => {
      void this.eventBus.emit("task_started", { task });
    });

    this.queue.on("failed", ({ task, error }) => {
      void this.eventBus.emit("task_failed", {
        task,
        error,
        agentId: this.registry.get(task.targetAgentId)?.id || null
      });
    });
  }

  #validateTaskInput(task) {
    const workflowValidation = this.#validateWorkflow(task);

    if (!workflowValidation.valid) {
      return workflowValidation;
    }

    if (!SOURCE_REQUIRED_TASK_TYPES.has(task.type)) {
      return { valid: true };
    }

    const payload = isPlainObject(task.payload) ? task.payload : {};
    const hasSourceMemoryId =
      typeof payload.sourceMemoryId === "string" && payload.sourceMemoryId.trim() !== "";
    const hasInlineAnalysis = isPlainObject(payload.analysis);

    if (hasSourceMemoryId || hasInlineAnalysis) {
      return { valid: true };
    }

    return {
      valid: false,
      reason: 'source-bound tasks require payload.sourceMemoryId or payload.analysis'
    };
  }

  #normalizeTaskPayload(taskInput, parentTask) {
    const payload = isPlainObject(taskInput.payload) ? { ...taskInput.payload } : {};
    const inheritedWorkflow = normalizeWorkflow(
      isPlainObject(parentTask?.payload?.workflow) ? parentTask.payload.workflow : null
    );
    const explicitWorkflow = normalizeWorkflow(isPlainObject(payload.workflow) ? payload.workflow : null);

    let workflow = explicitWorkflow || inheritedWorkflow;
    if (!workflow && typeof payload.goalId === "string" && payload.goalId.trim() !== "") {
      workflow = {
        goalId: payload.goalId.trim(),
        rootTaskId: parentTask?.id || null,
        depth: 0,
        totalTasks: 0,
        taskCounts: {}
      };
    }

    if (workflow) {
      const nextTaskCounts = {
        ...(isPlainObject(workflow.taskCounts) ? workflow.taskCounts : {})
      };
      nextTaskCounts[taskInput.type || "generic"] = (nextTaskCounts[taskInput.type || "generic"] || 0) + 1;

      payload.workflow = {
        goalId: workflow.goalId || null,
        rootTaskId: workflow.rootTaskId || parentTask?.id || null,
        depth: parentTask ? Number(workflow.depth || 0) + 1 : Number(workflow.depth || 0),
        totalTasks: parentTask ? Number(workflow.totalTasks || 0) + 1 : Math.max(Number(workflow.totalTasks || 0), 1),
        taskCounts: nextTaskCounts
      };
    }

    return Object.keys(payload).length > 0 ? payload : null;
  }

  #validateWorkflow(task) {
    const workflow = normalizeWorkflow(task.payload?.workflow);

    if (!workflow || !workflow.goalId) {
      return { valid: true };
    }

    if (workflow.depth > WORKFLOW_LIMITS.maxDepth) {
      return {
        valid: false,
        reason: `workflow depth limit exceeded for goal ${workflow.goalId}`
      };
    }

    if (workflow.totalTasks > WORKFLOW_LIMITS.maxTotalTasks) {
      return {
        valid: false,
        reason: `workflow task limit exceeded for goal ${workflow.goalId}`
      };
    }

    const taskRepeatCount = Number(workflow.taskCounts?.[task.type] || 0);
    if (taskRepeatCount > WORKFLOW_LIMITS.maxRepeatsPerTaskType) {
      return {
        valid: false,
        reason: `workflow repeat limit exceeded for ${task.type} on goal ${workflow.goalId}`
      };
    }

    return { valid: true };
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeWorkflow(workflow) {
  if (!isPlainObject(workflow)) {
    return null;
  }

  return {
    goalId:
      typeof workflow.goalId === "string" && workflow.goalId.trim() !== ""
        ? workflow.goalId.trim()
        : null,
    rootTaskId:
      typeof workflow.rootTaskId === "string" && workflow.rootTaskId.trim() !== ""
        ? workflow.rootTaskId.trim()
        : null,
    depth: Number.isFinite(Number(workflow.depth)) ? Number(workflow.depth) : 0,
    totalTasks: Number.isFinite(Number(workflow.totalTasks)) ? Number(workflow.totalTasks) : 0,
    taskCounts: isPlainObject(workflow.taskCounts) ? workflow.taskCounts : {}
  };
}

module.exports = { AgentOrchestrator };
