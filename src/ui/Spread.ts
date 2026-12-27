/** Keeps the shouts and speech bubbles of different people apart on screen. Three fixed places: the shout first, then the two bubbles; a later
 *  one moves up until it is clear of the earlier ones. Sizes are measured once per text by the caller; nothing is allocated per frame. */
const GAP = 8, N = 3;
const on = [false, false, false], X = new Float32Array(N), Y = new Float32Array(N), W = new Float32Array(N), H = new Float32Array(N);

export const spread = {
  /** centre x and bottom edge y wanted for place `i`; returns the bottom edge to use */
  put(i: number, x: number, y: number, w: number, h: number): number {
    for (let pass = 0; pass < i; pass++) for (let k = 0; k < i; k++) if (on[k] && Math.abs(x - X[k]) < (w + W[k]) / 2 + GAP && y > Y[k] - H[k] - GAP && y - h < Y[k] + GAP) y = Y[k] - H[k] - GAP;
    on[i] = true; X[i] = x; Y[i] = y; W[i] = w; H[i] = h;
    return y;
  },
  drop(i: number) { on[i] = false; },
};
