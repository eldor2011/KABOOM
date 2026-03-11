const CODEX_JOB_TYPES = ["prepare_codex_job", "build_implementation_job"];

module.exports = {
  name: "JobBoardAgent",
  description: "Inspects Codex-ready jobs, groups actionable work, and summarizes the best next implementation jobs.",
  capabilities: [
    "list_codex_jobs",
    "summarize_job_board",
    "rank_implementation_jobs",
    "export_codex_brief",
    "select_best_codex_job"
  ],

  async run(task, context) {
    const supportedTaskTypes = new Set([
      "list_codex_jobs",
      "summarize_job_board",
      "rank_implementation_jobs",
      "export_codex_brief",
      "select_best_codex_job"
    ]);

    if (!supportedTaskTypes.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return createEmptyResult(`JobBoardAgent does not execute "${task.type}".`);
    }

    context.logger.info(`building job board for ${task.type}`);
    const codexJobs = await loadCodexJobs(context.memory);
    if (task.type === "export_codex_brief") {
      return exportCodexBrief(task, codexJobs, context);
    }

    if (task.type === "select_best_codex_job") {
      return selectBestCodexJob(task, codexJobs, context);
    }

    const { actionableJobs, blockedJobs } = classifyJobs(codexJobs);
    const rankedJobs = [...actionableJobs].sort((left, right) => right.priorityScore - left.priorityScore);
    const highestPriorityJobs = rankedJobs.slice(0, 5);
    const averagePriorityScore = calculateAveragePriorityScore(rankedJobs);

    if (task.type === "rank_implementation_jobs") {
      await markJobsRanked(rankedJobs, context.memory, context.logger);
    }

    const result = {
      summary: buildSummary(
        task.type,
        codexJobs.length,
        actionableJobs.length,
        blockedJobs.length,
        averagePriorityScore
      ),
      totalJobs: codexJobs.length,
      actionableJobs,
      blockedJobs,
      rankedJobs,
      highestPriorityJobs,
      averagePriorityScore
    };

    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["job-board", task.type],
      payload: {
        taskId: task.id,
        summary: result.summary,
        totalJobs: result.totalJobs,
        actionableJobs: result.actionableJobs,
        blockedJobs: result.blockedJobs,
        rankedJobs: result.rankedJobs,
        highestPriorityJobs: result.highestPriorityJobs,
        averagePriorityScore: result.averagePriorityScore
      }
    });

    context.logger.info(`stored job board summary in memory ${memoryEntry.id}`, {
      totalJobs: result.totalJobs,
      actionableJobs: result.actionableJobs.length,
      blockedJobs: result.blockedJobs.length,
      rankedJobs: result.rankedJobs.length,
      highestPriorityJobs: result.highestPriorityJobs.length,
      averagePriorityScore: result.averagePriorityScore
    });

    return result;
  }
};

async function loadCodexJobs(memory) {
  const groupedEntries = await Promise.all(CODEX_JOB_TYPES.map((type) => memory.findByType(type)));
  const codexEntries = groupedEntries.flat();
  const jobs = codexEntries.flatMap((memoryEntry) => {
    if (!Array.isArray(memoryEntry.payload?.jobs)) {
      return [];
    }

    return memoryEntry.payload.jobs
      .filter((job) => isPlainObject(job))
      .map((job, jobIndex) => normalizeJob(job, memoryEntry, jobIndex));
  });

  return dedupeJobs(jobs).sort((left, right) => right.priorityScore - left.priorityScore);
}

