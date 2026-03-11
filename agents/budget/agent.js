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
    return budgetAgent.handleTask(task, context);
  }
};
