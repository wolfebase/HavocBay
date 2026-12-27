import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fitHair } from './HairFit';
import { smoothShoulder } from './ShoulderFit';
import { closeNeck, clothe, lap, pause, PED_CLOTHES, smoothNeck, tuckArm } from '../render/PeopleCloth';
import { Assets } from '../render/Assets';
import { BLOCK, HALF, PITCH, SLAB } from '../world/Layout';
import { bindBounds, body, done, keepSlim } from './CharacterBirth';
import { makeGaits, makeSeated, makeStances, openHands, SEATED, SEAT_STEP, SEAT_STEPS, STANCE, GAIT, type Gait, type Stance } from './CharacterPose';
import { hairShell } from './HairShell';
import { makeWear, STREET, streetLook, WEAR_LAYER, WEAR_SLOT } from './CharacterWear';
import { crewNeck, lowCollar, evenLegs, slimNeck, armedCrouch, HERO_PEOPLE, dressPerson, personShader, personUniforms, relaxIdle, shapeBody, slimLegs, smoothRims, straightHem, tuckSkin, turnOutwards, type PersonU } from './CharacterLook';

/** Semantic clip keys -> actual clip names are resolved per model via ModelDef.clips. */
export type ClipKey = 'idle' | 'walk' | 'run' | 'sprint' | 'jump' | 'fall' | 'die' | 'drive' | 'shoot' | 'aim' | 'sit' | 'punch' | 'hit' | 'dance'
  | 'crouch' | 'crouchWalk' | 'roll' | 'reload' | 'cross' | 'hitHead';

export interface ModelDef {
  id: string;
  url: string;
  /** standing height in metres after scaling */
  height: number;
  /** yaw added so that the model faces local +Z (the game's forward) */
  yawOffset: number;
  clips: Partial<Record<ClipKey, string>>;
  /** natural ground speed (m/s) of the walk / run clips at the scaled size, for feet-sliding avoidance */
  walkSpeed: number;
  runSpeed: number;
  /** natural ground speed of the 'sprint' clip (defaults to runSpeed) */
  sprintSpeed?: number;
  /** ground speed (m/s) above which locomote() switches walk -> run / run -> sprint (defaults 2.6 / none) */
  jogFrom?: number;
  sprintFrom?: number;
  /** whether setTint() gives sensible results (untextured / plain-colour models) */
  tintable: boolean;
  /** separate GLB holding the clips (shared skeleton, bones matched by name) */
  animUrl?: string;
  /** model has clothing zones / layers (Quaternius UBC build) -> applyLook() works */
  zoned?: boolean;
  /** extra height of the pelvis above the ground in the lying (die) pose, metres (so bodies don't sink) */
  lieLift?: number;
}

const UBC = 'assets/characters/quaternius-ubc/';
const UAL = 'assets/characters/quaternius-ual/ual_ue.glb';
// Quaternius Universal Animation Library clip names (verified with tools/check-character.mjs).
const ARMED = '_Armed';
const ualClips: ModelDef['clips'] = {
  idle: 'Idle_Loop', walk: 'Walk_Loop', run: 'Jog_Fwd_Loop', sprint: 'Sprint_Loop', jump: 'Jump_Loop', fall: 'Jump_Loop',
  die: 'Death01', drive: 'Driving_Loop', shoot: 'Pistol_Shoot', aim: 'Pistol_Idle_Loop', sit: 'Sitting_Idle_Loop', punch: 'Punch_Jab', hit: 'Hit_Chest', dance: 'Dance_Loop',
  crouch: 'Crouch_Idle_Loop', crouchWalk: 'Crouch_Fwd_Loop', roll: 'Roll', reload: 'Pistol_Reload', cross: 'Punch_Cross', hitHead: 'Hit_Head',
};

const KENNEY = 'assets/characters/kenney-mini-characters/';
const kenneyClips: ModelDef['clips'] = { idle: 'idle', walk: 'walk', run: 'sprint', jump: 'jump', fall: 'fall', die: 'die', drive: 'drive', shoot: 'holding-right-shoot', sit: 'sit' };

export const MODELS: Record<string, ModelDef> = {
  // Quaternius Universal Base Characters (CC0): realistic proportions, UE skeleton. Faces +Z natively (verified: eye mesh at +Z of head
  // centre), bind bbox height 1.82 m (man) / 1.77 m (woman) measured on the body mesh only. Clip ground speeds measured with
  // tools/check-character.mjs from foot excursion / stance time: Walk_Loop 0.81, Jog_Fwd_Loop 2.46, Sprint_Loop 3.99 m/s @1.81 m.
  man: { id: 'man', url: UBC + 'man.glb', animUrl: UAL, height: 1.81, yawOffset: 0, clips: ualClips, walkSpeed: HERO_PEOPLE ? 1.03 : 0.85, runSpeed: HERO_PEOPLE ? 4.1 : 2.5, sprintSpeed: HERO_PEOPLE ? 6.6 : 4.0, jogFrom: 1.5, sprintFrom: 5.0, tintable: false, zoned: true, lieLift: 0.05 },
  woman: { id: 'woman', url: UBC + 'woman.glb', animUrl: UAL, height: 1.7, yawOffset: 0, clips: ualClips, walkSpeed: HERO_PEOPLE ? 0.97 : 0.83, runSpeed: HERO_PEOPLE ? 3.9 : 2.4, sprintSpeed: HERO_PEOPLE ? 6.3 : 3.9, jogFrom: 1.5, sprintFrom: 5.0, tintable: false, zoned: true, lieLift: 0.05 },
  // legacy models (no longer used for pedestrians / player)
  // Verified: Soldier.glb faces -Z in bind pose (toe z < foot z), height 1.83 m. Mixamo rig, scale 0.01 baked on root.
  soldier: { id: 'soldier', url: 'assets/characters/threejs/Soldier.glb', height: 1.83, yawOffset: Math.PI, clips: { idle: 'Idle', walk: 'Walk', run: 'Run' }, walkSpeed: 1.5, runSpeed: 4.4, tintable: true },
  // Xbot faces +Z, height 1.81 m.
  xbot: { id: 'xbot', url: 'assets/characters/threejs/Xbot.glb', height: 1.81, yawOffset: 0, clips: { idle: 'idle', walk: 'walk', run: 'run', sit: 'sneak_pose' }, walkSpeed: 1.4, runSpeed: 4.2, tintable: true },
};
for (const n of ['male-a', 'male-b', 'male-c', 'male-d', 'male-e', 'male-f', 'male-g', 'female-a', 'female-b', 'female-c', 'female-d', 'female-e', 'female-f']) {
  // Kenney minis (chibi, ~0.67 u tall, face +Z, shared rig) - kept only for backwards compatibility; not spawned any more.
  MODELS['k-' + n] = { id: 'k-' + n, url: `${KENNEY}character-${n}.glb`, height: 1.75, yawOffset: 0, clips: kenneyClips, walkSpeed: 1.45, runSpeed: 4.0, tintable: false };
}

// ---------------------------------------------------------------------------------------------------------------- looks
export type Sleeves = 'none' | 'short' | 'long';
export type Legs = 'long' | 'shorts';
/** Clothing / appearance of a zoned model. Colours are anything THREE.Color accepts. null shoes = bare feet. */
export interface Look {
  skin: THREE.ColorRepresentation;
  /** one of Hair_Buns, Hair_Buzzed, Hair_BuzzedFemale, Hair_Long, Hair_SimpleParted or null (bald) */
  hair: string | null;
  hairColor: THREE.ColorRepresentation;
  beard?: boolean;
  top: THREE.ColorRepresentation;
  bottom: THREE.ColorRepresentation;
  shoes: THREE.ColorRepresentation | null;
  sleeves: Sleeves;
  legs: Legs;
  /** a dress colours torso+hips+upper legs with `top` and leaves the lower legs bare */
  dress?: boolean;
  /** jacket / hoodie / suit coat shell over torso + arms */
  jacket?: THREE.ColorRepresentation | null;
  hat?: 'cap' | 'beanie' | 'hardhat' | 'chef' | 'sun' | null;
  hatColor?: THREE.ColorRepresentation;
  shades?: boolean;
  /** face covering: bandana (nose + mouth) or ski mask (whole head, eye slot) */
  face?: 'bandana' | 'mask' | null;
  /** colour of bandana / mask / tie / bow tie */
  accColor?: THREE.ColorRepresentation;
  tie?: 'tie' | 'bow' | null;
  /** shirt V inset on the jacket front (uses `top` colour) */
  shirt?: boolean;
  /** bunched hood behind the neck (uses the jacket colour) */
  hood?: boolean;
  /** jacket sleeve colour (default = jacket colour) and reflective band colour (default = jacket colour) */
  sleeveColor?: THREE.ColorRepresentation;
  bandColor?: THREE.ColorRepresentation;
  /** skirt length in metres from the waist (0.3 mini .. 0.55 below the knee); a `dress` gets one by itself. `tight` = pencil cut */
  skirt?: number;
  tight?: boolean;
  /** the jacket goes on down to the knee */
  coat?: boolean;
  bag?: 'bag' | 'pack' | null;
  bagColor?: THREE.ColorRepresentation;
  /** hair volume 0..1 */
  volume?: number;
  /** a passer-by: gets patterns under an open jacket, body shapes and hair volume */
  street?: boolean;
  /** keeps the hard look (crews, guards) */
  grim?: boolean;
}

