const fs = require("node:fs/promises");
const path = require("node:path");

const { createRuntime } = require("../index");

class CaptureLogger {
  constructor({ agentName = null, records = [] } = {}) {
    this.agentName = agentName;
    this.records = records;
  }

  info(message, details) {
    this.records.push({
      level: "INFO",
      agentName: this.agentName,
      message,
      details
    });
  }

  warn(message, details) {
    this.records.push({
      level: "WARN",
      agentName: this.agentName,
      message,
      details
    });
  }

  error(message, details) {
    this.records.push({
      level: "ERROR",
      agentName: this.agentName,
      message,
      details
    });
  }

  forAgent(agentName) {
    return new CaptureLogger({
      agentName,
      records: this.records
    });
  }
}

async function main() {
  const queueFilePath = path.join(process.cwd(), "data", "planner-fallback-verify-queue.json");
  const goalsFilePath = path.join(process.cwd(), "data", "planner-fallback-verify-goals.json");
  const memoryFilePath = path.join(process.cwd(), "data", "planner-fallback-verify-memory.json");
  const logger = new CaptureLogger();

  try {
    const runtime = await createRuntime({
      queueFilePath,
      goalsFilePath,
      memoryFilePath,
      heartbeatMs: 60000,
      logger
    });

    const unmatchedEvents = [];
    runtime.eventBus.on("goal_unmatched", (payload) => {
      unmatchedEvents.push(payload);
    });

    await runtime.orchestrator.start();
    const completedTasks = [];

    runtime.queue.on("completed", ({ task, result }) => {
      completedTasks.push({
        type: task.type,
        agentId: result.agentId
      });
    });

    runtime.orchestrator.submitTask({
      id: "verify-planner-fallback",
      type: "goal",
      payload: {
        goal: "Organize a discovery workshop with the project team"
      }
    });

    await waitForIdle(runtime.queue, 4000);
    const unmatchedEntries = await runtime.memory.findByType("unmatched_goal");
    runtime.orchestrator.stop();

    const unsupportedWarnings = logger.records.filter(
      (record) =>
        record.level === "WARN" &&
        typeof record.message === "string" &&
        record.message.includes("unsupported task type")
    );

    const analyzeGoalTasks = completedTasks.filter((task) => task.type === "analyze_goal");

    if (unsupportedWarnings.length > 0) {
      throw new Error("Unsupported task warning detected during planner fallback verification.");
    }

    if (analyzeGoalTasks.length > 0) {
      throw new Error("Planner fallback still produced analyze_goal follow-up tasks.");
    }

    if (unmatchedEntries.length === 0) {
      throw new Error("Planner fallback did not store an unmatched goal record.");
    }

    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          completedTasks,
          unmatchedEntries: unmatchedEntries.length,
          unmatchedEvents: unmatchedEvents.length
        },
        null,
        2
      )}\n`
    );
  } finally {
    for (const filePath of [queueFilePath, goalsFilePath, memoryFilePath]) {
      try {
        await fs.unlink(filePath);
      } catch {}
    }
  }
}

function waitForIdle(queue, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Planner fallback verification timed out."));
    }, timeoutMs);

    queue.on("idle", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
