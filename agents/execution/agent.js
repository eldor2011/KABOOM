module.exports = {
  name: "ExecutionAgent",
  description: "Executes generic system actions, persists outputs, emits events, and creates follow-up tasks.",
  capabilities: ["persist_output", "emit_event", "create_followup_task"],

  async run(task, context) {
    switch (task.type) {
      case "persist_output":
        return persistOutput(task, context);
      case "emit_event":
        return emitEvent(task, context);
      case "create_followup_task":
        return createFollowupTask(task, context);
      default:
        context.logger.warn(`unsupported task type ${task.type}`);
        return {
          summary: `ExecutionAgent does not support "${task.type}".`,
          status: "ignored"
        };
    }
  }
};

async function persistOutput(task, context) {
  const payload = isPlainObject(task.payload) ? task.payload : {};
  const memoryEntry = await context.memory.add({
    type: payload.type || "execution_output",
    agent: context.agent.name || context.agent.id,
    tags: Array.isArray(payload.tags) ? payload.tags : ["execution-output"],
    payload
  });

  context.logger.info(`persisted output to memory ${memoryEntry.id}`, {
    type: memoryEntry.type
  });

  return {
    status: "persisted",
    memoryId: memoryEntry.id,
    type: memoryEntry.type
  };
}

async function emitEvent(task, context) {
  const payload = isPlainObject(task.payload) ? task.payload : {};
  const eventName = typeof payload.eventName === "string" ? payload.eventName.trim() : "";
  const eventPayload = isPlainObject(payload.payload) ? payload.payload : {};

  if (!eventName) {
    throw new TypeError('emit_event requires payload.eventName.');
  }

  await context.eventBus.emit(eventName, eventPayload);
  context.logger.info(`emitted event ${eventName}`, eventPayload);

  return {
    status: "emitted",
    eventName
  };
}

async function createFollowupTask(task, context) {
  const payload = isPlainObject(task.payload) ? task.payload : {};
  const followupTask = isPlainObject(payload.task) ? payload.task : null;

  if (!followupTask || typeof followupTask.type !== "string" || followupTask.type.trim() === "") {
    throw new TypeError('create_followup_task requires payload.task.type.');
  }

  const queuedTask = context.taskQueue.enqueue({
    ...followupTask,
    payload: {
      ...(isPlainObject(followupTask.payload) ? followupTask.payload : {}),
      sourceTaskId: task.id
    }
  });

  if (!queuedTask || queuedTask.skipped) {
    return {
      status: "skipped",
      reason: queuedTask?.reason || "task validation failed",
      type: followupTask.type,
      targetAgentId: followupTask.targetAgentId || null
    };
  }

  context.logger.info(`created follow-up task ${queuedTask.id}`, {
    type: queuedTask.type,
    targetAgentId: queuedTask.targetAgentId
  });

  return {
    status: "queued",
    taskId: queuedTask.id,
    type: queuedTask.type,
    targetAgentId: queuedTask.targetAgentId
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
