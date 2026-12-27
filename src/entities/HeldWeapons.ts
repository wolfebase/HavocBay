import * as THREE from 'three';
import { Assets } from '../render/Assets';
import type { CharacterModel } from './CharacterModel';

/** Kenney blaster-kit stand-ins attached to a character's right hand (`hand_r`, Quaternius UE skeleton). */
interface HeldDef { file: string; scale: number; pos: [number, number, number]; }

const KIT = 'assets/weapons/kenney-blaster-kit/';
// Bone frame in the aim pose (measured): hand +Y points forward (towards the fingers), hand +Z is up, hand +X is world -X.
// The weapon's own +Z (barrel) -> bone +Y, weapon +Y (up) -> bone +Z, weapon +X -> bone -X  == 180 deg about (0,1,1)/sqrt2.
const HAND_Q = new THREE.Quaternion(0, Math.SQRT1_2, Math.SQRT1_2, 0);

export const HELD: Record<string, HeldDef> = {
  pistol: { file: 'blaster-b.glb', scale: 0.5, pos: [0, 0.07, 0.015] },
  smg: { file: 'blaster-h.glb', scale: 0.5, pos: [0, 0.07, 0.015] },
  shotgun: { file: 'blaster-d.glb', scale: 0.55, pos: [0, 0.06, 0.02] },
  rifle: { file: 'blaster-f.glb', scale: 0.5, pos: [0, 0.06, 0.02] },
  rpg: { file: 'blaster-e.glb', scale: 0.55, pos: [0, -0.3, 0.1] },
};

interface Node { pivot: THREE.Group; muzzle: THREE.Vector3 }

/** Per-character set of hand-held weapon meshes; show(key) swaps, show(null) hides all. */
export class HeldWeapon {
  private nodes = new Map<string, Node>();
  private want: string | null = null;
  private hidden = false;
  private hand: THREE.Object3D | null = null;

  constructor(private model: CharacterModel, keys: string[] = Object.keys(HELD)) {
    model.whenReady.then(() => {
      this.hand = model.object.getObjectByName('hand_r') ?? null;
      if (!this.hand) return;
      for (const k of keys) this.build(k);
    }).catch(() => {});
  }

  private async build(key: string) {
    const d = HELD[key];
    if (!d || !this.hand) return;
    try {
      const { scene } = await Assets.clone(KIT + d.file);
      const box = new THREE.Box3().setFromObject(scene);
      const pivot = new THREE.Group();
      pivot.position.set(...d.pos);
      pivot.quaternion.copy(HAND_Q);
      pivot.scale.setScalar(d.scale);
      pivot.add(scene);
      scene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = false; } });
      pivot.visible = false;
      this.hand.add(pivot);
      this.nodes.set(key, { pivot, muzzle: new THREE.Vector3(0, (box.min.y + box.max.y) * 0.5 + 0.03, box.max.z) });
      this.apply();
    } catch (e) { console.warn('held weapon failed', key, e); }
  }

  /** attach a custom hand prop (melee weapons): `obj` is modelled along +Z with the grip at the origin */
  addProp(key: string, obj: THREE.Object3D) {
    const make = () => {
      const pivot = new THREE.Group();
      pivot.position.set(0, 0.07, 0.015); pivot.quaternion.copy(HAND_Q); pivot.add(obj); pivot.visible = false;
      this.hand!.add(pivot);
      this.nodes.set(key, { pivot, muzzle: new THREE.Vector3() });
      this.apply();
    };
    if (this.hand) make(); else this.model.whenReady.then(() => { if (this.hand) make(); }).catch(() => {});
  }

  show(key: string | null) { if (key === this.want) return; this.want = key; this.apply(); }
  setHidden(h: boolean) { if (h === this.hidden) return; this.hidden = h; this.apply(); }
  get shown(): string | null { return this.hidden ? null : this.want; }

  private apply() { for (const [k, n] of this.nodes) n.pivot.visible = !this.hidden && k === this.want; }

  /** World position of the muzzle tip of the shown weapon (false if there is none). Updates the bone matrices first. */
  muzzleWorld(out: THREE.Vector3): boolean {
    const n = this.want ? this.nodes.get(this.want) : undefined;
    if (!n || this.hidden) return false;
    n.pivot.updateWorldMatrix(true, false);
    out.copy(n.muzzle).applyMatrix4(n.pivot.matrixWorld);
    return true;
  }
}

/** simple primitive melee props for addProp() */
export function makeMeleeProp(key: 'bat' | 'knife'): THREE.Object3D {
  const g = new THREE.Group();
  if (key === 'bat') {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.018, 0.85, 10).rotateX(Math.PI / 2).translate(0, 0, 0.35), new THREE.MeshStandardMaterial({ color: 0x9a6a36, roughness: 0.6 }));
    m.castShadow = true; g.add(m);
  } else {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.034, 0.2).translate(0, 0, 0.16), new THREE.MeshStandardMaterial({ color: 0xcfd6dd, metalness: 0.9, roughness: 0.25 }));
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.03, 0.1).translate(0, 0, 0.0), new THREE.MeshStandardMaterial({ color: 0x1c1c20, roughness: 0.8 }));
    blade.castShadow = true; g.add(blade, grip);
  }
  return g;
}
