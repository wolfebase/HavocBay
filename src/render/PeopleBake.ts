import * as THREE from 'three';
import { CharacterModel, MODELS, type Look } from '../entities/CharacterModel';
import { lap, pause, PED_CLOTHES, wholeClothes } from './PeopleCloth';
import { SPORT_CLIPS, SPORT_SEC, sportPose, type SportName } from './PeoplePoses';

/**
 * PeopleBake - turns the game's own characters (CharacterModel: man, woman) into something one instanced draw can show, for PeopleKit.ts.
 * Nothing is stored on disk: one man and one woman are loaded as usual, never shown, and read out once, a few milliseconds per frame:
 *  - their merged mesh (all hair styles, clothes, hats: a bit mask per person says which layers show), detail levels 1 and 2
 *  - an animation table: per clip and frame the matrix of every bone (half floats, the texture filter blends between two frames)
 *  - their shader: the very same code, but colours, layers, build, face and fabric come out of one row per person of the folk texture
 * So a crowd wears what CharacterLook / CharacterWear / Outfits make, also after those files change.
 */
/** shoot (once, also while moving) and dribble (standing, walking, running) are for ball games; ready and swing (once) for rackets; swim (y = the water) and lie (y = the bed, head to -z) keep their pose while moved; SportName: see PeoplePoses.ts */
export type Act = 'stand' | 'cheer' | 'clap' | 'sit' | 'sitTalk' | 'talk' | 'work' | 'kneel' | 'dance' | 'shoot' | 'dribble' | 'ready' | 'swing' | 'swim' | 'lie' | SportName;
export type ClipName = 'stand1' | 'stand2' | 'stand3' | 'walk' | 'stroll' | 'run' | 'dribbleWalk' | 'dribbleRun' | Exclude<Act, 'stand'>;
/** first column, frames, seconds, natural ground speed (m/s at the real size, 0 = on the spot) */
export interface FolkClip { at: number; n: number; sec: number; speed: number }
export interface FolkBody { female: boolean; table: THREE.DataTexture; geos: THREE.BufferGeometry[]; clips: Record<ClipName, FolkClip>; width: number; /** per column 3 places: what is held (right hand, y along a racket; horn, drum: the instrument), then left and right foot (sole, z = toes) or, rowing, both fists */ hand: Float32Array; lit: THREE.Material; depth: THREE.Material; dress(row: number, look: FolkLook): void; tris: number[] }

export const ROWS = 4096, COLS = 32, NPAL = 21;
const SOCK = 31; // the last column
const UNI = ['uStyl', 'uCol2', 'uBuild', 'uEyeC', 'uEyeP', 'uWear', 'uShoe', 'uFit', 'uMood'] as const;
/** a look, and if you like a scarf, with `legs: 'shorts'` long socks, or a team's kit (plain cloth, no belt; socks mean that too) */
export type FolkLook = Look & { socks?: THREE.ColorRepresentation; scarf?: THREE.ColorRepresentation; kit?: boolean };
const people = new Float32Array(ROWS * COLS * 4);
/** one row per person: 0..20 colours of the clothing zones, 21 layer mask, 22..30 the per-person values of CharacterLook */
export const folkTex = new THREE.DataTexture(people, COLS, ROWS, THREE.RGBAFormat, THREE.FloatType);
folkTex.magFilter = folkTex.minFilter = THREE.NearestFilter; folkTex.generateMipmaps = false; folkTex.needsUpdate = true;

