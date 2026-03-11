const fs = require("node:fs/promises");
const path = require("node:path");

async function loadAgents(rootDir) {
  const absoluteRoot = path.resolve(rootDir);
  const agents = await discoverAgents(absoluteRoot, absoluteRoot, 0);
  return agents.sort((left, right) => left.id.localeCompare(right.id));
}

async function discoverAgents(currentDir, rootDir, depth) {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(currentDir, entry.name));

  const agents = [];
  const shouldRegister =
    depth === 1 || files.has("agent.json") || files.has("handler.js");

  if (shouldRegister) {
    agents.push(await buildAgent(currentDir, rootDir, files));
  }

  for (const directory of directories) {
    const nestedAgents = await discoverAgents(directory, rootDir, depth + 1);
    agents.push(...nestedAgents);
  }

  return agents;
}

async function buildAgent(agentDir, rootDir, files) {
  const relativePath = path.relative(rootDir, agentDir);
  const pathSegments = relativePath.split(path.sep).filter(Boolean);
  const defaultId = pathSegments.join("-");
  const manifestPath = path.join(agentDir, "agent.json");
  const handlerPath = path.join(agentDir, "handler.js");

  let manifest = {};
  if (files.has("agent.json")) {
    manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  }

  let agentModule = null;
  if (files.has("handler.js")) {
    agentModule = require(handlerPath);
  }

  const handleTask =
    typeof agentModule === "function"
      ? agentModule
      : typeof agentModule?.handleTask === "function"
        ? agentModule.handleTask
        : createDefaultHandler(relativePath);

  const onHeartbeat =
    typeof agentModule?.onHeartbeat === "function" ? agentModule.onHeartbeat : null;

  return {
    id: manifest.id || defaultId,
    name: manifest.name || toTitleCase(pathSegments[pathSegments.length - 1] || "agent"),
    role: manifest.role || relativePath,
    description:
      manifest.description || `Auto-registered agent from ${relativePath || "agents root"}.`,
    capabilities: normalizeCapabilities(manifest.capabilities, pathSegments),
    sourceDir: agentDir,
    metadata: manifest.metadata || {},
    handleTask,
    onHeartbeat
  };
}

function normalizeCapabilities(capabilities, pathSegments) {
  if (Array.isArray(capabilities) && capabilities.length > 0) {
    return capabilities;
  }

  const fallback = pathSegments[pathSegments.length - 1];
  return fallback ? [fallback] : ["generic"];
}

function createDefaultHandler(relativePath) {
  return async function defaultHandleTask(task, context) {
    return {
      agentId: context.agent.id,
      taskId: task.id,
      taskType: task.type,
      source: relativePath,
      accepted: true,
      payload: task.payload
    };
  };
}

function toTitleCase(value) {
  return String(value)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

module.exports = { loadAgents };
