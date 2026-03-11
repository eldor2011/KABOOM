const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = {
  name: "DevAgent",
  description: "Analyzes the runtime structure, identifies weaknesses, and proposes development improvements.",
  capabilities: [
    "analyze_codebase",
    "suggest_improvement",
    "create_refactor_plan",
    "build",
    "test",
    "deploy"
  ],

  async run(task, context) {
    const supportedTaskTypes = new Set([
      "analyze_codebase",
      "suggest_improvement",
      "create_refactor_plan"
    ]);

    if (!supportedTaskTypes.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return {
        summary: `DevAgent does not execute "${task.type}".`,
        findings: [],
        suggestedTasks: []
      };
    }

    context.logger.info(`analysis started for ${task.type}`);
    const projectSnapshot = await inspectProjectStructure();
    const findings = buildFindings(task.type, projectSnapshot);
    const strategicSuggestions = buildStrategicSuggestions(task.type, findings);
    const summary = buildSummary(task.type, projectSnapshot, findings);

    context.logger.info(`analysis findings count for ${task.type}`, {
      findings: findings.length
    });

    const result = {
      summary,
      findings,
      suggestedTasks: []
    };

    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["dev-analysis", task.type],
      payload: {
        taskId: task.id,
        summary,
        findings,
        strategicSuggestions
      }
    });

    const actionableSuggestedTasks = buildActionableSuggestedTasks({
      task,
      taskType: task.type,
      summary,
      findings,
      strategicSuggestions,
      memoryEntry
    });

    result.suggestedTasks = actionableSuggestedTasks.map((suggestedTask) => ({
      type: suggestedTask.type,
      targetAgentId: suggestedTask.targetAgentId,
      description: suggestedTask.description,
      payload: suggestedTask.payload
    }));

    context.logger.info(`analysis suggestedTasks count for ${task.type}`, {
      suggestedTasks: result.suggestedTasks.length
    });

    const autoEnqueuedTasks = actionableSuggestedTasks.filter(
      (suggestedTask) => suggestedTask.autoEnqueue
    );

    const enqueuedTaskIds = autoEnqueuedTasks.map((suggestedTask) => {
      const queuedTask = context.taskQueue.enqueue({
        type: suggestedTask.type,
        targetAgentId: suggestedTask.targetAgentId,
        payload: suggestedTask.payload
      });

      context.logger.info(`follow-up task enqueued ${queuedTask.id}`, {
        type: queuedTask.type,
        targetAgentId: queuedTask.targetAgentId
      });

      return queuedTask.id;
    });

    context.logger.info(`analysis completed for ${task.type}`, {
      findings: findings.length,
      suggestedTasks: result.suggestedTasks.length,
      followupTasksEnqueued: enqueuedTaskIds.length
    });

    return result;
  }
};

async function inspectProjectStructure() {
  const rootDir = process.cwd();
  const [coreFiles, agentDirectories, docsFiles, packageJson] = await Promise.all([
    readDirectoryNames(path.join(rootDir, "core")),
    readDirectoryNames(path.join(rootDir, "agents")),
    readDirectoryNames(path.join(rootDir, "docs")),
    readJsonFile(path.join(rootDir, "package.json"))
  ]);

  return {
    rootDir,
    coreFiles,
    agentDirectories,
    docsFiles,
    packageJson,
    hasGitIgnore: await fileExists(path.join(rootDir, ".gitignore")),
    hasTests: await directoryExists(path.join(rootDir, "tests")),
    hasTypeScriptConfig: await fileExists(path.join(rootDir, "tsconfig.json")),
    hasDataDirectory: await directoryExists(path.join(rootDir, "data"))
  };
}

