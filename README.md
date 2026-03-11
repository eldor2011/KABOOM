# KABOOM Multi-Agent Runtime

This repository contains a small Node.js runtime for a modular multi-agent system.

## What is included

- Agent discovery from the [`agents`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents) folder
- A simple in-memory task queue
- JSON persistence for queued, active, completed, and failed tasks
- A heartbeat loop for liveness tracking
- A basic orchestrator that assigns tasks to agents
- An in-memory event bus for runtime and domain events
- Documentation in [`docs`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/docs)

## Project structure

```text
agents/
  bootstrap/
  budget/
  dev/
  leads/
  social/
core/
  AgentOrchestrator.js
  AgentRegistry.js
  EventBus.js
  HeartbeatLoop.js
  TaskQueue.js
  agentLoader.js
docs/
  AGENT_RUNTIME.md
  SETUP.md
index.js
AGENTS.md
SYSTEM_ARCHITECTURE.md
```

## Recommended Git workflow

Work on the `agent-system` branch instead of directly on `master` so agent-runtime changes stay isolated from the stable baseline.

## Agent registration

Top-level folders under `agents/` are registered automatically.

Each agent must expose an `agent.js` module:

```js
module.exports = {
  name: "DevAgent",
  description: "Handles engineering tasks",
  async run(task, context) {
    return {
      agentId: context.agent.id,
      taskType: task.type,
      accepted: true
    };
  },
  async onHeartbeat(beat, context) {
    return { beat: beat.sequence, agentId: context.agent.id };
  }
};
```

The loader dynamically scans each top-level folder inside [`agents`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents), loads `agent.js`, validates `name`, `description`, and `run(task, context)`, and registers the agent automatically.

Agents can also optionally export `subscribe(context)` to register event handlers against the shared event bus.

The bootstrap agent now includes a real [`agent.js`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/bootstrap/agent.js) that:

- Logs its own heartbeat every 30 seconds
- Checks queue state on each logged heartbeat
- Logs when it receives a task

You can override the 30-second log cadence for local testing with `BOOTSTRAP_HEARTBEAT_LOG_MS`.

The budget agent is implemented with [`BudgetAgent.js`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/budget/BudgetAgent.js) and exposed through [`agent.js`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/budget/agent.js). It is responsible for:

- Generating renovation budgets
- Calculating quantities from room dimensions and openings
- Returning structured budget output with quantities, line items, and totals

Only folders with a valid `agent.js` export are registered.

## Run

```bash
npm start
```

This runs a short demo, queues one task per agent, emits heartbeats, prints results, and exits.

For a long-running process:

```bash
npm run watch
```

## Queue persistence

The task queue now persists to [`data/task-queue.json`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/data/task-queue.json).

- Pending tasks survive process restarts
- Running tasks are re-queued on the next startup
- Completed and failed tasks are stored as execution history

## Runtime flow

1. Load agents from `agents/`
2. Register them in the registry
3. Register event subscriptions through the shared event bus
4. Start the queue worker
5. Start the heartbeat loop
6. Submit tasks to the orchestrator
7. Resolve a target agent and execute its `run(task, context)` function

## Event bus

The event bus is available to every agent through `context.eventBus`.

```js
context.eventBus.on("budget_created", async (payload) => {
  context.logger.info(`budget created for ${payload.projectId}`);
});

await context.eventBus.emit("budget_created", {
  projectId: "123"
});
```

## Notes

- The queue is single-process and persisted locally in JSON.
- The default non-specialized agents currently return simple acknowledgement payloads.
- This is a foundation for a larger multi-agent system, not a full distributed runtime.
- The current runtime is JavaScript/CommonJS. TypeScript can be introduced next once the module boundaries stabilize.
