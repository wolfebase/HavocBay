import * as THREE from 'three';
import type { Arms } from './PeopleBake';

/**
 * PeoplePoses - poses of PeopleKit's people that the clip library does not have, baked once by PeopleBake.ts (k = 0..1 through one round).
 * x+ = the person's left, z+ = forward, y 0 = where setAt puts them:
 *   skate = the top of a skateboard that points along z (stands sideways, left foot in front) · blade = the ground under inline skates
 *   row = the top of a sliding seat, feet 0.78 m ahead, looking at the stern (the boat goes to -z) · cycle = the ground under a bicycle of FolkGear.ts
 *   horn, drum = marching: these keep walking, crowd.hand(i, m) is the mouth (trumpet along z) or the drum in front of the belly
 *   pistol = both arms stretched out, sights at the eyes; the shot (recoil) is at k = 0, so folk.beat(i, 0..1) fires in time and beat(i, 0.6) only aims; crowd.hand(i, m) = the gun, barrel along z
 */
export type SportName = 'skate' | 'blade' | 'row' | 'cycle' | 'horn' | 'drum' | 'pistol';
export const SPORT_CLIPS: Record<SportName, [string[], number]> = {
  skate: [['Idle_St_restL', 'Idle_Loop'], 8], blade: [['Idle_St_restL', 'Idle_Loop'], 18], row: [['Idle_St_restL', 'Idle_Loop'], 20], cycle: [['Idle_St_restL', 'Idle_Loop'], 16],
  horn: [['Walk_Loop'], 16], drum: [['Walk_Loop'], 16], pistol: [['Idle_St_restL', 'Idle_Loop'], 20],
};
export const SPORT_SEC: Partial<Record<string, number>> = { skate: 2.4, blade: 1.35, row: 2.2, cycle: 0.75, pistol: 2.4 };
/** the part of a rowing stroke with the blade in the water */
export const DRIVE = 0.4;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z), TAU = Math.PI * 2, S = THREE.MathUtils.smoothstep;
const BOTH = [['l', 1], ['r', -1]] as const, lerp = THREE.MathUtils.lerp;
const about = (x: number, y: number, z: number, a: number) => new THREE.Quaternion().setFromAxisAngle(V(x, y, z), a);