function buildFindings(taskType, snapshot) {
  const findings = [];

  findings.push({
    id: "runtime-modular",
    severity: "info",
    title: "Runtime is modular and clearly separated",
    details: `Core modules found: ${snapshot.coreFiles.join(", ")}. Agents discovered: ${snapshot.agentDirectories.join(", ")}.`
  });

  if (!snapshot.hasTypeScriptConfig) {
    findings.push({
      id: "missing-typescript",
      severity: taskType === "create_refactor_plan" ? "medium" : "low",
      title: "Runtime contracts are untyped",
      details: "The runtime uses JavaScript/CommonJS without a TypeScript contract for agent context, events, tasks, and goal records."
    });
  }

  if (!snapshot.hasTests) {
    findings.push({
      id: "missing-tests",
      severity: "high",
      title: "No automated test suite is present",
      details: "The repository has runtime logic for queueing, goals, events, and agents but no tests directory or verification harness."
    });
  }

  findings.push({
    id: "single-process-queue",
    severity: "medium",
    title: "Queue persistence is local and single-process",
    details: "Task and goal persistence are JSON-file based, which is simple but not safe for concurrent workers or cross-process coordination."
  });

  if (!snapshot.docsFiles.includes("AGENT_RUNTIME.md")) {
    findings.push({
      id: "missing-runtime-docs",
      severity: "medium",
      title: "Runtime architecture documentation is incomplete",
      details: "The agent runtime should keep an explicit architecture guide in docs for event contracts, context shape, and agent responsibilities."
    });
  }

  if (taskType === "suggest_improvement" || taskType === "create_refactor_plan") {
    findings.push({
      id: "agent-contract-growth",
      severity: "medium",
      title: "Agent contract is growing without versioning",
      details: "The context now carries queue, event bus, logger, registry, memory, and compatibility fields, but there is no explicit versioned interface for future agents."
    });
  }

  return findings;
}

function buildStrategicSuggestions(taskType, findings) {
  const strategicSuggestions = [];

  if (findings.some((finding) => finding.id === "missing-tests")) {
    strategicSuggestions.push({
      id: "create-runtime-tests",
      description: "Create smoke tests for queue persistence, goal creation, event emission, and agent loading."
    });
  }

  if (findings.some((finding) => finding.id === "missing-typescript")) {
    strategicSuggestions.push({
      id: "design-typescript-migration",
      description: "Create an incremental migration plan for core runtime contracts and agent interfaces."
    });
  }

  if (findings.some((finding) => finding.id === "single-process-queue")) {
    strategicSuggestions.push({
      id: "evaluate-queue-backend",
      description: "Assess whether JSON persistence remains sufficient or whether SQLite/Redis should back tasks and goals."
    });
  }

  if (taskType === "create_refactor_plan") {
    strategicSuggestions.push(
      {
        id: "refactor-agent-contract",
        description: "Define a stable versioned agent context and event contract."
      },
      {
        id: "refactor-runtime-boundaries",
        description: "Separate persistence, orchestration, and agent-facing APIs into clearer modules."
      }
    );
  }

  return strategicSuggestions;
}

function buildActionableSuggestedTasks({
  task,
  taskType,
  summary,
  findings,
  strategicSuggestions,
  memoryEntry
}) {
  const actionableSuggestedTasks = [
    {
      type: "persist_output",
      targetAgentId: "execution",
      autoEnqueue: false,
      description: "Persist a normalized execution copy of the development analysis result.",
      payload: {
        type: `dev_${taskType}_report`,
        tags: ["dev-analysis", "execution-copy", taskType],
        sourceTaskId: task.id,
        sourceMemoryId: memoryEntry.id,
        summary,
        findings,
        strategicSuggestions
      }
    }
  ];

  const criticTaskType =
    taskType === "analyze_codebase" ? "critique_analysis" : "prioritize_improvements";

  actionableSuggestedTasks.push({
    type: criticTaskType,
    targetAgentId: "critic",
    autoEnqueue: true,
    description: `Send ${taskType} output to CriticAgent for structured review.`,
    payload: {
      sourceMemoryId: memoryEntry.id,
      analysisType: taskType
    }
  });

  return actionableSuggestedTasks;
}

function buildSummary(taskType, snapshot, findings) {
  const severityCounts = findings.reduce(
    (accumulator, finding) => {
      accumulator[finding.severity] = (accumulator[finding.severity] || 0) + 1;
      return accumulator;
    },
    {}
  );

  return [
    `DevAgent inspected ${snapshot.coreFiles.length} core modules and ${snapshot.agentDirectories.length} agent directories.`,
    `Task type: ${taskType}.`,
    `Key risks identified: ${severityCounts.high || 0} high, ${severityCounts.medium || 0} medium, ${severityCounts.low || 0} low.`
  ].join(" ");
}

async function readDirectoryNames(directoryPath) {
  try {
    const entries = await fs.readdir(directoryPath, { withFileTypes: true });
    return entries.map((entry) => entry.name).sort((left, right) => left.localeCompare(right));
  } catch {
    return [];
  }
}

async function readJsonFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function fileExists(filePath) {
  try {
    const stats = await fs.stat(filePath);
    return stats.isFile();
  } catch {
    return false;
  }
}

async function directoryExists(directoryPath) {
  try {
    const stats = await fs.stat(directoryPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
}
