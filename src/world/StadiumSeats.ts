/**
 * Who sits where in the Stadium (pure numbers, checked in node): groups of friends with small gaps on the steps of the two long stands, close
 * together low down round the halfway line and thinner outwards and upwards, three rows on each end bank. Home fans fill the west half, away fans the east half.
 * Metres from the centre spot, y = top of the step under the feet, yaw = towards the pitch.
 */
export interface Seat { x: number; y: number; z: number; yaw: number; home: boolean; act: 'sit' | 'cheer' | 'clap' | 'stand' }
const hash = (a: number, b: number) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** the seats of a step (StadiumStands): 0.6 m apart, aisles at 0 and +-17 */
const SIDE = [...Array.from({ length: 26 }, (_, i) => 1 + i * 0.6), ...Array.from({ length: 27 }, (_, i) => 18 + i * 0.6)], SEATS = [...SIDE.map((x) => -x).reverse(), ...SIDE];
/** L, W: half length and half width of the pitch. The steps: 0.5 high boxes, 1.1 deep, 0.55 up and 0.85 back per row, first one 3 m from the line */
export function stadiumSeats(L: number, W: number, total: number): Seat[] {
  const out: Seat[] = [], long = total - 60, half = L + 3.2;
  for (const south of [true, false]) {
    const rows = south ? 20 : 14, s = south ? 1 : -1, groups: { rank: number; men: Seat[] }[] = [];
    for (let r = 0; r < rows; r++) for (let c = Math.floor(hash(r, s) * 2), k = 0; c < SEATS.length; k++) {
      const h = (n: number) => hash(r * 31 + k * 7 + n, s * 3 + k), size = 2 + Math.floor(h(1) * 6), seated = r < rows - 1 && h(2) < 0.42, men: Seat[] = [];
      for (let i = 0; i < size && c < SEATS.length; i++) {
        const sx = SEATS[c++]; if (i && sx - SEATS[c - 2] > 0.7) { c--; break; } // an aisle
        if (!south && r > 11 && Math.abs(sx) < 6.6) continue; // the scoreboard
        // sitting: on the seat of the step behind, feet clear of the seat in front; standing: toes behind the seat of the own step
        const q = h(20 + i), sit = seated && q > 0.12, x = sit ? sx : sx + (h(10 + i) - 0.5) * 0.08;
        men.push({ x, y: 0.7 + r * 0.55, z: s * (W + 3 + r * 0.85 + (sit ? 0.17 : 0.07 + h(30 + i) * 0.08)), yaw: (south ? Math.PI : 0) + (h(40 + i) - 0.5) * (sit ? 0.24 : 0.5), home: x < 0, act: sit ? 'sit' : q < 0.34 ? 'cheer' : q < 0.62 ? 'clap' : 'stand' });
      }
      const mid = Math.hypot(men.length ? (men[0].x + men[men.length - 1].x) / 2 / half : 1, r / rows * 1.15); // 0 = low down at the halfway line, where the cameras look: full there, thinner outwards
      c += Math.round((0.1 + h(3)) * (0.5 + mid)); if (men.length) groups.push({ rank: mid + h(4) * 0.3 + (south && r > 9 && r < 18 ? 1 : 0), men });
    }
    groups.sort((a, b) => a.rank - b.rank); let left = Math.round(long * (south ? 0.58 : 0.42));
    for (const g of groups) { if (!left) break; for (const m of g.men) if (left > 0) { out.push(m); left--; } }
  }
  for (let k = 0; k < 60; k++) { // the end banks: one flat step
    const east = k >= 30, j = k % 30, row = Math.floor(j / 10), s = east ? 1 : -1;
    out.push({ x: s * (L + 3 + row * 0.9), y: 1.25, z: -W + 1 + (j % 10) * 4 + row * 0.9, yaw: -s * Math.PI / 2, home: !east, act: k % 5 < 2 ? 'cheer' : k % 5 < 4 ? 'clap' : 'stand' });
  }
  return out;
}
