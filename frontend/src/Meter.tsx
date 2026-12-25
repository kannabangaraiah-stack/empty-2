import { useEffect, useRef, useState } from "react";
import { player, usePlaying } from "./player/player";
import { say, useEditor } from "./store";
import { ToolButton } from "./ToolButton";

const LOWEST = -48, HIGHEST = 6; // Decibels at both ends of the bars. 0 is the most a sound file can hold.
const decibels = (level: number) => (level > 0 ? 20 * Math.log10(level) : -Infinity);
const place = (db: number) => `${Math.max(0, Math.min(100, ((db - LOWEST) / (HIGHEST - LOWEST)) * 100))}%`;

/** Shows how loud the finished mix is, left and right, and warns when it is too loud. */
export function Meter() {
  const playing = usePlaying();
  const { project } = useEditor();
  const [loudest, setLoudest] = useState(0);
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    if (playing !== 1) { bars.current.forEach((bar) => bar && (bar.style.width = "0")); return; }
    let frame = 0, warned = false;
    const shown = [0, 0];
    const draw = () => {
      player.levels().forEach((level, side) => {
        shown[side] = Math.max(level, shown[side] * 0.88);
        const bar = bars.current[side], db = decibels(shown[side]);
        if (!bar) return;
        bar.style.width = place(db);
        bar.className = db > 0 ? "over" : db > -6 ? "high" : "";
      });
      setLoudest(Math.round(player.loudest * 100) / 100);
      if (player.loudest > 1 && !warned) { warned = true; say("Too loud: the sound will crackle here. Choose Turn down, or lower a clip.", true); }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  useEffect(() => setLoudest(Math.round(player.loudest * 100) / 100), [project]);
  const tooLoud = loudest > 1;
  const text = !loudest ? "Quiet" : `${tooLoud ? "Too loud, " : ""}${decibels(loudest) > 0 ? "+" : ""}${Math.max(-60, decibels(loudest)).toFixed(0).replace("-0", "0")} dB`;
  return (
    <div className="meter" role="group" aria-label="Sound level">
      <span className="bars" aria-hidden title="How loud your video is now, left and right. The line marks the most a file can hold.">
        {[0, 1].map((side) => <span className="level" key={side}><span ref={(el) => { bars.current[side] = el; }} /></span>)}
        <i style={{ left: place(0) }} />
      </span>
      <span className={tooLoud ? "problem reading" : "reading"} title="The loudest moment since you pressed Play">{text}</span>
      {tooLoud && <ToolButton name="sound.turnDown" />}
    </div>
  );
}
