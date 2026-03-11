module.exports = {
  name: "PlannerAgent",
  description: "Receives high-level goals, decomposes them into executable tasks, and enqueues them.",
  capabilities: ["goal", "planning", "analyze_goal"],

  async run(task, context) {
    if (task.type === "analyze_goal") {
      return analyzeGoalTask(task, context, { memoryType: "analyze_goal", emitEvent: false });
    }

    if (task.type !== "goal") {
      return {
        agentId: context.agent.id,
        taskId: task.id,
        taskType: task.type,
        accepted: false,
        message: "PlannerAgent only handles goal planning and goal analysis tasks."
      };
    }

    const goal = extractGoalText(task);
    const generatedTaskPlans = createTaskPlansFromGoal(goal);

    if (generatedTaskPlans.length === 0) {
      return storeUnmatchedGoal(task, goal, context);
    }

    const enqueuedTasks = generatedTaskPlans.map(({ taskPlan, reason }) => {
      const queuedTask = context.taskQueue.enqueue({
        ...taskPlan,
        payload: {
          ...taskPlan.payload,
          sourceGoalTaskId: task.id,
          goal,
          generationReason: reason
        }
      });

      context.logger.info(
        `created task ${queuedTask.id} (${queuedTask.type}) for goal "${goal}" because ${reason}`
      );

      return queuedTask;
    });

    return {
      agentId: context.agent.id,
      taskId: task.id,
      goal,
      createdTasks: enqueuedTasks.map((queuedTask) => ({
        id: queuedTask.id,
        type: queuedTask.type,
        targetAgentId: queuedTask.targetAgentId
      }))
    };
  }
};

async function storeUnmatchedGoal(task, goal, context) {
  const location = extractLocation(goal);
  const memoryEntry = await context.memory.add({
    type: "unmatched_goal",
    agent: context.agent.name || context.agent.id,
    tags: ["planner", "unmatched-goal"],
    payload: {
      taskId: task.id,
      goal,
      location,
      reason: "Goal did not match marketing, lead, or software-improvement routing rules."
    }
  });

  await context.eventBus.emit("goal_unmatched", {
    goal,
    taskId: task.id,
    memoryId: memoryEntry.id,
    location
  });

  context.logger.info(
    `stored unmatched goal "${goal}" in memory ${memoryEntry.id} instead of decomposing it into low-value tasks`
  );

  return {
    agentId: context.agent.id,
    taskId: task.id,
    goal,
    createdTasks: [],
    unmatched: true,
    memoryId: memoryEntry.id
  };
}

async function analyzeGoalTask(task, context, { memoryType, emitEvent }) {
  const goal = extractGoalText(task);
  const location = extractLocation(goal);
  const memoryEntry = await context.memory.add({
    type: memoryType,
    agent: context.agent.name || context.agent.id,
    tags: ["planner", "goal-analysis"],
    payload: {
      taskId: task.id,
      goal,
      location,
      objective: task.payload?.objective || null
    }
  });

  if (emitEvent) {
    await context.eventBus.emit("goal_unmatched", {
      goal,
      taskId: task.id,
      memoryId: memoryEntry.id,
      location
    });
  }

  context.logger.info(`stored lightweight goal analysis for "${goal}" in memory ${memoryEntry.id}`);

  return {
    summary: "PlannerAgent recorded a lightweight goal analysis without spawning follow-up planning tasks.",
    findings: [
      {
        id: "goal-analysis-recorded",
        severity: "info",
        title: "Goal analysis stored",
        details: `Goal: "${goal}". Location: ${location || "not detected"}. Memory: ${memoryEntry.id}.`
      }
    ],
    suggestedTasks: []
  };
}

function extractGoalText(task) {
  if (typeof task.payload === "string") {
    return task.payload;
  }

  if (typeof task.payload?.goal === "string" && task.payload.goal.trim() !== "") {
    return task.payload.goal.trim();
  }

  if (typeof task.payload?.prompt === "string" && task.payload.prompt.trim() !== "") {
    return task.payload.prompt.trim();
  }

  return "Untitled goal";
}