async function exportCodexBrief(task, codexJobs, context) {
  const selectedJob = selectJobForBrief(task.payload, codexJobs);

  if (!selectedJob) {
    context.logger.warn("could not generate Codex brief because no matching job was found");
    return {
      title: "",
      objective: "",
      filesLikelyAffected: [],
      acceptanceCriteria: [],
      implementationSteps: [],
      codexPrompt: ""
    };
  }

  const exportedAt = new Date().toISOString();
  const existingBrief = await findExistingBrief(context.memory, selectedJob);

  if (existingBrief) {
    await updateJobLifecycle(context.memory, selectedJob, {
      status: "ready_for_approval",
      exportedAt: existingBrief.payload?.exportedAt || exportedAt
    });

    context.logger.info(`skipped Codex brief export for job ${selectedJob.id}`, {
      briefMemoryEntryId: existingBrief.id,
      reason: "job_already_ready_for_approval"
    });

    return {
      title: existingBrief.payload?.title || selectedJob.title,
      objective: existingBrief.payload?.objective || selectedJob.objective,
      filesLikelyAffected: existingBrief.payload?.filesLikelyAffected || selectedJob.filesLikelyAffected,
      acceptanceCriteria: existingBrief.payload?.acceptanceCriteria || selectedJob.acceptanceCriteria,
      implementationSteps: existingBrief.payload?.implementationSteps || selectedJob.implementationSteps,
      codexPrompt: existingBrief.payload?.codexPrompt || buildCodexPrompt({
        ...selectedJob,
        status: "ready_for_approval",
        exportedAt
      })
    };
  }

  await updateJobLifecycle(context.memory, selectedJob, {
    status: "ready_for_approval",
    exportedAt
  });

  const brief = {
    title: selectedJob.title,
    objective: selectedJob.objective,
    filesLikelyAffected: selectedJob.filesLikelyAffected,
    acceptanceCriteria: selectedJob.acceptanceCriteria,
    implementationSteps: selectedJob.implementationSteps,
    codexPrompt: buildCodexPrompt({
      ...selectedJob,
      status: "ready_for_approval",
      exportedAt
    })
  };

  const memoryEntry = await context.memory.add({
    type: "export_codex_brief",
    agent: context.agent.name || context.agent.id,
    tags: ["job-board", "codex-brief"],
    payload: {
      taskId: task.id,
      jobId: selectedJob.id,
      sourceProposalId: selectedJob.sourceProposalId,
      fingerprint: selectedJob.fingerprint,
      status: "ready_for_approval",
      exportedAt,
      ...brief
    }
  });

  context.logger.info(`generated Codex brief for job ${selectedJob.id}`, {
    briefMemoryEntryId: memoryEntry.id,
    sourceProposalId: selectedJob.sourceProposalId,
    status: "ready_for_approval"
  });

  return brief;
}

async function selectBestCodexJob(task, codexJobs, context) {
  const { actionableJobs } = classifyJobs(codexJobs);
  const rankedActionableJobs = actionableJobs.filter((job) =>
    ["ranked", "prepared"].includes(job.status)
  );
  const selectableJobs = rankedActionableJobs.filter(
    (job) => !job.duplicateOf && !job.exportedAt && job.status !== "implemented"
  );
  const selectedJob = selectableJobs.sort((left, right) => right.priorityScore - left.priorityScore)[0] || null;

  if (!selectedJob) {
    context.logger.info("no selectable Codex job found");
    const emptySelection = {
      summary: "JobBoardAgent could not find a selectable Codex job.",
      selectedJob: null,
      rationale: "No ranked actionable jobs were available for selection."
    };
    await context.memory.add({
      type: "select_best_codex_job",
      agent: context.agent.name || context.agent.id,
      tags: ["job-board", "selection"],
      payload: {
        taskId: task.id,
        ...emptySelection
      }
    });
    return emptySelection;
  }

  await updateJobLifecycle(context.memory, selectedJob, {
    selectedAt: new Date().toISOString()
  });

  const updatedSelectedJob = {
    ...selectedJob,
    status: "ranked",
    selectedAt: new Date().toISOString()
  };
  const rationale = buildSelectionRationale(updatedSelectedJob, selectableJobs.length);
  const result = {
    summary: `JobBoardAgent selected "${updatedSelectedJob.title}" as the best next Codex job.`,
    selectedJob: updatedSelectedJob,
    rationale
  };

  const memoryEntry = await context.memory.add({
    type: "select_best_codex_job",
    agent: context.agent.name || context.agent.id,
    tags: ["job-board", "selection"],
    payload: {
      taskId: task.id,
      summary: result.summary,
      selectedJob: result.selectedJob,
      rationale: result.rationale
    }
  });

  context.logger.info(`selected best Codex job ${updatedSelectedJob.id}`, {
    memoryEntryId: memoryEntry.id,
    priorityScore: updatedSelectedJob.priorityScore,
    rationale
  });

  return result;
}

