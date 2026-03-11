const REVIEW_TASK_TYPES = new Set(["review_execution", "validate_implementation"]);
const EXECUTION_SESSION_TYPES = [
  "mark_job_implemented",
  "start_codex_execution",
  "mark_job_failed",
  "reject_codex_job"
];

module.exports = {
  name: "ReviewAgent",
  description: "Reviews completed execution sessions, validates implementation completeness, and recommends follow-up work when needed.",
  capabilities: ["review_execution", "validate_implementation"],

  async run(task, context) {
    if (!REVIEW_TASK_TYPES.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return createEmptyResult(`ReviewAgent does not execute "${task.type}".`);
    }

    context.logger.info(`reviewing execution state for ${task.type}`);
    const target = await resolveReviewTarget(task.payload, context.memory);
    const review = buildReviewResult(task.type, target);
    const sourceJob = target.session ? await resolveSourceJob(context.memory, target.session.sourceJobId) : null;

    if (sourceJob) {
      const nextJobStatus = review.followupNeeded ? "blocked" : "reviewed";
      await updateJobLifecycle(context.memory, sourceJob, {
        status: nextJobStatus
      });
    }

    const memoryEntry = await context.memory.add({
      type: task.type,
      agent: context.agent.name || context.agent.id,
      tags: ["review", task.type, review.implementationQuality],
      payload: {
        taskId: task.id,
        sourceSessionMemoryId: target.memoryEntryId,
        sourceBriefId: target.brief ? target.brief.id : null,
        sourceJobId: target.session ? target.session.sourceJobId : null,
        ...review
      }
    });

    context.logger.info(`stored execution review in memory ${memoryEntry.id}`, {
      reviewedSessionId: review.reviewedSessionId,
      implementationQuality: review.implementationQuality,
      followupNeeded: review.followupNeeded
    });

    return review;
  }
};

async function resolveReviewTarget(payload, memory) {
  const safePayload = isPlainObject(payload) ? payload : {};
  const sessionId = readString(safePayload.sessionId);
  const sourceJobId = readString(safePayload.sourceJobId) || readString(safePayload.jobId);
  const sourceBriefId = readString(safePayload.sourceBriefId);
  const sessions = await loadExecutionSessions(memory);

  let sessionRecord = null;

  if (sessionId) {
    sessionRecord = sessions.find((entry) => entry.session.id === sessionId) || null;
  }

  if (!sessionRecord && sourceJobId) {
    sessionRecord = sessions.find((entry) => entry.session.sourceJobId === sourceJobId) || null;
  }

  if (!sessionRecord && sourceBriefId) {
    sessionRecord = sessions.find((entry) => entry.session.sourceBriefId === sourceBriefId) || null;
  }

  if (!sessionRecord) {
    sessionRecord =
      sessions.find((entry) => entry.session.status === "implemented") ||
      sessions.find((entry) => entry.session.status === "implementing") ||
      sessions[0] ||
      null;
  }

  if (!sessionRecord) {
    return {
      memoryEntryId: null,
      session: null,
      brief: null
    };
  }

  const brief = await resolveBriefForSession(memory, sessionRecord.session);
  return {
    memoryEntryId: sessionRecord.memoryEntryId,
    session: sessionRecord.session,
    brief
  };
}

async function loadExecutionSessions(memory) {
  const sessionEntries = (
    await Promise.all(EXECUTION_SESSION_TYPES.map((type) => memory.findByType(type)))
  ).flat();

  return sessionEntries
    .filter((entry) => isPlainObject(entry.payload))
    .map((entry) => ({
      memoryEntryId: entry.id,
      session: normalizeSession(entry.payload)
    }))
    .filter((entry) => Boolean(entry.session))
    .sort((left, right) => right.session.createdAt.localeCompare(left.session.createdAt));
}

async function resolveBriefForSession(memory, session) {
  if (!session) {
    return null;
  }

  if (session.sourceBriefId) {
    const briefEntry = await memory.getById(session.sourceBriefId);
    if (briefEntry && isPlainObject(briefEntry.payload)) {
      return {
        id: briefEntry.id,
        ...normalizeBrief(briefEntry.payload)
      };
    }
  }

  const briefEntries = await memory.findByType("export_codex_brief");
  const matchingBrief = briefEntries.find((entry) => {
    const payload = isPlainObject(entry.payload) ? entry.payload : {};
    return payload.jobId === session.sourceJobId;
  });

  if (!matchingBrief) {
    return null;
  }

  return {
    id: matchingBrief.id,
    ...normalizeBrief(matchingBrief.payload)
  };
}

