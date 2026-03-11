const ANALYSIS_TYPES = ["analyze_codebase", "suggest_improvement", "create_refactor_plan"];
const CRITIQUE_TYPES = ["critique_analysis", "prioritize_improvements"];
const PROPOSAL_TYPES = ["create_proposal", "decompose_recommendation"];
const CODEX_JOB_TYPES = ["prepare_codex_job", "build_implementation_job"];
const SUMMARY_TYPES = ["summarize_improvement_pipeline", "inspect_improvement_readiness"];
const SUMMARY_THROTTLE_WINDOW_MS = 45 * 1000;
const EXECUTION_READINESS_STATUSES = new Set(["new", "ranked", "prepared"]);

module.exports = {
  name: "ImprovementPipelineAgent",
  description: "Inspects the self-improvement pipeline, summarizes recent activity, and reports Codex execution readiness.",
  capabilities: ["summarize_improvement_pipeline", "inspect_improvement_readiness"],

  async run(task, context) {
    const supportedTaskTypes = new Set([
      "summarize_improvement_pipeline",
      "inspect_improvement_readiness"
    ]);

    if (!supportedTaskTypes.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return createEmptyResult(`ImprovementPipelineAgent does not execute "${task.type}".`);
    }

    context.logger.info(`inspecting improvement pipeline for ${task.type}`);
    const metrics = await collectPipelineMetrics(context.memory);
    const inspectionContext = extractInspectionContext(task.payload);
    const result = {
      summary: buildSummary(task.type, metrics),
      analysisCount: metrics.analysisCount,
      critiqueCount: metrics.critiqueCount,
      proposalCount: metrics.proposalCount,
      codexJobCount: metrics.codexJobCount,
      readiness: determineReadiness(metrics),
      actionableCodexJobCount: metrics.actionableCodexJobCount
    };
    const persistDecision = await decideSummaryPersistence(context.memory, result);
    const jobBoardDecision = decideJobBoardEnqueue(persistDecision);
    const executionReadinessDecision = await decideExecutionReadinessEnqueue(
      context.memory,
      persistDecision,
      result
    );

    if (!persistDecision.persist) {
      context.logger.info(`skipped improvement pipeline summary persistence for ${task.type}`, {
        reason: persistDecision.reason,
        triggerTaskType: inspectionContext.triggerTaskType || null,
        readiness: result.readiness,
        analysisCount: result.analysisCount,
        critiqueCount: result.critiqueCount,
        proposalCount: result.proposalCount,
        codexJobCount: result.codexJobCount
      });
      context.logger.info(`skipped JobBoard enqueue for ${task.type}`, {
        reason: persistDecision.reason
      });
      context.logger.info(`skipped execution-readiness enqueue for ${task.type}`, {
        reason: persistDecision.reason
      });

      return result;
    }

    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["improvement-pipeline", task.type, result.readiness],
      payload: {
        taskId: task.id,
        ...inspectionContext,
        executionReadiness: {
          enqueued: false,
          reason: executionReadinessDecision.reason
        },
        ...result
      }
    });

    context.logger.info(`stored improvement pipeline summary in memory ${memoryEntry.id}`, {
      triggerTaskType: inspectionContext.triggerTaskType || null,
      reason: persistDecision.reason,
      readiness: result.readiness,
      analysisCount: result.analysisCount,
      critiqueCount: result.critiqueCount,
      proposalCount: result.proposalCount,
      codexJobCount: result.codexJobCount
    });

    if (!jobBoardDecision.enqueue) {
      context.logger.info(`skipped JobBoard enqueue for ${task.type}`, {
        reason: jobBoardDecision.reason
      });
    } else {
      const jobBoardTaskPlans = [
        {
          type: "list_codex_jobs",
          targetAgentId: "jobboard",
          payload: {
            sourceSummaryMemoryId: memoryEntry.id,
            triggerTaskType: task.type,
            reason: jobBoardDecision.reason,
            metrics: extractComparableMetrics(result)
          }
        },
        {
          type: "summarize_job_board",
          targetAgentId: "jobboard",
          payload: {
            sourceSummaryMemoryId: memoryEntry.id,
            triggerTaskType: task.type,
            reason: jobBoardDecision.reason,
            metrics: extractComparableMetrics(result)
          }
        }
      ];
      let enqueuedCount = 0;

      for (const jobBoardTaskPlan of jobBoardTaskPlans) {
        const queuedTask = context.taskQueue.enqueue(jobBoardTaskPlan);

        if (!queuedTask || queuedTask.skipped) {
          continue;
        }

        enqueuedCount += 1;
      }

      context.logger.info(`enqueued JobBoard tasks for ${task.type}`, {
        reason: jobBoardDecision.reason,
        taskCount: enqueuedCount
      });
    }

    if (!executionReadinessDecision.enqueue) {
      context.logger.info(`skipped execution-readiness enqueue for ${task.type}`, {
        reason: executionReadinessDecision.reason
      });

      return result;
    }

    const executionTaskPlans = [
      {
        type: "rank_implementation_jobs",
        targetAgentId: "jobboard",
        payload: {
          sourceSummaryMemoryId: memoryEntry.id,
          triggerTaskType: task.type,
          reason: executionReadinessDecision.reason,
          metrics: extractComparableMetrics(result)
        }
      },
      {
        type: "select_best_codex_job",
        targetAgentId: "jobboard",
        payload: {
          sourceSummaryMemoryId: memoryEntry.id,
          triggerTaskType: task.type,
          reason: executionReadinessDecision.reason,
          metrics: extractComparableMetrics(result)
        }
      },
      {
        type: "export_codex_brief",
        targetAgentId: "jobboard",
        payload: {
          sourceSummaryMemoryId: memoryEntry.id,
          triggerTaskType: task.type,
          reason: executionReadinessDecision.reason,
          metrics: extractComparableMetrics(result)
        }
      }
    ];
    let executionTasksEnqueued = 0;

    for (const executionTaskPlan of executionTaskPlans) {
      const queuedTask = context.taskQueue.enqueue(executionTaskPlan);

      if (!queuedTask || queuedTask.skipped) {
        continue;
      }

      executionTasksEnqueued += 1;
    }

    if (executionTasksEnqueued === 0) {
      context.logger.info(`skipped execution-readiness enqueue for ${task.type}`, {
        reason: `${executionReadinessDecision.reason}; no tasks enqueued`
      });

      return result;
    }

    await context.memory.update(memoryEntry.id, (entry) => ({
      ...entry,
      payload: {
        ...(entry.payload || {}),
        executionReadiness: {
          enqueued: true,
          reason: executionReadinessDecision.reason,
          readiness: result.readiness,
          proposalCount: result.proposalCount,
          actionableCodexJobCount: result.actionableCodexJobCount,
          codexJobCount: result.codexJobCount
        }
      }
    }));

    context.logger.info(`enqueued execution-readiness tasks for ${task.type}`, {
      reason: executionReadinessDecision.reason,
      taskCount: executionTasksEnqueued
    });

    return result;
  }
};

