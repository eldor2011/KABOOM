class Logger {
  constructor({ agentName = null } = {}) {
    this.agentName = agentName;
  }

  info(message, details) {
    this.#write("INFO", message, details);
  }

  warn(message, details) {
    this.#write("WARN", message, details);
  }

  error(message, details) {
    this.#write("ERROR", message, details);
  }

  forAgent(agentName) {
    return new Logger({ agentName });
  }

  #write(level, message, details) {
    const timestamp = new Date().toISOString();
    const agentPrefix = this.agentName ? ` [${this.agentName}]` : "";
    const normalizedMessage = String(message);
    const suffix = formatDetails(details);
    const line = `${timestamp} ${level}${agentPrefix} ${normalizedMessage}${suffix}`;

    if (level === "ERROR") {
      process.stderr.write(`${line}\n`);
      return;
    }

    process.stdout.write(`${line}\n`);
  }
}

function formatDetails(details) {
  if (details === undefined) {
    return "";
  }

  if (details instanceof Error) {
    return ` ${details.stack || details.message}`;
  }

  if (typeof details === "string") {
    return ` ${details}`;
  }

  return ` ${JSON.stringify(details)}`;
}

module.exports = { Logger };
