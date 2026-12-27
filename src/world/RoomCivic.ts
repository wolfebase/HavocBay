/**
 * S22 — Civic interiors: three freestanding walk-in pavilions on block corners.
 * Hospital ER (-101, 145): reception that heals, 4 beds, IV stands, waiting chairs,
 * a patrolling nurse. Police station (101, -145): front desk with a bail service
 * (clear wanted for 200 dollars), 2 barred holding cells, patrolling officer.
 * Fire station (-101, -145): parked engine with beacon, a raised drill platform
 * and a slide-down pole (E at the steps climbs, E at the pole slides).
 * Respawn hook: after a death Lifecycle drops the player on the street; if they
 * landed at its hospital / police spots, Civic moves them inside the matching
 * building (unless Properties already sent them home). debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';

const FY = 0.18, W = 14, D = 10, H = 3.6;
const WHITE = 0xf0ece2, TEAL = 0x2a8a8a, NAVY = 0x24365e, RED = 0xa8231f, DARK = 0x23252a, WOOD = 0x6a4630, GOLD = 0xc9a227;

interface Bldg {
  name: string; cx: number; cz: number; front: 1 | -1; // front face: +1 = +z, -1 = -z
  group: THREE.Group; light: THREE.PointLight; doorPivot: THREE.Group; doorCol: RAPIER.Collider;
  doorOpen: number; people: CharacterModel[]; visible: boolean;
}
interface Walker { m: CharacterModel; pos: THREE.Vector3; to: THREE.Vector3; from: THREE.Vector3; speed: number }

export class RoomCivic implements System {
  private hint: HTMLDivElement;
  private bldgs: Bldg[] = [];
  private walkers: Walker[] = [];
  private crossMat!: THREE.MeshStandardMaterial;
  private beaconMat!: THREE.MeshStandardMaterial;
  private poleRing!: THREE.Mesh;
  private poleSlide = 0;
  private heals = 0; private bails = 0; private slides = 0; private climbs = 0;
  private wasDead = false; private lastCause = '';
  private cd = 0;
  private disposed = false;
  private cols: RAPIER.Collider[] = [];
  private myTex: THREE.Texture[] = [];

  constructor(private game: Game) {
    (game as any).civic = this;
    this.hint = document.createElement('div');
    this.hint.id = 'civic-hint';
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.game.bus.on('playerDied', (e) => { this.lastCause = e.cause; });
    this.buildHospital(); this.buildPolice(); this.buildFire();
    for (const b of this.bldgs) { b.group.visible = false; this.game.gfx.scene.add(b.group); }
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.bldgs.some((b) => b.visible), visible: this.bldgs.some((b) => b.visible),
      hospital: { x: -101, z: 145, visible: this.bldgs[0]?.visible ?? false, doorOpen: +(this.bldgs[0]?.doorOpen ?? 0).toFixed(2) },
      police: { x: 101, z: -145, visible: this.bldgs[1]?.visible ?? false, doorOpen: +(this.bldgs[1]?.doorOpen ?? 0).toFixed(2) },
      fire: { x: -101, z: -145, visible: this.bldgs[2]?.visible ?? false, doorOpen: +(this.bldgs[2]?.doorOpen ?? 0).toFixed(2) },
      people: this.bldgs.reduce((n, b) => n + b.people.length, 0),
      heals: this.heals, bails: this.bails, slides: this.slides, climbs: this.climbs,
      poleSlide: +this.poleSlide.toFixed(2), playerDist: +Math.hypot(p.x + 101, p.z - 145).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  /** Doorstep inside the matching building (used by respawn / tests). */
  respawnPoint(cause: string): THREE.Vector3 {
    if (cause === 'busted') return new THREE.Vector3(101, FY, -145 + D / 2 - 2.2);
    return new THREE.Vector3(-101, FY, 145 - D / 2 + 2.2);
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
    this.cols.push(c); return c;
  }

  private walkDispose(o: THREE.Object3D, skip: Set<THREE.Object3D>, seenG: Set<THREE.BufferGeometry>, seenM: Set<THREE.Material>) {
    if (skip.has(o)) return;
    const anyO = o as any;
    if (anyO.geometry && !seenG.has(anyO.geometry)) { seenG.add(anyO.geometry); anyO.geometry.dispose(); }
    const mlist = Array.isArray(anyO.material) ? anyO.material : anyO.material ? [anyO.material] : [];
    for (const m of mlist as THREE.Material[]) {
      if (seenM.has(m) || (m.userData as any)?.sharedMat || m === sharedDressMaterial()) continue;
      seenM.add(m);
      for (const k in m) { const v = (m as any)[k]; if (v?.isTexture && v.isCanvasTexture) v.dispose(); }
      m.dispose();
    }
    if (anyO.isInstancedMesh) anyO.dispose();
    for (const child of [...o.children]) this.walkDispose(child, skip, seenG, seenM);
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.hint.remove();
    delete (this.game as any).civic;
    for (const b of this.bldgs) {
      this.game.gfx.scene.remove(b.group);
      const skip = new Set<THREE.Object3D>(b.people.map((m) => m.object));
      this.walkDispose(b.group, skip, new Set(), new Set());
    }
    for (const t of this.myTex) t.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0; this.myTex.length = 0;
  }
  private person(b: Bldg, def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit') {
    const m = new CharacterModel(def);
    m.applyLook(look); m.object.position.set(x, y, z); m.object.rotation.y = yaw; m.object.visible = false;
    b.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    b.people.push(m); return m;
  }
  private walker(b: Bldg, def: typeof MODELS.man, look: Look, from: [number, number], to: [number, number], speed: number) {
    const m = this.person(b, def, look, b.cx + from[0], FY, b.cz + from[1], Math.PI / 2, 'walk');
    this.walkers.push({ m, pos: new THREE.Vector3(b.cx + from[0], FY, b.cz + from[1]), from: new THREE.Vector3(b.cx + from[0], FY, b.cz + from[1]), to: new THREE.Vector3(b.cx + to[0], FY, b.cz + to[1]), speed });
  }

  /** Shell: slab, checker floor, walls with a 2.4 m door gap on the front, roof, sign. Returns the DressKit. */
  private shell(b: Bldg, wall: number, accent: number, signText: string, signGlow: string) {
    const k = new DressKit(256);
    const X = (u: number) => b.cx + u, Z = (v: number) => b.cz + v * 1; // v is local; front face is v = front * D/2
    const fz = b.front * D / 2;
    k.box(b.cx, FY - 0.12, b.cz, W + 0.6, 0.12, D + 0.6, 0x8a8a86);
    for (let i = 0; i < 28; i++) for (let j = 0; j < 20; j++)
      k.box(X(-W / 2 + 0.25 + i * 0.5), FY, b.cz - D / 2 + 0.25 + j * 0.5, 0.5, 0.02, 0.5, (i + j) % 2 ? wall : 0xd8d2c4, 0, 0, 2);
    // back wall (opposite the door), side walls
    k.box(b.cx, FY, b.cz - fz, W, H, 0.15, wall);
    for (const s of [-1, 1]) k.box(X(s * W / 2), FY, b.cz, 0.15, H, D, wall);
    // front wall with door gap at u=0
    for (const s of [-1, 1]) k.box(X(s * 3.7), FY, Z(fz), 4.3, H, 0.15, wall);
    k.box(b.cx, FY + 2.6, Z(fz), 2.4, H - 2.6, 0.15, wall);
    for (const s of [-1, 1]) { k.box(X(s * 3.7), FY + 1.0, Z(fz - b.front * 0.08), 4.3, 0.06, 0.1, accent); k.box(X(s * 3.7), FY + 2.5, Z(fz - b.front * 0.08), 4.3, 0.06, 0.1, accent); }
    // roof + parapet
    k.box(b.cx, FY + H, b.cz, W + 0.3, 0.12, D + 0.3, 0x3a3a40);
    for (const s of [-1, 1]) { k.box(X(s * (W / 2 + 0.05)), FY + H + 0.12, b.cz, 0.2, 0.4, D + 0.3, accent); k.box(b.cx, FY + H + 0.12, b.cz + s * (D / 2 + 0.05), W + 0.3, 0.4, 0.2, accent); }
    // sign board + canvas sign facing out
    k.box(b.cx, FY + H + 0.55, Z(fz + b.front * 0.2), 8.4, 0.9, 0.18, 0x1a1a1c);
    const tex = canvasTex(640, 72, (g) => {
      g.fillStyle = '#101014'; g.fillRect(0, 0, 640, 72);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = signGlow; g.shadowBlur = 14; g.fillStyle = '#ffffff'; g.fillText(signText, 320, 38);
    });
    this.myTex.push(tex);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(8.2, 0.88), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.15, roughness: 0.4 }));
    sign.position.set(b.cx, FY + H + 0.55, Z(fz + b.front * 0.32)); if (b.front < 0) sign.rotation.y = Math.PI;
    b.group.add(sign);
    // colliders
    this.solid(b.cx, FY, b.cz - fz, W / 2, H / 2, 0.08);
    for (const s of [-1, 1]) { this.solid(X(s * W / 2), FY, b.cz, 0.08, H / 2, D / 2); this.solid(X(s * 3.7), FY, Z(fz), 2.15, H / 2, 0.08); }
    this.solid(b.cx, FY + 2.6, Z(fz), 1.2, (H - 2.6) / 2, 0.08);
    // swing door leaf, hinged at u=-1.2
    const dg = new THREE.BoxGeometry(2.4, 2.58, 0.05).translate(1.2, 1.29, 0);
    b.doorPivot.add(new THREE.Mesh(dg, mats.std({ color: accent, roughness: 0.35, metalness: 0.5 })));
    b.doorPivot.position.set(X(b.front > 0 ? -1.2 : 1.2), FY, Z(fz));
    if (b.front < 0) b.doorPivot.rotation.y = Math.PI;
    b.group.add(b.doorPivot);
    b.doorCol = this.solid(b.cx, FY, Z(fz), 1.2, 1.3, 0.06);
    const glass = mats.std({ color: 0x9ab8c4, transparent: true, opacity: 0.25, roughness: 0.05, metalness: 0.6, depthWrite: false });
    for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(4.3, 1.4, 0.03), glass); p.position.set(X(s * 3.7), FY + 1.75, Z(fz)); p.renderOrder = 2; b.group.add(p); }
    return k;
  }
  private mkBldg(name: string, cx: number, cz: number, front: 1 | -1): Bldg {
    const b: Bldg = { name, cx, cz, front, group: new THREE.Group(), light: new THREE.PointLight(0xffe8c0, 0, 18, 1.6), doorPivot: new THREE.Group(), doorCol: undefined as unknown as RAPIER.Collider, doorOpen: 0, people: [], visible: false };
    b.light.position.set(cx, FY + H - 0.4, cz); b.group.add(b.light); return b;
  }
  private finish(b: Bldg, k: DressKit) { k.flush(b.group, b.name.toLowerCase().replace(/\s+/g, '-'), sharedDressMaterial(), 420, true); }

  private buildHospital() {
    const b = this.mkBldg('hospital', -101, 145, 1); this.bldgs.push(b);
    const k = this.shell(b, WHITE, TEAL, 'HAVOC BAY GENERAL', '#36e0d8');
    const X = (u: number) => b.cx + u, Z = (v: number) => b.cz + v;
    // reception desk (front-left) + monitor + clipboard board
    k.box(X(-3.4), FY, Z(-2.6), 4.2, 1.05, 0.7, TEAL); k.box(X(-3.4), FY + 1.05, Z(-2.6), 4.3, 0.05, 0.8, 0xf2ead8);
    k.box(X(-4.2), FY + 1.1, Z(-2.95), 0.5, 0.4, 0.03, 0x101418, 0, 1.2); k.box(X(-2.6), FY + 1.1, Z(-2.95), 0.5, 0.4, 0.03, 0x101418, 0, 1.2);
    k.box(X(-6.3), FY + 1.6, Z(-4.3), 0.06, 1.4, 2.0, DARK); k.box(X(-6.28), FY + 1.6, Z(-4.3), 0.02, 1.2, 1.8, 0xbfe8e8, 0, 1.0);
    this.solid(X(-3.4), FY, Z(-2.6), 2.1, 0.53, 0.36);
    // 4 beds along the back wall with blankets, pillows, IV stands
    const blankets = [0x3a7ab8, 0xb85a7a, 0x4a9a5a, 0xd9a03a];
    for (let i = 0; i < 4; i++) {
      const x = X(-5.25 + i * 3.5), z = Z(4.0);
      k.box(x, FY, z, 1.1, 0.35, 2.2, 0x8a9098); k.box(x, FY + 0.35, z, 1.0, 0.18, 2.1, 0xf4f4f2);
      k.box(x, FY + 0.53, z - 0.75, 0.9, 0.12, 0.5, blankets[i]); k.box(x, FY + 0.53, z + 0.85, 0.8, 0.09, 0.4, 0xffffff);
      k.prism(x + 0.7, FY, z - 0.6, 0.025, 1.8, 0xc8ccd0, 6); k.lump(x + 0.7, FY + 1.8, z - 0.6, 0.12, 0.18, 0.12, 0xffe9ec, 0, 0);
      this.solid(x, FY, z, 0.55, 0.35, 1.1);
    }
    // waiting chairs (front-right) + stretcher
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
      const x = X(1.5 + c * 1.4), z = Z(-1.2 + r * 1.4);
      k.box(x, FY, z, 0.7, 0.45, 0.7, TEAL); k.box(x, FY + 0.45, z + 0.3, 0.7, 0.5, 0.1, TEAL); this.solid(x, FY, z, 0.35, 0.23, 0.35);
    }
    k.box(X(4.6), FY + 0.5, Z(1.6), 0.7, 0.08, 2.0, 0xc8262c); k.prism(X(4.6), FY, Z(0.7), 0.03, 0.5, 0xc8ccd0, 6); k.prism(X(4.6), FY, Z(2.5), 0.03, 0.5, 0xc8ccd0, 6);
    this.solid(X(4.6), FY, Z(1.6), 0.35, 0.29, 1.0);
    // glowing red cross above the door (live)
    this.crossMat = mats.unique({ color: 0xffffff, emissive: 0xff2030, emissiveIntensity: 1.6, roughness: 0.3 });
    const cross = new THREE.Group();
    const bar1 = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.3, 0.06), this.crossMat); const bar2 = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.1, 0.06), this.crossMat);
    cross.add(bar1, bar2); cross.position.set(X(0), FY + 3.1, Z(D / 2) + 0.12); b.group.add(cross);
    // lamps
    for (const [u, v] of [[-3, -1], [3, -1], [0, 2.5]] as [number, number][]) { k.prism(X(u), FY + H - 0.5, Z(v), 0.18, 0.22, TEAL, 10); k.lump(X(u), FY + H - 0.62, Z(v), 0.08, 0.08, 0.08, 0xfff0d0, 0, 1.8); }
    this.finish(b, k);
    // people: receptionist, 2 patients on beds, 1 waiting visitor, patrolling nurse
    const nurseLook = randomLook('casual', true, () => 0.31); nurseLook.top = 0xffffff; nurseLook.bottom = 0x2a8a8a; nurseLook.jacket = null;
    this.person(b, MODELS.woman, nurseLook, X(-3.4), FY, Z(-3.6), 0, 'idle');
    this.person(b, MODELS.man, randomLook('casual', false, () => 0.42), X(-5.25), FY + 0.55, Z(4.0), 0, 'sit');
    this.person(b, MODELS.woman, randomLook('casual', true, () => 0.57), X(-1.75), FY + 0.55, Z(4.0), 0, 'sit');
    this.person(b, MODELS.man, randomLook('casual', false, () => 0.68), X(2.9), FY, Z(-1.2), Math.PI, 'sit');
    this.walker(b, MODELS.woman, (() => { const l = randomLook('casual', true, () => 0.83); l.top = 0xffffff; l.bottom = 0x2a8a8a; return l; })(), [-3, -1], [0, 2.6], 1.0);
  }

  private buildPolice() {
    const b = this.mkBldg('police', 101, -145, -1); this.bldgs.push(b);
    const k = this.shell(b, WHITE, NAVY, 'HAVOC BAY POLICE', '#5aa0ff');
    const X = (u: number) => b.cx + u, Z = (v: number) => b.cz + v;
    // front desk (north side, facing the door) + officer behind it + radio board
    k.box(X(-2.5), FY, Z(-2.4), 4.6, 1.05, 0.7, NAVY); k.box(X(-2.5), FY + 1.05, Z(-2.4), 4.7, 0.05, 0.8, 0xf2ead8);
    k.box(X(-4.4), FY + 1.6, Z(-4.4), 0.06, 1.4, 2.4, DARK); k.box(X(-4.36), FY + 1.6, Z(-4.4), 0.02, 1.2, 2.2, 0xffe9a0, 0, 1.1);
    k.box(X(4.5), FY, Z(-1.8), 1.2, 0.9, 0.6, WOOD); this.solid(X(4.5), FY, Z(-1.8), 0.6, 0.45, 0.3);
    this.solid(X(-2.5), FY, Z(-2.4), 2.3, 0.53, 0.36);
    // two holding cells along the back wall: bars, bunk, bench
    for (const cx of [-4.4, -0.6]) {
      const x = X(cx), z = Z(3.9);
      k.box(x, FY, z, 3.2, 0.12, 1.6, 0x8a9098); k.box(x, FY + 0.12, z, 3.2, 0.45, 1.6, 0x6a7078);
      for (let i = 0; i < 7; i++) k.box(x - 1.45 + i * 0.48, FY, z - 0.85, 0.05, 2.3, 0.05, 0x3a3f46);
      k.box(x - 1.2, FY + 0.4, z + 0.4, 1.2, 0.12, 0.5, 0x2a3f66); k.box(x - 1.2, FY + 0.52, z + 0.4, 1.15, 0.08, 0.45, 0xb85a3a);
      this.solid(x, FY, z, 1.6, 0.3, 0.8); this.solid(x, FY, z - 0.85, 1.6, 1.15, 0.05);
    }
    // waiting benches + potted plant
    for (const u of [3.5, 5.2]) { k.box(X(u), FY, Z(1.4), 1.4, 0.45, 0.7, WOOD); this.solid(X(u), FY, Z(1.4), 0.7, 0.23, 0.35); }
    k.box(X(6.3), FY, Z(-4.3), 0.6, 0.5, 0.6, 0x3a5a34); k.lump(X(6.3), FY + 0.5, Z(-4.3), 0.35, 0.45, 0.35, 0x3a7a34);
    this.solid(X(6.3), FY, Z(-4.3), 0.3, 0.25, 0.3);
    for (const [u, v] of [[-2, -0.5], [3, -0.5], [0, 2.2]] as [number, number][]) { k.prism(X(u), FY + H - 0.5, Z(v), 0.18, 0.22, NAVY, 10); k.lump(X(u), FY + H - 0.62, Z(v), 0.08, 0.08, 0.08, 0xfff0d0, 0, 1.8); }
    this.finish(b, k);
    this.person(b, MODELS.man, randomLook('police', false, () => 0.5), X(-2.5), FY, Z(-3.4), 0, 'idle');
    this.person(b, MODELS.man, randomLook('gang', false, () => 0.26), X(-4.4), FY, Z(3.9), Math.PI, 'sit');
    this.person(b, MODELS.woman, randomLook('casual', true, () => 0.44), X(3.5), FY, Z(1.4), Math.PI, 'sit');
    this.walker(b, MODELS.man, randomLook('police', false, () => 0.61), [-2, 0.6], [4.5, 0.6], 1.15);
    this.walker(b, MODELS.man, randomLook('police', false, () => 0.72), [5.5, -3.5], [5.5, 2.5], 1.05);
  }

  private buildFire() {
    const b = this.mkBldg('fire', -101, -145, -1); this.bldgs.push(b);
    const k = this.shell(b, WHITE, RED, 'STATION 7 - FIRE', '#ff5a3a');
    const X = (u: number) => b.cx + u, Z = (v: number) => b.cz + v;
    // parked engine: body, cab, ladder, hose bed, wheels (live meshes)
    k.box(X(0), FY, Z(-0.8), 6.6, 1.25, 2.2, RED); k.box(X(0), FY + 1.25, Z(-0.8), 6.8, 0.08, 2.3, 0xf2ead8);
    k.box(X(2.6), FY, Z(-0.8), 1.7, 1.05, 2.0, 0xb81f1a); k.box(X(2.6), FY + 1.05, Z(-0.8), 1.7, 0.55, 2.0, 0x9ab8c4, 0, 0.5);
    k.box(X(-1.2), FY + 1.33, Z(-0.8), 5.2, 0.08, 0.5, 0xc8ccd0);
    for (let i = 0; i < 5; i++) k.box(X(-3.3 + i * 1.1), FY + 1.35, Z(-0.8), 0.05, 0.14, 0.7, 0x8a9098);
    k.box(X(-2.4), FY + 1.0, Z(-0.8), 2.2, 0.3, 1.4, 0xd8d8d8); // hose bed
    this.solid(X(0), FY, Z(-0.8), 3.3, 0.63, 1.1);
    const wheelMat = mats.std({ color: 0x1a1a1c, roughness: 0.85 });
    for (const [u, v] of [[-2.3, -1.85], [-2.3, 0.25], [2.3, -1.85], [2.3, 0.25]] as [number, number][]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 14), wheelMat);
      w.rotation.x = Math.PI / 2; w.position.set(X(u), FY + 0.45, Z(v)); b.group.add(w);
    }
    this.beaconMat = mats.unique({ color: 0xff4040, emissive: 0xff2020, emissiveIntensity: 1.6, roughness: 0.3 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.beaconMat);
    beacon.position.set(X(2.6), FY + 1.85, Z(-0.8)); b.group.add(beacon);
    // drill platform (back, +z) + steps + pole
    k.box(X(-4.4), FY + 2.05, Z(3.6), 4.6, 0.15, 2.0, WOOD); k.box(X(-4.4), FY, Z(3.6), 4.6, 2.05, 0.12, WOOD);
    this.solid(X(-4.4), FY + 2.05, Z(3.6), 2.3, 0.15, 1.0);
    for (let i = 0; i < 4; i++) k.box(X(-1.6), FY + i * 0.45, Z(3.6 - i * 0.1), 0.8, 0.45, 1.6, WOOD);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, H - 0.3, 10), mats.std({ color: 0xc8ccd0, roughness: 0.35, metalness: 0.8 }));
    pole.position.set(X(-4.4), FY + (H - 0.3) / 2 + 0.15, Z(3.6)); b.group.add(pole);
    this.poleRing = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.035, 8, 16), mats.std({ color: 0xffd76a, emissive: 0xffaa00, emissiveIntensity: 0.8, metalness: 0.6, roughness: 0.3 }));
    this.poleRing.position.set(X(-4.4), FY + H - 0.6, Z(3.6)); b.group.add(this.poleRing);
    // gear lockers + benches
    for (let i = 0; i < 3; i++) { k.box(X(-6.3 + i * 0.8), FY, Z(0.5), 0.7, 2.0, 0.5, 0x8a9098); k.box(X(-6.3 + i * 0.8), FY + 1.05, Z(0.22), 0.04, 0.3, 0.3, 0xffd76a, 0, 1.2); this.solid(X(-6.3 + i * 0.8), FY, Z(0.5), 0.35, 1.0, 0.25); }
    for (const [u, v] of [[-2, -2.8], [3, -2.8], [0, 1.5]] as [number, number][]) { k.prism(X(u), FY + H - 0.5, Z(v), 0.18, 0.22, RED, 10); k.lump(X(u), FY + H - 0.62, Z(v), 0.08, 0.08, 0.08, 0xfff0d0, 0, 1.8); }
    this.finish(b, k);
    const ff = (rng: () => number) => { const l = randomLook('worker', false, rng); l.top = 0xd8452a; l.jacket = null; return l; };
    this.person(b, MODELS.man, ff(() => 0.51), X(2.6), FY, Z(-0.8), Math.PI, 'idle');
    this.person(b, MODELS.man, ff(() => 0.63), X(-4.4), FY + 2.2, Z(3.6), Math.PI, 'idle');
    this.person(b, MODELS.woman, ff(() => 0.74), X(4.5), FY, Z(1.2), 0, 'sit');
    this.walker(b, MODELS.man, ff(() => 0.85), [-5.5, 0.5], [5.5, 0.5], 1.1);
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player.position, cam = g.gfx.camera.position;
    this.cd = Math.max(0, this.cd - dt);
    // respawn hook: Lifecycle just dropped the player on the street
    if (this.wasDead && !g.dead && !g.player.vehicle) {
      if (this.lastCause === 'busted' && Math.hypot(p.x - 176, p.z + 152) < 25) g.player.teleport(this.respawnPoint('busted'));
      else if (this.lastCause !== 'busted' && Math.hypot(p.x + 70, p.z - 94) < 25) g.player.teleport(this.respawnPoint(''));
    }
    this.wasDead = g.dead;
    let text = '';
    for (const b of this.bldgs) {
      const near = Math.hypot(cam.x - b.cx, cam.z - b.cz) < 600;
      if (!near) { if (b.visible) { b.visible = false; b.group.visible = false; } continue; }
      if (!b.visible) { b.visible = true; b.group.visible = true; }
      if (Math.hypot(p.x - b.cx, p.z - b.cz) < 150) g.frameBlips.push({ x: b.cx, z: b.cz, color: b.name === 'hospital' ? '#3ad8d0' : b.name === 'police' ? '#5aa0ff' : '#ff5a3a' });
      b.light.intensity = 0.3 + g.gfx.night * 2.4;
      const dDoor = Math.hypot(p.x - b.cx, p.z - (b.cz + b.front * D / 2));
      const want = dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : 0;
      if (want && b.doorCol.isEnabled()) b.doorCol.setEnabled(false);
      b.doorOpen = THREE.MathUtils.clamp(b.doorOpen + (want ? 1 : -1) * dt / 0.4, 0, 1);
      if (b.doorOpen === 0 && !b.doorCol.isEnabled()) b.doorCol.setEnabled(true);
      const e = b.doorOpen * b.doorOpen * (3 - 2 * b.doorOpen);
      b.doorPivot.rotation.y = b.front > 0 ? -e * 1.9 : Math.PI + e * 1.9;
      for (const m of b.people) { m.object.visible = true; m.update(dt); }
      if (!g.player.vehicle && !text && Math.hypot(p.x - b.cx, p.z - b.cz) < 20) text = this.interact(b, dt);
    }
    if (!this.bldgs[0]?.visible && !this.bldgs[1]?.visible && !this.bldgs[2]?.visible) this.hint.style.opacity = '0';
    else { this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
    // walkers
    for (const w of this.walkers) {
      const ddx = w.to.x - w.pos.x, ddz = w.to.z - w.pos.z, d = Math.hypot(ddx, ddz);
      if (d < 0.15) { const t = w.to; w.to = w.from; w.from = t; }
      else { const step = Math.min(w.speed * dt, d); w.pos.x += (ddx / d) * step; w.pos.z += (ddz / d) * step; w.m.object.position.copy(w.pos); w.m.object.rotation.y = Math.atan2(ddx, ddz); }
    }
    // live bits
    if (this.crossMat) this.crossMat.emissiveIntensity = 1.2 + 0.7 * Math.sin(g.time * 2.4);
    if (this.beaconMat) this.beaconMat.emissiveIntensity = 1.2 + 1.1 * Math.max(0, Math.sin(g.time * 7));
    if (this.poleRing) {
      if (this.poleSlide > 0) { this.poleSlide = Math.max(0, this.poleSlide - dt / 0.45); const s = 1 - this.poleSlide; this.poleRing.position.y = FY + 3.0 - s * 2.8; }
      else this.poleRing.position.y = FY + H - 0.6;
    }
    return;
  }

  /** Returns hint text for the nearest interaction in `b`; handles E presses. */
  private interact(b: Bldg, dt: number): string {
    const g = this.game, p = g.player.position;
    const near = (x: number, z: number, r: number) => Math.hypot(p.x - x, p.z - z) < r;
    const press = g.input.pressed('KeyE');
    if (b.name === 'hospital') {
      if (near(b.cx - 3.4, b.cz - 2.0, 2.3)) {
        if (press && this.cd <= 0) { this.cd = 3; this.heals++; g.player.health = 100; g.player.armor = Math.max(g.player.armor, 25); g.bus.emit('toast', { big: 'TREATED', small: 'Health full, 25 armor. The nurse waves you off.' }); }
        return 'E - See the nurse (heal to full + 25 armor)';
      }
      return '';
    }
    if (b.name === 'police') {
      if (near(b.cx - 2.5, b.cz - 1.6, 2.3)) {
        if (press && this.cd <= 0) {
          if (g.wanted.level > 0 && g.player.cash >= 200) { this.cd = 3; this.bails++; charge(g, 200, 'bail'); g.wanted.clear(); g.bus.emit('toast', { big: 'BAIL POSTED', small: '200 dollars. Heat cleared - do not come back tonight.' }); }
          else if (g.wanted.level > 0) g.bus.emit('toast', { big: 'NO BAIL FUND', small: 'Bail is 200 dollars.' });
          else g.bus.emit('toast', { big: 'DESK', small: 'No heat on you. File a report? There is no report form.' });
        }
        return g.wanted.level > 0 ? 'E - Post bail (200 dollars, clears wanted)' : 'E - Front desk';
      }
      if (near(b.cx - 4.4, b.cz + 3.1, 2.2)) { if (press) g.bus.emit('toast', { big: 'HOLDING CELL', small: 'Prisoner waves. He says the biscuits are better outside.' }); return 'E - Talk through the bars'; }
      return '';
    }
    // fire
    if (near(b.cx - 4.4, b.cz + 3.6, 2.0) && p.y > 1.5) {
      if (press && this.cd <= 0) { this.cd = 1; this.slides++; this.poleSlide = 1; g.player.teleport(new THREE.Vector3(b.cx - 3.2, FY, b.cz + 3.6)); g.shake += 0.06; g.bus.emit('toast', { big: 'POLE SLIDE!', small: 'Down in one. Engine is ready if it is not already out.' }); }
      return 'E - Slide the pole';
    }
    if (near(b.cx - 1.6, b.cz + 3.6, 2.0) && p.y < 1.5) {
      if (press && this.cd <= 0) { this.cd = 1; this.climbs++; g.player.teleport(new THREE.Vector3(b.cx - 4.4, FY + 2.2, b.cz + 3.6)); g.bus.emit('toast', { big: 'DRILL PLATFORM', small: 'Now grab the pole.' }); }
      return 'E - Climb to the drill platform';
    }
    if (near(b.cx + 2.6, b.cz - 0.8, 3.2)) { if (press) g.bus.emit('toast', { big: 'ENGINE 7', small: 'Hydraulics hiss. The crew is off-shift - she stays parked.' }); return 'E - Check Engine 7'; }
    return '';
  }
}
