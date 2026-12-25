import { getState } from "./store";

/** The "size of the editor" setting makes the whole page larger. The mouse still reports unscaled screen points. */
export const uiScale = () => getState().settings.uiSize / 100;

export function local({ left, top, right, bottom, width, height }: DOMRect) {
  const by = uiScale();
  return { left: left / by, top: top / by, right: right / by, bottom: bottom / by, width: width / by, height: height / by };
}
