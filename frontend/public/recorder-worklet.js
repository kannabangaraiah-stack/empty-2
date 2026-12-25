// Runs beside the page and passes on every sample from the microphone, so that none are lost while the page is busy.
class Recorder extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(2048); this.filled = 0; }
  process([input]) {
    const channel = input[0];
    if (!channel) return true;
    this.block.set(channel, this.filled);
    this.filled += channel.length;
    if (this.filled === this.block.length) {
      this.port.postMessage({ samples: this.block, end: currentTime + channel.length / sampleRate }, [this.block.buffer]);
      this.block = new Float32Array(2048);
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor("recorder", Recorder);
