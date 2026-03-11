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
    const agentManifestPath = path.join(agentDir, "agent.json");

    if (!(await fileExists(agentModulePath))) {
      continue;
    }

    const agentModule = require(agentModulePath);
    const manifest = (await fileExists(agentManifestPath))
      ? JSON.parse(await fs.readFile(agentManifestPath, "utf8"))
      : {};
    validateAgentModule(directoryName, agentModule);

    agents.push({
      id: manifest.id || directoryName,
      name: agentModule.name || manifest.name,
      description: agentModule.description || manifest.description,
      capabilities: resolveCapabilities(directoryName, manifest, agentModule),
      sourceDir: agentDir,
      run: agentModule.run,
      subscribe: typeof agentModule.subscribe === "function" ? agentModule.subscribe : null,
      onHeartbeat:
        typeof agentModule.onHeartbeat === "function" ? agentModule.onHeartbeat : null,
      metadata: manifest.metadata || {}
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

function resolveCapabilities(agentId, manifest, agentModule) {
  if (Array.isArray(agentModule.capabilities) && agentModule.capabilities.length > 0) {
    return agentModule.capabilities;
  }

  if (Array.isArray(manifest.capabilities) && manifest.capabilities.length > 0) {
    return manifest.capabilities;
  }

  return [agentId];
}

module.exports = { loadAgents };