function normalizeJob(job, memoryEntry, jobIndex) {
  const implementationSteps = Array.isArray(job.implementationSteps) ? job.implementationSteps : [];
  const acceptanceCriteria = Array.isArray(job.acceptanceCriteria) ? job.acceptanceCriteria : [];
  const filesLikelyAffected = Array.isArray(job.filesLikelyAffected) ? job.filesLikelyAffected : [];
  const status = normalizeJobStatus(job.status);
  const priorityScore =
    typeof job.priorityScore === "number" && Number.isFinite(job.priorityScore)
      ? job.priorityScore
      : computePriorityScore({
          filesLikelyAffected,
          acceptanceCriteria,
          implementationSteps,
          status,
          duplicateOf: job.duplicateOf,
          title: job.title,
          objective: job.objective
        });

  return {
    id: typeof job.id === "string" ? job.id : memoryEntry.id,
    sourceProposalId:
      typeof job.sourceProposalId === "string" ? job.sourceProposalId : "unknown-proposal",
    title: typeof job.title === "string" ? job.title : "Untitled job",
    objective: typeof job.objective === "string" ? job.objective : "",
    fingerprint: typeof job.fingerprint === "string" ? job.fingerprint : null,
    status,
    duplicateOf: typeof job.duplicateOf === "string" ? job.duplicateOf : null,
    createdAt: typeof job.createdAt === "string" ? job.createdAt : memoryEntry.createdAt,
    selectedAt: typeof job.selectedAt === "string" ? job.selectedAt : null,
    exportedAt: typeof job.exportedAt === "string" ? job.exportedAt : null,
    memoryEntryId: memoryEntry.id,
    jobIndex:
      typeof job.jobIndex === "number" && Number.isInteger(job.jobIndex) ? job.jobIndex : jobIndex,
    sourceMemoryType: memoryEntry.type,
    implementationSteps,
    acceptanceCriteria,
    filesLikelyAffected,
    priorityScore
  };
}

