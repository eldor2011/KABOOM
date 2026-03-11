const { parseSingleArgument, runCodexLifecycleCommand } = require("./codex-cli-common");

const USAGE = "npm run codex:implemented -- <executionSessionId>";

runCodexLifecycleCommand({
  cliName: "CodexImplementedCLI",
  taskType: "mark_job_implemented",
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
  const logger = new Logger({ agentName: "CodexImplementedCLI" });
  logger.error("failed to mark Codex job implemented", error);
  process.exitCode = 1;
}
