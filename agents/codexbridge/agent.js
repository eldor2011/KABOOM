const crypto = require("node:crypto");

const CODEX_JOB_TYPES = ["prepare_codex_job", "build_implementation_job"];

module.exports = {
  name: "CodexBridgeAgent",
  description: "Reads implementation proposals from memory, converts them into Codex-ready jobs, and persists them for later execution.",
  capabilities: ["prepare_codex_job", "build_implementation_job"],

  async run(task, context) {
    const supportedTaskTypes = new Set(["prepare_codex_job", "build_implementation_job"]);

    if (!supportedTaskTypes.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return {
        summary: `CodexBridgeAgent does not execute "${task.type}".`,
        jobs: []
      };
    }

    context.logger.info(`starting Codex job preparation for ${task.type}`);
    const source = await resolveSourceProposal(task, context);

    if (!source) {
      context.logger.warn(`skipping ${task.type} because no source proposal was found`);
      return {
        summary: "CodexBridgeAgent skipped job creation because no source proposal was found.",
        jobs: [],
        skipped: true
      };
    }

    const candidateJobs = buildImplementationJobs(source);
    const { jobs, skippedDuplicates } = await dedupeImplementationJobs(
      candidateJobs,
      context.memory,
      context.logger
    );
    const result = {
      summary: buildSummary(task.type, source, jobs, skippedDuplicates.length),
      jobs
    };

    if (jobs.length === 0) {
      context.logger.info(`skipped ${task.type} because all implementation jobs were duplicates`, {
        duplicateJobsSkipped: skippedDuplicates.length
      });

      return {
        ...result,
        skipped: true
      };
    }

    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["codex-job", task.type],
      payload: {
        taskId: task.id,
        sourceMemoryId: source.memoryEntryId,
        sourceType: source.type,
        summary: result.summary,
        jobs: result.jobs
      }
    });

    const summaryTask = context.taskQueue.enqueue({
      type: "summarize_improvement_pipeline",
      targetAgentId: "improvement",
      payload: {
        triggerTaskType: task.type,
        sourceMemoryId: source.memoryEntryId,
        codexJobMemoryId: memoryEntry.id,
        createdJobCount: jobs.length,
        sourceProposalIds: jobs.map((job) => job.sourceProposalId)
      }
    });

    context.logger.info(`persisted ${jobs.length} Codex jobs in memory ${memoryEntry.id}`, {
      sourceMemoryId: source.memoryEntryId,
      taskType: task.type,
      duplicateJobsSkipped: skippedDuplicates.length,
      lifecycleStates: summarizeLifecycleStates(jobs)
    });
    context.logger.info(`enqueued pipeline summary task for ${task.type}`, {
      summaryTaskId: summaryTask?.id || null,
      createdJobCount: jobs.length
    });

    return result;
  }
};

async function resolveSourceProposal(task, context) {
  const payload = isPlainObject(task.payload) ? task.payload : {};
  const proposalIndexes = normalizeProposalIndexes(payload.proposalIndexes);
  const sourceMemoryId =
    typeof payload.sourceMemoryId === "string" && payload.sourceMemoryId.trim() !== ""
      ? payload.sourceMemoryId.trim()
      : null;

  if (sourceMemoryId) {
    const memoryEntry = await context.memory.getById(sourceMemoryId);

    if (memoryEntry) {
      const proposals = selectProposals(
        normalizeProposals(memoryEntry.payload?.proposals),
        proposalIndexes,
        memoryEntry.id
      );

      if (proposals.length > 0) {
        context.logger.info(`loaded proposal source from memory ${memoryEntry.id}`);
        return {
          memoryEntryId: memoryEntry.id,
          type: memoryEntry.type,
          proposals
        };
      }

      context.logger.warn(`memory entry ${memoryEntry.id} does not contain proposals`);
      return null;
    }
  }

  const inlineProposals = normalizeProposals(payload.proposals);
  if (inlineProposals.length > 0) {
    context.logger.info("using inline proposals for Codex job preparation");
    return {
      memoryEntryId: null,
      type: "inline_proposals",
      proposals: selectProposals(inlineProposals, proposalIndexes, null)
    };
  }

  return null;
}

function buildImplementationJobs(source) {
  return source.proposals.map((proposalEntry) => {
    const implementationSteps = buildImplementationSteps(proposalEntry);
    const title = proposalEntry.title;
    const objective = buildObjective(proposalEntry);
    const filesLikelyAffected = inferFilesLikelyAffected(proposalEntry);
    const acceptanceCriteria = buildAcceptanceCriteria(proposalEntry);
    const fingerprint = createJobFingerprint({
      sourceProposalId: proposalEntry.sourceProposalId,
      title,
      objective,
      implementationSteps
    });
    const priorityScore = computePriorityScore({
      title,
      objective,
      filesLikelyAffected,
      acceptanceCriteria,
      implementationSteps
    });

    return {
      id: createJobId(),
      createdAt: new Date().toISOString(),
      sourceProposalId: proposalEntry.sourceProposalId,
      title,
      objective,
      filesLikelyAffected,
      acceptanceCriteria,
      implementationSteps,
      fingerprint,
      status: "new",
      priorityScore,
      selectedAt: null,
      exportedAt: null,
      duplicateOf: null
    };
  });
}

