"use strict";
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 50);
    this.frame = new Int16Array(this.size);
    this.pending = 0;
    this.generation = 0;
    this.muted = false;
    this.reset();
    this.port.addEventListener("message", ({ data }) => {
      if (data === "ack") {
        this.pending = Math.max(0, this.pending - 1);
      } else {
        this.generation = data.generation;
        this.muted = data.muted;
        this.reset();
      }
    });
    this.port.start();
  }

  reset() {
    this.offset = 0;
    this.peak = 0;
    this.energy = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (this.muted || !channel) {
      return true;
    }
    for (let i = 0; i < channel.length; i++) {
      const value = Math.max(-1, Math.min(1, channel[i] || 0));
      this.frame[this.offset++] = Math.round(
        value * (value < 0 ? 32768 : 32767),
      );
      this.peak = Math.max(this.peak, Math.abs(value));
      this.energy += value * value;
      if (this.offset === this.size) {
        if (this.pending >= 50) {
          this.port.postMessage("overflow", []);
          return false;
        }
        const bytes = this.frame.buffer;
        this.pending++;
        this.port.postMessage(
          {
            generation: this.generation,
            bytes,
            timestamp: Math.round(((currentFrame + i + 1) * 1000) / sampleRate),
            rms: Math.sqrt(this.energy / this.size),
            peak: this.peak,
          },
          [bytes],
        );
        this.frame = new Int16Array(this.size);
        this.reset();
      }
    }
    return true;
  }
}
registerProcessor("bridge-voice-capture", VoiceCapture);