function dedupeJobs(jobs) {
  const seen = new Set();
  const deduped = [];

  for (const job of jobs) {
    const dedupeKey = job.fingerprint || `${job.sourceProposalId}:${normalizeText(job.title)}`;
    if (seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    deduped.push(job);
  }

  return deduped;
}

function classifyJobs(jobs) {
  const actionableJobs = [];
  const blockedJobs = [];

  for (const job of jobs) {
    const blockedReason = getBlockedReason(job);
    const publicJob = toPublicJob(job, blockedReason);

    if (blockedReason) {
      blockedJobs.push(publicJob);
      continue;
    }

    actionableJobs.push(publicJob);
  }

  return { actionableJobs, blockedJobs };
}

function getBlockedReason(job) {
  if (job.duplicateOf) {
    return `Duplicate of ${job.duplicateOf}.`;
  }

  if (job.status === "blocked") {
    return "Marked as blocked.";
  }

  if (["implemented", "reviewed", "rejected"].includes(job.status)) {
    return `Job status is ${job.status}.`;
  }

  if (job.implementationSteps.length === 0) {
    return "No implementation steps defined.";
  }

  if (job.acceptanceCriteria.length === 0) {
    return "No acceptance criteria defined.";
  }

  return null;
}

function toPublicJob(job, blockedReason) {
  return {
    id: job.id,
    sourceProposalId: job.sourceProposalId,
    title: job.title,
    objective: job.objective,
    status: job.status,
    fingerprint: job.fingerprint,
    duplicateOf: job.duplicateOf,
    createdAt: job.createdAt,
    selectedAt: job.selectedAt,
    exportedAt: job.exportedAt,
    memoryEntryId: job.memoryEntryId,
    jobIndex: job.jobIndex,
    sourceMemoryType: job.sourceMemoryType,
    filesLikelyAffected: job.filesLikelyAffected,
    acceptanceCriteria: job.acceptanceCriteria,
    implementationSteps: job.implementationSteps,
    priorityScore: job.priorityScore,
    blockedReason
  };
}

function computePriorityScore(job) {
  let score = 0;

  if (normalizeText(job.title).length >= 12) {
    score += 3;
  } else if (normalizeText(job.title).length > 0) {
    score += 1;
  }

  if (normalizeText(job.objective).length >= 24) {
    score += 3;
  } else if (normalizeText(job.objective).length > 0) {
    score += 1;
  }

  score += Math.min(job.implementationSteps.length, 5) * 2;
  score += Math.min(job.acceptanceCriteria.length, 5);

  if (job.filesLikelyAffected.length > 0) {
    score += 2;
  }

  if (job.filesLikelyAffected.some((filePath) => String(filePath).startsWith("core/"))) {
    score += 2;
  }

  if (normalizeText(job.title).includes("runtime") || normalizeText(job.objective).includes("runtime")) {
    score += 2;
  }

  if (job.duplicateOf) {
    score -= 10;
  }

  if (job.status === "blocked") {
    score -= 8;
  }

  if (["implemented", "reviewed", "rejected"].includes(job.status)) {
    score -= 12;
  }

  return Math.max(score, 0);
}

function buildSummary(taskType, totalJobs, actionableCount, blockedCount, averagePriorityScore) {
  return [
    `JobBoardAgent reviewed Codex-ready jobs for ${taskType}.`,
    `Found ${totalJobs} unique jobs, ${actionableCount} actionable and ${blockedCount} blocked.`,
    `Average priority score is ${averagePriorityScore}. Highest-priority jobs are ready for the next execution step.`
  ].join(" ");
}

function buildSelectionRationale(selectedJob, selectableJobCount) {
  return [
    `Selected from ${selectableJobCount} selectable ranked jobs.`,
    `Priority score ${selectedJob.priorityScore} was the highest available.`,
    "The job is not marked as duplicate, ready for approval, implemented, reviewed, or blocked."
  ].join(" ");
}

function selectJobForBrief(payload, codexJobs) {
  const safePayload = isPlainObject(payload) ? payload : {};
  const jobId = typeof safePayload.jobId === "string" ? safePayload.jobId.trim() : "";
  const fingerprint =
    typeof safePayload.fingerprint === "string" ? safePayload.fingerprint.trim() : "";
  const sourceProposalId =
    typeof safePayload.sourceProposalId === "string" ? safePayload.sourceProposalId.trim() : "";

  if (jobId) {
    const jobById = codexJobs.find((job) => job.id === jobId);
    if (jobById) {
      return jobById;
    }
  }

  if (fingerprint) {
    const jobByFingerprint = codexJobs.find((job) => job.fingerprint === fingerprint);
    if (jobByFingerprint) {
      return jobByFingerprint;
    }
  }

  if (sourceProposalId) {
    const jobBySourceProposal = codexJobs.find((job) => job.sourceProposalId === sourceProposalId);
    if (jobBySourceProposal) {
      return jobBySourceProposal;
    }
  }

  const rankedJob = codexJobs.find((job) => ["ranked", "prepared", "new"].includes(job.status));
  return rankedJob || codexJobs[0] || null;
}

function buildCodexPrompt(job) {
  const filesSection =
    job.filesLikelyAffected.length > 0
      ? job.filesLikelyAffected.map((filePath) => `- ${filePath}`).join("\n")
      : "- No specific files identified yet";
  const criteriaSection =
    job.acceptanceCriteria.length > 0
      ? job.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n")
      : "- No explicit acceptance criteria provided";
  const stepsSection =
    job.implementationSteps.length > 0
      ? job.implementationSteps.map((step) => `- ${step}`).join("\n")
      : "- No implementation steps provided";

  return [
    `Implement the job "${job.title}".`,
    "",
    `Objective: ${job.objective}`,
    "",
    "Files likely affected:",
    filesSection,
    "",
    "Acceptance criteria:",
    criteriaSection,
    "",
    "Implementation steps:",
    stepsSection,
    "",
    "Constraints:",
    "- Keep the change focused and modular.",
    "- Preserve the current architecture patterns, module boundaries, and naming conventions.",
    "- Do not modify unrelated files.",
    "- Verify the change against the acceptance criteria."
  ].join("\n");
}

function createEmptyResult(summary) {
  return {
    summary,
    totalJobs: 0,
    actionableJobs: [],
    blockedJobs: [],
    rankedJobs: [],
    highestPriorityJobs: [],
    averagePriorityScore: 0
  };
}

function calculateAveragePriorityScore(jobs) {
  if (jobs.length === 0) {
    return 0;
  }

  const totalScore = jobs.reduce((sum, job) => sum + job.priorityScore, 0);
  return Number((totalScore / jobs.length).toFixed(2));
}

async function markJobsRanked(rankedJobs, memory, logger) {
  const updatesByEntryId = new Map();

  for (const job of rankedJobs) {
    if (!job.memoryEntryId || job.jobIndex === null || !["new", "prepared"].includes(job.status)) {
      continue;
    }

    const entryUpdates = updatesByEntryId.get(job.memoryEntryId) || [];
    entryUpdates.push({
      jobIndex: job.jobIndex,
      priorityScore: job.priorityScore
    });
    updatesByEntryId.set(job.memoryEntryId, entryUpdates);
  }

  let rankedCount = 0;

  for (const [memoryEntryId, updates] of updatesByEntryId.entries()) {
    const updatedEntry = await memory.update(memoryEntryId, (entry) => {
      const nextPayload = { ...(entry.payload || {}) };
      const jobs = Array.isArray(nextPayload.jobs) ? [...nextPayload.jobs] : [];

      for (const update of updates) {
        const currentJob = jobs[update.jobIndex];

        if (
          !isPlainObject(currentJob) ||
          !["new", "prepared"].includes(typeof currentJob.status === "string" ? currentJob.status : "new")
        ) {
          continue;
        }

        jobs[update.jobIndex] = {
          ...currentJob,
          status: "ranked",
          priorityScore: update.priorityScore
        };
        rankedCount += 1;
      }

      nextPayload.jobs = jobs;
      return {
        ...entry,
        payload: nextPayload
      };
    });

    if (!updatedEntry) {
      continue;
    }
  }

  logger.info("completed job ranking lifecycle update", {
    rankedJobs: rankedCount
  });
}

async function updateJobLifecycle(memory, job, lifecycleUpdate) {
  if (!job.memoryEntryId || job.jobIndex === null) {
    return null;
  }

  return memory.update(job.memoryEntryId, (entry) => {
    const nextPayload = { ...(entry.payload || {}) };
    const jobs = Array.isArray(nextPayload.jobs) ? [...nextPayload.jobs] : [];
    const currentJob = jobs[job.jobIndex];

    if (!isPlainObject(currentJob)) {
      return entry;
    }

    jobs[job.jobIndex] = {
      ...currentJob,
      ...lifecycleUpdate
    };
    nextPayload.jobs = jobs;

    return {
      ...entry,
      payload: nextPayload
    };
  });
}

async function hasExecutionSessionForBrief(memory, sourceBriefId, sourceJobId) {
  const executionSessions = await memory.findByType("start_codex_execution");

  return executionSessions.some((entry) => {
    const payload = isPlainObject(entry.payload) ? entry.payload : {};
    const sameBrief =
      typeof payload.sourceBriefId === "string" &&
      payload.sourceBriefId.trim() !== "" &&
      payload.sourceBriefId === sourceBriefId;
    const sameJob =
      typeof payload.sourceJobId === "string" &&
      payload.sourceJobId.trim() !== "" &&
      payload.sourceJobId === sourceJobId;

    return sameBrief || sameJob;
  });
}

async function findExistingBrief(memory, job) {
  const briefEntries = await memory.findByType("export_codex_brief");

  return (
    briefEntries.find((entry) => {
      const payload = isPlainObject(entry.payload) ? entry.payload : {};
      const sameJob = payload.jobId === job.id;
      const sameFingerprint =
        typeof payload.fingerprint === "string" &&
        payload.fingerprint.trim() !== "" &&
        payload.fingerprint === job.fingerprint;
      const isActiveBrief = ["ready_for_approval", "exported"].includes(String(payload.status || ""));

      return isActiveBrief && (sameJob || sameFingerprint);
    }) || null
  );
}

function normalizeJobStatus(status) {
  const normalized = typeof status === "string" ? status.trim() : "";

  if (normalized === "selected") {
    return "ranked";
  }

  if (normalized === "exported") {
    return "ready_for_approval";
  }

  if (normalized === "failed") {
    return "blocked";
  }

  return normalized || "new";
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
