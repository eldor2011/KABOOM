const BRIEF_MEMORY_TYPE = "export_codex_brief";
const CODEX_JOB_TYPES = ["prepare_codex_job", "build_implementation_job"];
const EXECUTION_SESSION_MEMORY_TYPES = [
  "start_codex_execution",
  "mark_job_implemented",
  "mark_job_failed",
  "reject_codex_job"
];
const SUPPORTED_TASK_TYPES = new Set(EXECUTION_SESSION_MEMORY_TYPES);

module.exports = {
  name: "CodexExecutorAgent",
  description: "Reads exported Codex briefs, prepares execution sessions, and tracks implementation lifecycle state.",
  capabilities: [
    "start_codex_execution",
    "mark_job_implemented",
    "mark_job_failed",
    "reject_codex_job"
  ],

  async run(task, context) {
    if (!SUPPORTED_TASK_TYPES.has(task.type)) {
      context.logger.warn(`unsupported task type ${task.type}`);
      return createEmptyResult(`CodexExecutorAgent does not execute "${task.type}".`);
    }

    if (task.type === "start_codex_execution") {
      return startCodexExecution(task, context);
    }

    if (task.type === "mark_job_implemented") {
      return updateExecutionOutcome(task, context, "implemented");
    }

    if (task.type === "mark_job_failed") {
      return updateExecutionOutcome(task, context, "failed");
    }

    return rejectCodexJob(task, context);
  }
};

async function startCodexExecution(task, context) {
  context.logger.info(`starting Codex execution for ${task.type}`);
  const executionTarget = await resolveExecutionTarget(task.payload, context.memory);

  if (!executionTarget || !executionTarget.job) {
    context.logger.warn("skipping start_codex_execution because no exported brief or source job was found");
    return createEmptyResult(
      "CodexExecutorAgent skipped execution start because no exported brief or source job was found.",
      true
    );
  }

  if (!canStartExecution(executionTarget.job.status)) {
    context.logger.warn(`skipping start_codex_execution for ${executionTarget.job.id}`, {
      status: executionTarget.job.status
    });
    return createEmptyResult(
      `CodexExecutorAgent skipped execution start because job ${executionTarget.job.id} is in status ${executionTarget.job.status}.`,
      true
    );
  }

  const session = createExecutionSession(task.payload, executionTarget);
  await updateJobLifecycle(context.memory, executionTarget.job, {
    status: "implementing"
  });

  const memoryEntry = await context.memory.add({
    type: "start_codex_execution",
    agent: context.agent.name || context.agent.id,
    tags: ["codex-execution", "session", session.status],
    payload: {
      taskId: task.id,
      ...session
    }
  });

  context.logger.info(`created Codex execution session ${session.id}`, {
    memoryEntryId: memoryEntry.id,
    sourceBriefId: session.sourceBriefId,
    sourceJobId: session.sourceJobId,
    status: session.status
  });

  return {
    summary: `CodexExecutorAgent started execution session ${session.id}.`,
    session
  };
}

async function updateExecutionOutcome(task, context, nextStatus) {
  context.logger.info(`updating Codex execution lifecycle for ${task.type}`);
  const sessionRecord = await resolveExecutionSession(task.payload, context.memory);

  if (!sessionRecord) {
    context.logger.warn(`skipping ${task.type} because no execution session was found`);
    return createEmptyResult(
      `CodexExecutorAgent skipped "${task.type}" because no execution session was found.`,
      true
    );
  }

  const updatedSession = buildUpdatedSession(sessionRecord.session, task.payload, nextStatus);
  await context.memory.update(sessionRecord.memoryEntryId, (entry) => ({
    ...entry,
    tags: ["codex-execution", "session", nextStatus],
    payload: {
      ...(entry.payload || {}),
      ...updatedSession
    }
  }));

  if (sessionRecord.job) {
    await updateJobLifecycle(context.memory, sessionRecord.job, {
      status: nextStatus === "failed" ? "blocked" : nextStatus
    });
  }

  const memoryEntry = await context.memory.add({
    type: task.type,
    agent: context.agent.name || context.agent.id,
    tags: ["codex-execution", nextStatus],
    payload: {
      taskId: task.id,
      ...updatedSession
    }
  });

  context.logger.info(`recorded execution outcome ${nextStatus} for session ${updatedSession.id}`, {
    memoryEntryId: memoryEntry.id,
    sourceJobId: updatedSession.sourceJobId,
    resultSummary: updatedSession.resultSummary
  });

  if (nextStatus === "implemented") {
    const reviewTaskPlans = [
      {
        type: "review_execution",
        targetAgentId: "review",
        payload: {
          sessionId: updatedSession.id,
          sourceJobId: updatedSession.sourceJobId
        }
      },
      {
        type: "validate_implementation",
        targetAgentId: "review",
        payload: {
          sessionId: updatedSession.id,
          sourceJobId: updatedSession.sourceJobId
        }
      }
    ];
    let reviewTasksEnqueued = 0;

    for (const reviewTaskPlan of reviewTaskPlans) {
      const queuedTask = context.taskQueue.enqueue(reviewTaskPlan);

      if (!queuedTask || queuedTask.skipped) {
        continue;
      }

      reviewTasksEnqueued += 1;
    }

    context.logger.info(`enqueued review tasks for implemented session ${updatedSession.id}`, {
      sourceJobId: updatedSession.sourceJobId,
      reviewTasksEnqueued
    });
  }

  return {
    summary: `CodexExecutorAgent marked execution session ${updatedSession.id} as ${nextStatus}.`,
    session: updatedSession
  };
}