// clip -> names in the library, best first; frames; speed key
const CLIPS: Record<ClipName, [string[], number]> = {
  stand1: [['Idle_St_restL', 'Idle_Loop'], 10], stand2: [['Idle_St_hip1', 'Idle_St_restR', 'Idle_Loop'], 10], stand3: [['Idle_St_fold', 'Idle_St_clasp', 'Idle_Loop'], 10],
  walk: [['Walk_Loop'], 24], stroll: [['Walk_St_calm', 'Walk_Loop'], 24], run: [['Jog_Fwd_Loop'], 20], cheer: [['Idle_St_restL', 'Idle_Loop'], 16], clap: [['Idle_St_restR', 'Idle_Loop'], 10],
  sit: [['Sitting_Idle_Loop'], 10], sitTalk: [['Sitting_Talking_Loop', 'Sitting_Idle_Loop'], 24], talk: [['Idle_St_talk', 'Idle_Talking_Loop', 'Idle_Loop'], 24], work: [['Interact', 'Idle_Loop'], 22], kneel: [['Fixing_Kneeling', 'Idle_Loop'], 36], dance: [['Dance_Loop', 'Idle_Loop'], 20],
  shoot: [['Idle_St_restL', 'Idle_Loop'], 12], dribble: [['Idle_St_restL', 'Idle_Loop'], 10], dribbleWalk: [['Walk_Loop'], 24], dribbleRun: [['Jog_Fwd_Loop'], 20],
  ready: [['Idle_St_restL', 'Idle_Loop'], 8], swing: [['Idle_St_restL', 'Idle_Loop'], 14], swim: [['Swim_Fwd_Loop', 'Idle_Loop'], 20], lie: [['Idle_St_restL', 'Idle_Loop'], 6], ...SPORT_CLIPS,
};
const OWN_SEC: Partial<Record<ClipName, number>> = { cheer: 1.1, clap: 0.62, shoot: 0.7, dribble: 0.507, ready: 1.4, swing: 0.75, ...SPORT_SEC };
export { bakeStat, lap, pause } from './PeopleCloth';

