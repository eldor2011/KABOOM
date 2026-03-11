module.exports = {
  name: "CriticAgent",
  description: "Reviews development analysis, prioritizes findings, filters low-value suggestions, and produces structured recommendations.",
  capabilities: ["critique_analysis", "prioritize_improvements"],

  async run(task, context) {
    const supportedTaskTypes = new Set(["critique_analysis", "prioritize_improvements"]);

    if (!supportedTaskTypes.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return {
        summary: `CriticAgent does not execute "${task.type}".`,
        priorityFindings: [],
        rejectedFindings: [],
        recommendedActions: []
      };
    }

    context.logger.info(`starting critique for ${task.type}`);
    const source = await resolveSourceAnalysis(task, context);
    const critique = buildCritique(task.type, source);

    context.logger.info(`prioritized findings for ${task.type}`, {
      prioritizedFindings: critique.priorityFindings.length
    });

    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["critic-analysis", task.type],
      payload: {
        taskId: task.id,
        sourceMemoryId: source.memoryEntryId,
        sourceType: source.type,
        summary: critique.summary,
        priorityFindings: critique.priorityFindings,
        rejectedFindings: critique.rejectedFindings,
        recommendedActions: critique.recommendedActions
      }
    });

    const proposalTaskPlans = buildProposalTaskPlans(task.type, critique, memoryEntry.id);
    const enqueuedProposalTaskIds = proposalTaskPlans.map((proposalTaskPlan) => {
      const queuedTask = context.taskQueue.enqueue({
        type: proposalTaskPlan.type,
        targetAgentId: "proposal",
        payload: proposalTaskPlan.payload
      });

      context.logger.info(`enqueued proposal task ${queuedTask.id}`, {
        type: queuedTask.type
      });

      return queuedTask.id;
    });

    context.logger.info(`critique completed for ${task.type}`, {
      priorityFindings: critique.priorityFindings.length,
      rejectedFindings: critique.rejectedFindings.length,
      recommendedActions: critique.recommendedActions.length,
      proposalTasksEnqueued: enqueuedProposalTaskIds.length
    });

    return critique;
  }
};

async function resolveSourceAnalysis(task, context) {
  const payload = isPlainObject(task.payload) ? task.payload : {};

  if (payload.sourceMemoryId) {
    const memoryEntry = await context.memory.getById(payload.sourceMemoryId);

    if (memoryEntry) {
      context.logger.info(`loaded source analysis from memory ${memoryEntry.id}`);
      return {
        memoryEntryId: memoryEntry.id,
        type: memoryEntry.type,
        ...normalizeAnalysis(memoryEntry.payload)
      };
    }
  }

  if (isPlainObject(payload.analysis)) {
    context.logger.info("using inline analysis payload for critique");
    return {
      memoryEntryId: null,
      type: payload.analysis.type || "inline_analysis",
      ...normalizeAnalysis(payload.analysis)
    };
  }

  const fallbackType = typeof payload.analysisType === "string" ? payload.analysisType : null;
  if (fallbackType) {
    const entries = await context.memory.findByType(fallbackType);
    if (entries.length > 0) {
      const latest = entries[0];
      context.logger.info(`loaded latest ${fallbackType} analysis from memory ${latest.id}`);
      return {
        memoryEntryId: latest.id,
        type: latest.type,
        ...normalizeAnalysis(latest.payload)
      };
    }
  }

  context.logger.warn("no source analysis found for critique task");
  return {
    memoryEntryId: null,
    type: "missing_source",
    summary: "No source analysis was provided.",
    findings: [],
    strategicSuggestions: []
  };
}

function buildCritique(taskType, source) {
  const findings = Array.isArray(source.findings) ? source.findings : [];
  const strategicSuggestions = Array.isArray(source.strategicSuggestions)
    ? source.strategicSuggestions
    : [];

  const priorityFindings = findings
    .filter((finding) => ["high", "medium"].includes(finding.severity))
    .map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      title: finding.title,
      details: finding.details
    }));

  const rejectedFindings = findings
    .filter((finding) => ["low", "info"].includes(finding.severity))
    .map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      title: finding.title,
      reason: rejectionReason(finding)
    }));

  const recommendedActions = buildRecommendedActions(
    taskType,
    priorityFindings,
    strategicSuggestions
  );

  return {
    summary: buildSummary(taskType, source, priorityFindings, rejectedFindings),
    priorityFindings,
    rejectedFindings,
    recommendedActions
  };
}

function buildRecommendedActions(taskType, priorityFindings, strategicSuggestions) {
  const actions = strategicSuggestions.map((suggestion) => ({
    type: "action",
    title: suggestion.description,
    reason: "Came from the upstream DevAgent analysis and survived critique."
  }));

  if (taskType === "prioritize_improvements") {
    for (const finding of priorityFindings) {
      actions.push({
        type: "priority",
        title: finding.title,
        reason: `Marked ${finding.severity} severity during critique.`
      });
    }
  }

  return actions;
}

function buildProposalTaskPlans(taskType, critique, sourceMemoryId) {
  const taskPlans = [];

  if (critique.priorityFindings.length > 0) {
    taskPlans.push({
      type: "create_proposal",
      payload: {
        sourceMemoryId,
        analysisType: taskType,
        priorityFindings: critique.priorityFindings,
        recommendedActions: critique.recommendedActions
      }
    });
  }

  if (critique.recommendedActions.length > 0) {
    taskPlans.push({
      type: "decompose_recommendation",
      payload: {
        sourceMemoryId,
        analysisType: taskType,
        recommendedActions: critique.recommendedActions
      }
    });
  }

  return taskPlans;
}

function buildSummary(taskType, source, priorityFindings, rejectedFindings) {
  return [
    `CriticAgent reviewed ${source.type}.`,
    `Task type: ${taskType}.`,
    `Accepted ${priorityFindings.length} priority findings and rejected ${rejectedFindings.length} low-value findings.`
  ].join(" ");
}

function normalizeAnalysis(payload) {
  return {
    summary: typeof payload?.summary === "string" ? payload.summary : "",
    findings: Array.isArray(payload?.findings) ? payload.findings : [],
    strategicSuggestions: Array.isArray(payload?.strategicSuggestions)
      ? payload.strategicSuggestions
      : []
  };
}

function rejectionReason(finding) {
  if (finding.severity === "low") {
    return "Low severity, useful for context but not urgent enough for prioritization.";
  }

  return "Informational finding, kept out of the priority set.";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
