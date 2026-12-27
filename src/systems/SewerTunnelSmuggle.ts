import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const GX = -123, GZ = 68; // alley pocket 14 m off street z=82 (Sewer exposes no grate position API)
const NEAR = 300;
const RUN_SECS = 240;
const FLOOD_SECS = 90;
const FLOOD_GRACE = 12;
const HOLD_SECS = 1.5;
const GOLD = 0xffc93c;
const GOLD_CSS = '#ffc93c';
const RED_CSS = '#ff4444';
const TEAL_CSS = '#2ee6c8';

interface Stash { x: number; z: number; name: string; }
const STASHES: Stash[] = [
  { x: -132, z: 68, name: 'Manhole mouth' },
  { x: -116, z: 68, name: 'Culvert bend' },
  { x: -108, z: 68, name: 'Outlet grate' },
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}

export class SewerTunnelSmuggle implements System {
  static anchor = { x: GX, z: GZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private runT = 0;
  private floodT = FLOOD_SECS;
  private floodGrace = 0;
  private index = 0;
  private wins = 0;
  private ratAngle = 0;
  private ratPlayT = 0;
  private blip: Blip = { x: GX, z: GZ, color: GOLD_CSS, size: 10 };
  private grateRing!: InstHandle;
  private stashRing!: InstHandle;
  private beacon!: InstHandle;
  private floodMat: THREE.MeshStandardMaterial;
  private floodPlane: THREE.Mesh;
  private crate: THREE.Mesh;
  private crateGeo = new THREE.BoxGeometry(1.5, 1.1, 1.5);
  private rat: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).sewerTunnelSmuggle = this;
    this.group.name = 'sewer-tunnel-smuggle';
    this.game.gfx.scene.add(this.group);
    // Sewer (src/world/Sewer.ts) builds the underground tunnel but exposes no
    // surface grate coordinates - only ladders at x=82/164, z=-369. Fall back
    // to the brief's grate; the tunnel route runs east from it.
    try { void this.game.feature<{ debug?: () => unknown }>('Sewer')?.debug?.(); } catch { /* absent: fallback stands */ }
    this.buildDressing();
    this.grateRing = inst.add('ring', { x: GX, y: 0.06, z: GZ, scale: 3.2, color: 0x2ee6c8, owner: this.group });
    this.stashRing = inst.add('ring', { x: STASHES[0].x, y: 0.06, z: STASHES[0].z, scale: 2.4, color: GOLD, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: STASHES[0].x, y: 0, z: STASHES[0].z, sx: 1.2, sy: 24, sz: 1.2, color: GOLD, owner: this.group, visible: false });
    this.floodMat = mats.unique({ color: 0x14303c, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0 });
    this.myMats.push(this.floodMat);
    this.floodPlane = new THREE.Mesh(new THREE.PlaneGeometry(24, 10).rotateX(-Math.PI / 2), this.floodMat);
    this.myGeos.push(this.floodPlane.geometry);
    this.floodPlane.position.set(-120, 0.12, 67);
    this.floodPlane.visible = false;
    this.floodPlane.userData.noBatch = true;
    this.group.add(this.floodPlane);
    this.crate = new THREE.Mesh(this.crateGeo, mats.std({ color: 0x8a5a2a, roughness: 0.85 }));
    this.myGeos.push(this.crateGeo);
    this.crate.castShadow = false;
    this.crate.visible = false;
    this.crate.userData.noBatch = true;
    this.group.add(this.crate);
    // Rat lookout: a shrunken, masked character scurrying around the next stash.
    this.rat = new CharacterModel(MODELS.man);
    const look = randomLook('gang', false, () => 0.31);
    this.rat.applyLook({ ...look, skin: 0x6a625a, hair: null, top: 0x3a352f, bottom: 0x2a2622, shoes: 0x1a1815, hat: null, face: 'mask', accColor: 0x1c1a18 });
    this.rat.object.scale.setScalar(0.38);
    this.rat.object.visible = false;
    this.group.add(this.rat.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.runT > 0) this.endRun(false, 'You went down mid-smuggle'); });
    this.load();
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-sewer-tunnel-smuggle') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-sewer-tunnel-smuggle', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 4; }
  private busy(): boolean { return this.runT > 0; }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    // Grate, rim and a dropped ladder hint at the grate itself.
    parts.push(cyl(GX, 0.14, GZ, 1.2, 0.14, 0x2c2f33, 14));
    parts.push(cyl(GX, 0.22, GZ, 0.95, 0.08, 0x16181b, 14));
    for (let i = -2; i <= 2; i++) parts.push(box(GX + i * 0.36, 0.28, GZ, 0.14, 0.05, 1.7, 0x555a60));
    parts.push(box(GX, 0.28, GZ, 1.9, 0.05, 0.14, 0x555a60));
    // Buried pipe run along the smuggle route, with vent stacks at each stash.
    for (const s of STASHES) {
      parts.push(cyl(s.x, 0.3, s.z, 0.7, 0.3, 0x39424a, 12));
      parts.push(cyl(s.x + 1.6, 1.1, s.z - 1.6, 0.18, 2.2, 0x6e4a2f, 8));
      parts.push(box(s.x + 2.4, 0.5, s.z + 1.4, 1.4, 1.0, 1.4, 0x5c4630));
    }
    const pipe = new THREE.CylinderGeometry(0.35, 0.35, 28, 8).rotateZ(Math.PI / 2);
    pipe.translate(-120, 0.35, 67);
    parts.push(paint(pipe, 0x4a4038));
    for (let x = -132; x <= -108; x += 6) parts.push(box(x, 0.9, 67 + ((x + 132) / 6 % 2 ? 2 : -2), 0.16, 1.8, 0.16, 0x3a3a42));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private startRun() {
    if (this.runT > 0 || this.disposed || !this.open()) return;
    this.runT = RUN_SECS; this.floodT = FLOOD_SECS; this.floodGrace = 0; this.index = 0;
    this.placeStash();
    this.rat.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'sewer-tunnel-smuggle', text: 'Move 3 stashes through the sewer' });
    this.game.bus.emit('toast', { big: 'SMUGGLE STARTED', small: `3 stashes in ${RUN_SECS}s - flood every ${FLOOD_SECS}s: get back to the grate` });
    this.game.wanted.addHeat(15);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(GX, 1, GZ) });
  }

  private placeStash() {
    const s = STASHES[this.index];
    this.crate.visible = true;
    this.crate.position.set(s.x, 0.55, s.z);
    this.stashRing.set(s.x, 0.06, s.z, 2.4);
    this.beacon.setTRS(s.x, 0, s.z, 1.2, 24, 1.2);
    this.rat.object.position.set(s.x + 1.4, 0, s.z + 1.4);
    this.rat.object.rotation.y = 0;
  }

  private moveStash() {
    if (this.runT <= 0 || this.index >= STASHES.length) return;
    const s = STASHES[this.index];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sewer stash moved' });
    this.game.hud.toast(`STASH ${this.index + 1}/3 MOVED`, `+${PAY.petty} dollars - ${s.name}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(s.x, 1.2, s.z) });
    this.index++;
    if (this.index >= STASHES.length) { this.finishRun(); return; }
    this.placeStash();
  }

  private finishRun() {
    this.runT = 0; this.floodT = FLOOD_SECS; this.floodGrace = 0;
    this.wins++; this.save();
    this.crate.visible = false; this.rat.object.visible = false;
    this.stashRing.setVisible(false); this.beacon.setVisible(false);
    this.floodPlane.visible = false; this.floodMat.opacity = 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'sewer tunnel smuggle complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sewer-tunnel-smuggle', text: 'All 3 stashes banked' });
    this.game.hud.toast('SMUGGLE BANKED!', `All 3 stashes through - +${PAY.job} dollars`);
    this.setHud('');
  }

  private endRun(ok: boolean, why: string) {
    if (this.runT <= 0) return;
    this.runT = 0; this.floodT = FLOOD_SECS; this.floodGrace = 0;
    this.crate.visible = false; this.rat.object.visible = false;
    this.stashRing.setVisible(false); this.beacon.setVisible(false);
    this.floodPlane.visible = false; this.floodMat.opacity = 0;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sewer-tunnel-smuggle', text: why });
      this.game.hud.toast('SMUGGLE BUSTED', why);
      this.game.wanted.addHeat(50);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - GX) ** 2 + (cam.z - GZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear && this.runT <= 0) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearGrate = onFoot && (p.x - GX) ** 2 + (p.z - GZ) ** 2 < 36;
    const isOpen = this.open();

    if (this.runT > 0) {
      this.runT -= dt;
      if (this.runT <= 0) { this.endRun(false, 'The buyer lost patience - out of time'); return; }
      if (this.floodGrace > 0) {
        this.floodGrace -= dt;
        this.floodMat.opacity = 0.85;
        this.floodPlane.visible = true;
        if ((p.x - GX) ** 2 + (p.z - GZ) ** 2 < 25) {
          this.floodGrace = 0; this.floodT = FLOOD_SECS; this.floodPlane.visible = false; this.floodMat.opacity = 0;
          this.game.hud.toast('FLOOD RIDE-OUT', 'You made the grate - flood recedes, smuggle continues');
        } else if (this.floodGrace <= 0) {
          this.endRun(false, 'Caught in the flood - the run is washed away');
          return;
        }
      } else {
        this.floodT -= dt;
        this.floodMat.opacity = Math.max(0, (FLOOD_SECS - this.floodT) / FLOOD_SECS) * 0.35;
        this.floodPlane.visible = this.floodT < 20;
        if (this.floodT <= 0) {
          this.floodGrace = FLOOD_GRACE;
          this.game.bus.emit('toast', { big: 'SEWER FLOODING!', small: `Get back to the grate in ${FLOOD_GRACE}s or the run is lost` });
        }
      }
      if (camNear) {
        const s = STASHES[this.index];
        this.blip.x = this.floodGrace > 0 ? GX : s.x;
        this.blip.z = this.floodGrace > 0 ? GZ : s.z;
        this.blip.color = this.floodGrace > 0 ? RED_CSS : GOLD_CSS;
        this.game.frameBlips.push(this.blip);
        this.stashRing.setVisible(this.floodGrace <= 0);
        this.beacon.setVisible(this.floodGrace <= 0);
        if (this.floodGrace <= 0 && onFoot && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'sewer-tunnel-smuggle-stash', x: s.x, y: 1, z: s.z, r: 4, priority: 6, hold: HOLD_SECS,
            label: `Move stash ${this.index + 1}/3 - ${s.name} - hold to work, +${PAY.petty} dollars`,
            act: () => this.moveStash(),
          });
        }
        if (this.floodGrace > 0 && onFoot) {
          (this.game as any).interact?.offer({
            id: 'sewer-tunnel-smuggle-escape', x: GX, y: 1, z: GZ, r: 5, priority: 7,
            label: `FLOOD! Get to the grate - ${Math.ceil(this.floodGrace)}s`,
            act: () => {},
          });
        }
        // Rat lookout scurries around the next stash, marking it for the player.
        if (camNear && (cam.x - s.x) ** 2 + (cam.z - s.z) ** 2 < 14400) {
          this.ratAngle += dt * 1.6;
          this.rat.object.position.set(s.x + Math.cos(this.ratAngle) * 1.5, 0, s.z + Math.sin(this.ratAngle) * 1.5);
          this.rat.object.rotation.y = -this.ratAngle;
          this.ratPlayT -= dt;
          if (this.ratPlayT <= 0) { this.ratPlayT = 0.6; this.rat.whenReady.then(() => { if (!this.disposed) this.rat.play('walk', 0.1); }).catch(() => {}); }
          this.rat.update(dt);
        }
        const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
        this.setHud(this.floodGrace > 0
          ? `FLOOD! Return to the grate - ${Math.ceil(this.floodGrace)}s - stash ${this.index + 1}/3`
          : `SEWER SMUGGLE ${this.index}/3 stashes - ${mm}:${String(ss).padStart(2, '0')} left - flood in ${Math.ceil(this.floodT)}s - each ${PAY.petty} dollars, finish ${PAY.job} dollars`);
      }
      return;
    }

    this.stashRing.setVisible(false); this.beacon.setVisible(false); this.crate.visible = false;
    if (!camNear) return;
    this.grateRing.setVisible(onFoot && isOpen);
    if (nearGrate) {
      if (!isOpen) this.setHud('Sewer smuggle runs 21:00-04:00 - the grate is quiet now');
      else {
        this.setHud(`SEWER SMUGGLE - 3 stashes, each ${PAY.petty} dollars, finish ${PAY.job} dollars - runs completed ${this.wins}`);
        (this.game as any).interact?.offer({
          id: 'sewer-tunnel-smuggle-start', x: GX, y: 1, z: GZ, r: 5, priority: 5,
          label: `Start sewer smuggle - 3 stashes, ${RUN_SECS}s, finish ${PAY.job} dollars${this.wins ? ` (done ${this.wins}x)` : ''}`,
          act: () => this.startRun(),
        });
      }
    } else this.setHud('');
  }

  debug() {
    return { active: this.runT > 0, visible: this.group.visible, stash: this.index, floodIn: Math.ceil(Math.max(0, this.floodT)), floodGrace: Math.ceil(Math.max(0, this.floodGrace)), timeLeft: Math.max(0, Math.ceil(this.runT)), wins: this.wins, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.runT = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.grateRing.remove(); this.stashRing.remove(); this.beacon.remove();
    this.hud?.remove();
    delete (this.game as any).sewerTunnelSmuggle;
  }
}
