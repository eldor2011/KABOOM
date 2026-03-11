const { BudgetAgent } = require("./BudgetAgent");

const budgetAgent = new BudgetAgent();

module.exports = {
  async handleTask(task, context) {
    return budgetAgent.handleTask(task, context);
  }
};
