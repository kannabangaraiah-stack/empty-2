/** Records your voice from the microphone. Nothing is stored until you choose to use the recording. */
import { useSyncExternalStore } from "react";
import { importRecording } from "./jobs";
import { player } from "./player/player";
import { totalFrames } from "./project";
import { getState, onChange, say, staying } from "./store";

const RATE = 48_000;
const LONGEST = 20 * 60; // Seconds. The recording is kept in memory until it is used.

export interface RecorderState {
  /** off: closed. asking: waiting for permission. ready, recording, review: as they sound. saving: being copied into the project. */
  phase: "off" | "asking" | "ready" | "recording" | "review" | "saving" | "problem";
  problem: string;
  microphones: { id: string; name: string }[];
  microphone: string;
  playAlong: boolean;
  lessNoise: boolean;
  /** How long the recording is so far. */
  seconds: number;
  /** For listening before accepting. */
  address: string;
}

const CLOSED: RecorderState = { phase: "off", problem: "", microphones: [], microphone: "", playAlong: false, lessNoise: true, seconds: 0, address: "" };
let state = CLOSED;
let level = 0;
const listeners = new Set<() => void>();
const change = (next: Partial<RecorderState>) => { state = { ...state, ...next }; listeners.forEach((l) => l()); };
export const recorder = () => state;
export const useRecorder = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), recorder);
/** The microphone's loudest sample a moment ago. */
export const microphoneLevel = () => level;

let stream: MediaStream | null = null;
let context: AudioContext | null = null;
let attempt = 0;
let blocks: Float32Array[] = [];
let captured = 0; // Samples so far.
let skip = 0; // Samples before the video could be heard. They are cut off.
let lastEnd = 0; // When the newest sample was made, on the microphone's clock.
let frame = 0; // Where on the timeline the recording belongs.
let take: Blob | null = null;

function explain(error: unknown): string {
  const name = (error as DOMException).name;
  if (name === "NotAllowedError") return "The browser is not allowed to use the microphone. Click the icon at the left of the address bar, allow the microphone, then try again. Also check the microphone page in Windows Settings: the Handbook shows where.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found. Connect one, then try again.";
  if (name === "NotReadableError") return "The microphone could not be read. Close other programs that may use it, or connect it again, then try again.";
  return `The microphone could not be started. ${(error as Error).message}`;
}

/** Opens the panel and starts the microphone, so that its level shows before recording. */
export async function openRecorder(microphone = state.microphone) {
  const mine = ++attempt;
  release();
  change({ phase: "asking", problem: "", microphone, seconds: 0 });
  const ask = (device: string) => navigator.mediaDevices.getUserMedia({
    // We ask the browser not to change how loud you are. Its echo filter can harm voices when a video plays along.
    audio: { ...(device && { deviceId: { exact: device } }), channelCount: 1, autoGainControl: false, echoCancellation: false, noiseSuppression: state.lessNoise },
  });
  try {
    const opened = await ask(microphone).catch((error) => {
      // The chosen microphone was unplugged: take any other one.
      if (microphone && ["NotFoundError", "OverconstrainedError"].includes(error.name)) return ask("");
      throw error;
    });
    if (mine !== attempt) return opened.getTracks().forEach((t) => t.stop());
    stream = opened;
    context = new AudioContext({ sampleRate: RATE });
    await context.audioWorklet.addModule("/recorder-worklet.js");
    if (mine !== attempt) return;
    const node = new AudioWorkletNode(context, "recorder", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = ({ data }) => { if (mine === attempt) receive(data.samples, data.end); };
    context.createMediaStreamSource(stream).connect(node);
    await context.resume();
    const track = stream.getAudioTracks()[0];
    track.onended = () => { if (mine === attempt) lost(); };
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId);
    if (mine !== attempt) return;
    change({ phase: "ready", microphone: track.getSettings().deviceId ?? microphone, microphones: devices.map((d, n) => ({ id: d.deviceId, name: d.label || `Microphone ${n + 1}` })) });
    say("The microphone is ready. Press R in the timeline, or choose Start recording.");
  } catch (error) {
    if (mine !== attempt) return;
    release();
    change({ phase: "problem", problem: explain(error) });
  }
}