function buildObjective(proposal) {
  return `Implement "${proposal.title}" in a small, reviewable change that satisfies the proposal rationale: ${proposal.rationale}`;
}

function buildAcceptanceCriteria(proposal) {
  const criteria = [
    `The change addresses the proposal goal: "${proposal.title}".`,
    "The implementation remains modular and reviewable.",
    "No unrelated files are modified."
  ];

  if (Array.isArray(proposal.tasks) && proposal.tasks.length > 0) {
    criteria.push("The implementation reflects the proposal task breakdown.");
  }

  return criteria;
}

function buildImplementationSteps(proposal) {
  const proposalTasks = Array.isArray(proposal.tasks) ? proposal.tasks : [];

  if (proposalTasks.length === 0) {
    return [
      `Review the proposal rationale for "${proposal.title}".`,
      "Identify the smallest code change that satisfies the recommendation.",
      "Prepare a focused implementation patch and verification path."
    ];
  }

  return proposalTasks.map((proposalTask, index) => {
    const description =
      typeof proposalTask.description === "string" && proposalTask.description.trim() !== ""
        ? proposalTask.description.trim()
        : `Execute proposal task ${index + 1}.`;
    const target =
      typeof proposalTask.targetAgentId === "string" && proposalTask.targetAgentId.trim() !== ""
        ? ` via ${proposalTask.targetAgentId}`
        : "";

    return `${index + 1}. ${description}${target}`;
  });
}

function inferFilesLikelyAffected(proposal) {
  const haystack = `${proposal.title} ${proposal.rationale}`.toLowerCase();
  const files = new Set();

  if (haystack.includes("runtime") || haystack.includes("orchestr")) {
    files.add("core/AgentOrchestrator.js");
  }

  if (haystack.includes("queue") || haystack.includes("task")) {
    files.add("core/TaskQueue.js");
  }

  if (haystack.includes("planner")) {
    files.add("agents/planner/agent.js");
  }

  if (haystack.includes("critic")) {
    files.add("agents/critic/agent.js");
  }

  if (haystack.includes("proposal")) {
    files.add("agents/proposal/agent.js");
  }

  if (haystack.includes("memory")) {
    files.add("core/MemoryStore.js");
  }

  if (haystack.includes("event")) {
    files.add("core/EventBus.js");
  }

  if (haystack.includes("logger")) {
    files.add("core/Logger.js");
  }

  if (files.size === 0) {
    files.add("docs/AGENT_RUNTIME.md");
    files.add("README.md");
  }

  return Array.from(files);
}

function normalizeProposals(proposals) {
  if (!Array.isArray(proposals)) {
    return [];
  }

  return proposals
    .filter((proposal) => isPlainObject(proposal))
    .map((proposal, index) => ({
      sourceIndex: index,
      title:
        typeof proposal.title === "string" && proposal.title.trim() !== ""
          ? proposal.title.trim()
          : `Proposal ${index + 1}`,
      rationale:
        typeof proposal.rationale === "string" && proposal.rationale.trim() !== ""
          ? proposal.rationale.trim()
          : "No rationale was provided.",
      tasks: Array.isArray(proposal.tasks) ? proposal.tasks : []
    }));
}

function normalizeProposalIndexes(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((index) => Number.isInteger(index) && index >= 0)
    .map((index) => Number(index));
}

function selectProposals(proposals, proposalIndexes, sourceMemoryId) {
  const selectedProposals =
    proposalIndexes.length === 0
      ? proposals
      : proposalIndexes.map((index) => proposals[index]).filter((proposal) => Boolean(proposal));

  return selectedProposals.map((proposal, fallbackIndex) => {
    const sourceIndex = Number.isInteger(proposal.sourceIndex) ? proposal.sourceIndex : fallbackIndex;
    return {
      ...proposal,
      sourceProposalId: `${sourceMemoryId || "inline"}:proposal:${sourceIndex + 1}`
    };
  });
}

function buildSummary(taskType, source, jobs, skippedDuplicateCount = 0) {
  return [
    `CodexBridgeAgent converted ${source.proposals.length} proposals from ${source.type}.`,
    `Task type: ${taskType}.`,
    `Prepared ${jobs.length} Codex-ready implementation jobs and skipped ${skippedDuplicateCount} duplicates.`
  ].join(" ");
}

