const path = require("node:path");

const { AgentOrchestrator } = require("./core/AgentOrchestrator");
const { AgentRegistry } = require("./core/AgentRegistry");
const { HeartbeatLoop } = require("./core/HeartbeatLoop");
const { TaskQueue } = require("./core/TaskQueue");
const { loadAgents } = require("./loaders/agentLoader");

async function createRuntime(options = {}) {
  const agentsDir = path.resolve(options.agentsDir || path.join(process.cwd(), "agents"));
  const registry = new AgentRegistry();
  const queue = new TaskQueue({ concurrency: options.concurrency || 1 });
  const heartbeat = new HeartbeatLoop({ intervalMs: options.heartbeatMs || 2000 });
  const orchestrator = new AgentOrchestrator({ registry, queue, heartbeat });
  const agents = await loadAgents(agentsDir);

  orchestrator.registerAgents(agents);
  return { agentsDir, agents, orchestrator, registry, queue, heartbeat };
}

async function main() {
  const watchMode = process.argv.includes("--watch");
  const runtime = await createRuntime();

  wireRuntimeLogging(runtime.orchestrator);

  console.log(`[runtime] loaded ${runtime.agents.length} agents from ${runtime.agentsDir}`);
  runtime.orchestrator.start();

  if (runtime.agents.length === 0) {
    console.log("[runtime] no agents discovered");
    runtime.orchestrator.stop();
    return;
  }

  for (const agent of runtime.agents) {
    runtime.orchestrator.submitTask({
      type: agent.capabilities[0] || "generic",
      targetAgentId: agent.id,
      payload: {
        prompt: `Run bootstrap task for ${agent.name}`
      }
    });
  }

  if (watchMode) {
    console.log("[runtime] watch mode enabled, press Ctrl+C to stop");
    process.on("SIGINT", () => {
      runtime.orchestrator.stop();
      process.exit(0);
    });
    return;
  }

  await wait(4500);
  runtime.orchestrator.stop();
  console.log("[runtime] final snapshot");
  console.log(JSON.stringify(runtime.orchestrator.getSnapshot(), null, 2));
}

function wireRuntimeLogging(orchestrator) {
  orchestrator.queue.on("completed", ({ task, result }) => {
    console.log(
      `[queue] completed ${task.id} with ${result.agentId}`
    );
  });

  orchestrator.queue.on("failed", ({ task, error }) => {
    console.error(`[queue] failed ${task.id}: ${error.message}`);
  });

  orchestrator.on("heartbeat", ({ beat }) => {
    console.log(`[heartbeat] #${beat.sequence} at ${beat.timestamp}`);
  });
}

function wait(durationMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[runtime] fatal error");
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  createRuntime,
  loadAgents,
  AgentOrchestrator,
  AgentRegistry,
  HeartbeatLoop,
  TaskQueue
};