async function rejectCodexJob(task, context) {
  context.logger.info("rejecting Codex job");
  const payload = isPlainObject(task.payload) ? task.payload : {};
  const executionTarget = await resolveExecutionTarget(payload, context.memory);

  if (!executionTarget || !executionTarget.job) {
    context.logger.warn("skipping reject_codex_job because no source job was found");
    return createEmptyResult(
      "CodexExecutorAgent skipped reject_codex_job because no source job was found.",
      true
    );
  }

  await updateJobLifecycle(context.memory, executionTarget.job, {
    status: "rejected"
  });

  const sessionRecord = await resolveExecutionSession(
    {
      sessionId: payload.sessionId,
      sourceJobId: executionTarget.job.id
    },
    context.memory
  );

  if (sessionRecord) {
    const rejectedSession = buildUpdatedSession(sessionRecord.session, payload, "rejected");
    await context.memory.update(sessionRecord.memoryEntryId, (entry) => ({
      ...entry,
      tags: ["codex-execution", "session", "rejected"],
      payload: {
        ...(entry.payload || {}),
        ...rejectedSession
      }
    }));
  }

  const rejectionRecord = {
    id: createSessionId(),
    createdAt: new Date().toISOString(),
    sourceBriefId: executionTarget.brief ? executionTarget.brief.id : null,
    sourceJobId: executionTarget.job.id,
    status: "rejected",
    executionNotes: readString(payload.executionNotes),
    resultSummary:
      readString(payload.resultSummary) || `Rejected Codex job ${executionTarget.job.id}.`,
    changedFiles: normalizeStringArray(payload.changedFiles),
    followupReviewRequired:
      typeof payload.followupReviewRequired === "boolean" ? payload.followupReviewRequired : true
  };

  const memoryEntry = await context.memory.add({
    type: "reject_codex_job",
    agent: context.agent.name || context.agent.id,
    tags: ["codex-execution", "rejected"],
    payload: {
      taskId: task.id,
      ...rejectionRecord
    }
  });

  context.logger.info(`rejected Codex job ${executionTarget.job.id}`, {
    memoryEntryId: memoryEntry.id,
    sourceBriefId: rejectionRecord.sourceBriefId
  });

  return {
    summary: `CodexExecutorAgent rejected Codex job ${executionTarget.job.id}.`,
    session: rejectionRecord
  };
}

async function resolveExecutionTarget(payload, memory) {
  const safePayload = isPlainObject(payload) ? payload : {};
  const sourceBriefId = readString(safePayload.sourceBriefId);
  const explicitJobId = readString(safePayload.sourceJobId) || readString(safePayload.jobId);
  const fingerprint = readString(safePayload.fingerprint);
  const sourceProposalId = readString(safePayload.sourceProposalId);
  const briefs = await memory.findByType(BRIEF_MEMORY_TYPE);
  const codexJobs = await loadCodexJobs(memory);

  let brief = null;
  if (sourceBriefId) {
    brief = briefs.find((entry) => entry.id === sourceBriefId) || null;
  }

  if (!brief && explicitJobId) {
    brief = briefs.find((entry) => entry.payload?.jobId === explicitJobId) || null;
  }

  if (!brief && fingerprint) {
    brief = briefs.find((entry) => entry.payload?.fingerprint === fingerprint) || null;
  }

  if (!brief && sourceProposalId) {
    brief = briefs.find((entry) => entry.payload?.sourceProposalId === sourceProposalId) || null;
  }

  if (!brief && briefs.length > 0) {
    brief = briefs[0];
  }

  const job =
    codexJobs.find((candidate) => candidate.id === explicitJobId) ||
    codexJobs.find((candidate) => candidate.fingerprint === fingerprint) ||
    codexJobs.find((candidate) => candidate.sourceProposalId === sourceProposalId) ||
    (brief ? codexJobs.find((candidate) => candidate.id === brief.payload?.jobId) : null) ||
    codexJobs.find((candidate) => candidate.status === "ready_for_approval") ||
    codexJobs.find((candidate) => candidate.status === "exported") ||
    codexJobs[0] ||
    null;

  return { brief, job };
}

