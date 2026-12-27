/**
 * Quarry Dynamite Run - blast the boulders, haul the gold.
 * At (-451, -451) there is no quarry/pit entry in the city data, so the pit is
 * built procedurally: merged rock benches around a sunken floor. Hours
 * 10:00-18:00. An interact offer starts a 4-minute run: 4 boulders in order,
 * hold 1.5 s to plant dynamite at each (PAY.petty), a 30% rockfall buries a
 * boulder (hold 1 s to dig it out, or it blasts for half after 20 s), and a
 * foreman ped patrols - spotted within 4 m costs 10 s. Finishing pays PAY.big
 * and the last blast clears the pit.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -451, CZ = -451;
const NEAR = 400;
const RUN_TIME = 240;
const ROCKFALL_CHANCE = 0.3;
const DIG_WINDOW = 20;

interface Boulder { x: number; z: number; mesh: THREE.Mesh; state: 'pending' | 'buried' | 'done'; }

export class QuarryDynamiteRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private disposed = false;
  private base = 0;
  private boulders: Boulder[] = [];
  private ring: InstHandle | null = null;
  private cones: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private buriedLeft = 0;
  private spotCd = 0;
  private foreman: CharacterModel | null = null;
  private fmReady = false;
  private fmX = CX + 20; private fmZ = CZ - 20;
  private fmWp = 0;
  private runsDone = 0;
  private static WAYPOINTS = [
    { x: CX + 24, z: CZ - 24 }, { x: CX - 24, z: CZ - 24 },
    { x: CX - 24, z: CZ + 24 }, { x: CX + 24, z: CZ + 24 },
  ];

  constructor(private game: Game) {
    (game as any).quarryDynamiteRun = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.group.name = 'quarry-dynamite-run';
    game.gfx.scene.add(this.group);
    this.group.add(this.set);
    props.add(this.group, 'sign', { x: CX, y: this.base, z: CZ, text: 'DYNAMITE', color: 0xffb13c });
    this.buildPit();
    this.buildBoulders();
    this.buildForeman();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.set.visible = false;
  }

  private buildPit() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (geo: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    // Sunken pit floor: 56x56 m, inside x/z -480..-422.
    const floor = new THREE.BoxGeometry(56, 1, 56); floor.translate(CX, this.base - 0.5, CZ);
    parts.push(tint(floor, 0x6b5d4f));
    // Rock benches: stepped rings around the floor, merged into one mesh.
    for (let ringI = 0; ringI < 3; ringI++) {
      const r = (30 + ringI * 9) * 0.52, h = 1.6 + ringI * 1.5, n = 10 + ringI * 2;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + ringI * 0.3;
        const g = new THREE.BoxGeometry(11 * 0.52, h, 6 * 0.52);
        g.rotateY(-a);
        g.translate(CX + Math.cos(a) * r, this.base + h / 2 - 0.4, CZ + Math.sin(a) * r);
        parts.push(tint(g, ringI === 0 ? 0x7a6a58 : ringI === 1 ? 0x8a7a64 : 0x99866e));
      }
    }
    // A couple of cracked bench blocks inside the pit.
    for (let i = 0; i < 6; i++) {
      const a = i * 1.05 + 0.4, r = (12 + (i % 3) * 5) * 0.52;
      const g = new THREE.BoxGeometry(4.5, 2.2, 3.5);
      g.rotateY(-a * 1.3); g.translate(CX + Math.cos(a) * r, this.base + 0.9, CZ + Math.sin(a) * r);
      parts.push(tint(g, 0x84705c));
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.set.add(mesh);
    }
    // Start marker stays idle-visible; safety cones are part of the run set.
    this.ring = inst.add('ring', { x: CX, y: this.base + 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.cones.push(inst.add(prop('cone'), { x: CX + Math.cos(a) * 26, y: this.base, z: CZ + Math.sin(a) * 26, owner: this.set }));
    }
  }

  private buildBoulders() {
    const rock = mats.std({ color: 0x8d7f6d, roughness: 1 });
    const spots: [number, number][] = [
      [CX - 16, CZ - 11], [CX + 13, CZ - 19], [CX + 18, CZ + 13], [CX - 14, CZ + 16],
    ];
    spots.forEach(([x, z], i) => {
      const geo = new THREE.DodecahedronGeometry(2.4 + (i % 2) * 0.5, 0);
      const mesh = new THREE.Mesh(geo, rock);
      mesh.position.set(x, this.base + 2.1, z);
      mesh.rotation.set(i * 0.7, i * 1.3, i * 0.4);
      mesh.scale.set(1.25, 0.9, 1.1);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.userData.noBatch = true;
      this.set.add(mesh);
      this.boulders.push({ x, z, mesh, state: 'pending' });
    });
  }

  private buildForeman() {
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(this.fmX, this.base, this.fmZ);
      m.object.name = 'quarry-foreman';
      m.whenReady.then(() => { this.fmReady = true; m.play('idle', 0); }).catch(() => {});
      this.set.add(m.object);
      this.foreman = m;
    } catch { this.foreman = null; }
  }

  private load() {
    try { this.runsDone = Number(JSON.parse(localStorage.getItem('havocbay-quarry-dynamite') ?? '{}').runs) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-quarry-dynamite', JSON.stringify({ runs: this.runsDone })); } catch { /* private mode */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.active || !this.open()) return;
    this.set.visible = true;
    this.active = true; this.timeLeft = RUN_TIME; this.idx = 0; this.spotCd = 0;
    for (const b of this.boulders) {
      b.state = 'pending';
      b.mesh.visible = true;
      b.mesh.position.y = this.base + 2.1;
      b.mesh.scale.set(1.25, 0.9, 1.1);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-dynamite-run', text: 'Blast 4 boulders, haul the gold' });
    this.game.hud.toast('DYNAMITE RUN', 'Blast 4 boulders in order - hold E to plant dynamite');
  }

  private blastCurrent(full: boolean) {
    const b = this.boulders[this.idx];
    if (!b) { this.finishRun(true); return; }
    b.state = 'done';
    b.mesh.visible = false;
    this.game.bus.emit('explosion', { position: new THREE.Vector3(b.x, this.base + 2, b.z), radius: 7 });
    const pay = full ? PAY.petty : Math.floor(PAY.petty / 2);
    this.game.bus.emit('cash', { amount: pay, reason: 'quarry boulder' });
    const scrap = this.game.feature('ScrapYard');
    if (scrap && typeof (scrap as any).addStock === 'function') { try { (scrap as any).addStock(1); } catch { /* optional */ } }
    if (this.idx >= this.boulders.length - 1) { this.finishRun(true); return; }
    this.idx++;
    this.game.hud.toast(full ? 'BOULDER BLASTED' : 'BOULDER BLASTED - HALF PAY', `+${pay} dollars - boulder ${this.idx + 1} of 4`);
  }

  private finishRun(ok: boolean) {
    this.set.visible = false;
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'quarry-dynamite-run' });
    if (ok) {
      this.runsDone++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'quarry gold haul' });
      this.game.hud.toast('PIT CLEARED', `+${PAY.big} dollars - gold hauled out`);
    } else {
      this.game.hud.toast('RUN FAILED', 'Out of time - the foreman packed your dynamite');
      for (const b of this.boulders) if (b.state !== 'done') { b.state = 'pending'; b.mesh.visible = true; b.mesh.position.y = this.base + 2.1; }
    }
  }

  private updateForeman(dt: number) {
    if (!this.foreman) return;
    if (dt <= 0) return;
    const wp = QuarryDynamiteRun.WAYPOINTS[this.fmWp];
    const dx = wp.x - this.fmX, dz = wp.z - this.fmZ;
    const d = Math.hypot(dx, dz);
    if (d < 1.5) { this.fmWp = (this.fmWp + 1) % QuarryDynamiteRun.WAYPOINTS.length; return; }
    const speed = 1.6;
    this.fmX += (dx / d) * speed * dt;
    this.fmZ += (dz / d) * speed * dt;
    this.foreman.object.position.set(this.fmX, this.base, this.fmZ);
    this.foreman.object.rotation.y = Math.atan2(dx, dz);
    if (this.fmReady) { this.foreman.locomote(speed); this.foreman.update(dt); }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    const p = this.game.player;
    const playerNear = !this.game.dead && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 110;
    if (this.active && this.foreman) this.updateForeman(dt);
    if (!open) {
      this.setHud('QUARRY DYNAMITE RUN - open 10:00-18:00');
      return;
    }
    if (!this.active) {
      if (playerNear) {
        (this.game as any).interact?.offer({
          id: 'quarry-dynamite-start', x: CX, y: this.base + 1, z: CZ, r: 6, priority: 4,
          label: `Start dynamite run - 4 boulders, ${PAY.big} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(this.runsDone > 0 ? `QUARRY OPEN - dynamite runs cleared: ${this.runsDone}` : 'QUARRY OPEN - start a dynamite run at the pit');
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      return;
    }
    // Active run.
    this.timeLeft -= dt;
    this.spotCd = Math.max(0, this.spotCd - dt);
    const b = this.boulders[this.idx];
    if (this.timeLeft <= 0) { this.finishRun(false); return; }
    if (b) {
      if (b.state === 'buried') {
        this.buriedLeft -= dt;
        if (this.buriedLeft <= 0) { this.blastCurrent(false); }
        else if (playerNear && Math.hypot(p.position.x - b.x, p.position.z - b.z) < 4.5) {
          (this.game as any).interact?.offer({
            id: 'quarry-dig', x: b.x, y: this.base + 1, z: b.z, r: 4.5, priority: 6, hold: 1,
            label: 'Hold E - dig out the buried boulder',
            act: () => { b.state = 'pending'; b.mesh.position.y = this.base + 2.1; b.mesh.scale.set(1.25, 0.9, 1.1); this.game.hud.toast('DUG OUT', 'Boulder free - plant dynamite'); },
          });
        }
      } else if (playerNear && Math.hypot(p.position.x - b.x, p.position.z - b.z) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'quarry-plant', x: b.x, y: this.base + 1, z: b.z, r: 4.5, priority: 5, hold: 1.5,
          label: `Hold E - plant dynamite (boulder ${this.idx + 1} of 4)`,
          act: () => {
            if (Math.random() < ROCKFALL_CHANCE) {
              b.state = 'buried'; this.buriedLeft = DIG_WINDOW;
              b.mesh.position.y = this.base + 1.0;
              b.mesh.scale.set(1.15, 0.55, 1.05);
              this.game.hud.toast('ROCKFALL!', 'Boulder buried - dig it out or it pays half');
            } else {
              this.blastCurrent(true);
            }
          },
        });
      }
    }
    // Foreman spot check: within 4 m during a run costs 10 s.
    if (this.foreman && this.spotCd <= 0 && Math.hypot(p.position.x - this.fmX, p.position.z - this.fmZ) < 4) {
      this.timeLeft -= 10; this.spotCd = 8;
      this.game.wanted?.addHeat?.(10);
      this.game.hud.toast('SPOTTED BY FOREMAN', '-10 seconds - keep your distance');
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`DYNAMITE ${this.idx + 1}/4${b?.state === 'buried' ? ' - BURIED, DIG!' : ''}  ·  ${mm}:${ss} left`);
    if (b) { this.blip.x = b.x; this.blip.z = b.z; this.blip.color = b.state === 'buried' ? '#ff5544' : '#ffaa22'; this.game.frameBlips.push(this.blip); }
  }

  busy() { return this.active; }

  debug() {
    const open = this.open();
    return {
      active: this.active, visible: this.group.visible, open, idx: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), boulders: this.boulders.filter((b) => b.state === 'done').length,
      foreman: !!this.foreman, runsDone: this.runsDone,
    };
  }

  dispose() {
    this.disposed = true;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove(); this.ring = null;
    for (const c of this.cones) c.remove();
    this.cones.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).quarryDynamiteRun;
  }
}
