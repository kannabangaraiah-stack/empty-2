import { Mic, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import { run } from "./actions";
import { timeText, FPS } from "./project";
import { microphoneLevel, useRecorder } from "./recorder";
import { ToolButton } from "./ToolButton";

/** Records your voice. It sits beside the preview, so that you can watch your video while you speak. */
export function RecorderPanel() {
  const { phase, problem, microphones, microphone, playAlong, lessNoise, seconds, address } = useRecorder();
  // With the keyboard, stay in this panel when its buttons change, and go to the main one.
  const box = useRef<HTMLElement>(null), inside = useRef(false);
  useEffect(() => {
    if (inside.current) (box.current?.querySelector<HTMLElement>(".tool.primary") ?? box.current)?.focus();
  }, [phase]);
  if (phase === "off") return null;
  const time = timeText(Math.floor(seconds) * FPS).replace(/\.0$/, "");
  return (
    <section className={"card recorder" + (phase === "recording" ? " live" : "")} aria-labelledby="recorder-title" ref={box} tabIndex={-1}
      onFocus={() => { inside.current = true; }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false; }}
      onKeyDown={(e) => {
        // Esc never throws a recording away: it stops one that is running, and closes the panel only if there is nothing to lose.
        if (e.key !== "Escape" || phase === "review" || phase === "saving") return;
        e.stopPropagation();
        void run(phase === "recording" ? "voice.record" : "voice.close");
      }}>
      <h3 id="recorder-title">Record your voice</h3>
      {phase === "asking" && <p>Waiting for the microphone. If the browser asks, choose Allow while visiting the site.</p>}
      {phase === "problem" && <p className="problem" role="alert">{problem}</p>}
      {phase === "ready" && (
        <>
          <label className="field">
            <span>Microphone</span>
            <select value={microphone} onChange={(e) => void run("voice.microphone", { id: e.target.value })}>
              {microphones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <MicrophoneLevel />
          <p className="hint">Speak now: the bar should move, but not reach the end.</p>
        </>
      )}
      {phase === "recording" && (
        <>
          <p className="on-air" role="status"><span className="dot" aria-hidden />Recording<span className="time" aria-hidden>{time}</span></p>
          <MicrophoneLevel />
        </>
      )}
      {(phase === "review" || phase === "saving") && (
        <>
          <p>Listen before you use it. Length {time}.</p>
          <audio controls controlsList="nodownload noplaybackrate" src={address} aria-label="Your recording" />
          {problem && <p className="problem" role="alert">{problem}</p>}
          {phase === "saving" && <p role="status">Saving your recording</p>}
        </>
      )}
      <div className="buttons">
        {phase === "ready" && <ToolButton name="voice.record" label="Start recording" primary />}
        {phase === "recording" && <ToolButton name="voice.record" label="Stop recording" icon={Square} primary />}
        {phase === "review" && <ToolButton name="voice.use" primary />}
        {phase === "review" && <ToolButton name="voice.again" />}
        {phase === "problem" && <ToolButton name="voice.record" label="Try again" icon={Mic} primary />}
        {phase !== "saving" && phase !== "recording" && <ToolButton name="voice.close" label={phase === "review" ? "Throw away" : "Close"} aria={phase === "review" ? "Throw away this recording" : "Close recorder"} />}
      </div>
      {phase === "ready" && (
        <>
          <label className="choice">
            <input type="checkbox" checked={playAlong} onChange={(e) => void run("voice.options", { playAlong: e.target.checked })} />
            <span>Play the video while I record<span className="hint">Use headphones, or the microphone also hears the video.</span></span>
          </label>
          <label className="choice">
            <input type="checkbox" checked={lessNoise} onChange={(e) => void run("voice.options", { lessNoise: e.target.checked })} />
            <span>Reduce background noise<span className="hint">Turn off if your voice sounds hollow.</span></span>
          </label>
        </>
      )}
    </section>
  );
}

function MicrophoneLevel() {
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0, shown = 0;
    const draw = () => {
      shown = Math.max(microphoneLevel(), shown * 0.9);
      bar.current!.style.width = `${Math.min(100, Math.sqrt(shown) * 100)}%`;
      bar.current!.classList.toggle("over", shown > 0.98);
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, []);
  return <span className="level" aria-hidden><span ref={bar} /></span>;
}
