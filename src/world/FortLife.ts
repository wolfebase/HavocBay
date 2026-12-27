/**
 * Fort Esperanza gameplay: explosive powder barrels (shoot them, ram them or catch them in a blast; they chain)
 * and the hidden Esperanza doubloon. The Fuse Run: for PAY.petty at the east gate, light 4 powder barrels in
 * order - each lights a 14 s fuse - and grab the doubloon before the last fuse blows. A blown barrel costs 10 s
 * of the 120 s run; a clean run (nothing blown) pays PAY.job and clears 25 heat. Outside a run the barrels and
 * the one-off $2,500 doubloon work as before. Positions come from IslandFort via FORT_BARRELS / FORT_SECRET.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { FORT, FORT_BARRELS, FORT_SECRET } from './IslandLayout';
import { terrainHeight } from './Layout';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

interface Barrel { x: number; y: number; z: number; col: RAPIER.Collider | null; goneAt: number; fuse: number; runFuse: number }
const R = 0.3, H = 0.9, RESPAWN = 120, KEY = 'hb.fort.doubloon';
const RUN_TIME = 120, FUSE_TIME = 14, BLOW_COST = 10, GATE_X = FORT.x + 25 * Math.cos(Math.PI / 8) - 0.2, GATE_Z = FORT.z;
const SPARKS = 96;
const _v = new THREE.Vector3();

export class FortLife implements System {
  static anchor = { x: FORT.x, z: FORT.z, r: 60 };
  private group = new THREE.Group();
  private barrels: Barrel[] = [];
  private mesh: THREE.InstancedMesh | null = null;
  private coin: THREE.Mesh | null = null;
  private coinMat: THREE.MeshStandardMaterial | null = null;
  private sparks: THREE.Points | null = null;
  private sparkPos: Float32Array;
  private sparkLife: Float32Array = new Float32Array(SPARKS);
  private sparkVel: Float32Array = new Float32Array(SPARKS * 3);
  private sparkHead = 0;
  private found = false;
  private disposed = false;
  private m = new THREE.Matrix4();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private runT = 0;
  private targets: number[] = [];
  private lit = 0;
  private blown = 0;
  private lastFuse = 0;
  private hintCd = 0;

  constructor(private game: Game) {
    try { this.found = localStorage.getItem(KEY) === '1'; } catch { /* private mode */ }
    this.sparkPos = new Float32Array(SPARKS * 3).fill(9999);
    this.group.name = 'fort-esperanza-life';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('shot', (e) => { if (e.hit) this.hitAt(e.to, 0.75); });
    this.game.bus.on('explosion', (e) => this.hitAt(e.position, e.radius, true));
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private build() {
    const g = this.game;
    const gy = terrainHeight(FORT.x, FORT.z);
    // powder barrels: red keg, dark hoops, hazard band - vertex colours, one instanced draw
    const body = new THREE.CylinderGeometry(R, R * 0.92, H, 12, 3).translate(0, H / 2, 0);
    const pos = body.getAttribute('position'), col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i), hoop = Math.abs(y - 0.15) < 0.05 || Math.abs(y - 0.75) < 0.05, band = Math.abs(y - 0.45) < 0.09;
      col.set(hoop ? [0.15, 0.13, 0.12] : band ? [0.95, 0.78, 0.1] : [0.62, 0.1, 0.07], i * 3);
    }
    body.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const seeds: { x: number; y: number; z: number }[] = FORT_BARRELS.length ? FORT_BARRELS : [
      { x: FORT.x - 2.3, y: gy, z: FORT.z + 1.2 }, { x: FORT.x - 1.5, y: gy, z: FORT.z + 1.35 },
      { x: FORT.x - 2.4, y: gy, z: FORT.z + 0.3 }, { x: FORT.x + 1.7, y: gy, z: FORT.z + 0.6 },
      { x: FORT.x + 2.4, y: gy, z: FORT.z + 1.2 }, { x: FORT.x + 2.4, y: gy, z: FORT.z + 0.1 },
      { x: FORT.x - 0.7, y: gy, z: FORT.z + 1.4 }, { x: FORT.x - 12, y: gy, z: FORT.z - 12 },
      { x: FORT.x - 11.2, y: gy, z: FORT.z - 10.9 },
    ];
    for (const b of seeds) this.barrels.push({ ...b, col: null, goneAt: -1, fuse: -1, runFuse: -1 });
    if (!FORT_BARRELS.length) { FORT_SECRET.x = FORT.x + 0.8; FORT_SECRET.y = gy + 1.25; FORT_SECRET.z = FORT.z + 1.4; }
    this.mesh = new THREE.InstancedMesh(body, mats.std({ vertexColors: true, roughness: 0.6 }), this.barrels.length);
    this.mesh.name = 'isle-fort-barrels'; this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.barrels.forEach((b, i) => this.place(b, i));
    this.mesh.computeBoundingSphere();
    this.group.add(this.mesh);
    // stone fort front over the east gate: two piers and a high lintel (gate stays open beneath it)
    const parts: THREE.BufferGeometry[] = [];
    const stone = (x: number, y0: number, z: number, w: number, h: number, d: number, c: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const cc = new Float32Array(geo.getAttribute('position').count * 3);
      for (let i = 0; i < cc.length; i += 3) cc.set([(c >> 16 & 255) / 255, (c >> 8 & 255) / 255, (c & 255) / 255], i);
      geo.setAttribute('color', new THREE.BufferAttribute(cc, 3));
      geo.translate(x, y0 + h / 2, z);
      parts.push(geo);
    };
    for (const s of [-1, 1]) {
      stone(GATE_X + 1.2, gy, GATE_Z + s * 5.2, 1.7, 5.4, 2.3, s < 0 ? 0x9c907b : 0x8d8370);
      stone(GATE_X + 1.2, gy + 5.4, GATE_Z + s * 5.2, 1.7, 0.9, 2.3, 0xa89c86);
    }
    stone(GATE_X + 1.2, gy + 5.4, GATE_Z, 1.7, 1.0, 12.6, 0x958a76);
    for (let mz = -5.2; mz <= 5.21; mz += 1.7) stone(GATE_X + 1.2, gy + 6.4, GATE_Z + mz, 1.7, 0.7, 1.1, mz % 3.4 === 0 ? 0xa89c86 : 0x8d8370);
    stone(GATE_X + 0.6, gy, GATE_Z, 3.0, 0.08, 5.0, 0x6e6252);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      const front = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.95 }));
      front.name = 'fort-front'; front.castShadow = false; front.receiveShadow = true;
      front.matrixAutoUpdate = false; front.updateMatrix();
      this.group.add(front);
    }
    // doubloon: one unique emissive material, pulsed in update()
    this.coinMat = mats.unique({ color: 0xffd24a, emissive: 0xffaa22, emissiveIntensity: 0.9, metalness: 0.9, roughness: 0.25 });
    this.coin = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 20).rotateX(Math.PI / 2), this.coinMat);
    this.coin.position.set(FORT_SECRET.x, FORT_SECRET.y, FORT_SECRET.z);
    this.coin.name = 'isle-fort-doubloon';
    this.group.add(this.coin);
    // one Points pool for every fuse spark
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparks = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffcc55, size: 0.18, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparks.name = 'fort-fuse-sparks'; this.sparks.visible = false; this.sparks.frustumCulled = false;
    this.group.add(this.sparks);
    // PropKit dressing (6 props): neon FORT over the gate, lamp, floodlight, sign, decorative barrel + crates
    props.add(this.group, 'neon', { x: GATE_X + 1.2, y: gy + 7.6, z: GATE_Z, rotY: Math.PI / 2, text: 'FORT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: GATE_X + 3.2, z: GATE_Z - 6.8, rotY: Math.PI / 2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: GATE_X + 3.6, z: GATE_Z + 6.8, rotY: -Math.PI / 2, color: 0xffe9b0 });
    props.add(this.group, 'sign', { x: GATE_X + 3.4, z: GATE_Z - 5.6, rotY: Math.PI / 2, text: 'FUSE RUN', color: 0xd8322a });
    props.add(this.group, 'barrels', { x: GATE_X + 3.2, z: GATE_Z + 5.8, color: 0xd8322a });
    props.add(this.group, 'crates', { x: GATE_X + 3.2, z: GATE_Z - 5.2, rotY: 0.35, color: 0x8a5a3a });
    this.refreshCoin();
  }

  private place(b: Barrel, i: number) {
    if (!this.mesh) return;
    this.m.makeRotationY(i * 1.7).setPosition(b.x, b.y, b.z);
    this.mesh.setMatrixAt(i, this.m); this.mesh.instanceMatrix.needsUpdate = true;
    if (!b.col) b.col = this.game.world.createCollider(RAPIER.ColliderDesc.cylinder(H / 2, R).setTranslation(b.x, b.y + H / 2, b.z));
  }

  private refreshCoin() { if (this.coin) this.coin.visible = !this.found || this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  /** Arm every live barrel within r of p (chain blasts get a short random fuse). */
  private hitAt(p: THREE.Vector3, r: number, chain = false) {
    if (this.disposed || !this.mesh || Math.abs(p.x - FORT.x) > 80 || Math.abs(p.z - FORT.z) > 80) return;
    for (const b of this.barrels) {
      if (b.goneAt >= 0 || b.fuse >= 0) continue;
      const d = Math.hypot(p.x - b.x, (p.y - b.y - H / 2) * 0.6, p.z - b.z);
      if (d < r + R) { b.fuse = chain ? 0.12 + Math.random() * 0.3 : 0.05; if (b.runFuse >= 0) b.runFuse = -1; }
    }
  }

  private startRun() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'fort fuse run')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    for (let i = 0; i < this.barrels.length; i++) {
      const b = this.barrels[i];
      b.fuse = -1; b.runFuse = -1;
      if (b.goneAt >= 0) { b.goneAt = -1; this.place(b, i); }
    }
    this.targets = [0, 2, 4, 6].filter((v, i, a) => v < this.barrels.length && a.indexOf(v) === i);
    while (this.targets.length < Math.min(4, this.barrels.length)) { const v = this.barrels.length - 1 - this.targets.length; if (this.targets.includes(v)) break; this.targets.push(v); }
    this.lit = 0; this.blown = 0; this.lastFuse = 0; this.runT = RUN_TIME; this.running = true;
    this.refreshCoin();
    this.game.bus.emit('mission', { kind: 'start', id: 'fort-fuse-run', text: 'Light 4 powder barrels in order, grab the doubloon' });
    this.game.hud.toast('FUSE RUN', `Light barrel 1 of 4 - fuse ${FUSE_TIME} seconds each`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private lightTarget(b: Barrel, idx: number) {
    if (!this.running || this.lit >= this.targets.length || this.targets[this.lit] !== idx || b.goneAt >= 0 || b.runFuse >= 0) return;
    b.runFuse = FUSE_TIME; this.lit++;
    this.game.hud.toast(`BARREL ${this.lit}/4 LIT`, `Fuse ${FUSE_TIME} seconds - sprint to ${this.lit < this.targets.length ? 'barrel ' + (this.lit + 1) : 'the doubloon'}!`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(b.x, b.y + 1, b.z) });
  }

  private blowRun(b: Barrel, i: number) {
    const isLast = this.lit >= this.targets.length && this.targets[this.lit - 1] === i;
    b.runFuse = -1; this.blown++; this.runT -= BLOW_COST;
    this.game.hud.toast('FUSE BLEW', `Barrel lost -${BLOW_COST} seconds`);
    this.blow(b, i);
    if (isLast || this.runT <= 0) this.endRun(false);
  }

  private endRun(win: boolean) {
    if (!this.running) return;
    this.running = false;
    for (const b of this.barrels) b.runFuse = -1;
    this.setHud('');
    if (!win) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fort-fuse-run' });
      this.game.hud.toast('FUSE RUN FAILED', 'The fuses won this time');
      this.refreshCoin();
      return;
    }
    const clean = this.blown === 0;
    this.game.bus.emit('mission', { kind: 'pass', id: 'fort-fuse-run' });
    this.game.bus.emit('cash', { amount: clean ? PAY.job : PAY.petty, reason: 'fort fuse run' });
    if (clean) { try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ } }
    this.found = true;
    try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ }
    this.refreshCoin();
    this.game.hud.toast(clean ? 'CLEAN FUSE RUN' : 'FUSE RUN BANKED', `+${clean ? PAY.job : PAY.petty} dollars${clean ? ' - 25 heat cleared' : ''}`);
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.mesh) return;
    const g = this.game, pp = g.player.position;
    if (Math.abs(pp.x - FORT.x) > 220 || Math.abs(pp.z - FORT.z) > 220) return;
    for (const v of g.vehicles) {
      if (Math.abs(v.position.x - FORT.x) > 40 || Math.abs(v.position.z - FORT.z) > 40) continue;
      const lv = v.body.linvel();
      if (Math.hypot(lv.x, lv.z) < 5) continue;
      this.hitAt(v.position, 1.6);
    }
    this.barrels.forEach((b, i) => {
      if (b.fuse >= 0) {
        b.fuse -= dt;
        if (b.fuse < 0) { b.fuse = -1; this.blow(b, i); }
      } else if (!this.running && b.goneAt >= 0 && g.time - b.goneAt > RESPAWN && Math.hypot(pp.x - b.x, pp.z - b.z) > 120) {
        b.goneAt = -1; this.place(b, i);
      }
    });
  }

  private blow(b: Barrel, i: number) {
    const g = this.game;
    b.goneAt = g.time; b.fuse = -1;
    if (b.col) { try { g.world.removeCollider(b.col, false); } catch { /* already gone */ } b.col = null; }
    if (this.mesh) { this.mesh.setMatrixAt(i, this.zero); this.mesh.instanceMatrix.needsUpdate = true; }
    g.bus.emit('explosion', { position: new THREE.Vector3(b.x, b.y + 0.5, b.z), radius: 6.5, source: this });
  }

  update(dt: number) {
    if (this.disposed || !this.mesh) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - FORT.x) ** 2 + (cam.z - FORT.z) ** 2 > 600 * 600;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    const g = this.game, p = g.player.position, t = g.time;
    this.hintCd -= d;
    if (this.coinMat) this.coinMat.emissiveIntensity = 0.7 + Math.sin(t * 3.2) * 0.45 + (this.running && this.lit >= this.targets.length ? 0.5 : 0);
    if (this.coin && this.coin.visible) {
      this.coin.rotation.y = t * 2.2;
      this.coin.position.y = FORT_SECRET.y + Math.sin(t * 2.6) * 0.06;
    }
    // Fuse Run timers
    if (this.running) {
      this.runT -= d;
      for (let i = 0; i < this.barrels.length; i++) {
        const b = this.barrels[i];
        if (!this.running) break;
        if (b.runFuse > 0) {
          b.runFuse -= d;
          if (b.runFuse <= 0) this.blowRun(b, i);
        }
      }
      this.lastFuse = this.lit ? this.barrels[this.targets[this.lit - 1]]?.runFuse ?? 0 : 0;
      if (this.running && this.runT <= 0) { this.endRun(false); }
    }
    // sparks: emit from every burning fuse, integrate the pool, write once per frame
    let anySpark = false;
    if (this.sparks) {
      for (let i = 0; i < this.barrels.length; i++) {
        const b = this.barrels[i];
        if (b.runFuse <= 0) continue;
        anySpark = true;
        for (let n = 0; n < 2; n++) {
          const k = this.sparkHead; this.sparkHead = (this.sparkHead + 1) % SPARKS;
          this.sparkLife[k] = 0.5 + Math.random() * 0.4;
          this.sparkPos[k * 3] = b.x; this.sparkPos[k * 3 + 1] = b.y + H + 0.15; this.sparkPos[k * 3 + 2] = b.z;
          this.sparkVel[k * 3] = (Math.random() - 0.5) * 2.4; this.sparkVel[k * 3 + 1] = 1.6 + Math.random() * 1.6; this.sparkVel[k * 3 + 2] = (Math.random() - 0.5) * 2.4;
        }
      }
      for (let k = 0; k < SPARKS; k++) {
        if (this.sparkLife[k] <= 0) continue;
        this.sparkLife[k] -= d;
        if (this.sparkLife[k] <= 0) { this.sparkPos[k * 3 + 1] = 9999; continue; }
        this.sparkVel[k * 3 + 1] -= 4 * d;
        this.sparkPos[k * 3] += this.sparkVel[k * 3] * d;
        this.sparkPos[k * 3 + 1] += this.sparkVel[k * 3 + 1] * d;
        this.sparkPos[k * 3 + 2] += this.sparkVel[k * 3 + 2] * d;
      }
      this.sparks.visible = anySpark || this.sparkLife.some((v) => v > 0);
      if (this.sparks.visible) this.sparks.geometry.getAttribute('position').needsUpdate = true;
    }
    // offers: gate start, then the next barrel in order (tap on phones)
    const interact = (g as any).interact;
    if (interact && !g.player.vehicle && !g.dead) {
      if (!this.running && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 36) {
        interact.offer({ id: 'fort-fuse-run-start', x: GATE_X, y: gyOr(g), z: GATE_Z, r: 4.5, priority: 4, label: `Fuse Run - ${PAY.petty} dollars, 4 fuses, doubloon`, act: () => this.startRun() });
      } else if (this.running && this.lit < this.targets.length) {
        const ti = this.targets[this.lit], b = this.barrels[ti];
        if (b && b.goneAt < 0 && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 25) {
          interact.offer({ id: `fort-fuse-${ti}`, x: b.x, y: b.y + 1, z: b.z, r: 4, priority: 5, label: `Light barrel ${this.lit + 1}/4 - fuse ${FUSE_TIME}s`, act: () => this.lightTarget(b, ti) });
        }
      }
    }
    // doubloon grab
    if (this.coin && this.coin.visible && p.distanceTo(this.coin.position) < (this.running ? 1.8 : 1.4)) {
      if (this.running) {
        if (this.lit >= this.targets.length) this.endRun(true);
        else if (this.hintCd <= 0) { this.hintCd = 2; this.game.hud.toast('NOT YET', `Light ${this.targets.length - this.lit} more barrel(s) first`); }
      } else if (!this.found) {
        this.coin.visible = false; this.found = true;
        try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ }
        g.bus.emit('cash', { amount: 2500, reason: 'Esperanza doubloon' });
        g.bus.emit('toast', { big: 'ESPERANZA DOUBLOON', small: 'Hidden treasure found  +$2,500' });
      }
    }
    // HUD: only while running or standing at the gate
    if (this.running) this.setHud(`FUSE RUN ${this.lit}/${this.targets.length} - ${Math.max(0, Math.ceil(this.runT))}s - fuse ${Math.max(0, Math.ceil(this.lastFuse))}s`);
    else if ((p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 144) this.setHud(`FUSE RUN at the gate - ${PAY.petty} dollars`);
    else this.setHud('');
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.running = false;
    for (const b of this.barrels) if (b.col) { try { this.game.world.removeCollider(b.col, false); } catch { /* already gone */ } b.col = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if (m === this.coin) (m.material as THREE.Material).dispose(); }
      if ((o as THREE.Points).isPoints) { (o as THREE.Points).geometry.dispose(); ((o as THREE.Points).material as THREE.Material).dispose(); }
    });
    this.mesh = null; this.coin = null; this.sparks = null;
    this.hud?.remove(); this.hud = null;
  }
}

function gyOr(g: Game): number { return Number.isFinite(terrainHeight(FORT.x, FORT.z)) ? terrainHeight(FORT.x, FORT.z) : 17; }