function receive(samples: Float32Array, end: number) {
  level = samples.reduce((top, s) => Math.max(top, Math.abs(s)), 0);
  lastEnd = end;
  if (state.phase !== "recording") return;
  blocks.push(samples);
  captured += samples.length;
  const seconds = Math.max(0, Math.floor((captured - skip) / RATE));
  if (seconds !== state.seconds) change({ seconds });
  if (seconds >= LONGEST) { stopRecording(); say("The recording reached 20 minutes, so it was stopped. You can use it and record another."); }
}

function lost() {
  if (state.phase === "recording") { stopRecording(); say("The microphone was disconnected. What was recorded so far is kept.", true); }
  else if (state.phase === "ready") { release(); change({ phase: "problem", problem: "The microphone was disconnected. Connect it, then try again." }); }
}

export async function startRecording() {
  if (state.phase !== "ready") return;
  player.pause();
  blocks = [];
  captured = skip = 0;
  frame = player.frame;
  change({ phase: "recording", seconds: 0 });
  say("Recording.");
  if (!state.playAlong || frame >= totalFrames(getState().project)) return;
  const mine = attempt;
  await player.play(1);
  if (mine !== attempt || recorder().phase !== "recording" || !player.mixer || !context) return;
  // Cut off what was recorded before the first sound of the video could be heard, so that your voice lands in the right place.
  const slowness = (stream?.getAudioTracks()[0].getSettings() as { latency?: number })?.latency ?? 0;
  const newest = captured + (context.currentTime - lastEnd) * RATE;
  skip = Math.max(0, Math.round(newest + (player.mixer.untilHeard() + slowness) * RATE));
}

export function stopRecording() {
  if (state.phase !== "recording") return;
  player.pause();
  const all = new Float32Array(captured);
  let at = 0;
  for (const block of blocks) { all.set(block, at); at += block.length; }
  blocks = [];
  const samples = all.subarray(Math.min(skip, all.length));
  release();
  if (samples.length < RATE / 5) { change({ phase: "problem", problem: "That recording was too short. Please try again." }); return; }
  take = wav(samples);
  change({ phase: "review", address: URL.createObjectURL(take), seconds: samples.length / RATE });
  say("Recording stopped. Listen to it, then choose Use this recording.");
}

export async function useTake() {
  if (state.phase !== "review" || !take) return;
  change({ phase: "saving", problem: "" });
  try {
    await importRecording(take, frame);
    closeRecorder();
  } catch (error) {
    change({ phase: "review", problem: `${(error as Error).message} Your recording is still here. Please try again.` });
  }
}

export function closeRecorder() {
  attempt++;
  if (state.phase === "recording") player.pause();
  release();
  blocks = [];
  take = null;
  change({ phase: "off", problem: "", address: "", seconds: 0 });
}

export const changeRecorder = (next: Partial<Pick<RecorderState, "playAlong" | "lessNoise">>) => {
  change(next);
  if (next.lessNoise !== undefined && state.phase === "ready") void openRecorder();
};

/** Turns the microphone off. */
function release() {
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  void context?.close();
  stream = context = null;
  level = 0;
  if (state.address) URL.revokeObjectURL(state.address);
  if (state.address) change({ address: "" });
}

/** A plain WAV file: one channel, 48,000 samples of 16 bits each second. Nothing is thrown away by compression. */
function wav(samples: Float32Array): Blob {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at: number, text: string) => [...text].forEach((c, n) => data.setUint8(at + n, c.charCodeAt(0)));
  word(0, "RIFF"); data.setUint32(4, 36 + samples.length * 2, true); word(8, "WAVEfmt ");
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, RATE, true); data.setUint32(28, RATE * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  word(36, "data"); data.setUint32(40, samples.length * 2, true);
  for (let n = 0; n < samples.length; n++) data.setInt16(44 + 2 * n, Math.max(-1, Math.min(1, samples[n])) * 32767, true);
  return new Blob([data], { type: "audio/wav" });
}

// A recording belongs to the project it was made for.
let folder: string | null = null;
onChange(() => {
  const now = getState().folder;
  if (now === folder) return;
  folder = now;
  // "Save as a new project" also changes the folder. A recording then moves along.
  if (state.phase !== "off" && !(now && busy())) closeRecorder();
});
const busy = () => ["recording", "review", "saving"].includes(state.phase);
staying.reason = () => (busy() ? "You have a recording that is not used yet. Use it or throw it away first." : null);
window.addEventListener("beforeunload", (event) => { if (busy()) event.preventDefault(); });
