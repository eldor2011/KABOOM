# Agent Runtime

## Objective

Provide a minimal Node.js foundation for a multi-agent system with four core responsibilities:

- Discover agents from the filesystem
- Register and track agents centrally
- Queue and execute tasks
- Maintain a simple heartbeat for liveness

## Repository layout

```text
agents/
core/
docs/
index.js
AGENTS.md
```

## Core modules

### `core/agentLoader.js`

Discovers agents from the `agents/` directory.

- Top-level folders are treated as agents
- Each folder must contain `agent.js`
- Each agent module must export `name`, `description`, and `run(task, context)`
- Builds a normalized runtime definition for each agent

### `core/AgentRegistry.js`

Stores agent metadata and runtime state.

- Registers agents
- Resolves a task to a target agent
- Tracks busy, idle, error, and heartbeat state

### `core/TaskQueue.js`

Provides a FIFO queue with local JSON persistence.

- Accepts tasks
- Processes them with configurable concurrency
- Persists pending, active, completed, and failed tasks
- Emits lifecycle events for queued, started, completed, failed, and idle

### `core/JsonTaskStore.js`

Provides JSON-backed persistence for the queue.

- Stores queue state in `data/task-queue.json`
- Rehydrates queue state on startup
- Re-queues tasks that were active during shutdown or crash

### `core/HeartbeatLoop.js`

Runs a timer-based liveness loop.

- Emits heartbeat ticks on an interval
- Updates registry timestamps
- Calls optional agent heartbeat hooks

### `core/AgentOrchestrator.js`

Coordinates the system.

- Registers discovered agents
- Passes the shared event bus into agent context
- Starts the queue and heartbeat loop
- Accepts tasks from callers
- Resolves agents and invokes their `run(task, context)` function

### `core/EventBus.js`

Provides a simple in-memory event system.

- Supports multiple handlers per event
- Exposes `register(eventName, handler)` and `emit(eventName, payload)`
- Also supports `on(eventName, handler)` as an alias
- Is shared across all agents through the orchestrator context

## Execution flow

```text
agents/ -> agentLoader -> AgentRegistry
                         -> AgentOrchestrator -> TaskQueue -> Agent handler
                         -> HeartbeatLoop -> Registry heartbeat update
```

## Current design choices

- Zero external dependencies
- CommonJS modules for low setup cost
- Small module boundaries so each concern can evolve independently
- Filesystem-first registration to keep agent onboarding simple

## Agent contract

```js
module.exports = {
  name: "AgentName",
  description: "What this agent does.",
  subscribe(context) {
    context.eventBus.on("some_event", () => {});
  },
  async run(task, context) {
    return {};
  }
};
```

## Next step

Once the module boundaries settle, migrate the runtime to TypeScript without changing the orchestration model.