function buildReviewResult(taskType, target) {
  if (!target.session) {
    return createEmptyResult("ReviewAgent could not find an execution session to review.");
  }

  const session = target.session;
  const brief = target.brief;
  const acceptanceCriteria = Array.isArray(brief?.acceptanceCriteria) ? brief.acceptanceCriteria : [];
  const hasAcceptanceCriteria = acceptanceCriteria.length > 0;
  const changedFiles = Array.isArray(session.changedFiles) ? session.changedFiles : [];
  const hasChangedFiles = changedFiles.length > 0;
  const hasResultSummary =
    typeof session.resultSummary === "string" && session.resultSummary.trim() !== "";
  const isImplemented = session.status === "implemented";
  const acceptanceCriteriaCovered = isImplemented && hasAcceptanceCriteria && hasResultSummary && hasChangedFiles;
  const followupNeeded = !isImplemented || !acceptanceCriteriaCovered;
  const implementationQuality = determineQuality({
    isImplemented,
    hasAcceptanceCriteria,
    hasChangedFiles,
    hasResultSummary,
    followupReviewRequired: Boolean(session.followupReviewRequired)
  });
  const suggestedFollowupTasks = buildSuggestedFollowupTasks(taskType, session, brief, {
    isImplemented,
    hasAcceptanceCriteria,
    hasChangedFiles,
    acceptanceCriteriaCovered,
    followupNeeded
  });

  return {
    summary: buildSummary(taskType, session, implementationQuality, acceptanceCriteriaCovered, followupNeeded),
    reviewedSessionId: session.id,
    implementationQuality,
    acceptanceCriteriaCovered,
    followupNeeded,
    suggestedFollowupTasks
  };
}

function determineQuality({
  isImplemented,
  hasAcceptanceCriteria,
  hasChangedFiles,
  hasResultSummary,
  followupReviewRequired
}) {
  if (isImplemented && hasAcceptanceCriteria && hasChangedFiles && hasResultSummary && !followupReviewRequired) {
    return "high";
  }

  if (isImplemented && hasResultSummary && (hasAcceptanceCriteria || hasChangedFiles)) {
    return "medium";
  }

  return "low";
}

function buildSuggestedFollowupTasks(taskType, session, brief, signals) {
  if (!signals.followupNeeded) {
    return [];
  }

  if (!signals.hasAcceptanceCriteria) {
    return [
      {
        type: "export_codex_brief",
        targetAgentId: "jobboard",
        description: `Prepare one updated approval brief for ${session.sourceJobId} with explicit acceptance criteria.`,
        payload: {
          jobId: session.sourceJobId,
          sourceBriefId: session.sourceBriefId || null
        }
      }
    ];
  }

  if (!signals.hasChangedFiles || !signals.acceptanceCriteriaCovered) {
    return [
      {
        type: "select_best_codex_job",
        targetAgentId: "jobboard",
        description: `Select one principal follow-up job after review of ${session.sourceJobId}.`
      }
    ];
  }

  return [];
}

function buildSummary(taskType, session, implementationQuality, acceptanceCriteriaCovered, followupNeeded) {
  return [
    `ReviewAgent assessed ${session.sourceJobId} via ${taskType}.`,
    `Implementation quality is ${implementationQuality}.`,
    `Acceptance criteria covered: ${acceptanceCriteriaCovered ? "yes" : "no"}.`,
    `Follow-up needed: ${followupNeeded ? "yes" : "no"}.`
  ].join(" ");
}

function normalizeSession(payload) {
  if (!isPlainObject(payload)) {
    return null;
  }

  const sessionId = readString(payload.id);
  if (!sessionId) {
    return null;
  }

  return {
    id: sessionId,
    createdAt: readString(payload.createdAt) || new Date().toISOString(),
    sourceBriefId: readString(payload.sourceBriefId) || null,
    sourceJobId: readString(payload.sourceJobId) || null,
    status: readString(payload.status) || "implementing",
    executionNotes: readString(payload.executionNotes),
    resultSummary: readString(payload.resultSummary),
    changedFiles: normalizeStringArray(payload.changedFiles),
    followupReviewRequired:
      typeof payload.followupReviewRequired === "boolean" ? payload.followupReviewRequired : true
  };
}

function normalizeBrief(payload) {
  return {
    jobId: readString(payload.jobId) || null,
    sourceProposalId: readString(payload.sourceProposalId) || null,
    acceptanceCriteria: normalizeStringArray(payload.acceptanceCriteria),
    filesLikelyAffected: normalizeStringArray(payload.filesLikelyAffected)
  };
}

function createEmptyResult(summary) {
  return {
    summary,
    reviewedSessionId: "",
    implementationQuality: "low",
    acceptanceCriteriaCovered: false,
    followupNeeded: true,
    suggestedFollowupTasks: []
  };
}

async function resolveSourceJob(memory, sourceJobId) {
  if (!sourceJobId) {
    return null;
  }

  const groupedEntries = await Promise.all([
    memory.findByType("prepare_codex_job"),
    memory.findByType("build_implementation_job")
  ]);

  for (const memoryEntry of groupedEntries.flat()) {
    const jobs = Array.isArray(memoryEntry.payload?.jobs) ? memoryEntry.payload.jobs : [];

    for (let jobIndex = 0; jobIndex < jobs.length; jobIndex += 1) {
      const job = jobs[jobIndex];

      if (!isPlainObject(job) || job.id !== sourceJobId) {
        continue;
      }

      return {
        memoryEntryId: memoryEntry.id,
        jobIndex
      };
    }
  }

  return null;
}

async function updateJobLifecycle(memory, jobRef, lifecycleUpdate) {
  if (!jobRef || !jobRef.memoryEntryId || !Number.isInteger(jobRef.jobIndex)) {
    return null;
  }

  return memory.update(jobRef.memoryEntryId, (entry) => {
    const nextPayload = { ...(entry.payload || {}) };
    const jobs = Array.isArray(nextPayload.jobs) ? [...nextPayload.jobs] : [];
    const currentJob = jobs[jobRef.jobIndex];

    if (!isPlainObject(currentJob)) {
      return entry;
    }

    jobs[jobRef.jobIndex] = {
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

function readString(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "";
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry !== "");
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