function createTaskPlansFromGoal(goal) {
  const normalizedGoal = goal.toLowerCase();
  const projectLocation = extractLocation(goal);
  const taskPlans = [];
  const softwareImprovementTerms = [
    "improve runtime",
    "refactor",
    "architecture",
    "optimize",
    "code quality"
  ];
  const matchedSoftwareTerms = softwareImprovementTerms.filter((term) =>
    normalizedGoal.includes(term)
  );
  const looksSoftwareRelated = detectSoftwareRelatedGoal(normalizedGoal);

  if (normalizedGoal.includes("marketing")) {
    taskPlans.push(
      createTaskPlan(
        {
          type: "generate_social_post",
          targetAgentId: "social",
          payload: {
            channel: "instagram",
            objective: "Generate a social post for the goal.",
            location: projectLocation
          }
        },
        'the goal includes "marketing" and needs social content generation'
      ),
      createTaskPlan(
        {
          type: "schedule_social_post",
          targetAgentId: "social",
          payload: {
            channel: "instagram",
            objective: "Schedule the generated social post.",
            location: projectLocation
          }
        },
        'the goal includes "marketing" and needs social distribution scheduling'
      )
    );
  }

  if (normalizedGoal.includes("lead") || normalizedGoal.includes("marketing")) {
    taskPlans.push(
      createTaskPlan(
        {
          type: "search_leads",
          targetAgentId: "leads",
          payload: {
            objective: "Search for renovation leads related to the goal.",
            location: projectLocation
          }
        },
        'the goal includes marketing/lead generation and needs lead discovery'
      ),
      createTaskPlan(
        {
          type: "store_leads",
          targetAgentId: "leads",
          payload: {
            objective: "Store the discovered leads.",
            location: projectLocation
          }
        },
        'the goal includes marketing/lead generation and needs lead persistence'
      )
    );
  }

  if (matchedSoftwareTerms.length > 0) {
    const reason = `the goal matches software improvement terms: ${matchedSoftwareTerms.join(", ")}`;

    taskPlans.push(
      createTaskPlan(
        {
          type: "analyze_codebase",
          targetAgentId: "dev",
          payload: {
            objective: "Inspect the current runtime and code structure.",
            location: projectLocation
          }
        },
        reason
      ),
      createTaskPlan(
        {
          type: "suggest_improvement",
          targetAgentId: "dev",
          payload: {
            objective: "Suggest concrete improvements for the current runtime.",
            location: projectLocation
          }
        },
        reason
      ),
      createTaskPlan(
        {
          type: "create_refactor_plan",
          targetAgentId: "dev",
          payload: {
            objective: "Create a structured refactor plan for the current runtime.",
            location: projectLocation
          }
        },
        reason
      )
    );
  }

  if (taskPlans.length === 0 && looksSoftwareRelated) {
    taskPlans.push(
      createTaskPlan(
        {
          type: "create_refactor_plan",
          targetAgentId: "dev",
          payload: {
            objective: "Create a safe refactor plan for a software-related goal.",
            goal,
            location: projectLocation
          }
        },
        "the goal looks software-related but did not match a stronger planning rule, so it falls back to DevAgent refactor planning"
      )
    );
  }

  return taskPlans;
}

function detectSoftwareRelatedGoal(normalizedGoal) {
  const broaderSoftwareTerms = [
    "runtime",
    "software",
    "system",
    "code",
    "technical",
    "performance",
    "scalability"
  ];

  return broaderSoftwareTerms.some((term) => normalizedGoal.includes(term));
}

function createTaskPlan(taskPlan, reason) {
  return { taskPlan, reason };
}

function extractLocation(goal) {
  const match = goal.match(/\bin\s+([A-Za-zÀ-ÿ\s-]+)$/i);
  return match ? match[1].trim() : null;
}
