class EventBus {
  constructor({ logger = null } = {}) {
    this.handlers = new Map();
    this.logger = logger;
  }

  register(eventName, handler) {
    return this.on(eventName, handler);
  }

  on(eventName, handler) {
    if (typeof eventName !== "string" || eventName.trim() === "") {
      throw new TypeError("EventBus.on requires a non-empty event name.");
    }

    if (typeof handler !== "function") {
      throw new TypeError("EventBus.on requires a handler function.");
    }

    const normalizedEventName = eventName.trim();
    const handlers = this.handlers.get(normalizedEventName) || new Set();
    handlers.add(handler);
    this.handlers.set(normalizedEventName, handlers);

    return () => {
      const currentHandlers = this.handlers.get(normalizedEventName);

      if (!currentHandlers) {
        return;
      }

      currentHandlers.delete(handler);

      if (currentHandlers.size === 0) {
        this.handlers.delete(normalizedEventName);
      }
    };
  }

  async emit(eventName, payload) {
    const handlers = this.handlers.get(eventName) || new Set();
    const results = [];

    for (const handler of handlers) {
      try {
        results.push(await handler(payload));
      } catch (error) {
        if (this.logger) {
          this.logger.error(`eventBus handler failed for "${eventName}"`, error);
        }
      }
    }

    return results;
  }
}

module.exports = { EventBus };