/** layer ids baked into the merged geometry (bit index into the per-instance visibility mask); 0 = always drawn */
const LAYER_ID: Record<string, number> = { Hair_Buns: 1, Hair_Buzzed: 2, Hair_BuzzedFemale: 3, Hair_Long: 4, Hair_SimpleParted: 5, Hair_Beard: 6, Jacket: 7, Cap: 8, Beanie: 9, Shades: 10,
  // clothing shells (c_*) vs the bare-skin body faces (z_*) underneath: exactly one of each pair is drawn
  bare_armA: 11, cloth_armA: 12, bare_armB: 13, cloth_armB: 14, bare_legB: 15, cloth_legB: 16, cloth_torso: 17, Hardhat: 18, Chef: 19, Bandana: 20, Mask: 21, Shirt: 22, Tie: 23, Bow: 24, Hood: 25, Shoes: 26, ...WEAR_LAYER };
/** palette slots: one colour per clothing zone, picked per vertex in the shader */
const SLOT: Record<string, number> = { skin: 0, torso: 1, hips: 2, armA: 3, armB: 4, legA: 5, legB: 6, feet: 7, hair: 8, eyes: 9, jacket: 10, hat: 11, shades: 12, belt: 13, sole: 14, acc: 15, jacketB: 16, refl: 17, ...WEAR_SLOT };
const NSLOT = 21;

export const SKIN_TONES = [0xf6e8dd, 0xe9d0bb, 0xd6b394, 0xbd9473, 0x93694d, 0x684836, 0x4a3326];
const HAIR_COLORS = [0x15110f, 0x2a1b12, 0x4a2f1c, 0x6a4326, 0x8c5a2b, 0xb8863f, 0xd8b66a, 0x8a3a1c, 0x8d8d8d, 0xdcdcdc];
const TOPS = [0xe9e9ea, 0x2f4a6d, 0x8a2f2f, 0x2e6b4a, 0xd9b24a, 0x3a3a40, 0xc9c0b0, 0x6b4fa0, 0xe07a3a, 0x4aa3b8, 0xb85a7a, 0x20242b, 0x7f8c4a, 0xf1e3c4];
const BOTTOMS = [0x232b3a, 0x1b1f27, 0x2f3b52, 0x7d7258, 0x141416, 0x48494d, 0xb9b4a6, 0x4a3d2e, 0x3d4733, 0x2a2a2e];
const SHOES = [0xeeeeee, 0x15151a, 0x4a3426, 0xa83232, 0x2a3a5a, 0x8a8a8a];
const BEACH = [0xff7a59, 0x35c1c9, 0xffd23f, 0xf15bb5, 0x7ad37a, 0xffffff];
const SUITS = [0x1a1c22, 0x2a2f3a, 0x3b3f48, 0x20283a];

export type LookKind = 'casual' | 'business' | 'beach' | 'worker' | 'gang' | 'police';

const pick = <T,>(a: readonly T[], r: () => number): T => a[Math.floor(r() * a.length) % a.length];

/** Random appearance for a pedestrian / NPC archetype. `rng` returns 0..1 (default Math.random). */
export function randomLook(kind: LookKind, female: boolean, rng: () => number = Math.random): Look {
  if (STREET && kind !== 'police') return streetLook(kind, female, rng);
  const skin = pick(SKIN_TONES, rng);
  const hairColor = pick(HAIR_COLORS, rng);
  const hairs = female ? ['Hair_Buns', 'Hair_Long', 'Hair_BuzzedFemale', 'Hair_SimpleParted', 'Hair_Long', 'Hair_Buns', 'Hair_Buzzed'] : ['Hair_Buzzed', 'Hair_SimpleParted', 'Hair_Long', 'Hair_Buzzed', 'Hair_SimpleParted', 'Hair_Buns', 'Hair_BuzzedFemale', null];
  let hair = pick(hairs, rng) as string | null;
  const look: Look = { skin, hair, hairColor, top: pick(TOPS, rng), bottom: pick(BOTTOMS, rng), shoes: pick(SHOES, rng), sleeves: rng() < 0.55 ? 'short' : 'long', legs: 'long', jacket: null, hat: null, shades: false };
  if (!female && rng() < 0.22) look.beard = true;
  switch (kind) {
    case 'casual':
      if (female && rng() < 0.3) { look.dress = true; look.sleeves = rng() < 0.5 ? 'none' : 'short'; }
      else if (rng() < 0.18) look.legs = 'shorts';
      if (rng() < 0.28) look.jacket = pick(TOPS, rng);
      if (rng() < 0.12) { look.hat = rng() < 0.5 ? 'cap' : 'beanie'; look.hatColor = pick(TOPS, rng); }
      if (rng() < 0.1) look.shades = true;
      break;
    case 'business': {
      const suit = pick(SUITS, rng);
      look.top = pick([0xf2f2f2, 0xcfe0f3, 0xe8d9d0], rng); look.bottom = suit; look.shoes = 0x120f0e; look.sleeves = 'long'; look.legs = 'long';
      if (rng() < 0.82) look.jacket = suit;
      if (female && rng() < 0.3) { look.dress = true; look.top = pick([0x1a1c22, 0x7a1f2b, 0x20283a, 0xd8d3c4], rng); look.jacket = rng() < 0.5 ? suit : null; }
      if (rng() < 0.15) look.shades = true;
      break;
    }
    case 'beach':
      look.top = pick(BEACH, rng); look.bottom = pick([0x35c1c9, 0xff7a59, 0x2b3a55, 0xf2e8cf, 0xf15bb5], rng); look.legs = 'shorts';
      look.sleeves = rng() < 0.5 ? 'none' : 'short'; look.shoes = rng() < 0.6 ? null : 0xeeeeee;
      if (female && rng() < 0.5) { look.dress = true; look.sleeves = 'none'; }
      if (rng() < 0.4) look.shades = true;
      if (rng() < 0.2) { look.hat = 'cap'; look.hatColor = pick(BEACH, rng); }
      break;
    case 'worker':
      look.top = pick([0xe0782a, 0xd9d03a, 0x3a5a8a], rng); look.bottom = pick([0x232d42, 0x5a4632, 0x3a3a3a], rng); look.shoes = 0x3a2a1c; look.sleeves = 'short';
      look.hat = rng() < 0.6 ? 'cap' : null; look.hatColor = 0xe8c32a;
      break;
    case 'gang':
      look.top = pick([0x15151a, 0x5a1a1a, 0x1a3a5a, 0x3a3a3a, 0x4a1a5a], rng); look.bottom = pick([0x16161a, 0x232d42, 0x3a3a3a], rng); look.shoes = pick([0xeeeeee, 0x15151a, 0xa83232], rng);
      look.sleeves = 'long'; look.jacket = rng() < 0.7 ? look.top : null;
      if (rng() < 0.5) { look.hat = 'beanie'; look.hatColor = pick([0x15151a, 0x5a1a1a, 0x3a3a3a], rng); }
      if (rng() < 0.4) look.shades = true;
      if (!female && rng() < 0.4) look.beard = true;
      break;
    case 'police':
      look.top = 0x2a3f66; look.bottom = 0x141a2a; look.shoes = 0x0e0e10; look.sleeves = 'short'; look.legs = 'long'; look.dress = false;
      look.hat = 'cap'; look.hatColor = 0x141a2a; look.jacket = null; look.shades = rng() < 0.3;
      break;
  }
  if (look.hat) { look.hair = look.hair === 'Hair_Buzzed' || look.hair === 'Hair_BuzzedFemale' ? look.hair : null; }
  return look;
}

/** Fixed looks used by named characters. */
export const LOOKS = {
  /** the player: dark jacket over a grey tee, dark jeans, white sneakers, short brown hair */
  player: { skin: 0xdcc0a4, hair: 'Hair_SimpleParted', hairColor: 0x3a2516, top: 0xcfd2d6, bottom: 0x232d42, shoes: 0x1c1c20, sleeves: 'short', legs: 'long', jacket: 0x23262d, hat: null, shades: false } as Look,
  officer: randomLook('police', false, () => 0.5),
  officerF: randomLook('police', true, () => 0.5),
};

const _box = new THREE.Box3();
const _qh = new THREE.Quaternion(), _qhi = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _qe = new THREE.Quaternion(), _qw = new THREE.Quaternion(), _ql = new THREE.Quaternion();
const _eu = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
interface Merged { geometry: THREE.BufferGeometry; lodGeos: THREE.BufferGeometry[]; bodyBox: THREE.Box3; skinTex: THREE.Texture | null }

/** Wraps a cloned skinned GLB + AnimationMixer. `object` is positioned/rotated (yaw about +Y, forward = +Z) by the owner. */
export class CharacterModel {
  /** outer node: owner sets position / rotation.y. Contains the placeholder until the GLB is ready. */
  object = new THREE.Group();
  ready = false;
  mixer: THREE.AnimationMixer | null = null;
  current: ClipKey | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  /** every clip by name; its action (interpolants + bindings for ~60 bones) is only made when the clip is first played */
  private clips = new Map<string, THREE.AnimationClip>();
  private static lazyActions = !/[?&]heapfix=0/.test(location.search);
  private inner: THREE.Object3D | null = null;
  /** the owner keeps the feet on the ground itself (street crowd) */
  ownGround = false;
  private lift = 0;
  private placeholder: THREE.Object3D | null;
  private currentAction: THREE.AnimationAction | null = null;
  private tintMats: THREE.Material[] = [];

