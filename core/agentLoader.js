const fs = require("node:fs/promises");
const path = require("node:path");

async function loadAgents(rootDir) {
  const absoluteRoot = path.resolve(rootDir);
  const entries = await fs.readdir(absoluteRoot, { withFileTypes: true });
  const agentDirectories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  const agents = [];

  for (const directoryName of agentDirectories) {
    const agentDir = path.join(absoluteRoot, directoryName);
    const agentModulePath = path.join(agentDir, "agent.js");

    if (!(await fileExists(agentModulePath))) {
      continue;
    }

    const agentModule = require(agentModulePath);
    validateAgentModule(directoryName, agentModule);

    agents.push({
      id: directoryName,
      name: agentModule.name,
      description: agentModule.description,
      capabilities: Array.isArray(agentModule.capabilities)
        ? agentModule.capabilities
        : [directoryName],
      sourceDir: agentDir,
      run: agentModule.run,
      onHeartbeat:
        typeof agentModule.onHeartbeat === "function" ? agentModule.onHeartbeat : null
    });
  }

  return agents;
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function validateAgentModule(agentId, agentModule) {
  if (!agentModule || typeof agentModule !== "object") {
    throw new TypeError(`Agent "${agentId}" must export an object from agent.js.`);
  }

  if (typeof agentModule.name !== "string" || agentModule.name.trim() === "") {
    throw new TypeError(`Agent "${agentId}" must export a non-empty "name".`);
  }

  if (typeof agentModule.description !== "string" || agentModule.description.trim() === "") {
    throw new TypeError(`Agent "${agentId}" must export a non-empty "description".`);
  }

  if (typeof agentModule.run !== "function") {
    throw new TypeError(`Agent "${agentId}" must export "run(task, context)".`);
  }
}

module.exports = { loadAgents };
