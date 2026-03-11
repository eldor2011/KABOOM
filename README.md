# KABOOM Multi-Agent Runtime

This repository now includes a small Node.js runtime for a modular multi-agent system.

## What is included

- Agent discovery from the [`agents`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents) folder
- A simple in-memory task queue
- A heartbeat loop for liveness tracking
- A basic orchestrator that assigns tasks to agents
- Documentation for structure and extension points

## Project structure

```text
agents/
  bootstrap/
  budget/
  dev/
  leads/
  social/
src/
  core/
    AgentOrchestrator.js
    AgentRegistry.js
    HeartbeatLoop.js
    TaskQueue.js
  loaders/
    agentLoader.js
  index.js
AGENTS.md
SYSTEM_ARCHITECTURE.md
```

## Agent registration

Top-level folders under `agents/` are registered automatically.

You can optionally add an `agent.json` file to make registration explicit:

```json
{
  "id": "dev",
  "name": "Development Agent",
  "role": "implementation",
  "description": "Handles engineering tasks",
  "capabilities": ["build", "test", "deploy"]
}
```

You can also add `handler.js` inside an agent folder:

```js
module.exports = {
  async handleTask(task, context) {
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

The bootstrap agent now includes a real [`handler.js`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/bootstrap/handler.js) that:

- Logs its own heartbeat every 30 seconds
- Checks queue state on each logged heartbeat
- Logs when it receives a task

You can override the 30-second log cadence for local testing with `BOOTSTRAP_HEARTBEAT_LOG_MS`.

The budget agent is implemented with [`BudgetAgent.js`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/budget/BudgetAgent.js) and registered automatically through [`agent.json`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/budget/agent.json) plus [`handler.js`](/c:/Users/X1/OneDrive%20-%20Diogo%20Bras%20unip.%20lda%20(1)/Ambiente%20de%20Trabalho/KABOOM/agents/budget/handler.js). It is responsible for:

- Generating renovation budgets
- Calculating quantities from room dimensions and openings
- Returning structured budget output with quantities, line items, and totals

Nested agent folders are only registered when they contain `agent.json` or `handler.js`. This keeps accidental empty subfolders from becoming agents.

## Run

```bash
npm start
```

This runs a short demo, queues one task per agent, emits heartbeats, prints results, and exits.

For a long-running process:

```bash
npm run watch
```

## Runtime flow

1. Load agents from `agents/`
2. Register them in the registry
3. Start the queue worker
4. Start the heartbeat loop
5. Submit tasks to the orchestrator
6. Resolve a target agent and execute its handler

## Notes

- The queue is intentionally in-memory and single-process.
- The default agent handler is a stub that acknowledges work.
- This is a foundation for a larger multi-agent system, not a full distributed runtime.
