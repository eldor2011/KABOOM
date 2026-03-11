const { BudgetAgent } = require("./BudgetAgent");

const budgetAgent = new BudgetAgent();

module.exports = {
  name: "BudgetAgent",
  description: "Generates renovation budgets, calculates quantities, and returns structured budget output.",
  capabilities: [
    "budget",
    "renovation-budget",
    "quantity-calculation",
    "structured-budget-output"
  ],

  async run(task, context) {
    const result = await budgetAgent.handleTask(task, context);

    await context.eventBus.emit("budget_created", {
      projectId: task.payload?.projectId || task.id,
      taskId: task.id,
      budget: result.budget
    });

    return result;
  }
};