export async function bakeBody(female: boolean): Promise<FolkBody> {
  const def = female ? MODELS.woman : MODELS.man, m = await CharacterModel.create(def), a = m as any; // private parts are only read
  const whole = await CharacterModel.clothed(def.id); // the levels below have whole clothes already (else, on phones, only our copies get them)
  const mesh = a.lodMeshes[1] as THREE.SkinnedMesh, src = [a.lodMeshes[1], a.lodMeshes[2] ?? a.lodMeshes[1]] as THREE.SkinnedMesh[], bones = mesh.skeleton.bones, inv = mesh.skeleton.boneInverses, H = bones.length * 3;
  const geos: THREE.BufferGeometry[] = [], full = a.lodMeshes[0].geometry as THREE.BufferGeometry;
  for (const s of src) { // own copy: the original is shared by every character of the city
    const g = new THREE.BufferGeometry(), o = whole ? s.geometry : await wholeClothes(full, s.geometry, geos.length > 0, lap, pause);
    for (const [to, from] of [['position', 'position'], ['normal', 'normal'], ['uv', 'uv'], ['aAO', 'aAO'], ['aSlot', 'aSlot'], ['aLayer', 'aLayer'], ['aBone', 'skinIndex'], ['aBoneW', 'skinWeight']]) {
      const t = performance.now(), at = o.getAttribute(from) as THREE.BufferAttribute; if (!at?.array?.length) throw new Error(`no ${from}`);
      g.setAttribute(to, new THREE.BufferAttribute(to === 'aBone' ? Uint8Array.from(at.array) : at.array.slice(), at.itemSize, at.normalized)); lap('copy', t); await pause();
    }
    if (o.index) g.setIndex(new THREE.BufferAttribute(o.index.array.slice(), 1));
    const t = performance.now(); addScarf(g, bones, inv, geos.length === 0); lap('scarf', t); await pause();
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.4); geos.push(g);
  }
  // ---- animation table
  const names = Object.keys(CLIPS) as ClipName[]; let W = 0; const clips = {} as Record<ClipName, FolkClip>;
  for (const n of names) { clips[n] = { at: W, n: CLIPS[n][1], sec: 1, speed: 0 }; W += CLIPS[n][1] + 1; }
  const data = new Uint16Array(W * H * 4), by = a.clips as Map<string, THREE.AnimationClip>, mixer = m.mixer!, M = new THREE.Matrix4(), hand = new Float32Array(W * 48); let t0 = performance.now();
  const arms = new Arms(bones, inv);
  m.object.removeFromParent(); m.object.position.set(0, 0, 0); m.object.rotation.set(0, 0, 0);
  for (const n of names) {
    const clip = CLIPS[n][0].map((c) => by.get(c)).find((c) => !!c); if (!clip) throw new Error(`no clip for ${n}`);
    const c = clips[n]; c.sec = OWN_SEC[n] ?? clip.duration; if (n === 'walk' || n === 'stroll' || n === 'dribbleWalk' || n === 'horn' || n === 'drum') c.speed = def.walkSpeed; else if (n === 'run' || n === 'dribbleRun') c.speed = def.runSpeed;
    mixer.stopAllAction(); const act = mixer.clipAction(clip); act.reset(); act.setLoop(THREE.LoopRepeat, Infinity); act.setEffectiveWeight(1); act.setEffectiveTimeScale(1); act.play();
    lap('clip start', t0); await pause(); t0 = performance.now();
    for (let f = 0; f <= c.n; f++) {
      const k = (f % c.n) / c.n; arms.back(); mixer.setTime(k * clip.duration * 0.9999); m.object.updateMatrixWorld(true); arms.keep(); sportPose(n, arms, k);
      const lift = n === 'cheer' ? arms.cheer(k) : n === 'clap' ? arms.clap(k) : n === 'shoot' ? arms.shoot(k) : n.startsWith('dribble') ? arms.dribble(k) : n === 'ready' ? arms.ready(k) : n === 'swing' ? arms.swing(k) : n === 'swim' ? SWIM_Y : 0;
      (arms.held ?? arms.grip()).toArray(hand, (c.at + f) * 48); arms.side('l').toArray(hand, (c.at + f) * 48 + 16); arms.side('r').toArray(hand, (c.at + f) * 48 + 32);
      for (let b = 0; b < bones.length; b++) {
        const e = M.multiplyMatrices(bones[b].matrixWorld, inv[b]).multiply(mesh.bindMatrix).elements; if (n === 'lie') M.premultiply(LIE);
        for (let r = 0; r < 3; r++) for (let q = 0; q < 4; q++) data[((b * 3 + r) * W + c.at + f) * 4 + q] = THREE.DataUtils.toHalfFloat(e[q * 4 + r] + (r === 1 && q === 3 ? lift : 0));
      }
      lap('poses', t0); if (performance.now() - t0 > 2) { await pause(); t0 = performance.now(); }
    }
  }
  arms.back(); mixer.stopAllAction();
  const table = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  table.magFilter = table.minFilter = THREE.LinearFilter; table.generateMipmaps = false; table.needsUpdate = true;
  // ---- the characters' own materials, told to read the folk texture
  const base = mesh.material as THREE.MeshStandardMaterial, dep = mesh.customDepthMaterial as THREE.MeshDepthMaterial;
  const lit = new THREE.MeshStandardMaterial({ map: base.map, roughness: base.roughness, metalness: 0, side: THREE.DoubleSide }), depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  lit.onBeforeCompile = (sh, r) => { base.onBeforeCompile(sh, r); perPerson(sh, table, H); };
  depth.onBeforeCompile = (sh, r) => { dep.onBeforeCompile(sh, r); perPerson(sh, table, H); };
  lit.customProgramCacheKey = () => 'folk-lit'; depth.customProgramCacheKey = () => 'folk-depth';
  lit.userData.keep = depth.userData.keep = true;
  const copy = (row: number) => {
    const o = row * COLS * 4, pal = a.pal as THREE.Vector4[], mask = a.layersU.value | 0;
    for (let i = 0; i < NPAL; i++) pal[i].toArray(people, o + i * 4);
    people[o + NPAL * 4] = mask & 0xffff; people[o + NPAL * 4 + 1] = (mask >>> 16) & 0xffff;
    if (a.person) UNI.forEach((u, i) => (a.person[u].value as THREE.Vector4).toArray(people, o + (NPAL + 1 + i) * 4));
    folkTex.addUpdateRange(o, COLS * 4); folkTex.needsUpdate = true;
  };
  return { female, table, geos, clips, width: W, hand, lit, depth, tris: geos.map((g) => (g.index?.count ?? 0) / 3),
    dress(row, look) {
      m.applyLook(look); copy(row);
      people[(row * COLS + SOCK) * 4] = look.socks != null ? 0.47 : 0; // where the socks end, below the knee
      const hem = (row * COLS + NPAL + 1 + UNI.indexOf('uWear')) * 4 + 2; if (!PED_CLOTHES && people[hem] > 0) people[hem] -= 0.007; // skin starts just inside the sleeve
      if (look.kit || look.socks != null) { // plain cloth, waistband like the shorts
        const o = row * COLS * 4; people.copyWithin(o + 13 * 4, o + 2 * 4, o + 2 * 4 + 4); people[o + (NPAL + 1) * 4] = people[o + (NPAL + 1) * 4 + 1] = 0;
      }
      if (look.socks != null) { const c = new THREE.Color(look.socks); people.set([c.r, c.g, c.b, 0], (row * COLS + 6) * 4); } // the bare lower leg (SLOT.legB) in cloth
      if (look.scarf != null) { const c = new THREE.Color(look.scarf), o = row * COLS * 4; people.set([c.r, c.g, c.b, 0], o + SCARF_SLOT * 4); people[o + NPAL * 4 + 1] = (people[o + NPAL * 4 + 1] | 0) | (1 << (SCARF_LAYER - 16)); }
    } };
}

