import * as THREE from 'three';

/**
 * CharacterPose - how people stand and walk. The animation library has one idle (a boxer's stance with clenched fists) and one walk; this file
 * derives a set of calm stances (weight on one leg, arms folded, hands on the hips, hands behind the back, on the phone ...) and a few walks with
 * another arm swing from those two. Everything is worked out once per model on the key frames, so it costs nothing per person or per frame.
 */
export type Stance = 'restL' | 'restR' | 'hips' | 'hip1' | 'fold' | 'clasp' | 'back' | 'pocket' | 'phone' | 'film' | 'talk' | 'call';
export const STANCE = 'Idle_St_';
export type Gait = 'calm' | 'swing' | 'phone' | 'pocket';
export const GAIT = 'Walk_St_';
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const FINGER = /^(index|middle|ring|pinky|thumb)_/;
const SIDES = [['l', 1], ['r', -1]] as const;

/** edits a copy of a clip: every change is a rotation in the model's frame, worked out on the first frame and laid over all keys, so breathing stays */
class Rig {
  clip: THREE.AnimationClip;
  private saved = new Map<THREE.Object3D, [THREE.Quaternion, THREE.Vector3]>();
  private bones = new Map<string, THREE.Object3D>();
  private own = new Set<string>();
  constructor(base: THREE.AnimationClip, name: string, private scene: THREE.Object3D) {
    this.clip = new THREE.AnimationClip(name, base.duration, base.tracks.slice());
    scene.traverse((o) => { this.saved.set(o, [o.quaternion.clone(), o.position.clone()]); this.bones.set(o.name, o); });
    for (const t of this.clip.tracks) { const [b, prop] = t.name.split('.'), o = this.bones.get(b); if (!o) continue; if (prop === 'quaternion') o.quaternion.fromArray(t.values as any, 0); else if (prop === 'position') o.position.fromArray(t.values as any, 0); }
    scene.updateMatrixWorld(true);
  }
  bone(n: string) { return this.bones.get(n)!; }
  rest(n: string) { return this.saved.get(this.bone(n))![0]; }
  at(n: string) { return this.bone(n).getWorldPosition(new THREE.Vector3()); }
  /** the track of a bone, copied on first use (the other tracks stay shared with the base clip) */
  track(b: string, prop: string) {
    const n = `${b}.${prop}`, i = this.clip.tracks.findIndex((t) => t.name === n); if (i < 0) return null;
    if (!this.own.has(n)) { this.clip.tracks[i] = this.clip.tracks[i].clone(); this.own.add(n); }
    return this.clip.tracks[i];
  }
  turn(b: string, r: THREE.Quaternion) {
    const t = this.track(b, 'quaternion'), o = this.bone(b); if (!t) return;
    const w = o.parent!.getWorldQuaternion(new THREE.Quaternion()), q = w.clone().invert().multiply(r).multiply(w), k = new THREE.Quaternion(), v = t.values;
    for (let i = 0; i < v.length; i += 4) { k.fromArray(v as any, i).premultiply(q); k.toArray(v as any, i); }
    o.quaternion.premultiply(q); o.updateMatrixWorld(true);
  }
  euler(b: string, x: number, y: number, z: number) { this.turn(b, new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'))); }
  shift(d: THREE.Vector3) {
    const t = this.track('pelvis', 'position'), o = this.bone('pelvis'), p = o.parent!; if (!t) return;
    const l = p.worldToLocal(d.clone().add(p.getWorldPosition(new THREE.Vector3())));
    for (let i = 0; i < t.values.length; i += 3) { t.values[i] += l.x; t.values[i + 1] += l.y; t.values[i + 2] += l.z; }
    o.position.add(l); o.updateMatrixWorld(true);
  }
  /** two-bone reach: the end of the chain goes to `to`, the middle joint bends towards `pole` */
  reach(a: string, b: string, c: string, to: THREE.Vector3, pole: THREE.Vector3) {
    const A = this.at(a), B = this.at(b), C = this.at(c), l1 = A.distanceTo(B), l2 = B.distanceTo(C), dir = to.clone().sub(A), d = Math.min(dir.length(), (l1 + l2) * 0.998); dir.normalize();
    const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - x * x)), side = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
    const mid = A.clone().addScaledVector(dir, x).addScaledVector(side, h);
    this.turn(a, new THREE.Quaternion().setFromUnitVectors(B.sub(A).normalize(), mid.clone().sub(A).normalize()));
    const B2 = this.at(b), C2 = this.at(c);
    this.turn(b, new THREE.Quaternion().setFromUnitVectors(C2.sub(B2).normalize(), A.clone().addScaledVector(dir, d).sub(B2).normalize()));
  }
  /** point the fingers along `fingers` with the palm facing `palm` */
  hand(s: 'l' | 'r', fingers: THREE.Vector3, palm: THREE.Vector3) {
    const h = this.at('hand_' + s), f = this.at('middle_01_' + s).sub(h).normalize(), across = this.at('index_01_' + s).sub(this.at('pinky_01_' + s)).normalize();
    const n = new THREE.Vector3().crossVectors(f, across).multiplyScalar(s === 'l' ? 1 : -1).normalize();   // out of the palm
    const basis = (y: THREE.Vector3, z0: THREE.Vector3) => { const z = z0.clone().addScaledVector(y, -z0.dot(y)).normalize(); return new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z); };
    const from = new THREE.Quaternion().setFromRotationMatrix(basis(f, n)), want = new THREE.Quaternion().setFromRotationMatrix(basis(fingers.clone().normalize(), palm));
    this.turn('hand_' + s, want.multiply(from.invert()));
  }
  /** open the clenched fists: `k` = 1 is the flat hand of the bind pose */
  open(k: number, only?: 'l' | 'r') {
    const q = new THREE.Quaternion();
    for (const n of this.bones.keys()) { if (!FINGER.test(n) || (only && !n.endsWith('_' + only))) continue; const t = this.track(n, 'quaternion'); if (!t) continue; const r = this.rest(n);
      for (let i = 0; i < t.values.length; i += 4) { q.fromArray(t.values as any, i).slerp(r, k); q.toArray(t.values as any, i); } this.bone(n).quaternion.slerp(r, k); }
    this.scene.updateMatrixWorld(true);
  }
  done() { for (const [o, [q, p]] of this.saved) { o.quaternion.copy(q); o.position.copy(p); } this.scene.updateMatrixWorld(true); return this.clip; }
}

