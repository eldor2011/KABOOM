const { createRuntime } = require("../index");

async function main() {
  const description = process.argv.slice(2).join(" ").trim();
  const runtime = await createRuntime();
  const logger = runtime.logger.forAgent("GoalCLI");

  if (!description) {
    logger.error('missing goal description. Usage: npm run goal -- "goal description"');
    process.exitCode = 1;
    return;
  }

  const goal = await runtime.goalManager.createGoal(description);
  logger.info(`created goal ${goal.id}`, { description: goal.description });
}

main().catch((error) => {
  const { Logger } = require("../core/Logger");
  const logger = new Logger({ agentName: "GoalCLI" });
  logger.error("failed to create goal", error);
  process.exitCode = 1;
});