/** all 31 layers are taken: the scarf shares the one of the bow tie, which it covers, and its colour slot (LAYER_ID.Bow, SLOT.acc) */
const SCARF_LAYER = 24, SCARF_SLOT = 15;
/** a ring round the neck and two ends down the chest, added to our own copy of the body (bind pose, metres) */
function addScarf(g: THREE.BufferGeometry, bones: THREE.Bone[], inv: THREE.Matrix4[], fine: boolean) {
  const bone = (n: string) => bones.findIndex((b) => b.name === n), nk = bone('neck_01'), sp = bone('spine_03'); if (nk < 0 || sp < 0) return;
  const c = new THREE.Vector3().setFromMatrixPosition(inv[nk].clone().invert()), P = g.attributes.position as THREE.BufferAttribute, SL = g.attributes.aSlot as THREE.BufferAttribute;
  const front = (y: number) => { let z = c.z + 0.07; for (let i = 0; i < P.count; i++) if (Math.abs(SL.getX(i) - 1) < 0.1 && Math.abs(P.getX(i)) < 0.15 && Math.abs(P.getY(i) - y) < 0.09) z = Math.max(z, P.getZ(i)); return z + 0.03; };
  const ring = new THREE.TorusGeometry(0.088, 0.034, fine ? 6 : 4, fine ? 14 : 8); ring.rotateX(Math.PI / 2 + 0.22); ring.scale(1, 1.25, 1.08); ring.translate(c.x, c.y + 0.02, c.z + 0.012);
  const pos = [...ring.attributes.position.array], nor = [...ring.attributes.normal.array], ix = [...ring.index!.array], ringN = pos.length / 3, N = 4;
  for (const s of [-1, 1]) for (let j = 0; j <= N; j++) {
    const y = c.y - 0.02 - (j / N) * (s < 0 ? 0.34 : 0.27), z = front(y), x = c.x + s * (0.035 + 0.02 * j / N), a = pos.length / 3; pos.push(x - 0.04, y, z, x + 0.04, y, z); nor.push(-0.2, 0, 0.98, 0.2, 0, 0.98);
    if (j < N) ix.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const n0 = P.count, n = pos.length / 3, fill: Record<string, (at: THREE.BufferAttribute, i: number, k: number) => void> = {
    position: (at, i, k) => at.setXYZ(i, pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]), normal: (at, i, k) => at.setXYZ(i, nor[k * 3], nor[k * 3 + 1], nor[k * 3 + 2]), uv: (at, i) => at.setXY(i, 0, 0), aAO: (at, i) => at.setX(i, 1),
    aSlot: (at, i) => at.setX(i, SCARF_SLOT), aLayer: (at, i) => at.setX(i, SCARF_LAYER), aBone: (at, i, k) => at.setXYZW(i, sp, k < ringN ? nk : sp, 0, 0), aBoneW: (at, i, k) => at.setXYZW(i, k < ringN ? 0.5 : 1, k < ringN ? 0.5 : 0, 0, 0),
  };
  for (const name in fill) {
    const o = g.attributes[name] as THREE.BufferAttribute, arr = new (o.array.constructor as any)((n0 + n) * o.itemSize); arr.set(o.array);
    const at = new THREE.BufferAttribute(arr, o.itemSize, o.normalized); for (let k = 0; k < n; k++) fill[name](at, n0 + k, k); g.setAttribute(name, at);
  }
  const old = g.index!.array, idx = new (n0 + n > 65535 ? Uint32Array : old.constructor as any)(old.length + ix.length); idx.set(old); for (let k = 0; k < ix.length; k++) idx[old.length + k] = ix[k] + n0;
  g.setIndex(new THREE.BufferAttribute(idx, 1)); ring.dispose();
}

