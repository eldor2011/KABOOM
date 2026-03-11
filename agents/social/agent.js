module.exports = {
  name: "SocialAgent",
  description: "Handles social media planning and content execution tasks.",
  capabilities: [
    "social-plan",
    "social-publish",
    "generate_social_post",
    "schedule_social_post"
  ],

  async run(task, context) {
    return {
      agentId: context.agent.id,
      taskId: task.id,
      taskType: task.type,
      accepted: true,
      message: "Social task acknowledged."
    };
  }
};