async function collectPipelineMetrics(memory) {
  const [analysisEntries, critiqueEntries, proposalEntries, codexJobEntries] = await Promise.all([
    listEntriesByTypes(memory, ANALYSIS_TYPES),
    listEntriesByTypes(memory, CRITIQUE_TYPES),
    listEntriesByTypes(memory, PROPOSAL_TYPES),
    listEntriesByTypes(memory, CODEX_JOB_TYPES)
  ]);
  const actionableCodexJobCount = countActionableCodexJobs(codexJobEntries);

  return {
    analysisCount: analysisEntries.length,
    critiqueCount: critiqueEntries.length,
    proposalCount: proposalEntries.length,
    codexJobCount: codexJobEntries.length,
    actionableCodexJobCount
  };
}

async function listEntriesByTypes(memory, types) {
  const groupedEntries = await Promise.all(types.map((type) => memory.findByType(type)));
  return groupedEntries.flat();
}

async function decideSummaryPersistence(memory, result) {
  const latestSummary = await getLatestSummaryEntry(memory);
  const currentMetrics = extractComparableMetrics(result);

  if (!latestSummary) {
    return {
      persist: true,
      reason: "no_previous_summary",
      previousMetrics: null,
      currentMetrics
    };
  }

  const latestMetrics = extractComparableMetrics(latestSummary.payload);

  if (areMetricsEqual(latestMetrics, currentMetrics)) {
    return {
      persist: false,
      reason: "duplicate",
      previousMetrics: latestMetrics,
      currentMetrics
    };
  }

  const ageMs = Date.now() - Date.parse(latestSummary.createdAt);
  if (Number.isFinite(ageMs) && ageMs < SUMMARY_THROTTLE_WINDOW_MS) {
    if (!hasSignificantMetricChange(latestMetrics, currentMetrics)) {
      return {
        persist: false,
        reason: "throttled",
        previousMetrics: latestMetrics,
        currentMetrics
      };
    }
  }

  return {
    persist: true,
    reason: "metrics_changed",
    previousMetrics: latestMetrics,
    currentMetrics
  };
}