/** the name of the driving pose with the feet `n` steps of SEAT_STEP metres higher (n = 0: the library pose, hips 0.56 m above the soles) */
export const SEATED = 'Driving_Up_', SEAT_STEP = 0.04, SEAT_STEPS = 13;
/** driving poses for low cars: hips, back and hands stay, the soles come up to the car's floor and go forward, the knees bend */
export function makeSeated(drive: THREE.AnimationClip, scene: THREE.Object3D): THREE.AnimationClip[] {
  const out: THREE.AnimationClip[] = [];
  for (let n = 1; n <= SEAT_STEPS; n++) {
    const r = new Rig(drive, SEATED + n, scene), up = n * SEAT_STEP, leg = r.at('thigh_l').distanceTo(r.at('calf_l')) + r.at('calf_l').distanceTo(r.at('foot_l'));
    for (const [s] of SIDES) {
      const hip = r.at('thigh_' + s), foot = r.at('foot_' + s), was = r.bone('foot_' + s).getWorldQuaternion(new THREE.Quaternion());
      const y = foot.y + up, reach = Math.max(foot.distanceTo(hip), leg * (0.66 + up * 0.06)), dy = hip.y - y, z = hip.z + Math.sqrt(Math.max(0.01, reach * reach - dy * dy)); // the lower the seat, the straighter the legs
      r.reach('thigh_' + s, 'calf_' + s, 'foot_' + s, V(foot.x, y, Math.max(foot.z, z)), V(0, 1, 0.35));
      const now = r.bone('foot_' + s).getWorldQuaternion(new THREE.Quaternion()); r.turn('foot_' + s, was.multiply(now.invert())); // soles flat again
      r.euler('foot_' + s, -Math.min(0.5, up * 1.1), 0, 0);                                                                       // heel down, toes on the pedals
    }
    out.push(r.done());
  }
  return out;
}

