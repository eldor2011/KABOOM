module.exports = {
  name: "ProposalAgent",
  description: "Transforms prioritized recommendations into executable proposals with small, implementation-ready tasks.",
  capabilities: ["create_proposal", "decompose_recommendation"],

  async run(task, context) {
    const supportedTaskTypes = new Set(["create_proposal", "decompose_recommendation"]);

    if (!supportedTaskTypes.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return {
        summary: `ProposalAgent does not execute "${task.type}".`,
        proposals: []
      };
    }

    context.logger.info(`starting proposal generation for ${task.type}`);
    const source = await resolveSource(task, context);
    const proposals = buildProposals(task.type, source);
    const result = {
      summary: buildSummary(task.type, source, proposals),
      proposals
    };
    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["proposal", task.type],
      payload: {
        taskId: task.id,
        sourceMemoryId: source.memoryEntryId,
        sourceType: source.type,
        summary: result.summary,
        proposals: result.proposals
      }
    });

    const implementationReadyProposals = proposals
      .map((proposal, index) => ({ proposal, index }))
      .filter(({ proposal }) => isImplementationReadyProposal(proposal));
    const codexTaskPlans = buildCodexTaskPlans(memoryEntry.id, implementationReadyProposals);
    let codexTasksEnqueued = 0;

    for (const codexTaskPlan of codexTaskPlans) {
      const queuedTask = context.taskQueue.enqueue(codexTaskPlan);

      if (!queuedTask || queuedTask.skipped) {
        continue;
      }

      codexTasksEnqueued += 1;
    }

    context.logger.info(`proposal generation completed for ${task.type}`, {
      proposals: proposals.length,
      implementationReadyProposals: implementationReadyProposals.length,
      codexbridgeTasksEnqueued: codexTasksEnqueued
    });

    return result;
  }
};

async function resolveSource(task, context) {
  const payload = isPlainObject(task.payload) ? task.payload : {};

  if (payload.sourceMemoryId) {
    const memoryEntry = await context.memory.getById(payload.sourceMemoryId);

    if (memoryEntry) {
      context.logger.info(`loaded proposal source from memory ${memoryEntry.id}`);
      return {
        memoryEntryId: memoryEntry.id,
        type: memoryEntry.type,
        ...normalizeSource(memoryEntry.payload)
      };
    }
  }

  if (isPlainObject(payload.analysis)) {
    context.logger.info("using inline source payload for proposal generation");
    return {
      memoryEntryId: null,
      type: payload.analysis.type || "inline_source",
      ...normalizeSource(payload.analysis)
    };
  }

  const fallbackType = typeof payload.analysisType === "string" ? payload.analysisType : null;
  if (fallbackType) {
    const entries = await context.memory.findByType(fallbackType);

    if (entries.length > 0) {
      const latest = entries[0];
      context.logger.info(`loaded latest ${fallbackType} source from memory ${latest.id}`);
      return {
        memoryEntryId: latest.id,
        type: latest.type,
        ...normalizeSource(latest.payload)
      };
    }
  }

  context.logger.warn("no source analysis found for proposal task");
  return {
    memoryEntryId: null,
    type: "missing_source",
    priorityFindings: [],
    recommendedActions: []
  };
}

function buildProposals(taskType, source) {
  const inputs =
    taskType === "decompose_recommendation"
      ? source.recommendedActions
      : [...source.priorityFindings, ...source.recommendedActions];

  return inputs.slice(0, 5).map((item, index) => createProposal(item, index + 1));
}

function createProposal(item, sequence) {
  const title = item.title || item.id || `Proposal ${sequence}`;
  const rationale = item.reason || item.details || "Derived from prioritized analysis.";

  return {
    title,
    rationale,
    tasks: buildImplementationTasks(title, rationale)
  };
}

function buildImplementationTasks(title, rationale) {
  return [
    {
      type: "analyze_goal",
      targetAgentId: "planner",
      description: `Clarify implementation scope for "${title}".`
    },
    {
      type: "persist_output",
      targetAgentId: "execution",
      description: `Persist proposal notes for "${title}".`,
      payload: {
        type: "proposal_note",
        tags: ["proposal", "implementation-ready"],
        title,
        rationale
      }
    },
    {
      type: "suggest_improvement",
      targetAgentId: "dev",
      description: `Prepare an engineering suggestion pass for "${title}".`
    }
  ];
}

function buildSummary(taskType, source, proposals) {
  return [
    `ProposalAgent reviewed ${source.type}.`,
    `Task type: ${taskType}.`,
    `Generated ${proposals.length} executable proposal sets.`
  ].join(" ");
}

function buildCodexTaskPlans(sourceMemoryId, implementationReadyProposals) {
  if (implementationReadyProposals.length === 0) {
    return [];
  }

  const proposalIndexes = implementationReadyProposals.map(({ index }) => index);
  const sourceProposalIds = implementationReadyProposals.map(
    ({ index }) => `${sourceMemoryId}:proposal:${index + 1}`
  );
  const sharedPayload = {
    sourceMemoryId,
    proposalIndexes,
    sourceProposalIds
  };

  return [
    {
      type: "prepare_codex_job",
      targetAgentId: "codexbridge",
      payload: sharedPayload
    },
    {
      type: "build_implementation_job",
      targetAgentId: "codexbridge",
      payload: sharedPayload
    }
  ];
}

function isImplementationReadyProposal(proposal) {
  const hasTitle = typeof proposal.title === "string" && proposal.title.trim() !== "";
  const hasRationale =
    typeof proposal.rationale === "string" && proposal.rationale.trim() !== "";
  const hasConcreteTasks =
    Array.isArray(proposal.tasks) &&
    proposal.tasks.some((task) => {
      if (!isPlainObject(task)) {
        return false;
      }

      const hasDescription =
        typeof task.description === "string" && task.description.trim() !== "";
      const hasType = typeof task.type === "string" && task.type.trim() !== "";
      return hasDescription || hasType;
    });

  return hasTitle && hasRationale && hasConcreteTasks;
}

function normalizeSource(payload) {
  return {
    priorityFindings: Array.isArray(payload?.priorityFindings) ? payload.priorityFindings : [],
    recommendedActions: Array.isArray(payload?.recommendedActions)
      ? payload.recommendedActions
      : []
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
