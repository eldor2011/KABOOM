module.exports = {
  name: "LeadAgent",
  description: "Handles lead discovery, qualification, and follow-up tasks.",
  capabilities: [
    "lead-qualify",
    "lead-followup",
    "search_leads",
    "store_leads"
  ],

  async run(task, context) {
    return {
      agentId: context.agent.id,
      taskId: task.id,
      taskType: task.type,
      accepted: true,
      message: "Lead task acknowledged."
    };
  }
};