const ANIM = (H: number) => `
attribute vec4 aBone; attribute vec4 aBoneW; attribute vec4 aAnim; uniform highp sampler2D uFkTab; uniform highp sampler2D uFolk; flat varying int vFkRow;
vec4 fk0, fk1, fk2;
void fkAdd(float bone, float u, float w) { float r = (bone * 3.0 + 0.5) / ${H}.0; fk0 += textureLod(uFkTab, vec2(u, r), 0.0) * w; fk1 += textureLod(uFkTab, vec2(u, r + 1.0 / ${H}.0), 0.0) * w; fk2 += textureLod(uFkTab, vec2(u, r + 2.0 / ${H}.0), 0.0) * w; }
void fkAll(float u, float k) { if (k < 0.002) return; fkAdd(aBone.x, u, aBoneW.x * k); if (aBoneW.y > 0.01) fkAdd(aBone.y, u, aBoneW.y * k); if (aBoneW.z > 0.01) fkAdd(aBone.z, u, aBoneW.z * k); if (aBoneW.w > 0.01) fkAdd(aBone.w, u, aBoneW.w * k); }
`;
/** per-character uniforms -> plain variables filled from the person's row of the folk texture */
function perPerson(sh: { uniforms: Record<string, any>; vertexShader: string; fragmentShader: string }, table: THREE.Texture, H: number) {
  sh.uniforms.uFkTab = { value: table }; sh.uniforms.uFolk = { value: folkTex };
  const swap = (s: string, row: string) => {
    let fill = '';
    s = s.replace(/uniform\s+vec4\s+uPal\[\d+\];/g, '').replace(/uPal\[([^\]]+)\]/g, (_, i) => `texelFetch(uFolk, ivec2(${i}, ${row}), 0)`);
    const take = (n: string, col: number) => { const re = new RegExp(`uniform\\s+vec4\\s+${n}\\s*;`, 'g'); if (re.test(s)) { s = s.replace(re, `vec4 ${n};`); fill += `${n} = texelFetch(uFolk, ivec2(${col}, ${row}), 0);\n`; } };
    UNI.forEach((n, i) => take(n, NPAL + 1 + i)); take('uSkin', 0); take('uShirt', 1);
    if (/uniform\s+int\s+uLayers;/.test(s)) { s = s.replace(/uniform\s+int\s+uLayers;/g, 'int uLayers;'); fill += `{ vec2 lm = texelFetch(uFolk, ivec2(${NPAL}, ${row}), 0).xy; uLayers = int(lm.x + 0.5) | (int(lm.y + 0.5) << 16); }\n`; }
    return { s, fill };
  };
  const v = swap(sh.vertexShader, 'vFkRow'), f = swap(sh.fragmentShader, 'vFkRow');
  sh.vertexShader = ANIM(H) + v.s.replace('void main() {', `void main() {\nvFkRow = int(aAnim.w + 0.5);\n${v.fill}fk0 = fk1 = fk2 = vec4(0.0); fkAll(aAnim.x, aAnim.z); fkAll(aAnim.y, 1.0 - aAnim.z);\n`)
    .replace('#include <skinnormal_vertex>', 'objectNormal = vec3(dot(fk0.xyz, objectNormal), dot(fk1.xyz, objectNormal), dot(fk2.xyz, objectNormal));')
    .replace('#include <skinning_vertex>', '{ vec4 fkP = vec4(transformed, 1.0); transformed = vec3(dot(fk0, fkP), dot(fk1, fkP), dot(fk2, fkP)); }');
  f.s = f.s.replace('hbGlow = step(19.5, slot);', `$& { float sock = texelFetch(uFolk, ivec2(${SOCK}, vFkRow), 0).x; if (sock > 0.0 && slot > 5.5 && slot < 6.5) { if (py > uWear.y) discard; if (py > sock) { diffuseColor.rgb = uSkin.rgb * 0.92; hbRough = 0.62; hbBump = 0.0; } } }`);
  sh.fragmentShader = `uniform highp sampler2D uFolk; flat varying int vFkRow;\n${f.s.replace('void main() {', `void main() {\n${f.fill}`)}`;
}