/** weight on one leg: the hip moves over it and drops on the other side, the free knee gives, the shoulders tilt back the other way */
function weight(r: Rig, side: 1 | -1, female: boolean, k = 1) {
  const fy = { l: r.at('foot_l').y, r: r.at('foot_r').y }, hipX = female ? 0.045 : 0.035;
  const yaw = { l: r.bone('foot_l').getWorldQuaternion(new THREE.Quaternion()), r: r.bone('foot_r').getWorldQuaternion(new THREE.Quaternion()) };
  r.shift(V(side * hipX * k, -0.014 * k, 0.01)); r.euler('pelvis', 0, -side * 0.1 * k, side * (female ? 0.085 : 0.06) * k);
  r.euler('spine_01', -0.02, side * 0.05 * k, -side * (female ? 0.1 : 0.07) * k); r.euler('spine_03', 0.03, side * 0.05 * k, -side * 0.03 * k); r.euler('neck_01', 0.03, 0, side * 0.03 * k);
  for (const [s, sx] of SIDES) {
    const on = sx === side, z = r.at('thigh_' + s).z, to = on ? V(sx * (female ? 0.075 : 0.085), fy[s], z - 0.02) : V(sx * (female ? 0.13 : 0.17), fy[s], z + 0.1 * k);
    r.reach('thigh_' + s, 'calf_' + s, 'foot_' + s, to, V(sx * (on ? 0.12 : 0.35), 0, 1));
    const f = r.bone('foot_' + s).getWorldQuaternion(new THREE.Quaternion()); r.turn('foot_' + s, new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), sx * (on ? 0.12 : 0.34)).multiply(yaw[s]).multiply(f.invert()));
  }
}
const arm = (r: Rig, s: 'l' | 'r', to: THREE.Vector3, pole: THREE.Vector3) => r.reach('upperarm_' + s, 'lowerarm_' + s, 'hand_' + s, to, pole);
/** arm hanging loosely at the side, thumb forward */
function hang(r: Rig, s: 'l' | 'r', female: boolean, fwd = 0.02) {
  const x = s === 'l' ? 1 : -1, sh = r.at('upperarm_' + s); arm(r, s, V(sh.x + x * (female ? 0.075 : 0.085), sh.y - 0.462, sh.z + 0.05 + fwd), V(x * 0.3, 0, -1)); r.hand(s, V(-x * 0.06, -1, 0.14), V(-x, -0.05, -0.25));
}

