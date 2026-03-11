const DEFAULT_LOG_INTERVAL_MS = 30_000;

let lastHeartbeatLogAt = 0;

module.exports = {
  name: "BootstrapAgent",
  description: "Monitors runtime health and checks the task queue for pending work.",
  capabilities: ["bootstrap", "coordinate"],

  subscribe(context) {
    context.eventBus.on("budget_created", (payload) => {
      context.logger.info(`observed budget_created for project ${payload.projectId}`);
    });
  },

  async run(task, context) {
    const queueStats = context.orchestrator.queue.getStats();

    context.logger.info(
      `received task ${task.id} (${task.type}); pending=${queueStats.pending} active=${queueStats.active}`
    );

    return {
      agentId: context.agent.id,
      taskId: task.id,
      accepted: true,
      queue: queueStats
    };
  },

  async onHeartbeat(beat, context) {
    const intervalMs = resolveLogInterval();
    const beatTime = Date.parse(beat.timestamp);

    if (Number.isNaN(beatTime) || beatTime - lastHeartbeatLogAt < intervalMs) {
      return null;
    }

    lastHeartbeatLogAt = beatTime;

    const queueStats = context.orchestrator.queue.getStats();
    context.logger.info(
      `heartbeat ${beat.sequence} at ${beat.timestamp}; checking tasks pending=${queueStats.pending} active=${queueStats.active}`
    );

    return {
      beat: beat.sequence,
      queue: queueStats
    };
  }
};

function resolveLogInterval() {
  const rawValue = Number(process.env.BOOTSTRAP_HEARTBEAT_LOG_MS);

  if (Number.isFinite(rawValue) && rawValue > 0) {
    return rawValue;
  }

  return DEFAULT_LOG_INTERVAL_MS;
}
