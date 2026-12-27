import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// S4361 - Downtown Skywalk, shadow rebuild. The shadow is the cover: a steel
// skywalk foot over the pavement east of street x = 82 throws one long shadow
// that sweeps across the kerb as the sun moves. Cross only while the shadow
// covers the kerb. One offer starts a 150-second dash for PAY.petty; an open
// crossing costs 10 seconds; 6 covered crossings pay PAY.job.
const CX = 94, CZ = -205;
const KERB_X = 92; // road edge (91) + 1: the crossing point on the kerb
const DECK_Y = 3.2, RUN_SECONDS = 150, OPEN_COST = 10, GOAL = 6, NEAR = 300;
const SWEEP_PERIOD = 14, SWEEP_AMP = 7, COVER_HALF = 3.0;

function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DowntownSkywalkDash implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private covered = 0;
  private crossCd = 0;
  private shadowX = KERB_X;
  private isCovered = false;
  private ring!: InstHandle;
  private shadow!: InstHandle;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 10 };

  constructor(private game: Game) {
    (game as any).downtownSkywalkDash = this;
    this.group.name = 'downtown-skywalk-dash';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffb020, owner: this.group });
    this.shadow = inst.add('shadow', { x: KERB_X, y: 0.05, z: CZ, sx: 3.5, sy: 1, sz: 6, color: 0x1a2430, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const steel: THREE.BufferGeometry[] = [], glass: THREE.BufferGeometry[] = [];
    const box = (parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, rz = 0) => {
      const g = tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), color);
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z); parts.push(g);
    };
    // One steel skywalk foot: deck beams along z, end posts, side rails, amber trim.
    box(steel, 0.2, 0.2, 8.4, CX - 0.55, DECK_Y, CZ, 0x8b97a3);
    box(steel, 0.2, 0.2, 8.4, CX + 0.55, DECK_Y, CZ, 0x8b97a3);
    for (const dz of [-4.1, 4.1]) for (const dx of [-0.55, 0.55])
      box(steel, 0.2, DECK_Y, 0.2, CX + dx, DECK_Y / 2, CZ + dz, 0x6f7c88);
    for (const dx of [-0.62, 0.62]) box(steel, 0.08, 0.08, 8.4, CX + dx, DECK_Y + 0.95, CZ, 0xaeb9c4);
    for (let i = 0; i <= 4; i++) for (const dx of [-0.62, 0.62])
      box(steel, 0.07, 0.95, 0.07, CX + dx, DECK_Y + 0.48, CZ - 3.6 + i * 1.8, 0x8b97a3);
    for (let i = 0; i < 4; i++) box(steel, 2.5, 0.12, 0.12, CX, DECK_Y - 0.18, CZ - 3.2 + i * 2.1, 0x6f7c88);
    box(steel, 2.5, 0.07, 0.07, CX, DECK_Y + 0.14, CZ - 4.15, 0xffb020);
    box(steel, 2.5, 0.07, 0.07, CX, DECK_Y + 0.14, CZ + 4.15, 0xffb020);
    // The shadow rail: one angled beam reaching west over the kerb - its shade is the cover.
    box(steel, 6.2, 0.16, 0.16, CX - 1.6, DECK_Y + 1.35, CZ, 0x39424c, 0.16);
    box(steel, 0.14, 1.5, 0.14, CX - 4.4, DECK_Y + 0.75, CZ, 0x39424c);
    // SKY sign pole (warm-white neon text itself comes from PropKit).
    box(steel, 0.14, 4.6, 0.14, CX + 2.2, 2.3, CZ, 0x39424c);
    box(steel, 0.5, 0.08, 0.5, CX + 2.2, 0.04, CZ, 0x39424c);
    // Foot-lamp pole (head is its own emissive mesh below).
    box(steel, 0.14, 4.2, 0.14, CX + 2.2, 2.1, CZ + 3.4, 0x39424c);
    box(steel, 0.5, 0.08, 0.5, CX + 2.2, 0.04, CZ + 3.4, 0x39424c);
    const steelGeo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (steelGeo) {
      this.myGeos.push(steelGeo);
      const mesh = new THREE.Mesh(steelGeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One glass panel: the deck floor.
    box(glass, 2.24, 0.07, 7.9, CX, DECK_Y + 0.1, CZ, 0x9fd8e8);
    const glassGeo = mergeGeometries(glass, false);
    glass.forEach((g) => g.dispose());
    if (glassGeo) {
      this.myGeos.push(glassGeo);
      const mesh = new THREE.Mesh(glassGeo, mats.std({ color: 0xa8dcea, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Foot lamp head: the one moving emissive material (bright warm-white when covered).
    this.lampMat = mats.unique({ color: 0x442200, emissive: 0xffb020, emissiveIntensity: 0.6, roughness: 0.4 });
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.3, 0.38), this.lampMat);
    head.position.set(CX + 2.2, 4.35, CZ + 3.4);
    head.castShadow = false;
    this.myGeos.push(head.geometry);
    this.group.add(head);
    // PropKit dressing (5 props, all east of the road, off the lanes).
    props.add(this.group, 'neon', { x: CX + 2.2, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SKY', color: 0xfff2cc });
    props.add(this.group, 'lamp', { x: CX + 3.5, z: CZ - 5, color: 0xffb020 });
    props.add(this.group, 'floodlight', { x: CX + 3.5, z: CZ + 5.5, rotY: -Math.PI / 2, color: 0xffb020 });
    props.add(this.group, 'sign', { x: CX + 3.5, z: CZ - 1.5, rotY: -Math.PI / 2, text: 'SHADOW\nCROSS', color: 0xffb020 });
    props.add(this.group, 'crates', { x: CX + 4, z: CZ + 1.8, rotY: 0.3, color: 0x8a6a40 });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'skywalk shadow dash')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.timeLeft = RUN_SECONDS; this.covered = 0; this.crossCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-skywalk-dash', text: 'Shadow Crossing: 6 covered crossings' });
    this.game.hud.toast('SHADOW CROSSING', `Cross under the shadow - 6 pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { if (this.running) this.endRun(false, 'Dash cancelled'); }

  private endRun(win: boolean, msg: string) {
    this.running = false;
    if (win) this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow crossing' });
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'downtown-skywalk-dash' });
    this.game.hud.toast(win ? 'SHADOW BANKED' : 'DASH OVER', msg);
    this.setHud('');
  }

  private cross() {
    if (!this.running || this.crossCd > 0) return;
    this.crossCd = 1;
    if (this.isCovered) {
      this.covered++;
      this.game.hud.toast('COVERED CROSSING', `${this.covered}/6 under the shadow`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.covered >= GOAL) this.endRun(true, `+${PAY.job} dollars banked`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - OPEN_COST);
      this.game.hud.toast('OPEN CROSSING', `-${OPEN_COST}s - wait for the shadow`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.endRun(false, 'Time ran out');
    }
  }

  private stepShadow() {
    // Sun bias from the clock of day, plus the sweep itself: the shade drifts
    // east-west so the kerb is covered for a few seconds, then left open.
    const tod = this.game.gfx.timeOfDay;
    const base = CX - 2 + Math.sin((tod - 12) * Math.PI / 12) * 2;
    this.shadowX = base + SWEEP_AMP * Math.sin(this.game.time * Math.PI * 2 / SWEEP_PERIOD);
    this.isCovered = Math.abs(this.shadowX - KERB_X) < COVER_HALF;
    this.shadow.setTRS(this.shadowX, 0.05, CZ, 3.5, 1, 6);
    this.ring.setColor(this.isCovered ? 0x3cdc5a : 0xffb020);
    if (this.lampMat) {
      this.lampMat.emissive.setHex(this.isCovered ? 0xfff2cc : 0xffb020);
      this.lampMat.emissiveIntensity = this.isCovered ? 1.8 : 0.45;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.stepShadow();
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.running) {
      if (nearPlayer && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'downtown-skywalk-dash-start', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start Shadow Crossing - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud(`Shadow Crossing - 6 covered crossings pay ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    if (this.crossCd > 0) this.crossCd -= dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out'); return; }
    if (nearPlayer && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'downtown-skywalk-dash', x: CX, y: 1, z: CZ, r: 5, priority: 4,
        label: this.isCovered ? `Cross under the shadow ${this.covered + 1}/6` : `Cross in the open - -${OPEN_COST}s`,
        act: () => this.cross(),
      });
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(`SHADOW ${this.covered}/6 - ${Math.ceil(this.timeLeft)}s - ${this.isCovered ? 'COVERED' : 'OPEN'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, covered: this.covered, shadowX: Math.round(this.shadowX * 10) / 10, isCovered: this.isCovered, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.ring?.remove();
    this.shadow?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat?.dispose();
    delete (this.game as any).downtownSkywalkDash;
  }
}