export function makeStances(idle: THREE.AnimationClip, talk: THREE.AnimationClip | undefined, scene: THREE.Object3D, female: boolean, only?: Stance): THREE.AnimationClip[] {
  const out: THREE.AnimationClip[] = [];
  const add = (n: Stance, side: 1 | -1, k: number, f: (r: Rig, c: THREE.Vector3) => void, base = idle) => {
    if (only && n !== only) return;
    const r = new Rig(base, STANCE + n, scene);
    try { weight(r, side, female, k); if (base === idle) { r.open(0.62); r.euler('Head', female ? -0.1 : -0.13, 0, 0); } f(r, r.at('spine_03')); } finally { r.done(); } out.push(r.clip);
  };
  const w = female ? 0.9 : 1, chest = female ? 0.015 : 0;
  add('restL', 1, 1, (r) => { hang(r, 'l', female); hang(r, 'r', female, 0.03); });
  add('restR', -1, 1, (r) => { hang(r, 'l', female, 0.04); hang(r, 'r', female, -0.01); r.euler('Head', 0, 0.12, 0); });
  const onHip = (r: Rig, s: 'l' | 'r') => { const x = s === 'l' ? 1 : -1, p = r.at('pelvis'); arm(r, s, V(p.x + x * 0.235 * w, p.y + 0.095, p.z + 0.02), V(x, -0.1, -0.45)); r.hand(s, V(-x * 0.3, -0.6, 0.75), V(-x, -0.1, -0.3)); };
  add('hips', -1, 0.7, (r) => { onHip(r, 'l'); onHip(r, 'r'); });
  add('hip1', 1, 1.15, (r) => { onHip(r, 'l'); hang(r, 'r', female, 0.05); r.euler('Head', 0, -0.1, 0.05); });
  add('fold', 1, 0.9, (r, c) => {
    arm(r, 'l', V(-0.085 * w, c.y - 0.1, c.z + 0.235 + chest), V(1, -0.9, 0.2)); arm(r, 'r', V(0.08 * w, c.y - 0.05, c.z + 0.2 + chest), V(-1, -0.9, 0.2));
    r.hand('l', V(-0.9, 0.3, -0.45), V(0.35, 0, -1)); r.hand('r', V(0.85, 0.05, -0.75), V(-0.6, 0, -1));
  });
  add('clasp', -1, 0.6, (r) => { const p = r.at('pelvis'); arm(r, 'r', V(p.x - 0.035, p.y + 0.005, p.z + 0.2), V(-1, 0, -0.5)); arm(r, 'l', V(p.x + 0.045, p.y + 0.015, p.z + 0.225), V(1, 0, -0.5)); r.hand('r', V(0.75, -0.65, 0.05), V(0, 0, -1)); r.hand('l', V(-0.75, -0.65, 0), V(0, 0, -1)); });
  add('back', 1, 0.55, (r) => { const p = r.at('pelvis'); r.euler('spine_02', -0.05, 0, 0); arm(r, 'r', V(p.x - 0.05, p.y + 0.06, p.z - 0.17), V(-1, 0, -0.35)); arm(r, 'l', V(p.x + 0.05, p.y + 0.045, p.z - 0.2), V(1, 0, -0.35)); r.hand('r', V(0.8, -0.55, 0), V(0, 0, -1)); r.hand('l', V(-0.8, -0.55, 0), V(0, 0, -1)); });
  add('pocket', -1, 1, (r) => { const p = r.at('pelvis'); for (const [s, x] of SIDES) { arm(r, s, V(p.x + x * 0.205 * w, p.y + 0.0, p.z + 0.05), V(x * 0.9, 0, -1)); r.hand(s, V(-x * 0.16, -1, 0.02), V(-x, 0, -0.2)); } r.euler('spine_03', 0.05, 0, 0); });
  add('phone', 1, 0.9, (r, c) => {
    r.euler('neck_01', 0.2, 0, 0); r.euler('Head', 0.2, -0.06, 0); r.euler('spine_03', 0.05, 0, 0); arm(r, 'r', V(-0.075, c.y - 0.055, c.z + 0.31), V(-0.75, -1, -0.2)); r.hand('r', V(0.28, 0.75, 0.5), V(0.1, 0.45, -0.85));
    hang(r, 'l', female);
  });
  add('film', -1, 0.6, (r, c) => { const h = r.at('Head'); arm(r, 'r', V(-0.085, h.y - 0.08, h.z + 0.35), V(-0.8, -1, 0)); arm(r, 'l', V(0.09, h.y - 0.09, h.z + 0.34), V(0.8, -1, 0)); r.hand('r', V(0.45, 0.9, 0.1), V(0.15, 0, -1)); r.hand('l', V(-0.45, 0.9, 0.1), V(-0.15, 0, -1)); void c; });
  // phone at the ear: the right hand beside the head with the fingers up, the palm (the phone lies in it) towards the ear, the head leaning into it
  add('call', 1, 0.9, (r) => {
    r.euler('neck_01', 0.02, 0, -0.05); r.euler('Head', 0.02, 0, -0.1); const h = r.at('Head');
    arm(r, 'r', V(h.x - 0.145, h.y + 0.0, h.z + 0.055), V(-0.75, -1, 0.35)); r.hand('r', V(0.12, 1, -0.22), V(1, -0.1, 0.05)); hang(r, 'l', female);
  });
  if (talk) add('talk', -1, 0.9, () => { /* the library's own gestures over the calm legs */ }, talk);
  return out;
}

