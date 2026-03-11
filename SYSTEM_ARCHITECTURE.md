# System Architecture

## Objective

Provide a minimal Node.js foundation for a multi-agent system with four core responsibilities:

- Discover agents from the filesystem
- Register and track agents centrally
- Queue and execute tasks
- Maintain a simple heartbeat for liveness

## Components

### `agentLoader`

Discovers agents from the `agents/` directory.

- Top-level folders are treated as agents by default
- Nested folders must include `agent.json` or `handler.js`
- Builds a normalized runtime definition for each agent

### `AgentRegistry`

Stores agent metadata and runtime state.

- Registers agents
- Resolves a task to a target agent
- Tracks busy, idle, error, and heartbeat state

### `TaskQueue`

Provides a simple in-memory FIFO queue.

- Accepts tasks
- Processes them with configurable concurrency
- Emits lifecycle events for queued, started, completed, failed, and idle

### `HeartbeatLoop`

Runs a timer-based liveness loop.

- Emits heartbeat ticks on an interval
- Updates registry timestamps
- Calls optional agent heartbeat hooks

### `AgentOrchestrator`

Coordinates the system.

- Registers discovered agents
- Starts the queue and heartbeat loop
- Accepts tasks from callers
- Resolves agents and invokes their handlers

## Execution flow

```text
agents/ -> agentLoader -> AgentRegistry
                         -> AgentOrchestrator -> TaskQueue -> Agent handler
                         -> HeartbeatLoop -> Registry heartbeat update
```

## Extension points

- Replace the in-memory queue with Redis, RabbitMQ, or a database-backed queue
- Add richer routing logic in `AgentRegistry.resolve`
- Add custom `handler.js` per agent for real behavior
- Add persistence for task history and agent health

## Current design choices

- Zero external dependencies
- CommonJS modules for compatibility and low setup cost
- Small module boundaries so each concern can evolve independently
- Filesystem-first registration to keep agent onboarding simple
