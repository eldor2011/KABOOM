# Setup

## Git

The repository uses Git so the agent system can evolve safely.

- `master` remains the stable baseline
- `agent-system` is the working branch for the multi-agent runtime
- Changes can be reverted if an agent makes a bad modification

## Bootstrap steps

1. Initialize Git and create the first commit.
2. Work on `agent-system` instead of directly on `master`.
3. Keep agent definitions under `agents/`.
4. Keep orchestration code under `core/`.
5. Keep architecture and onboarding notes under `docs/`.

## Runtime commands

```bash
npm start
npm run watch
```

## Agent contract

Each agent folder can contain:

- `agent.js` for metadata and task execution

The `agent.js` module must export `name`, `description`, and `run(task, context)`.

Top-level agent folders are discovered and registered automatically.