/** walks with another arm swing; the legs stay the library's, so feet keep matching the ground */
export function makeGaits(walk: THREE.AnimationClip, stances: THREE.AnimationClip[], scene: THREE.Object3D): THREE.AnimationClip[] {
  const from = (n: Stance) => stances.find((c) => c.name === STANCE + n), q = new THREE.Quaternion(), m = new THREE.Quaternion();
  const make = (n: Gait, f: (r: Rig) => void) => { const r = new Rig(walk, GAIT + n, scene); try { r.open(0.6); f(r); } finally { r.done(); } return r.clip; };
  /** scale the swing of a bone about its mean pose */
  const swing = (r: Rig, b: string, k: number) => {
    const t = r.track(b, 'quaternion'); if (!t) return; const v = t.values, s = [0, 0, 0, 0];
    for (let i = 0; i < v.length; i += 4) { const d = v[i] * v[0] + v[i + 1] * v[1] + v[i + 2] * v[2] + v[i + 3] * v[3] < 0 ? -1 : 1; for (let j = 0; j < 4; j++) s[j] += v[i + j] * d; }
    m.fromArray(s).normalize(); for (let i = 0; i < v.length; i += 4) { q.fromArray(v as any, i); if (k <= 1) q.slerp(m, 1 - k); else { const e = m.clone().slerp(q, 1); const inv = m.clone().invert().multiply(e); if (inv.w < 0) inv.set(-inv.x, -inv.y, -inv.z, -inv.w); const a = 2 * Math.acos(Math.min(1, inv.w)), l = Math.sqrt(1 - inv.w * inv.w); if (l > 1e-4) q.copy(m).multiply(new THREE.Quaternion().setFromAxisAngle(V(inv.x / l, inv.y / l, inv.z / l), a * k)); } q.toArray(v as any, i); }
  };
  /** hold an arm in the pose of a stance */
  const hold = (r: Rig, s: 'l' | 'r', c: THREE.AnimationClip | undefined) => {
    if (!c) return; for (const t of c.tracks) { const [b, prop] = t.name.split('.'); if (prop !== 'quaternion' || !b.endsWith('_' + s) || !/^(clavicle|upperarm|lowerarm|hand|index|middle|ring|pinky|thumb)_/.test(b)) continue; const own = r.track(b, 'quaternion'); if (!own) continue; for (let i = 0; i < own.values.length; i += 4) for (let k = 0; k < 4; k++) own.values[i + k] = t.values[k]; }
  };
  return [
    make('calm', (r) => { for (const s of ['l', 'r']) { swing(r, 'upperarm_' + s, 0.55); swing(r, 'lowerarm_' + s, 0.6); } }),
    make('swing', (r) => { for (const s of ['l', 'r']) { swing(r, 'upperarm_' + s, 1.25); swing(r, 'clavicle_' + s, 1.2); } swing(r, 'spine_02', 1.3); }),
    make('phone', (r) => { hold(r, 'r', from('phone')); swing(r, 'upperarm_l', 0.6); r.euler('neck_01', 0.2, 0, 0); r.euler('Head', 0.15, 0, 0); }),
    make('pocket', (r) => { hold(r, 'l', from('pocket')); hold(r, 'r', from('pocket')); }),
  ];
}

/** open the fists of any other clip (walk, run) */
export function openHands(c: THREE.AnimationClip, scene: THREE.Object3D, k: number): THREE.AnimationClip { const r = new Rig(c, c.name, scene); try { r.open(k); } finally { r.done(); } return r.clip; }
