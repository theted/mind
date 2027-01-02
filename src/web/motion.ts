// Movement that answers something a person did: opening a memory, going back, asking. Nothing here runs on load,
// and with reduced motion nothing runs at all. It never holds anything up: what moves can already be clicked.

export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export const EASE_OUT = "cubic-bezier(0.2, 0.7, 0.3, 1)";

/** Things arrive one after another from `x`, `y` away. The ones further down don't wait longer than the eighth. */
export const arrive = (nodes: Iterable<Element>, { x = 0, y = 0 }) => {
  if (still()) return;
  [...nodes].forEach((node, i) =>
    node.animate([{ opacity: 0, translate: `${x}px ${y}px` }, { opacity: 1, translate: "0 0" }], { duration: 220, delay: Math.min(i, 8) * 30, easing: EASE_OUT, fill: "backwards" }),
  );
};