async function resolveExecutionSession(payload, memory) {
  const safePayload = isPlainObject(payload) ? payload : {};
  const sessionId = readString(safePayload.sessionId);
  const sourceJobId = readString(safePayload.sourceJobId) || readString(safePayload.jobId);
  const sessionEntries = await memory.findByType("start_codex_execution");
  const sessions = sessionEntries
    .filter((entry) => isPlainObject(entry.payload))
    .map((entry) => ({
      memoryEntryId: entry.id,
      session: normalizeExecutionSession(entry.payload)
    }))
    .filter((entry) => Boolean(entry.session));

  let match = null;

  if (sessionId) {
    match = sessions.find((entry) => entry.session.id === sessionId) || null;
  }

  if (!match && sourceJobId) {
    match = sessions.find((entry) => entry.session.sourceJobId === sourceJobId) || null;
  }

  if ((sessionId || sourceJobId) && !match) {
    return null;
  }

  if (!match) {
    match = sessions.find((entry) => entry.session.status === "implementing") || sessions[0] || null;
  }

  if (!match) {
    return null;
  }

  const jobs = await loadCodexJobs(memory);
  const job = jobs.find((candidate) => candidate.id === match.session.sourceJobId) || null;

  return {
    ...match,
    job
  };
}

async function loadCodexJobs(memory) {
  const groupedEntries = await Promise.all(CODEX_JOB_TYPES.map((type) => memory.findByType(type)));
  const memoryEntries = groupedEntries.flat();
  const jobs = [];

  for (const memoryEntry of memoryEntries) {
    const entryJobs = Array.isArray(memoryEntry.payload?.jobs) ? memoryEntry.payload.jobs : [];

    entryJobs.forEach((job, jobIndex) => {
      if (!isPlainObject(job)) {
        return;
      }

      jobs.push({
        id: typeof job.id === "string" ? job.id : `${memoryEntry.id}:${jobIndex}`,
        sourceProposalId:
          typeof job.sourceProposalId === "string" ? job.sourceProposalId : "unknown-proposal",
        fingerprint: typeof job.fingerprint === "string" ? job.fingerprint : null,
        status: typeof job.status === "string" ? job.status : "new",
        memoryEntryId: memoryEntry.id,
        jobIndex,
        createdAt: typeof job.createdAt === "string" ? job.createdAt : memoryEntry.createdAt
      });
    });
  }

  return jobs.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

async function updateJobLifecycle(memory, job, lifecycleUpdate) {
  if (!job || !job.memoryEntryId || !Number.isInteger(job.jobIndex)) {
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

function createExecutionSession(payload, executionTarget) {
  const safePayload = isPlainObject(payload) ? payload : {};

  return {
    id: createSessionId(),
    createdAt: new Date().toISOString(),
    sourceBriefId: executionTarget.brief ? executionTarget.brief.id : null,
    sourceJobId: executionTarget.job.id,
    status: "implementing",
    executionNotes: readString(safePayload.executionNotes),
    resultSummary: "",
    changedFiles: normalizeStringArray(safePayload.changedFiles),
    followupReviewRequired:
      typeof safePayload.followupReviewRequired === "boolean" ? safePayload.followupReviewRequired : true
  };
}

function buildUpdatedSession(existingSession, payload, nextStatus) {
  const safePayload = isPlainObject(payload) ? payload : {};
  const nextNotes = readString(safePayload.executionNotes);
  const nextResultSummary = readString(safePayload.resultSummary);
  const nextChangedFiles = normalizeStringArray(safePayload.changedFiles);

  return {
    ...existingSession,
    status: nextStatus,
    executionNotes: nextNotes || existingSession.executionNotes || "",
    resultSummary:
      nextResultSummary ||
      existingSession.resultSummary ||
      defaultResultSummary(nextStatus, existingSession.sourceJobId),
    changedFiles: nextChangedFiles.length > 0 ? nextChangedFiles : existingSession.changedFiles || [],
    followupReviewRequired:
      typeof safePayload.followupReviewRequired === "boolean"
        ? safePayload.followupReviewRequired
        : nextStatus === "implemented"
          ? false
          : existingSession.followupReviewRequired
  };
}

function normalizeExecutionSession(payload) {
  if (!isPlainObject(payload) || typeof payload.id !== "string" || payload.id.trim() === "") {
    return null;
  }

  return {
    id: payload.id,
    createdAt:
      typeof payload.createdAt === "string" && payload.createdAt.trim() !== ""
        ? payload.createdAt
        : new Date().toISOString(),
    sourceBriefId: readString(payload.sourceBriefId),
    sourceJobId: readString(payload.sourceJobId),
    status: readString(payload.status) || "implementing",
    executionNotes: readString(payload.executionNotes),
    resultSummary: readString(payload.resultSummary),
    changedFiles: normalizeStringArray(payload.changedFiles),
    followupReviewRequired:
      typeof payload.followupReviewRequired === "boolean" ? payload.followupReviewRequired : true
  };
}

function createEmptyResult(summary, skipped = false) {
  return {
    summary,
    skipped,
    session: null
  };
}

function createSessionId() {
  return `codex-session-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function defaultResultSummary(status, sourceJobId) {
  return `Execution session for ${sourceJobId || "unknown job"} is now ${status}.`;
}

function canStartExecution(jobStatus) {
  return ["ready_for_approval", "exported"].includes(String(jobStatus || ""));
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
