const { createRuntime } = require("../index");
const { Logger } = require("../core/Logger");

async function runCodexLifecycleCommand({
  cliName,
  taskType,
  usage,
  buildPayload
}) {
  const rawArgs = process.argv.slice(2);
  const runtime = await createRuntime({ heartbeatMs: 60 * 1000 });
  const logger = runtime.logger.forAgent(cliName);

  try {
    const payload = buildPayload(rawArgs, logger);

    if (payload === null) {
      process.exitCode = 1;
      return;
    }

    await runtime.orchestrator.start();

    const execution = await submitTaskAndWait(runtime, {
      type: taskType,
      targetAgentId: "codexexecutor",
      payload
    });

    if (execution.skipped) {
      logger.warn(`skipped ${taskType}`, {
        reason: execution.reason || "task submission skipped"
      });
      process.exitCode = 1;
      return;
    }

    logger.info(`completed ${taskType}`, {
      taskId: execution.task.id,
      summary: execution.result?.output?.summary || null
    });
  } catch (error) {
    logger.error(`failed to run ${taskType}`, error);
    process.exitCode = 1;
  } finally {
    runtime.orchestrator.stop();
  }

  function invalidUsage(message) {
    logger.error(`${message} Usage: ${usage}`);
    return null;
  }

  return { invalidUsage };
}

async function submitTaskAndWait(runtime, taskPlan, timeoutMs = 15 * 1000) {
  return new Promise((resolve, reject) => {
    let submittedTaskId = null;
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${taskPlan.type}`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timeout);
      runtime.queue.off("completed", onCompleted);
      runtime.queue.off("failed", onFailed);
    };

    const onCompleted = ({ task, result }) => {
      if (task.id !== submittedTaskId) {
        return;
      }

      cleanup();
      resolve({
        skipped: false,
        task,
        result
      });
    };

    const onFailed = ({ task, error }) => {
      if (task.id !== submittedTaskId) {
        return;
      }

      cleanup();
      reject(error);
    };

    runtime.queue.on("completed", onCompleted);
    runtime.queue.on("failed", onFailed);

    const submittedTask = runtime.orchestrator.submitTask(taskPlan);

    if (!submittedTask || submittedTask.skipped) {
      cleanup();
      resolve({
        skipped: true,
        reason: submittedTask?.reason || "task submission skipped"
      });
      return;
    }

    submittedTaskId = submittedTask.id;
  });
}

function parseSingleArgument(rawArgs, usage, logger, label) {
  const value = rawArgs.join(" ").trim();

  if (!value) {
    logger.error(`missing ${label}. Usage: ${usage}`);
    return null;
  }

  return value;
}

module.exports = {
  Logger,
  parseSingleArgument,
  runCodexLifecycleCommand
};
