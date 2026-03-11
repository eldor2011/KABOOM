const { parseSingleArgument, runCodexLifecycleCommand } = require("./codex-cli-common");

const USAGE = "npm run codex:reject -- <jobId>";

runCodexLifecycleCommand({
  cliName: "CodexRejectCLI",
  taskType: "reject_codex_job",
  usage: USAGE,
  buildPayload(rawArgs, logger) {
    const sourceJobId = parseSingleArgument(rawArgs, USAGE, logger, "job id");

    if (!sourceJobId) {
      return null;
    }

    return { sourceJobId };
  }
}).catch(handleFatalError);

function handleFatalError(error) {
  const { Logger } = require("../core/Logger");
  const logger = new Logger({ agentName: "CodexRejectCLI" });
  logger.error("failed to reject Codex job", error);
  process.exitCode = 1;
}