function createJobId() {
  return `codex-job-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

async function dedupeImplementationJobs(candidateJobs, memory, logger) {
  const existingJobs = await loadExistingCodexJobs(memory);
  const acceptedJobs = [];
  const skippedDuplicates = [];

  for (const candidateJob of candidateJobs) {
    const duplicateJob =
      findEquivalentJob(candidateJob, acceptedJobs) || findEquivalentJob(candidateJob, existingJobs);

    if (duplicateJob) {
      skippedDuplicates.push({
        sourceProposalId: candidateJob.sourceProposalId,
        fingerprint: candidateJob.fingerprint,
        duplicateOf: duplicateJob.id
      });
      logger.info(`skipped duplicate Codex job for ${candidateJob.sourceProposalId}`, {
        duplicateOf: duplicateJob.id,
        fingerprint: candidateJob.fingerprint
      });
      continue;
    }

    acceptedJobs.push(candidateJob);
  }

  return {
    jobs: acceptedJobs,
    skippedDuplicates
  };
}

async function loadExistingCodexJobs(memory) {
  const groupedEntries = await Promise.all(CODEX_JOB_TYPES.map((type) => memory.findByType(type)));
  const memoryEntries = groupedEntries.flat();

  return memoryEntries.flatMap((memoryEntry) => {
    if (!Array.isArray(memoryEntry.payload?.jobs)) {
      return [];
    }

    return memoryEntry.payload.jobs
      .filter((job) => isPlainObject(job))
      .map((job) => normalizeExistingJob(job));
  });
}

function normalizeExistingJob(job) {
  const implementationSteps = Array.isArray(job.implementationSteps) ? job.implementationSteps : [];
  const sourceProposalId =
    typeof job.sourceProposalId === "string" ? job.sourceProposalId : "unknown-proposal";
  const title = typeof job.title === "string" ? job.title : "";
  const objective = typeof job.objective === "string" ? job.objective : "";

  return {
    id: typeof job.id === "string" ? job.id : createJobId(),
    sourceProposalId,
    title,
    objective,
    implementationSteps,
    status: typeof job.status === "string" ? job.status : "new",
    fingerprint:
      typeof job.fingerprint === "string" && job.fingerprint.trim() !== ""
        ? job.fingerprint
        : createJobFingerprint({
            sourceProposalId,
            title,
            objective,
            implementationSteps
          })
  };
}

function findEquivalentJob(candidateJob, existingJobs) {
  return existingJobs.find((existingJob) => {
    if (existingJob.fingerprint === candidateJob.fingerprint) {
      return true;
    }

    const sameSourceProposalId = existingJob.sourceProposalId === candidateJob.sourceProposalId;
    const sameTitleOrObjective =
      normalizeText(existingJob.title) === normalizeText(candidateJob.title) ||
      normalizeText(existingJob.objective) === normalizeText(candidateJob.objective);
    const similarSteps = areImplementationStepsSimilar(
      existingJob.implementationSteps,
      candidateJob.implementationSteps
    );

    return sameSourceProposalId && sameTitleOrObjective && similarSteps;
  });
}

function areImplementationStepsSimilar(leftSteps, rightSteps) {
  const leftNormalized = normalizeSteps(leftSteps);
  const rightNormalized = normalizeSteps(rightSteps);

  if (leftNormalized.length === 0 && rightNormalized.length === 0) {
    return true;
  }

  if (leftNormalized.length !== rightNormalized.length) {
    return false;
  }

  const overlapCount = leftNormalized.filter((step, index) => step === rightNormalized[index]).length;
  return overlapCount / leftNormalized.length >= 0.8;
}

function createJobFingerprint({ sourceProposalId, title, objective, implementationSteps }) {
  const fingerprintSource = JSON.stringify({
    sourceProposalId: normalizeText(sourceProposalId),
    title: normalizeText(title),
    objective: normalizeText(objective),
    implementationSteps: normalizeSteps(implementationSteps)
  });

  return crypto.createHash("sha1").update(fingerprintSource).digest("hex");
}

function computePriorityScore(job) {
  let score = 0;

  score += Math.min(job.implementationSteps.length, 5) * 2;
  score += Math.min(job.acceptanceCriteria.length, 5);

  if (job.filesLikelyAffected.some((filePath) => String(filePath).startsWith("core/"))) {
    score += 3;
  }

  if (normalizeText(job.title).includes("runtime") || normalizeText(job.objective).includes("runtime")) {
    score += 2;
  }

  return score;
}

function summarizeLifecycleStates(jobs) {
  return jobs.reduce((accumulator, job) => {
    accumulator[job.status] = (accumulator[job.status] || 0) + 1;
    return accumulator;
  }, {});
}

function normalizeSteps(implementationSteps) {
  return (Array.isArray(implementationSteps) ? implementationSteps : []).map((step) =>
    normalizeText(step)
  );
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
