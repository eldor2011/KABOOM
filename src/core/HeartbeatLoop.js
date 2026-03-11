const { EventEmitter } = require("node:events");

class HeartbeatLoop extends EventEmitter {
  constructor({ intervalMs = 5000 } = {}) {
    super();
    this.intervalMs = intervalMs;
    this.timer = null;
    this.sequence = 0;
    this.onBeat = null;
  }

  start(onBeat) {
    if (this.timer) {
      return;
    }

    this.onBeat = typeof onBeat === "function" ? onBeat : null;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);

    void this.tick();
  }

  stop() {
    if (!this.timer) {
      return;
    }

    clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    const beat = {
      sequence: this.sequence + 1,
      timestamp: new Date().toISOString()
    };

    this.sequence = beat.sequence;
    this.emit("beat", beat);

    if (this.onBeat) {
      await this.onBeat(beat);
    }
  }
}

module.exports = { HeartbeatLoop };
