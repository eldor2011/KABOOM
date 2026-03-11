const { parseSingleArgument, runCodexLifecycleCommand } = require("./codex-cli-common");

const USAGE = "npm run codex:failed -- <executionSessionId>";

runCodexLifecycleCommand({
  cliName: "CodexFailedCLI",
  taskType: "mark_job_failed",
  usage: USAGE,
  buildPayload(rawArgs, logger) {
    const sessionId = parseSingleArgument(rawArgs, USAGE, logger, "execution session id");

    if (!sessionId) {
      return null;
    }

    return { sessionId };
  }
}).catch(handleFatalError);

function handleFatalError(error) {
  const { Logger } = require("../core/Logger");
  const logger = new Logger({ agentName: "CodexFailedCLI" });
  logger.error("failed to mark Codex job failed", error);
  process.exitCode = 1;
}