const POSES: Record<SportName, (a: Arms, k: number) => void> = {
  skate(a, k) {
    const q = Math.sin(k * TAU), hip = a.at('pelvis').y - 0.13 + 0.015 * q;
    a.place('pelvis', V(0.03, hip, 0)); a.turn('pelvis', about(0, 1, 0, -Math.PI / 2)); a.turn('spine_01', about(0, 0, 1, 0.14)); a.turn('spine_02', about(0, 1, 0, 0.35)); a.turn('neck_01', about(0, 1, 0, 0.85));
    a.leg('l', V(0.05, 0.086, 0.27), V(-1, 0, 0.35), -0.95); a.leg('r', V(0.06, 0.086, -0.27), V(-1, 0, -0.3), -Math.PI / 2);
    a.reach('l', V(-0.2, hip + 0.2 + 0.04 * q, 0.52), V(0.2, -1, 0.1)); a.hand('l', V(-0.25, -0.35, 1), V(0, -1, -0.3));
    a.reach('r', V(-0.08, hip + 0.14 - 0.04 * q, -0.5), V(0.2, -1, -0.1)); a.hand('r', V(-0.2, -0.4, -1), V(0, -1, 0.3));
  },
  blade(a, k) {
    const sway = Math.sin(k * TAU), hip = a.at('pelvis').y - 0.1; // over the gliding leg
    a.place('pelvis', V(0.07 * sway, hip, -0.04)); a.turn('pelvis', about(1, 0, 0, 0.22)); a.turn('spine_01', about(1, 0, 0, 0.18)); a.turn('neck_01', about(1, 0, 0, -0.3));
    for (const [s, x] of BOTH) {
      // the left leg glides in the first half and pushes out and back in the second
      const p = (k + (x > 0 ? 0 : 0.5)) % 1, push = S(p, 0.45, 0.8) * (1 - S(p, 0.8, 1)), up = Math.sin(Math.PI * S(p, 0.76, 1)), out = push * 0.3;
      a.leg(s, V(x * (0.08 + out), 0.18 + 0.09 * up, 0.04 - 0.36 * push - 0.05 * up), V(x * 0.25, 0, 1), x * 0.55 * push, 0.35 * up);
      const w = -Math.cos((p - 0.25) * TAU) * 0.3; a.reach(s, V(x * (0.3 - Math.max(0, w) * 0.5), hip + 0.12 + Math.abs(w) * 0.35, w + 0.08), V(x * 0.5, -0.4, -1)); a.hand(s, V(-x * 0.2, 0.1 + w, 1), V(-x, -0.2, 0));
    }
  },
  row(a, k) {
    // drive: legs, then back, then arms; the way forward: arms, back, legs
    const f = k < DRIVE, d = f ? k / DRIVE : (k - DRIVE) / (1 - DRIVE), legs = f ? S(d, 0, 0.7) : 1 - S(d, 0.35, 1), back = f ? S(d, 0.25, 0.9) : 1 - S(d, 0.15, 0.6), arms = f ? S(d, 0.5, 1) : 1 - S(d, 0, 0.35);
    const z = 0.34 * (1 - legs), lean = lerp(0.42, -0.22, back); a.place('pelvis', V(0, 0.09, z - 0.02));
    a.turn('pelvis', about(1, 0, 0, lean * 0.6)); a.turn('spine_01', about(1, 0, 0, lean * 0.4)); a.turn('neck_01', about(1, 0, 0, -lean * 0.7));
    const sh = a.at('upperarm_l'), y = f ? lerp(0.36, 0.4, d) : lerp(0.27, 0.29, d), hz = lerp(sh.z + 0.47, sh.z + 0.17, arms);
    for (const [s, x] of BOTH) { a.leg(s, V(x * 0.09, 0.02, 0.78), V(x * 0.25, 1, 0), 0, -0.75 + 0.35 * (1 - legs)); a.reach(s, V(x * lerp(0.17, 0.12, arms), y + (x > 0 ? 0.03 : 0), hz), V(x * 0.9, -0.5, -0.4)); a.hand(s, V(-x * 0.1, 0.1, 1), V(0, -1, 0)); }
    a.pair = 'hands';
  },
  cycle(a, k) {
    a.place('pelvis', V(0.012 * Math.sin(k * TAU), 0.98, -0.21)); a.turn('pelvis', about(1, 0, 0, 0.38)); a.turn('spine_01', about(1, 0, 0, 0.25)); a.turn('spine_02', about(1, 0, 0, 0.18)); a.turn('neck_01', about(1, 0, 0, -0.55));
    for (const [s, x] of BOTH) {
      const w = (k + (x > 0 ? 0 : 0.5)) * TAU, py = 0.29 + 0.165 * Math.cos(w), pz = 0.02 + 0.165 * Math.sin(w), tip = 0.18 - 0.16 * Math.cos(w); // over the top and forward
      a.leg(s, V(x * 0.12, py + 0.1 + 0.05 * tip, pz - 0.1), V(x * 0.05, 0.3, 1), 0, tip);
      a.reach(s, V(x * 0.21, 1.02, 0.34), V(x * 0.7, -0.6, -0.5)); a.hand(s, V(0, -0.35, 1), V(0, -1, -0.3));
    }
  },
  horn(a) {
    const h = a.at('Head'), m = V(h.x, h.y + 0.055, h.z + 0.13);
    a.reach('r', V(m.x - 0.055, m.y - 0.07, m.z + 0.17), V(-0.9, -0.7, 0)); a.hand('r', V(0.35, 0.75, 0.5), V(1, 0, 0));
    a.reach('l', V(m.x + 0.05, m.y - 0.09, m.z + 0.1), V(0.9, -0.7, 0)); a.hand('l', V(-0.35, 0.75, 0.5), V(-1, 0, 0));
    a.held = new THREE.Matrix4().makeRotationX(-0.12).setPosition(m);
  },
  drum(a, k) {
    const c = a.at('spine_01'), m = V(c.x, c.y - 0.03, c.z + 0.33);
    for (const [s, x] of BOTH) { const beat = Math.pow(0.5 + 0.5 * Math.sin(k * TAU * 2 + (x > 0 ? 0 : Math.PI)), 2); a.reach(s, V(m.x + x * 0.17, m.y + 0.2 + 0.1 * beat, m.z - 0.07), V(x * 0.9, -0.6, -0.5)); a.hand(s, V(-x * 0.3, -0.35 + 0.7 * beat, 1), V(-x * 0.2, -1, 0)); }
    a.held = new THREE.Matrix4().makeTranslation(m.x, m.y, m.z);
  },
  pistol(a, k) {
    // the kick: there within one frame, gone after a third of the round
    const kick = S(k, 0, 0.05) * (1 - S(k, 0.06, 0.32)), p = a.at('pelvis'); a.place('pelvis', V(p.x, p.y - 0.018, p.z)); a.turn('spine_01', about(1, 0, 0, 0.09 - 0.05 * kick)); a.turn('neck_01', about(1, 0, 0, 0.04));
    a.leg('l', V(0.17, 0.086, 0.09), V(0.25, 0, 1), 0.15); a.leg('r', V(-0.17, 0.086, -0.1), V(-0.25, 0, 1), -0.45);
    const h = a.at('Head'), sh = a.at('upperarm_r'), y = h.y + 0.02 + 0.055 * kick, z = sh.z + 0.47 - 0.05 * kick, up = 0.38 * kick;
    a.reach('r', V(-0.03, y, z), V(-0.7, -1, 0)); a.hand('r', V(0.05, -0.12 + up, 1), V(1, 0, 0));
    a.reach('l', V(0.05, y - 0.03, z + 0.005), V(0.7, -1, 0)); a.hand('l', V(-0.4, -0.1 + up, 1), V(-1, 0, 0.2));
    a.held = new THREE.Matrix4().makeRotationX(-up).setPosition(V(0, y + 0.005, z + 0.075));
  },
};
export function sportPose(n: string, a: Arms, k: number) { POSES[n as SportName]?.(a, k); }