function determineReadiness(metrics) {
  if (
    metrics.analysisCount > 0 &&
    metrics.critiqueCount > 0 &&
    metrics.proposalCount > 0 &&
    metrics.codexJobCount > 0
  ) {
    return "high";
  }

  if (
    metrics.analysisCount > 0 &&
    metrics.critiqueCount > 0 &&
    (metrics.proposalCount > 0 || metrics.codexJobCount > 0)
  ) {
    return "medium";
  }

  return "low";
}

function buildSummary(taskType, metrics) {
  const readiness = determineReadiness(metrics);
  return [
    `ImprovementPipelineAgent reviewed the self-improvement pipeline for ${taskType}.`,
    `Found ${metrics.analysisCount} analyses, ${metrics.critiqueCount} critiques, ${metrics.proposalCount} proposal records, and ${metrics.codexJobCount} Codex job records.`,
    `Current Codex execution readiness is ${readiness}.`
  ].join(" ");
}

function createEmptyResult(summary) {
  return {
    summary,
    analysisCount: 0,
    critiqueCount: 0,
    proposalCount: 0,
    codexJobCount: 0,
    actionableCodexJobCount: 0,
    readiness: "low"
  };
}

async function getLatestSummaryEntry(memory) {
  const summaryEntries = await listEntriesByTypes(memory, SUMMARY_TYPES);

  if (summaryEntries.length === 0) {
    return null;
  }

  return summaryEntries.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

function extractComparableMetrics(payload) {
  return {
    analysisCount: Number(payload?.analysisCount || 0),
    critiqueCount: Number(payload?.critiqueCount || 0),
    proposalCount: Number(payload?.proposalCount || 0),
    codexJobCount: Number(payload?.codexJobCount || 0),
    actionableCodexJobCount: Number(payload?.actionableCodexJobCount || 0),
    readiness: typeof payload?.readiness === "string" ? payload.readiness : "low"
  };
}

function areMetricsEqual(left, right) {
  return (
    left.analysisCount === right.analysisCount &&
    left.critiqueCount === right.critiqueCount &&
    left.proposalCount === right.proposalCount &&
    left.codexJobCount === right.codexJobCount &&
    left.actionableCodexJobCount === right.actionableCodexJobCount &&
    left.readiness === right.readiness
  );
}

function hasSignificantMetricChange(previous, current) {
  if (previous.readiness !== current.readiness) {
    return true;
  }

  if (current.proposalCount > previous.proposalCount) {
    return true;
  }

  if (current.codexJobCount > previous.codexJobCount) {
    return true;
  }

  if (current.actionableCodexJobCount > previous.actionableCodexJobCount) {
    return true;
  }

  return (
    Math.abs(previous.analysisCount - current.analysisCount) >= 2 ||
    Math.abs(previous.critiqueCount - current.critiqueCount) >= 2
  );
}

function decideJobBoardEnqueue(persistDecision) {
  if (!persistDecision.persist) {
    return {
      enqueue: false,
      reason: persistDecision.reason
    };
  }

  if (!persistDecision.previousMetrics) {
    return {
      enqueue: true,
      reason: "initial_pipeline_summary"
    };
  }

  const previous = persistDecision.previousMetrics;
  const current = persistDecision.currentMetrics;
  const reasons = [];

  if (current.readiness !== previous.readiness) {
    reasons.push(`readiness changed from ${previous.readiness} to ${current.readiness}`);
  }

  if (current.codexJobCount > previous.codexJobCount) {
    reasons.push(`codexJobCount increased from ${previous.codexJobCount} to ${current.codexJobCount}`);
  }

  if (current.proposalCount > previous.proposalCount) {
    reasons.push(`proposalCount increased from ${previous.proposalCount} to ${current.proposalCount}`);
  }

  if (reasons.length === 0) {
    return {
      enqueue: false,
      reason: "no_meaningful_job_board_change"
    };
  }

  return {
    enqueue: true,
    reason: reasons.join("; ")
  };
}

async function decideExecutionReadinessEnqueue(memory, persistDecision, result) {
  if (!persistDecision.persist) {
    return {
      enqueue: false,
      reason: persistDecision.reason
    };
  }

  if (result.readiness !== "high") {
    return {
      enqueue: false,
      reason: `readiness is ${result.readiness}`
    };
  }

  if (result.actionableCodexJobCount <= 0) {
    return {
      enqueue: false,
      reason: "no ranked/new actionable Codex jobs available"
    };
  }

  const latestExecutionCycle = await getLatestExecutionReadinessCycle(memory);
  if (!latestExecutionCycle) {
    return {
      enqueue: true,
      reason: "initial_execution_readiness_cycle"
    };
  }

  const previous = extractExecutionReadinessMetrics(latestExecutionCycle.payload);
  const current = {
    readiness: result.readiness,
    actionableCodexJobCount: result.actionableCodexJobCount,
    codexJobCount: result.codexJobCount,
    proposalCount: result.proposalCount
  };

  const reasons = [];

  if (current.readiness !== previous.readiness) {
    reasons.push(`readiness changed from ${previous.readiness} to ${current.readiness}`);
  }

  if (current.actionableCodexJobCount > previous.actionableCodexJobCount) {
    reasons.push(
      `actionableCodexJobCount increased from ${previous.actionableCodexJobCount} to ${current.actionableCodexJobCount}`
    );
  }

  if (current.codexJobCount > previous.codexJobCount) {
    reasons.push(`codexJobCount increased from ${previous.codexJobCount} to ${current.codexJobCount}`);
  }

  if (current.proposalCount > previous.proposalCount) {
    reasons.push(`proposalCount increased from ${previous.proposalCount} to ${current.proposalCount}`);
  }

  if (reasons.length === 0) {
    return {
      enqueue: false,
      reason: "no_meaningful_new_jobs_since_last_execution_cycle"
    };
  }

  return {
    enqueue: true,
    reason: reasons.join("; ")
  };
}

async function getLatestExecutionReadinessCycle(memory) {
  const summaryEntries = await listEntriesByTypes(memory, SUMMARY_TYPES);
  const executionCycles = summaryEntries.filter(
    (entry) => isPlainObject(entry.payload?.executionReadiness) && entry.payload.executionReadiness.enqueued === true
  );

  if (executionCycles.length === 0) {
    return null;
  }

  return executionCycles.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

function extractExecutionReadinessMetrics(payload) {
  return {
    readiness:
      typeof payload?.executionReadiness?.readiness === "string"
        ? payload.executionReadiness.readiness
        : typeof payload?.readiness === "string"
          ? payload.readiness
          : "low",
    actionableCodexJobCount: Number(
      payload?.executionReadiness?.actionableCodexJobCount ?? payload?.actionableCodexJobCount ?? 0
    ),
    codexJobCount: Number(payload?.executionReadiness?.codexJobCount ?? payload?.codexJobCount ?? 0),
    proposalCount: Number(payload?.executionReadiness?.proposalCount ?? payload?.proposalCount ?? 0)
  };
}

function countActionableCodexJobs(codexJobEntries) {
  const fingerprints = new Set();
  let count = 0;

  for (const entry of codexJobEntries) {
    const jobs = Array.isArray(entry.payload?.jobs) ? entry.payload.jobs : [];

    for (const job of jobs) {
      if (!isPlainObject(job)) {
        continue;
      }

      const status = typeof job.status === "string" ? job.status : "new";
      if (!EXECUTION_READINESS_STATUSES.has(status)) {
        continue;
      }

      if (typeof job.duplicateOf === "string" && job.duplicateOf.trim() !== "") {
        continue;
      }

      const dedupeKey =
        typeof job.fingerprint === "string" && job.fingerprint.trim() !== ""
          ? job.fingerprint
          : `${job.sourceProposalId || "unknown"}:${job.title || "untitled"}`;

      if (fingerprints.has(dedupeKey)) {
        continue;
      }

      fingerprints.add(dedupeKey);
      count += 1;
    }
  }

  return count;
}

function extractInspectionContext(payload) {
  const safePayload = isPlainObject(payload) ? payload : {};

  return {
    triggerTaskType:
      typeof safePayload.triggerTaskType === "string" ? safePayload.triggerTaskType : null,
    sourceMemoryId:
      typeof safePayload.sourceMemoryId === "string" ? safePayload.sourceMemoryId : null,
    codexJobMemoryId:
      typeof safePayload.codexJobMemoryId === "string" ? safePayload.codexJobMemoryId : null,
    createdJobCount: Number.isInteger(safePayload.createdJobCount)
      ? safePayload.createdJobCount
      : null
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
