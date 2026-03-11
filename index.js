const path = require("node:path");

const { AgentOrchestrator } = require("./core/AgentOrchestrator");
const { AgentRegistry } = require("./core/AgentRegistry");
const { EventBus } = require("./core/EventBus");
const { GoalManager } = require("./core/GoalManager");
const { HeartbeatLoop } = require("./core/HeartbeatLoop");
const { JsonTaskStore } = require("./core/JsonTaskStore");
const { Logger } = require("./core/Logger");
const { MemoryStore } = require("./core/MemoryStore");
const { TaskQueue } = require("./core/TaskQueue");
const { loadAgents } = require("./core/agentLoader");

async function createRuntime(options = {}) {
  const agentsDir = path.resolve(options.agentsDir || path.join(process.cwd(), "agents"));
  const queueFilePath = path.resolve(
    options.queueFilePath || path.join(process.cwd(), "data", "task-queue.json")
  );
  const goalsFilePath = path.resolve(
    options.goalsFilePath || path.join(process.cwd(), "data", "goals.json")
  );
  const memoryFilePath = path.resolve(
    options.memoryFilePath || path.join(process.cwd(), "data", "memory.json")
  );
  const logger = options.logger || new Logger();
  const registry = new AgentRegistry();
  const eventBus = new EventBus({ logger });
  const queueStore = new JsonTaskStore({ filePath: queueFilePath });
  const queue = new TaskQueue({
    concurrency: options.concurrency || 1,
    store: queueStore
  });
  const heartbeat = new HeartbeatLoop({ intervalMs: options.heartbeatMs || 2000 });
  const goalManager = new GoalManager({
    filePath: goalsFilePath,
    taskQueue: queue,
    eventBus,
    logger: logger.forAgent("GoalManager")
  });
  const memory = new MemoryStore({
    filePath: memoryFilePath,
    logger: logger.forAgent("MemoryStore")
  });
  const orchestrator = new AgentOrchestrator({
    registry,
    queue,
    heartbeat,
    eventBus,
    logger,
    memory
  });
  const agents = await loadAgents(agentsDir);

  await goalManager.init();
  await memory.init();
  orchestrator.registerAgents(agents);
  return {
    agentsDir,
    agents,
    orchestrator,
    registry,
    eventBus,
    goalManager,
    logger,
    memory,
    queue,
    queueStore,
    queueFilePath,
    goalsFilePath,
    memoryFilePath,
    heartbeat
  };
}

async function main() {
  const watchMode = process.argv.includes("--watch");
  const runtime = await createRuntime();

  wireRuntimeLogging(runtime.orchestrator);

  runtime.logger.info(`loaded ${runtime.agents.length} agents from ${runtime.agentsDir}`);
  await runtime.orchestrator.start();

  if (runtime.agents.length === 0) {
    runtime.logger.warn("no agents discovered");
    runtime.orchestrator.stop();
    return;
  }

  for (const taskPlan of buildStartupTaskPlans(runtime.registry)) {
    runtime.orchestrator.submitTask(taskPlan);
  }

  if (watchMode) {
    runtime.logger.info("watch mode enabled, press Ctrl+C to stop");
    process.on("SIGINT", () => {
      runtime.orchestrator.stop();
      process.exit(0);
    });
    return;
  }

  await wait(4500);
  runtime.orchestrator.stop();
  runtime.logger.info("final snapshot", runtime.orchestrator.getSnapshot());
}

function wireRuntimeLogging(orchestrator) {
  const logger = orchestrator.logger;

  orchestrator.queue.on("completed", ({ task, result }) => {
    logger.info(`queue completed ${task.id} with ${result.agentId}`);
  });

  orchestrator.queue.on("failed", ({ task, error }) => {
    logger.error(`queue failed ${task.id}`, error);
  });

  orchestrator.on("heartbeat", ({ beat }) => {
    logger.info(`heartbeat #${beat.sequence} at ${beat.timestamp}`);
  });
}

function wait(durationMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

function buildStartupTaskPlans(registry) {
  const availableAgentIds = new Set(registry.list().map((agent) => agent.id));
  const taskPlans = [
    {
      type: "bootstrap",
      targetAgentId: "bootstrap",
      payload: {
        prompt: "Run bootstrap task for BootstrapAgent"
      }
    },
    {
      type: "budget",
      targetAgentId: "budget",
      payload: {
        projectId: "demo-renovation-project",
        prompt: "Generate a demo renovation budget."
      }
    },
    {
      type: "goal",
      targetAgentId: "planner",
      payload: {
        goal: "Improve runtime architecture and refactor task validation"
      }
    },
    {
      type: "search_leads",
      targetAgentId: "leads",
      payload: {
        objective: "Search demo renovation leads for Porto."
      }
    },
    {
      type: "generate_social_post",
      targetAgentId: "social",
      payload: {
        channel: "instagram",
        objective: "Generate a demo social post for a renovation project in Porto."
      }
    },
    {
      type: "persist_output",
      targetAgentId: "execution",
      payload: {
        type: "startup_demo_output",
        tags: ["startup-demo"],
        summary: "Persist a startup demo marker."
      }
    }
  ];

  return taskPlans.filter((taskPlan) => availableAgentIds.has(taskPlan.targetAgentId));
}

if (require.main === module) {
  main().catch((error) => {
    const logger = new Logger();
    logger.error("runtime fatal error", error);
    process.exitCode = 1;
  });
}

module.exports = {
  createRuntime,
  loadAgents,
  AgentOrchestrator,
  AgentRegistry,
  EventBus,
  GoalManager,
  HeartbeatLoop,
  JsonTaskStore,
  Logger,
  MemoryStore,
  TaskQueue
};