  private pendingPlay: { key: ClipKey; fade: number } | null = null;
  private pendingLook: Look | null = null;
  private lastLoco: ClipKey = 'idle';
  private phase = Math.random();
  private blinkT = Math.random() * 4;
  // glance at the camera (= the player) now and then
  private headBone: THREE.Object3D | null | undefined;
  private headQ = new THREE.Quaternion();
  private headSaved = false;
  private glance = 0;
  private glanceT = Math.random() * 6;
  private glanceYaw = 0;
  // zoned models: all parts are merged into ONE skinned mesh (1 draw call + 1 shadow draw per character)
  private pal: THREE.Vector4[] = Array.from({ length: NSLOT }, () => new THREE.Vector4(1, 1, 1, 0));
  private layersU = { value: 1 };
  private person: PersonU | null = null; // eyes, fabric, build (CharacterLook.ts)
  look: Look | null = null;
  // ---- LOD (zoned models): level 0 full detail, 1 mid (~6.7k tris), 2 far (~1.7k tris)
  /** scales the LOD switch distances (>1 = keep detail longer) */
  static lodBias = 1;
  /** Another renderer (PeopleKit) may take over the far drawing of a plainly standing, walking or running person: asked once the simplest body shows beyond FAR
   *  metres; true = it draws this person until it calls `farBack()`. While taken, the own mesh is hidden and the pose is not computed. */
  static far: ((m: CharacterModel) => boolean) | null = null;
  static readonly FAR = 65;
  farTaken = false;
  private farAcc = 0;
  private plain(key = this.current) { return key === 'idle' || key === 'walk' || key === 'run'; }
  /** draw this person here again (called by the far renderer, or by itself as soon as the person does anything it cannot show) */
  farBack() {
    if (!this.farTaken) return;
    this.farTaken = false; this.lodMeshes[this.lodLevel].visible = true; this.lodNext = 0;
    if (this.mixer && this.farAcc > 0) this.mixer.update(Math.min(this.farAcc, 2)); this.farAcc = 0;
  }
  /** triangles of the character LOD meshes drawn in the last completed frame (all characters) */
  static trisShown = 0;
  private static trisAcc = 0;
  private static trisFrame = -1;
  /** force a detail level (e.g. 0 for the player); null = automatic by camera distance */
  lodFixed: number | null = null;
  /** current LOD level and last measured camera distance (m) */
  lodLevel = 0;
  lodDist = 0;
  private lodMeshes: THREE.SkinnedMesh[] = [];
  private lodNext = 0;
  private lodSkip = 0;
  private lodAcc = 0;

  constructor(public def: ModelDef, placeholder: THREE.Object3D | null = null, public heightScale = 1) {
    this.placeholder = placeholder;
    if (placeholder) this.object.add(placeholder);
    this.load();
  }

  /** Async-create a model and resolve once the GLB is cloned and ready. */
  static async create(def: ModelDef, heightScale = 1): Promise<CharacterModel> {
    const m = new CharacterModel(def, null, heightScale);
    await m.whenReady;
    return m;
  }

  whenReady!: Promise<void>;
  /** the player: does not wait for others (set right after the constructor, see leadBy) */
  first = false;

  private static clipCache = new Map<string, Promise<THREE.AnimationClip[]>>();

  /** Clips from the shared animation GLB, filtered for this skeleton: bone-translation tracks are dropped (they would stretch the
   *  rig to the library mannequin's proportions) except root/pelvis, whose translation is scaled by the pelvis-length ratio. */
  private static sharedClips(def: ModelDef, scene: THREE.Object3D): Promise<THREE.AnimationClip[]> {
    let p = CharacterModel.clipCache.get(def.id);
    if (!p) {
      p = Assets.load(def.animUrl!).then((g) => {
        const bones = new Set<string>();
        scene.traverse((o) => { if ((o as THREE.Bone).isBone) bones.add(o.name); });
        const pm = scene.getObjectByName('pelvis'), pa = g.scene.getObjectByName('pelvis');
        const ratio = pm && pa && pa.position.length() > 1e-6 ? pm.position.length() / pa.position.length() : 1;
        const all = g.animations.map((c) => {
          const tracks = c.tracks.filter((t) => {
            const node = t.name.split('.')[0], prop = t.name.slice(node.length + 1);
            if (!bones.has(node) || prop === 'scale') return false;
            return prop !== 'position' || node === 'root' || node === 'pelvis';
          }).map((t) => {
            const k = t.clone();
            if (k.name === 'pelvis.position') for (let i = 0; i < k.values.length; i++) k.values[i] *= ratio;
            return k;
          });
          const clip = new THREE.AnimationClip(c.name, c.duration, tracks);
          if (HERO_PEOPLE && c.name === def.clips.idle && def.zoned) try { relaxIdle(clip, scene, def.id === 'woman'); } catch (e) { console.warn('[heropeople] idle', e); }
          return clip;
        });
        const by = (n?: string) => all.find((c) => c.name === n), aim = by(def.clips.aim);
        if (HERO_PEOPLE && def.zoned && aim) for (const n of [def.clips.crouch, def.clips.crouchWalk]) { const c = by(n); if (c) try { all.push(armedCrouch(c.name + ARMED, c, aim)); } catch (e) { console.warn('[heropeople] crouch', e); } }
        const drive = by(def.clips.drive); if (def.zoned && drive) try { all.push(...makeSeated(drive, scene)); } catch (e) { console.warn('[driver] seats', e); }
        const idle = by(def.clips.idle), walk = by(def.clips.walk);
        if (STREET && def.zoned && idle && walk) try {
          const st = makeStances(idle, by('Idle_Talking_Loop'), scene, def.id === 'woman'); all.push(...st, ...makeGaits(walk, st, scene));
          all[all.indexOf(walk)] = openHands(walk, scene, 0.45);
        } catch (e) { console.warn('[streetpeople] poses', e); }
        else if (def.zoned && idle) try { all.push(...makeStances(idle, undefined, scene, def.id === 'woman', 'call')); } catch (e) { console.warn('[streetpeople] call', e); } // phones: only this one
        return all;
      });
      CharacterModel.clipCache.set(def.id, p);
    }
    return p;
  }