/** on the back, feet at the origin; the swimmer's back at the water */
const LIE = new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 0.24, 0.9), SWIM_Y = -1.1;
/** cheering and clapping: the library has neither, so the arms of a calm stance are posed here (two-bone reach) */
export class Arms {
  private b = new Map<string, THREE.Object3D>();
  private kept: [THREE.Object3D, THREE.Quaternion, THREE.Vector3][] = []; private rest = new Map<string, THREE.Matrix4>();
  /** set by a pose, for this frame only */ held: THREE.Matrix4 | null = null; pair: 'feet' | 'hands' = 'feet';
  constructor(bones: THREE.Bone[], inv: THREE.Matrix4[]) { bones.forEach((o, i) => { this.b.set(o.name, o); this.rest.set(o.name, inv[i]); }); }
  /** the mixer only writes what changed since its last frame: a pose is taken back before the next one */
  keep() { this.kept = [...this.b.values()].map((o) => [o, o.quaternion.clone(), o.position.clone()]); this.held = null; this.pair = 'feet'; }
  back() { for (const [o, q, p] of this.kept) { o.quaternion.copy(q); o.position.copy(p); } this.kept.length = 0; }
  place(n: string, w: THREE.Vector3) { const o = this.b.get(n)!; o.position.copy(o.parent!.worldToLocal(w.clone())); o.updateMatrixWorld(true); }
  /** ankle to `to`, knee towards pole; the foot turned to yaw and tipped by pitch (+ = toes down) */
  leg(s: 'l' | 'r', to: THREE.Vector3, pole: THREE.Vector3, yaw = 0, pitch = 0) {
    this.limb('thigh_' + s, 'calf_' + s, 'foot_' + s, to, pole); const R = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    for (const n of ['foot_' + s, 'ball_' + s]) { const o = this.b.get(n); if (!o) continue; const bind = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(this.rest.get(n)!.clone().invert())); o.quaternion.copy(o.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(R).multiply(bind)); o.updateMatrixWorld(true); }
  }
  /** left or right sole under the ankle (z = toes), or the fist */
  side(s: 'l' | 'r'): THREE.Matrix4 {
    if (this.pair === 'hands') return new THREE.Matrix4().setPosition(this.at('hand_' + s).lerp(this.at('middle_01_' + s), 0.9));
    const n = 'foot_' + s, i = this.rest.get(n)!, p = new THREE.Vector3().setFromMatrixPosition(i.clone().invert()), m = this.b.get(n)!.matrixWorld.clone().multiply(i).multiply(new THREE.Matrix4().makeTranslation(p.x, 0, p.z));
    return new THREE.Matrix4().extractRotation(m).setPosition(new THREE.Vector3().setFromMatrixPosition(m));
  }
  at(n: string) { return this.b.get(n)!.getWorldPosition(new THREE.Vector3()); }
  turn(n: string, r: THREE.Quaternion) {
    const o = this.b.get(n)!, w = o.parent!.getWorldQuaternion(new THREE.Quaternion()); o.quaternion.premultiply(w.clone().invert().multiply(r).multiply(w)); o.updateMatrixWorld(true);
  }
  reach(s: 'l' | 'r', to: THREE.Vector3, pole: THREE.Vector3) { this.limb('upperarm_' + s, 'lowerarm_' + s, 'hand_' + s, to, pole); }
  private limb(a: string, b: string, c: string, to: THREE.Vector3, pole: THREE.Vector3) {
    const A = this.at(a), B = this.at(b), C = this.at(c), l1 = A.distanceTo(B), l2 = B.distanceTo(C), dir = to.clone().sub(A), d = Math.min(dir.length(), (l1 + l2) * 0.99); dir.normalize();
    const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - x * x)), side = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize(), mid = A.clone().addScaledVector(dir, x).addScaledVector(side, h);
    this.turn(a, new THREE.Quaternion().setFromUnitVectors(B.sub(A).normalize(), mid.sub(A).normalize()));
    const B2 = this.at(b), C2 = this.at(c); this.turn(b, new THREE.Quaternion().setFromUnitVectors(C2.sub(B2).normalize(), A.clone().addScaledVector(dir, d).sub(B2).normalize()));
  }
  /** fingers along `fingers`, palm towards `palm` */
  hand(s: 'l' | 'r', fingers: THREE.Vector3, palm: THREE.Vector3) {
    const h = this.at('hand_' + s), f = this.at('middle_01_' + s).sub(h).normalize(), across = this.at('index_01_' + s).sub(this.at('pinky_01_' + s)).normalize(), n = new THREE.Vector3().crossVectors(f, across).multiplyScalar(s === 'l' ? 1 : -1).normalize();
    const basis = (y: THREE.Vector3, z0: THREE.Vector3) => { const z = z0.clone().addScaledVector(y, -z0.dot(y)).normalize(); return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z)); };
    this.turn('hand_' + s, basis(fingers.clone().normalize(), palm).multiply(basis(f, n).invert()));
  }
  /** both hands up, pumping, with a small hop; returns the lift of the whole body */
  cheer(k: number): number {
    const p = Math.sin(k * Math.PI * 2);
    for (const [s, x] of [['l', 1], ['r', -1]] as const) { const o = this.at('upperarm_' + s), q = Math.sin(k * Math.PI * 2 + (x > 0 ? 0 : 0.7)); this.reach(s, new THREE.Vector3(o.x + x * (0.14 + 0.05 * q), o.y + 0.4 + 0.08 * q, o.z + 0.1), new THREE.Vector3(x, 0, 0.35)); this.hand(s, new THREE.Vector3(x * 0.15, 1, 0.1), new THREE.Vector3(-x * 0.3, 0, 1)); }
    return Math.max(0, p) * 0.06;
  }
  /** a jump shot, played once: from the chest up over the head, a short hold, then half way down */
  shoot(k: number): number {
    const S = THREE.MathUtils.smoothstep, up = S(k, 0, 0.3), down = S(k, 0.65, 1);
    for (const [s, x] of [['l', 1], ['r', -1]] as const) { const o = this.at('upperarm_' + s); this.reach(s, new THREE.Vector3(x * (0.13 + 0.05 * down), o.y - 0.1 + up * 0.56 - down * 0.65, o.z + 0.3 - up * 0.1 + down * 0.1), new THREE.Vector3(x * 0.6, -1, 0.3)); this.hand(s, new THREE.Vector3(0, 1 - down * 0.6, 0.1 + 0.9 * S(k, 0.3, 0.5)), new THREE.Vector3(-x * 0.4, -0.2, 1)); }
    return 0;
  }
  /** the right hand on a bouncing ball, 0.46 m ahead and 0.27 m to the side of the feet */
  dribble(k: number): number {
    const c = this.at('spine_03'); this.reach('r', new THREE.Vector3(-0.27, c.y - 0.27 + 0.05 * Math.cos(k * Math.PI * 4), 0.4), new THREE.Vector3(-0.8, -0.3, -0.6)); this.hand('r', new THREE.Vector3(0, -0.1, 1), new THREE.Vector3(0, -1, 0));
    return 0;
  }
  /** a racket held in front of the belly with both hands, swaying a little */
  ready(k: number): number {
    const c = this.at('spine_03'), q = 0.02 * Math.sin(k * Math.PI * 2);
    this.reach('r', new THREE.Vector3(-0.07 + q, c.y - 0.27, 0.36), new THREE.Vector3(-0.8, -1, -0.3)); this.hand('r', new THREE.Vector3(0.45, 0.35, 0.8), new THREE.Vector3(1, 0, -0.3));
    this.reach('l', new THREE.Vector3(0.08 + q, c.y - 0.17, 0.42), new THREE.Vector3(0.8, -1, -0.3)); this.hand('l', new THREE.Vector3(-0.3, 0.3, 0.9), new THREE.Vector3(-1, 0, 0));
    return 0;
  }
  /** a forehand, played once: back, through the ball at a third of the way, over to the left shoulder, back in front */
  swing(k: number): number {
    const S = THREE.MathUtils.smoothstep, back = S(k, 0, 0.18), hit = S(k, 0.18, 0.36), over = S(k, 0.34, 0.6), home = S(k, 0.72, 1), y = this.at('spine_03').y;
    this.turn('spine_02', new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (-0.75 * back + 0.85 * hit + 0.45 * over) * (1 - home)));
    const p = new THREE.Vector3(-0.07, y - 0.27, 0.36).lerp(new THREE.Vector3(-0.6, y - 0.2, -0.2), back).lerp(new THREE.Vector3(-0.42, y - 0.18, 0.46), hit).lerp(new THREE.Vector3(0.22, y + 0.2, 0.3), over).lerp(new THREE.Vector3(-0.07, y - 0.27, 0.36), home);
    const f = new THREE.Vector3(0.45, 0.35, 0.8).lerp(new THREE.Vector3(-0.8, 0.25, -0.6), back).lerp(new THREE.Vector3(-0.75, 0.05, 0.65), hit).lerp(new THREE.Vector3(0.6, 0.7, -0.2), over).lerp(new THREE.Vector3(0.45, 0.35, 0.8), home);
    this.reach('r', p, new THREE.Vector3(-0.8, -1, -0.4)); this.hand('r', f, new THREE.Vector3(0.7, 0.1, 0.7));
    this.reach('l', new THREE.Vector3(0.3 - 0.15 * over, y - 0.15, 0.32), new THREE.Vector3(0.8, -1, -0.2));
    return 0;
  }
  /** what the right hand holds: origin in the fist, y along a racket or stick, z along the fingers */
  grip(): THREE.Matrix4 {
    const h = this.at('hand_r'), m = this.at('middle_01_r'), f = m.clone().sub(h).normalize(), up = this.at('index_01_r').sub(this.at('pinky_01_r')).normalize(), y = up.multiplyScalar(0.5).addScaledVector(f, 0.85).normalize(), x = new THREE.Vector3().crossVectors(y, f).normalize();
    return new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)).setPosition(h.lerp(m, 0.9));
  }
  clap(k: number): number {
    const c = this.at('spine_03'), open = Math.pow(0.5 - 0.5 * Math.cos(k * Math.PI * 2), 0.8);
    for (const [s, x] of [['l', 1], ['r', -1]] as const) { this.reach(s, new THREE.Vector3(c.x + x * (0.035 + 0.13 * open), c.y + 0.02 + (x > 0 ? 0 : 0.02), c.z + 0.34), new THREE.Vector3(x * 0.8, -1, -0.2)); this.hand(s, new THREE.Vector3(-x * 0.1, 0.75, 0.7), new THREE.Vector3(-x, 0, 0)); }
    return 0;
  }
}
