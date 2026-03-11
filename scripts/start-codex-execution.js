const { runCodexLifecycleCommand } = require("./codex-cli-common");

const USAGE = 'npm run codex:start -- [sourceJobId]';

runCodexLifecycleCommand({
  cliName: "CodexStartCLI",
  taskType: "start_codex_execution",
  usage: USAGE,
  buildPayload(rawArgs) {
    const sourceJobId = rawArgs.join(" ").trim();

    if (!sourceJobId) {
      return {};
    }

    return { sourceJobId };
  }
}).catch(handleFatalError);

function handleFatalError(error) {
  const { Logger } = require("../core/Logger");
  const logger = new Logger({ agentName: "CodexStartCLI" });
  logger.error("failed to start Codex execution", error);
  process.exitCode = 1;
}