  private load() {
    this.whenReady = (async () => {
      if (this.def.animUrl) await Assets.load(this.def.animUrl); // before the turn, so that nothing slow is waited for inside it
      const { scene, animations } = await body(this.def.id, this.def.url, this.first); // waits for this character's turn (CharacterBirth.ts)
      try {
      const clips = this.def.animUrl ? await CharacterModel.sharedClips(this.def, scene) : animations;
      const holder = new THREE.Group();
      holder.add(scene);
      let merged: Merged | null = null;
      if (this.def.zoned) merged = await this.mergeParts(scene);
      if (this.lodFixed !== null && this.lodMeshes[this.lodFixed]) { this.lodMeshes.forEach((m, k) => { m.visible = k === this.lodFixed; }); this.lodLevel = this.lodFixed; }
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.castShadow = true; m.receiveShadow = false; }
      });
      // measure the bind-pose height and scale to the target standing height (zoned: body vertices only, not hats / hair cards)
      holder.updateMatrixWorld(true);
      if (merged) _box.copy(merged.bodyBox);
      else _box.setFromObject(holder);
      const h = Math.max(0.01, _box.max.y - _box.min.y);
      const s = (this.def.height * this.heightScale) / h;
      holder.scale.setScalar(s);
      holder.position.y = -_box.min.y * s;
      const wrap = new THREE.Group();
      wrap.rotation.y = this.def.yawOffset;
      wrap.add(holder);
      this.inner = wrap;
      this.mixer = new THREE.AnimationMixer(holder);
      for (const c of clips) { this.clips.set(c.name, c); if (!CharacterModel.lazyActions) this.actions.set(c.name, this.mixer.clipAction(c)); }
      // skinned bounding spheres must reflect the scaled bind pose; the T-pose is wider than any animated pose, so this is conservative
      holder.updateMatrixWorld(true);
      wrap.traverse((o) => {
        const sm = o as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh) { sm.skeleton.update(); bindBounds(this.def.id, sm); }
      });
      if (this.placeholder) { this.object.remove(this.placeholder); }
      this.object.add(wrap);
      this.ready = true;
      if (this.def.zoned) this.applyLook(this.pendingLook ?? randomLook('casual', this.def.id === 'woman'));
      const pp = this.pendingPlay;
      this.pendingPlay = null;
      this.play(pp?.key ?? 'idle', 0);
      } finally { done(); }
    })();
  }

  // ---------------------------------------------------------------- zoned models: one merged skinned mesh, palette-driven
  /** Merge all skinned parts (body zones, eyes, brows, hair styles, jacket, hats ...) into ONE SkinnedMesh. The merged geometry is built
   *  once per model def and shared by every instance; per-vertex `aSlot` (palette colour) and `aLayer` (visibility bit) attributes let a
   *  tiny per-instance material pick the clothing colours and hide unused layers (hair styles, jacket, hat) without extra draw calls. */
  private async mergeParts(scene: THREE.Object3D): Promise<Merged> {
    const parts: { mesh: THREE.SkinnedMesh; slot: number; layer: number; lod: number }[] = [];
    scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      const n = mat.name.replace(/\.\d+$/, '');
      let slot = SLOT.skin;
      if (n.startsWith('z_')) slot = SLOT[n.slice(2)] ?? SLOT.skin;
      else if (n.startsWith('MI_Hair')) slot = SLOT.hair;
      else if (n === 'MI_Eyes') slot = SLOT.eyes;
      // LOD parts are exported as <part>__L1 / <part>__L2 (multi-material parts become <name>_1 ... primitives under a group of that name)
      const strip = (x: string) => x.replace(/__L\d(_\d+)?$/, '');
      const lm = /__L(\d)(_\d+)?$/.exec(m.name) ?? (m.parent ? /__L(\d)(_\d+)?$/.exec(m.parent.name) : null), lod = lm ? +lm[1] : 0;
      let layer = LAYER_ID[strip(m.name)] ?? (m.parent && LAYER_ID[strip(m.parent.name)]) ?? 0;
      if (n.startsWith('c_')) { slot = SLOT[n.slice(2)] ?? SLOT.skin; layer = LAYER_ID['cloth_' + n.slice(2)] ?? 0; }
      else if (n.startsWith('z_')) layer = LAYER_ID['bare_' + n.slice(2)] ?? layer;
      parts.push({ mesh: m, slot, layer, lod });
    });
    // Publish the first build synchronously. Awaiting an absent promise yields to every other
    // newcomer first, causing each one to rebuild the same high-detail mesh.
    let cached = CharacterModel.mergedCache.get(this.def.id);
    while (!cached && CharacterModel.making.has(this.def.id)) cached = await CharacterModel.making.get(this.def.id);
    if (!cached) {
      let made!: (m: Merged | undefined) => void; CharacterModel.making.set(this.def.id, new Promise((ok) => { made = ok; }));
      try {
      const geosBy: THREE.BufferGeometry[][] = [[], [], []];
      const dress: { g: THREE.BufferGeometry; slot: number; layer: number }[][] = [[], [], []];
      const bodyBox = new THREE.Box3();
      let skinTex: THREE.Texture | null = null;
      const v = new THREE.Vector3();
      const shells = new Set<number>();
      for (const { mesh, slot, layer, lod } of parts) {
        if (STREET && lod > 0 && slot === SLOT.hair && layer > 0) { // medium and far hair: one closed shell instead of torn strands
          const key = layer * 4 + lod, sh = shells.has(key) ? null : hairShell(layer, lod, slot, Math.max(0, mesh.skeleton.bones.findIndex((b) => b.name === 'Head')));
          if (sh) { shells.add(key); geosBy[lod].push(sh); }
          if (shells.has(key)) continue;
        }
        const g = mesh.geometry, n = g.getAttribute('position').count;
        const c = new THREE.BufferGeometry();
        const f32 = (name: string, size: number) => {
          const src = g.getAttribute(name), arr = new Float32Array(n * size);
          if (src && src instanceof THREE.BufferAttribute && !src.normalized && src.itemSize === size && src.array instanceof Float32Array) arr.set(src.array);
          else if (src) for (let i = 0, k = 0; i < n; i++) {
            arr[k++] = src.getX(i); arr[k++] = src.getY(i);
            if (size > 2) arr[k++] = src.getZ(i);
            if (size > 3) arr[k++] = src.getW(i);
          }
          return new THREE.BufferAttribute(arr, size);
        };
        c.setAttribute('position', f32('position', 3));
        c.setAttribute('normal', f32('normal', 3));
        c.setAttribute('uv', f32('uv', 2));
        c.setAttribute('skinWeight', f32('skinWeight', 4));
        const si = g.getAttribute('skinIndex'), sia = new Uint16Array(n * 4);
        for (let i = 0; i < n; i++) { sia[i * 4] = si.getX(i); sia[i * 4 + 1] = si.getY(i); sia[i * 4 + 2] = si.getZ(i); sia[i * 4 + 3] = si.getW(i); }
        c.setAttribute('skinIndex', new THREE.BufferAttribute(sia, 4));
        const col = g.getAttribute('color'), ao = new Float32Array(n).fill(1);
        if (col) for (let i = 0; i < n; i++) ao[i] = col.getX(i);
        c.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
        c.setAttribute('aSlot', new THREE.BufferAttribute(new Float32Array(n).fill(slot), 1));
        c.setAttribute('aLayer', new THREE.BufferAttribute(new Float32Array(n).fill(layer), 1));
        if (g.index) c.setIndex(new THREE.BufferAttribute(Uint32Array.from(g.index.array as ArrayLike<number>), 1));
        if (STREET && lod === 1 && (layer === LAYER_ID.Hair_Buzzed || layer === LAYER_ID.Hair_BuzzedFemale)) { // the coarser skull came through short hair
          const p = c.attributes.position, q = c.attributes.normal; for (let i = 0; i < n; i++) p.setXYZ(i, p.getX(i) + q.getX(i) * 0.005, p.getY(i) + q.getY(i) * 0.005, p.getZ(i) + q.getZ(i) * 0.005);
        }
        if (HERO_PEOPLE && c.index) dress[lod].push({ g: c, slot, layer });
        geosBy[lod].push(c);
        if (lod === 0 && (slot <= SLOT.feet || slot === SLOT.belt || slot === SLOT.sole) && layer < LAYER_ID.Hardhat) {
          const pos = g.getAttribute('position');
          for (let i = 0; i < n; i++) bodyBox.expandByPoint(v.fromBufferAttribute(pos, i));
          const mm = mesh.material as THREE.MeshStandardMaterial;
          if (mm.map && !skinTex) skinTex = mm.map;
        }
      }
      // better clothes: even edges first (all pieces together), then the shape of each piece
      for (const l of dress) { const t = performance.now();
        const lodOf = dress.indexOf(l), legs: typeof l = [], bare = (d: { layer: number }) => d.layer === LAYER_ID.bare_armA || d.layer === LAYER_ID.bare_armB || d.layer === LAYER_ID.bare_legB;
        smoothRims(l.map((d) => d.g), l.filter((d) => !bare(d) && (d.slot >= SLOT.torso && d.slot <= SLOT.legB || d.slot === SLOT.jacket || d.slot === SLOT.jacketB)).map((d) => d.g));
        lap('body rims', t);
        for (const d of l) {
          shapeBody(d.g, this.def.id === 'woman', parts[0].mesh.skeleton.bones.map((b) => b.name), d.layer === LAYER_ID.bare_armA);
          if (d.layer === LAYER_ID.cloth_legB) turnOutwards(d.g);
          if (d.slot === SLOT.jacket) straightHem(d.g);
          if (d.layer === LAYER_ID.bare_legB) tuckSkin(d.g, 'leg', this.def.id === 'woman'); else if (d.slot === SLOT.torso || d.slot === SLOT.jacket || d.layer === LAYER_ID.cloth_armA) tuckSkin(d.g, 'collar', this.def.id === 'woman');
          if (STREET && d.slot === SLOT.skin && d.layer === 0) slimNeck(d.g, this.def.id === 'woman');
          if (STREET && lodOf < 2 && !bare(d) && (d.slot === SLOT.legA || d.slot === SLOT.legB)) legs.push(d);
          if (STREET && d.layer === LAYER_ID.Jacket && d.slot === SLOT.jacket) lowCollar(d.g, this.def.id === 'woman');
          if (STREET && (d.slot === SLOT.torso || d.layer === LAYER_ID.cloth_armA)) crewNeck(d.g, this.def.id === 'woman');
          if (!bare(d) && (d.slot === SLOT.hips || d.slot === SLOT.legA || d.slot === SLOT.legB)) slimLegs(d.g, this.def.id === 'woman');
        }
        lap('body shape', t);
        if (STREET) { if (!lodOf) await pause(); /* shoulders, hair and the merge each in a step of their own */ const t = performance.now(), top = l.filter((d) => d.layer === LAYER_ID.cloth_torso || d.layer === LAYER_ID.cloth_armA).map((d) => d.g); if (top.length > 1) smoothShoulder(top, this.def.id === 'woman'); lap('body shoulder', t); }
        for (const d of legs) evenLegs(d.g, parts[0].mesh.skeleton.bones.map((b) => b.name), d.slot === SLOT.legB);
      }
      if (STREET) dress.forEach((l, lod) => { if (l.length) for (const w of makeWear(l, parts[0].mesh.skeleton.bones, this.def.id === 'woman', lod)) geosBy[lod].push(w.g); });
      for (let lod = 0; STREET && lod < 3; lod++) { if (!lod) await pause(); const t = performance.now(); fitHair(geosBy[lod], this.def.id === 'woman', lod); lap('body hair', t); }
      const lodGeos: THREE.BufferGeometry[] = [];
      await pause();
      for (const g of geosBy) { let t = performance.now(); const m = mergeGeometries(g, false); lap('body merge', t); t = performance.now(); if (STREET && m?.index) smoothNeck(m, this.def.id === 'woman'); if (this.def.id === 'man' && m?.index) closeNeck(m); if (g === geosBy[0] && m?.index) tuckArm(m); m.computeBoundingBox(); m.computeBoundingSphere(); lodGeos.push(m); lap('body neck', t); }
      const geometry = lodGeos[0];
      cached = { geometry, lodGeos: lodGeos.slice(1).filter((g) => g.getAttribute('position')), bodyBox, skinTex };
      CharacterModel.mergedCache.set(this.def.id, cached);
      if (PED_CLOTHES && HERO_PEOPLE && cached.lodGeos.length === 2) CharacterModel.clothes.set(this.def.id, clothe(cached.geometry, cached.lodGeos).catch((e) => { console.warn('[people] clothes stay as they were:', e); return false; }));
      } finally { made(cached); CharacterModel.making.delete(this.def.id); }
    }
    // per-instance material (uniforms) sharing one compiled program
    const pal = this.pal, layersU = this.layersU;
    const mat = new THREE.MeshStandardMaterial({ map: cached.skinTex, roughness: 0.62, metalness: 0, side: THREE.DoubleSide });
    const person = HERO_PEOPLE ? (this.person = personUniforms(this.def.id === 'woman')) : null;
    mat.customProgramCacheKey = () => (person ? 'ped-merged-hero2' : 'ped-merged');
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uPal = { value: pal };
      sh.uniforms.uLayers = layersU;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aSlot;\nattribute float aLayer;\nattribute float aAO;\nuniform vec4 uPal[' + NSLOT + '];\nuniform int uLayers;\nvarying vec4 vPal;\nvarying float vAO;\nvarying vec3 vObj;\nvarying float vHair;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvPal = uPal[int(aSlot + 0.5)];\nvAO = aAO;\nvObj = position;\nvHair = step(7.5, aSlot) * step(aSlot, 8.5);\nif (((uLayers >> int(aLayer + 0.5)) & 1) == 0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vPal;\nvarying float vAO;\nvarying vec3 vObj;\nvarying float vHair;')
        .replace('#include <map_fragment>', '#ifdef USE_MAP\nvec4 sc = texture2D(map, vMapUv);\nsc.rgb = mix(vec3(dot(sc.rgb, vec3(0.299, 0.587, 0.114))), sc.rgb, 0.72);\ndiffuseColor.rgb *= mix(vPal.rgb, vPal.rgb * sc.rgb, vPal.a) * mix(1.0, vAO, 0.7);\n#endif\nif (vHair > 0.5) { float ha = atan(vObj.x, vObj.z); float s1 = sin(ha * 70.0 + vObj.y * 9.0) * 0.5 + 0.5; float s2 = sin(ha * 23.0 - vObj.y * 17.0 + 1.7) * 0.5 + 0.5; diffuseColor.rgb *= 0.74 + 0.4 * (0.6 * s1 + 0.4 * s2); }');
      if (person) personShader(sh, person, pal);
    };
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.customProgramCacheKey = () => 'ped-depth';
    depth.onBeforeCompile = (sh) => {
      sh.uniforms.uLayers = layersU;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aLayer;\nuniform int uLayers;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nif (((uLayers >> int(aLayer + 0.5)) & 1) == 0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);');
    };
    const ref = parts.find((p) => p.mesh.name === 'Eyes')?.mesh ?? parts.find((p) => p.lod === 0)!.mesh;
    const parent = ref.parent!;
    void keepSlim(this.def.id, this.def.url, ref.name).catch(() => { /* the full copy still works */ });
    // LOD meshes: one SkinnedMesh per detail level, all bound to the SAME skeleton and sharing material / depth material (uniforms) -
    // so applyLook affects every level and only one is visible at a time
    this.lodMeshes = [cached.geometry, ...cached.lodGeos].map((geo, i) => {
      const sm = new THREE.SkinnedMesh(geo, mat);
      sm.name = i === 0 ? 'CharacterMerged' : 'CharacterMerged_LOD' + i;
      sm.bind(ref.skeleton, ref.bindMatrix);
      sm.customDepthMaterial = depth;
      sm.visible = i === 1 || (i === 0 && cached!.lodGeos.length === 0);
      sm.userData.tris = (geo.index ? geo.index.count : geo.getAttribute('position').count) / 3;
      sm.onBeforeRender = (renderer, _sc, camera) => this.lodTick(i, renderer, camera);
      parent.add(sm);
      return sm;
    });
    this.lodLevel = this.lodMeshes[1] ? 1 : 0;
    for (const p of parts) p.mesh.parent?.remove(p.mesh);
    parts.length = 0; // the shader callbacks above keep this function's variables alive: without this every character holds ~130 removed meshes for life
    return cached;
  }

  private static mergedCache = new Map<string, Merged>();
  private static making = new Map<string, Promise<Merged | undefined>>();
  private static clothes = new Map<string, Promise<boolean>>();
  /** true once the shared detail levels of this kind have whole clothes (PeopleCloth), false when they will not get any */
  static clothed(id: string): Promise<boolean> { return CharacterModel.clothes.get(id) ?? Promise.resolve(false); }

  private paint(zone: string, color: THREE.ColorRepresentation | null, skin: THREE.Color) {
    const p = this.pal[SLOT[zone]];
    if (color === null) p.set(skin.r, skin.g, skin.b, 1);
    else { const c = _c.set(color); p.set(c.r, c.g, c.b, 0); }
  }

  /** Dress this model (zoned models only). Safe to call before the GLB has loaded - it is applied on ready. */
  applyLook(look: Look) {
    this.farBack();
    if (HERO_PEOPLE && look.sleeves === 'none') look = { ...look, sleeves: 'short' }; // a bare arm is an open tube that shows its inside at the shoulder
    if (!this.def.zoned) return;
    if (!this.ready) { this.pendingLook = look; return; }
    this.look = look;
    const skin = new THREE.Color(look.skin);
    const dress = !!look.dress;
    const skirt = STREET && (look.skirt != null || dress), coat = STREET && !!look.coat && look.jacket != null && !skirt;
    const top = look.top, short = look.legs === 'shorts' || (skirt && !dress);
    this.paint('skin', null, skin);
    this.paint('torso', top, skin);
    this.paint('hips', dress ? top : look.bottom, skin);
    // under a jacket both sleeve zones are drawn as cloth (never bare skin beneath the jacket sleeve)
    const jk = look.jacket != null;
    this.paint('armA', look.sleeves === 'none' && !jk ? null : top, skin);
    this.paint('armB', look.sleeves === 'long' || jk ? top : null, skin);
    this.paint('legA', dress ? top : look.bottom, skin);
    this.paint('legB', dress || short ? null : look.bottom, skin);
    this.paint('feet', look.shoes ?? null, skin);
    this.paint('hair', look.hairColor, skin);
    this.paint('eyes', 0x20150f, skin);
    this.paint('jacket', look.jacket ?? 0x222222, skin);
    this.paint('hat', look.hatColor ?? 0x222222, skin);
    this.paint('shades', 0x0a0a0c, skin);
    this.paint('acc', look.accColor ?? 0x222222, skin);
    this.paint('jacketB', look.sleeveColor ?? look.jacket ?? 0x222222, skin);
    this.paint('refl', look.bandColor ?? look.jacket ?? 0x222222, skin);
    this.paint('belt', dress ? top : 0x17120e, skin);
    if (STREET) { this.paint('skirt', coat ? look.jacket! : dress ? top : look.bottom, skin); this.paint('bag', look.bagColor ?? 0x3b2a22, skin); this.paint('screen', 0x5a86c8, skin); }
    const sh = new THREE.Color(look.shoes ?? 0);
    this.paint('sole', look.shoes == null ? null : sh.r + sh.g + sh.b > 1.2 ? 0xf0f0ee : 0x0c0c0e, skin);
    let mask = 1;
    const armA = look.sleeves !== 'none' || jk, armB = look.sleeves === 'long' || jk, legB = !dress && !short;
    // a jacket covers torso + arms completely: draw neither the tee shell nor bare skin under it (no poke-through, 2 fewer layers drawn)
    if (!jk) {
      mask |= 1 << LAYER_ID.cloth_torso;
      mask |= 1 << (armA ? LAYER_ID.cloth_armA : LAYER_ID.bare_armA);
      mask |= 1 << (armB ? LAYER_ID.cloth_armB : LAYER_ID.bare_armB);
    }
    mask |= 1 << (legB ? LAYER_ID.cloth_legB : LAYER_ID.bare_legB);
    if (look.shoes != null) mask |= 1 << LAYER_ID.Shoes;      // shoe shell over the foot (bare foot shows when shoes is null)
    // hair only shows if nothing sits on the head (buzz cuts are short enough to stay under hats)
    const buzz = look.hair === 'Hair_Buzzed' || look.hair === 'Hair_BuzzedFemale';
    if (look.hair && look.face !== 'mask' && (!look.hat || buzz || look.hat === 'cap' || look.hat === 'sun')) mask |= 1 << (LAYER_ID[look.hair] ?? 0);
    if (look.beard && look.face !== 'mask' && look.face !== 'bandana') mask |= 1 << LAYER_ID.Hair_Beard;
    if (look.jacket != null) mask |= 1 << LAYER_ID.Jacket;
    if (look.hat && look.face !== 'mask') mask |= 1 << LAYER_ID[{ cap: 'Cap', beanie: 'Beanie', hardhat: 'Hardhat', chef: 'Chef', sun: STREET ? 'SunHat' : 'Cap' }[look.hat]];
    if (look.shades && look.face !== 'mask') mask |= 1 << LAYER_ID.Shades;
    if (look.face) mask |= 1 << LAYER_ID[look.face === 'mask' ? 'Mask' : 'Bandana'];
    if (look.shirt && look.jacket != null && !STREET) mask |= 1 << LAYER_ID.Shirt;
    if (look.tie && look.jacket != null) mask |= 1 << LAYER_ID[look.tie === 'tie' ? 'Tie' : 'Bow'];
    if (look.hood && look.jacket != null) mask |= 1 << LAYER_ID.Hood;
    if (skirt || coat) mask |= 1 << LAYER_ID.Skirt;
    if (STREET && look.bag) mask |= 1 << LAYER_ID[look.bag === 'pack' ? 'Pack' : 'Bag'];
    if (STREET && this.phoneOn) mask |= 1 << LAYER_ID.Phone;
    this.layersU.value = mask;
    this.wearStances(look);
    if (this.person) { dressPerson(this.person, look, this.def.id === 'woman'); const w = this.person.uWear.value; if (PED_CLOTHES && w.z > 0) w.z -= 0.007; } // skin starts just inside the sleeve
  }

  /** Resolve a semantic key to an action, falling back (fall->jump->idle, run->walk->idle ...). */
  private resolve(key: ClipKey): { key: ClipKey; action: THREE.AnimationAction } | null {
    const chain: Record<ClipKey, ClipKey[]> = {
      idle: ['idle'], walk: ['walk', 'idle'], run: ['run', 'walk', 'idle'], sprint: ['sprint', 'run', 'walk', 'idle'], jump: ['jump', 'fall', 'idle'], fall: ['fall', 'jump', 'idle'],
      die: ['die'], drive: ['drive', 'sit', 'idle'], shoot: ['shoot', 'idle'], aim: ['aim', 'shoot', 'idle'], sit: ['sit', 'idle'], punch: ['punch', 'idle'], hit: ['hit', 'idle'], dance: ['dance', 'idle'],
      crouch: ['crouch', 'idle'], crouchWalk: ['crouchWalk', 'walk', 'idle'], roll: ['roll', 'sprint', 'idle'], reload: ['reload', 'aim', 'idle'], cross: ['cross', 'punch', 'idle'], hitHead: ['hitHead', 'hit', 'idle'],
    };
    for (const k of chain[key]) {
      let n = this.def.clips[k];
      if (n && STREET && this.stance && this.lodFixed === null && k === 'idle' && !this.danceK && this.clips.has(STANCE + this.stance)) n = STANCE + this.stance;
      else if (n && !STREET && this.calling && k === 'idle' && this.clips.has(STANCE + 'call')) n = STANCE + 'call';
      else if (n && !STREET && this.talk && k === 'idle' && this.clips.has('Idle_Talking_Loop')) n = 'Idle_Talking_Loop'; // phones have no stances
      else if (n && STREET && k === 'walk' && this.gait && this.clips.has(GAIT + this.gait)) n = GAIT + this.gait;
      else if (n && STREET && k === 'aim' && this.phoneOn && this.clips.has(STANCE + 'film')) n = STANCE + 'film';
      if (n && k === 'drive' && this.seatN && this.clips.has(SEATED + this.seatN)) n = SEATED + this.seatN;
      if (n && this.armed && (k === 'crouch' || k === 'crouchWalk') && this.clips.has(n + ARMED)) n += ARMED;
      let a = n ? this.actions.get(n) : undefined;
      if (!a && n && this.mixer) { const c = this.clips.get(n); if (c) { a = this.mixer.clipAction(c); this.actions.set(n, a); } }
      if (a) return { key: k, action: a };
    }
    return null;
  }

  private seatN = 0;
  /** how far (m) the floor of the car is above the soles of the plain driving pose: the legs are folded by that much (see makeSeated) */
  seat(up: number) {
    const n = up > 0.005 ? Math.min(SEAT_STEPS, Math.ceil(up / SEAT_STEP - 0.15)) : 0; if (n === this.seatN) return;
    this.seatN = n; if (this.current === 'drive') { this.current = null; this.play('drive', 0); }
  }

  private armed = false;
  /** a visible gun in the right hand (HeldWeapon scales the gun models; melee props stay at 1) */
  private holdsGun(): boolean {
    this.gunHand ??= this.object.getObjectByName('hand_r') ?? null;
    const l = this.gunHand?.children; if (!l) return false;
    for (let i = 0; i < l.length; i++) if (l[i].visible && l[i].scale.x !== 1 && !(l[i] as THREE.Bone).isBone) return true;
    return false;
  }
  private gunHand: THREE.Object3D | null = null;

  has(key: ClipKey): boolean { const n = this.def.clips[key]; return !!n && this.clips.has(n); }

  /** length in seconds of the clip a key resolves to (0 if none) */
  clipDuration(key: ClipKey): number { return this.resolve(key)?.action.getClip().duration ?? 0; }

  play(key: ClipKey, fade = 0.2, once = false) {
    if (!this.ready) { this.pendingPlay = { key, fade }; return; }
    const sneaks = key === 'crouch' || key === 'crouchWalk', armed = sneaks && this.holdsGun(), same = armed === this.armed; // a gun drawn while crouched raises the arms
    if (sneaks) this.armed = armed;
    if (this.current === key && this.currentAction && !once && (!sneaks || same)) return;
    const r = this.resolve(key);
    if (!r) return;
    const next = r.action;
    if (next === this.currentAction && !once) { this.current = key; return; }
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.timeScale = 1;
    if (HERO_PEOPLE && !once) {
      const from = this.currentAction, gait = (k: ClipKey | null) => k === 'walk' || k === 'run' || k === 'sprint', D = next.getClip().duration;
      if (gait(key) && gait(this.current) && from && from !== next) next.time = (from.time / Math.max(0.01, from.getClip().duration)) * D; // same foot forward
      else if (key === 'idle' || (gait(key) && !this.current)) next.time = this.phase * D;
    }
    if (once) { next.setLoop(THREE.LoopOnce, 1); next.clampWhenFinished = true; } else { next.setLoop(THREE.LoopRepeat, Infinity); next.clampWhenFinished = false; }
    if (this.currentAction && this.currentAction !== next && fade > 0) next.crossFadeFrom(this.currentAction, fade, false);
    else if (this.currentAction && this.currentAction !== next) this.currentAction.stop();
    next.play();
    this.currentAction = next;
    this.current = key;
    if (STREET && this.inner && this.def.zoned) this.inner.scale.setScalar(key === 'sit' || key === 'drive' || this.lodFixed !== null || this.heightScale !== 1 ? 1 : this.stature);
    if (STREET && this.person && this.look && (this.look.skirt != null || this.look.dress)) { const len = (this.look.skirt ?? 0.42) * 2; this.person.uFit.value.y = key === 'sit' || key === 'drive' ? Math.min(len, 0.72) : len; } // gathered up when seated
    if (fade <= 0) this.mixer?.update(0); // take the pose now: a feature that does not call update() yet must never show arms-out dolls
  }

  /** Play a one-shot clip backwards from its last frame (e.g. rising from the death pose). `speed` is a positive multiplier. */
  playReverse(key: ClipKey, fade = 0.1, speed = 1) {
    if (!this.ready) return;
    const r = this.resolve(key);
    if (!r) return;
    const next = r.action;
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.setLoop(THREE.LoopOnce, 1);
    next.clampWhenFinished = true;
    next.time = next.getClip().duration;
    next.timeScale = -Math.abs(speed);
    if (this.currentAction && this.currentAction !== next && fade > 0) next.crossFadeFrom(this.currentAction, fade, false);
    else if (this.currentAction && this.currentAction !== next) this.currentAction.stop();
    next.play();
    this.currentAction = next;
    this.current = key;
  }

  /** Pick idle/walk/run/sprint from ground speed and match playback rate so feet don't slide. */
  locomote(speed: number, fade = 0.2) {
    const d = this.def;
    const startT = this.lastLoco === 'idle' ? 0.4 : 0.2;
    const jogT = d.jogFrom ?? 2.6, sprintT = d.sprintFrom ?? Infinity;
    const runT = this.lastLoco === 'run' || this.lastLoco === 'sprint' ? jogT * 0.85 : jogT;
    const spT = this.lastLoco === 'sprint' ? sprintT * 0.88 : sprintT;
    const key: ClipKey = speed < startT ? 'idle' : speed > spT && this.has('sprint') ? 'sprint' : speed > runT ? 'run' : 'walk';
    this.lastLoco = key;
    this.play(key, fade);
    if (this.currentAction) {
      if (this.current === 'walk') this.currentAction.timeScale = THREE.MathUtils.clamp(speed / d.walkSpeed, 0.6, 2.0);
      else if (this.current === 'run') this.currentAction.timeScale = THREE.MathUtils.clamp(speed / d.runSpeed, 0.6, 2.2);
      else if (this.current === 'sprint') this.currentAction.timeScale = THREE.MathUtils.clamp(speed / (d.sprintSpeed ?? d.runSpeed), 0.8, 2.2);
      else this.currentAction.timeScale = HERO_PEOPLE ? 0.9 + this.phase * 0.2 : 1;
    }
  }

  /** crouched idle / crouched walk, matched to the ground speed */
  sneak(speed: number, fade = 0.18) {
    this.lastLoco = 'idle';
    if (speed < 0.25) { this.play('crouch', fade); return; }
    this.play('crouchWalk', fade);
    if (this.currentAction) this.currentAction.timeScale = THREE.MathUtils.clamp(speed / (HERO_PEOPLE ? 0.75 : 0.95), 0.6, 2.4);
  }

  setTimeScale(t: number) { if (this.currentAction) this.currentAction.timeScale = t; }

  /** Called from onBeforeRender of the visible LOD mesh: counts tris and (at most every 0.25 s per character) re-picks the level. */
  private lodTick(i: number, renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    const info = renderer.info.render;
    if (info.frame !== CharacterModel.trisFrame) { CharacterModel.trisShown = CharacterModel.trisAcc; CharacterModel.trisAcc = 0; CharacterModel.trisFrame = info.frame; }
    CharacterModel.trisAcc += (this.lodMeshes[i].geometry.index?.count ?? 0) / 3;
    const now = performance.now() * 0.001;
    if (now < this.lodNext) return;
    this.lodNext = now + 0.25 + Math.random() * 0.05;
    const me = this.object.matrixWorld.elements, ce = camera.matrixWorld.elements;
    const dx = me[12] - ce[12], dy = me[13] - ce[13], dz = me[14] - ce[14];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    this.lodDist = d;
    this.glanceYaw = Math.atan2(-dx, -dz) - Math.atan2(me[8], me[10]);
    const n = this.lodMeshes.length;
    const t1 = 18 * CharacterModel.lodBias, t2 = 55 * CharacterModel.lodBias, H = 3;
    let L = this.lodLevel;
    if (this.lodFixed !== null) L = Math.min(this.lodFixed, n - 1);
    else {
      if (L === 0 && d > t1 + H) L = 1;
      if (L === 1 && d > t2 + H) L = 2;
      if (L === 2 && d < t2 - H) L = 1;
      if (L === 1 && d < t1 - H) L = 0;
      L = Math.min(L, n - 1);
    }
    const shadow = L <= 1 && d < 40 * CharacterModel.lodBias;
    if (L !== this.lodLevel) { this.lodMeshes[this.lodLevel].visible = false; this.lodMeshes[L].visible = true; this.lodLevel = L; }
    for (let k = 0; k < n; k++) this.lodMeshes[k].castShadow = k === L && shadow;
    if (CharacterModel.far !== null && L === 2 && d > CharacterModel.FAR && !this.farTaken && this.def.zoned && this.lodFixed === null && !this.danceK && this.plain() && !this.holding() && CharacterModel.far(this)) {
      this.farTaken = true; this.farAcc = 0; this.lodMeshes[L].visible = false;
    }
  }

  // ---------------------------------------------------------------- procedural dance (layered on top of the idle / Dance_Loop clip)
  private danceK = 0;
  private danceT = Math.random() * 6;
  private danceBpm = 118;
  private danceBones: { name: string; bone: THREE.Object3D; side: number; q: THREE.Quaternion }[] | null = null;
  private danceSaved = false;
  private dancePelY = 0;
  /** undo last frame's dance offsets so the mixer (which skips writes when its value did not change) always starts from the clip pose */
  private undoDance() {
    if (!this.danceSaved || !this.danceBones) return;
    for (const b of this.danceBones) b.bone.quaternion.copy(b.q);
    this.danceBones[0].bone.position.y = this.dancePelY;
    this.danceSaved = false;
  }

  /** Start / stop dancing. k: 0 = stop, 1 = clip dance + sway, 2 = groove (hip sway, arm pump), 3 = hands up, 4 = club bounce.
   *  Layered on the idle pose (k >= 2) so it works for any character and any number of dancers; bpm sets the beat. */
  dance(k: number, bpm = 118) {
    this.undoDance();
    const was = this.danceK; this.danceK = k | 0;
    this.danceBpm = bpm;
    if (STREET && !was !== !this.danceK && this.current === 'idle') this.current = null; // dancing starts from the plain idle
    if (!this.danceK) { this.play('idle', 0.25); return; }
    this.play(this.danceK === 1 ? 'dance' : 'idle', 0.25);
  }
  get dancing() { return this.danceK > 0; }

  private applyDance(dt: number) {
    const holder = this.inner;
    if (!holder) return;
    if (!this.danceBones) {
      const names = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'thigh_l', 'thigh_r'];
      holder.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(holder.matrixWorld).invert(), v = new THREE.Vector3();
      this.danceBones = [];
      for (const n of names) {
        const b = holder.getObjectByName(n);
        if (b) { b.getWorldPosition(v).applyMatrix4(inv); this.danceBones.push({ name: n, bone: b, q: new THREE.Quaternion(), side: n.endsWith('_l') ? (v.x >= 0 ? 1 : -1) : n.endsWith('_r') ? (v.x >= 0 ? 1 : -1) : 0 }); }
      }
    }
    for (const b of this.danceBones) b.q.copy(b.bone.quaternion);
    this.dancePelY = this.danceBones[0].bone.position.y;
    this.danceSaved = true;
    this.danceT += dt * (this.danceBpm / 60) * Math.PI;      // phase advances pi per beat; sin(t) = half-beat sway
    const t = this.danceT, k = this.danceK;
    const H = holder.getWorldQuaternion(_qh), Hi = _qhi.copy(H).invert();
    const rot = (name: string, ax: number, ay: number, az: number) => {
      const e = this.danceBones!.find((b) => b.name === name);
      if (!e || (!ax && !ay && !az)) return;
      const P = e.bone.parent!.getWorldQuaternion(_qp);
      _qe.setFromEuler(_eu.set(ax, ay, az, 'YXZ'));
      // model-frame rotation -> bone-local: P^-1 * H * q * H^-1 * P
      _qw.copy(H).multiply(_qe).multiply(Hi);
      _ql.copy(P).invert().multiply(_qw).multiply(P);
      e.bone.quaternion.premultiply(_ql);
    };
    const side = (n: string) => this.danceBones!.find((b) => b.name === n)?.side ?? 1;
    const s1 = Math.sin(t), c1 = Math.cos(t), s2 = Math.sin(t * 2);
    const pel = this.danceBones.find((b) => b.name === 'pelvis')!.bone;
    if (k === 1) {
      rot('pelvis', 0, s1 * 0.12, c1 * 0.06); rot('spine_02', 0, -s1 * 0.1, 0);
    } else if (k === 2) {            // groove: hip sway + counter-twist, arms pumping
      rot('pelvis', 0, s1 * 0.28, c1 * 0.1); rot('spine_02', 0, -s1 * 0.22, -c1 * 0.05); rot('Head', 0, s1 * 0.1, 0);
      rot('upperarm_l', -0.5 + 0.5 * s1, 0, side('upperarm_l') * 0.15); rot('upperarm_r', -0.5 - 0.5 * s1, 0, side('upperarm_r') * 0.15);
      rot('lowerarm_l', -1.1 - 0.3 * s1, 0, 0); rot('lowerarm_r', -1.1 + 0.3 * s1, 0, 0);
      pel.position.y += s2 * 0.012;
    } else if (k === 3) {            // hands up
      rot('pelvis', 0, s1 * 0.2, c1 * 0.12); rot('spine_02', 0, -s1 * 0.15, 0);
      rot('upperarm_l', 0, 0, side('upperarm_l') * (2.35 + 0.18 * s1)); rot('upperarm_r', 0, 0, side('upperarm_r') * (2.35 - 0.18 * s1));
      rot('lowerarm_l', -0.25 * s1, 0, 0); rot('lowerarm_r', 0.25 * s1, 0, 0); rot('Head', 0, 0, c1 * 0.08);
      pel.position.y += s2 * 0.015;
    } else if (k >= 4) {             // club bounce: knees dip with the beat, arms alternate
      pel.position.y += (s2 * 0.5 - 0.5) * 0.045;
      rot('spine_01', 0.07 + 0.05 * s2, 0, 0); rot('pelvis', 0, s1 * 0.12, c1 * 0.14); rot('Head', 0.05 * s2, 0, 0);
      rot('upperarm_l', -0.9, 0, side('upperarm_l') * 0.35); rot('upperarm_r', -0.9, 0, side('upperarm_r') * 0.35);
      rot('lowerarm_l', -1.2 - 0.4 * s1, 0, 0); rot('lowerarm_r', -1.2 + 0.4 * s1, 0, 0);
      rot('thigh_l', 0.1 + 0.1 * s2, 0, 0); rot('thigh_r', 0.1 + 0.1 * s2, 0, 0);
    }
  }

  /** Activities often put their people at road height (y = 0) on a pavement that is SLAB higher: draw those bodies on the slab. The game position stays. */
  private toSlab() {
    const e = this.object.matrixWorld.elements, x = e[12], y = e[13], z = e[14]; let want = 0;
    if (y > -0.03 && y < SLAB - 0.03 && this.current !== 'sit' && this.current !== 'drive') {
      const i = Math.floor(x / PITCH), j = Math.floor(z / PITCH);
      if (i >= -HALF && i < HALF && j >= -HALF && j < HALF) {
        const a = BLOCK / 2 - Math.abs(x - (i + 0.5) * PITCH), b = BLOCK / 2 - Math.abs(z - (j + 0.5) * PITCH); // distance to the kerbs; 3 m round corners
        if (a > 0 && b > 0 && (a > 3 || b > 3 || (3 - a) * (3 - a) + (3 - b) * (3 - b) < 9)) want = SLAB - y;
      }
    }
    if (want !== this.lift) { this.inner!.position.y += want - this.lift; this.lift = want; }
  }

  update(dt: number) {
    if (!this.mixer) return;
    if (STREET && !this.ownGround && this.inner && this.def.zoned) this.toSlab();
    if (this.farTaken) { if (this.plain() && !this.danceK && !this.holding()) { this.farAcc += dt; return; } this.farBack(); }
    // far away (LOD2 beyond ~90 m): animate every 3rd call with the accumulated time step
    if (this.lodLevel === 2 && this.lodDist > 90 * CharacterModel.lodBias && this.lodFixed === null) {
      this.lodAcc += dt;
      if (++this.lodSkip < 3) return;
      this.lodSkip = 0; dt = this.lodAcc; this.lodAcc = 0;
    } else { this.lodSkip = 0; this.lodAcc = 0; }
    if (!STREET && this.talk !== this.talkWas) { this.talkWas = this.talk; if (this.current === 'idle') { this.current = null; this.play('idle', 0.35); } }
    this.undoDance();
    if (this.headSaved) { this.headBone!.quaternion.copy(this.headQ); this.headSaved = false; }
    this.mixer.update(dt);
    if (this.danceK) this.applyDance(dt);
    else if (this.person) { if (STREET && this.lodFixed === null) this.stand(dt); this.live(dt); }
  }

  // ---------------------------------------------------------------- stances (CharacterPose.ts): nobody stands like the next one, and nobody stands still for ever
  /** a point everybody turns to look at for a moment (a police chase going past); set by systems/ChaseGlance.ts */
  static focus = { x: 0, z: 0, r: 0, until: 0 };
  /** the person this one is walking or talking with */
  partner: THREE.Object3D | null = null;
  /** speaks now: hands move (missions/Contacts.ts) */
  talk = false; private talkWas = false;
  private stance: Stance | null = null;
  private gait: Gait | null = null;
  private phoneOn = false;
  private calling = false;
  /** the phone is at the ear, not in front of the chest. Set before setPhone */
  call(on: boolean) { if (on === this.calling) return; this.calling = on; if (STREET) { if (this.phoneOn) this.pose(on ? 'call' : 'phone', 0.4); } else if (this.current === 'idle' && !this.danceK) { this.current = null; this.play('idle', 0.4); } }
  private stances: Stance[] = [];
  private stanceT = Math.random() * 6;
  private stature = 1;
  private bodyYaw = 0;
  private wearStances(look: Look) {
    if (!STREET) return;
    const f = this.def.id === 'woman', r = this.phase, police = look.top === 0x2a3f66 && look.hat === 'cap', set: Stance[] = police ? ['hips', 'back', 'fold'] : look.tie || look.tight ? ['clasp', 'back', 'fold', 'hip1'] : f ? ['hip1', 'fold', 'clasp', 'hip1', 'hips'] : ['fold', 'pocket', 'hips', 'pocket', 'back', 'hip1'];
    if (look.skirt != null || look.dress) set.splice(set.indexOf('pocket') >>> 0, 1);
    this.stances = [r < 0.5 ? 'restL' : 'restR', set[Math.floor(r * 977) % set.length]];
    this.stature = (f ? 0.95 : 0.94) + ((r * 389) % 1) * 0.115;
    if (this.lodFixed === null && !this.stance) this.stance = this.stances[0];
    const q = (r * 61) % 1; this.gait = this.lodFixed !== null ? null : this.phoneOn ? 'phone' : q < 0.3 ? 'calm' : q < 0.52 ? 'swing' : q < 0.62 && look.legs === 'long' && !look.skirt && !look.dress ? 'pocket' : null;
  }
  /** take out / put away the phone: the hand comes up, the head goes down. false = this model has none */
  setPhone(on: boolean): boolean {
    if (!STREET || !this.def.zoned || !this.person) return false;
    if (on === this.phoneOn) return true;
    this.farBack(); this.phoneOn = on; const bit = 1 << LAYER_ID.Phone; this.layersU.value = on ? this.layersU.value | bit : this.layersU.value & ~bit;
    if (this.look) this.wearStances(this.look);
    this.pose(on ? (this.calling ? 'call' : 'phone') : this.stances[0], 0.5); if (this.current === 'walk') { this.current = null; this.play('walk', 0.4); this.lastLoco = 'walk'; }
    return true;
  }
  private pose(s: Stance | null, fade: number) { if (s === this.stance) return; this.stance = s; if (this.current === 'idle' && !this.danceK) { this.current = null; this.play('idle', fade); } }
  private holding() {
    const hand = (this.gunHand ??= this.object.getObjectByName('hand_r') ?? null), left = (this.leftHand ??= this.object.getObjectByName('hand_l') ?? null);
    for (const h of [hand, left]) if (h) for (let i = 0; i < h.children.length; i++) if (!(h.children[i] as THREE.Bone).isBone && h.children[i].visible) return true;
    return false;
  }
  private leftHand: THREE.Object3D | null = null;
  private stand(dt: number) {
    const holder = this.inner; if (!holder) return;
    const near = this.current === 'idle' && this.lodDist < 8 && this.lodLevel === 0;
    let yaw = this.glanceYaw; yaw -= Math.PI * 2 * Math.round(yaw / (Math.PI * 2));
    const want = near && !this.phoneOn && Math.abs(yaw) < 2 ? THREE.MathUtils.clamp(yaw, -0.55, 0.55) : 0;
    if (want !== this.bodyYaw) { const d = want - this.bodyYaw; this.bodyYaw = Math.abs(d) < 0.002 ? want : this.bodyYaw + d * Math.min(1, dt * (this.current === 'idle' ? 1.8 : 6)); holder.rotation.y = this.def.yawOffset + this.bodyYaw; }
    if (this.talk !== this.talkWas) { this.talkWas = this.talk; this.stanceT = 0; }
    if (this.current !== 'idle' || (this.stanceT -= dt) > 0) return;
    this.stanceT = 5 + Math.random() * 9;
    if (this.holding()) { this.pose(null, 0.4); return; }
    if (this.phoneOn) { this.pose(this.calling ? 'call' : 'phone', 0.5); return; }
    if (this.lodLevel > 1) return;
    const talk = this.talk || (near && this.phase < 0.5 || this.partner !== null) && Math.random() < 0.5;
    this.pose(talk ? 'talk' : this.stances[Math.random() < 0.45 ? 0 : 1], 0.7);
  }

  /** small signs of life close to the camera: blinking, and people who notice you turn their head for a moment */
  private live(dt: number) {
    const b = this.person!.uCol2.value;
    if ((this.lodLevel !== 0 && !(STREET && this.lodLevel === 1)) || this.current === 'die') { b.w = this.current === 'die' ? 1 : 0; return; }
    this.blinkT -= dt;
    if (this.blinkT < -0.13) this.blinkT = 1.6 + Math.random() * 4;
    b.w = this.blinkT < 0 ? Math.sin((-this.blinkT / 0.13) * Math.PI) : 0;
    if (this.lodFixed !== null) return; // the player looks where the player goes
    this.glanceT -= dt;
    if (this.glanceT < -2.4) this.glanceT = 3 + Math.random() * 7;
    let yaw = this.glanceYaw; yaw -= Math.PI * 2 * Math.round(yaw / (Math.PI * 2));
    const calm = this.current === 'idle' || this.current === 'walk', want = calm && this.glanceT < 0 && this.lodDist < 9 && Math.abs(yaw) < 1.7 ? THREE.MathUtils.clamp(yaw, -1, 1) : 0;
    const aim = STREET ? this.gaze(want, calm) : want;
    this.glance += (aim - this.glance) * Math.min(1, dt * 5);
    if (Math.abs(this.glance) < 0.01) return;
    if (this.headBone === undefined) this.headBone = this.inner?.getObjectByName('Head') ?? null;
    const h = this.headBone; if (!h || !h.parent) return;
    this.headQ.copy(h.quaternion); this.headSaved = true;
    // turn about the world's up axis, expressed in the neck's frame
    h.parent.getWorldQuaternion(_qp); _qe.setFromAxisAngle(_up, this.glance); _ql.copy(_qp).invert().multiply(_qe).multiply(_qp);
    h.quaternion.premultiply(_ql);
  }

  private towards(x: number, z: number): number { const e = this.object.matrixWorld.elements; let a = Math.atan2(x - e[12], z - e[14]) - Math.atan2(e[8], e[10]) - this.bodyYaw; a -= Math.PI * 2 * Math.round(a / (Math.PI * 2)); return Math.abs(a) < 2 ? THREE.MathUtils.clamp(a, -1.1, 1.1) : 0; }
  /** where the head turns: a chase going past first, then the person next to you, then the camera */
  private gaze(want: number, calm: boolean): number {
    const e = this.object.matrixWorld.elements, F = CharacterModel.focus;
    if ((calm || this.current === 'sit') && F.until > performance.now() && Math.hypot(F.x - e[12], F.z - e[14]) < F.r) return this.towards(F.x, F.z);
    if (!calm || this.phoneOn) return 0;
    if (this.partner && this.partner.parent && this.glanceT > 1.5) { const p = this.partner.position; if (Math.hypot(p.x - e[12], p.z - e[14]) < 3) return this.towards(p.x, p.z); }
    return want && this.bodyYaw ? THREE.MathUtils.clamp(want - this.bodyYaw, -1, 1) : want;
  }

  /** Multiply the base colour of every material (clones materials once so the shared cache isn't touched).
   *  On zoned models this recolours the top (use applyLook for full control). */
  setTint(color: THREE.ColorRepresentation) {
    if (!this.ready) { this.whenReady.then(() => this.setTint(color)); return; }
    if (this.def.zoned) { if (this.look) this.applyLook({ ...this.look, top: color }); return; }
    if (!this.tintMats.length) {
      this.inner!.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        const cl = mats.map((x) => { const c = x.clone(); this.tintMats.push(c); return c; });
        m.material = Array.isArray(m.material) ? cl : cl[0];
      });
    }
    const c = new THREE.Color(color);
    for (const m of this.tintMats) (m as THREE.MeshStandardMaterial).color?.copy(c);
  }

  setVisible(v: boolean) { this.object.visible = v; }
}
