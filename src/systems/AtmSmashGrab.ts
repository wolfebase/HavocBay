import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Glass and grille sit just west of the Bank ATM (12.6, 30), against the shop
// wall face east of the pavement, so x 9..11.9 stays free pavement in front.
const GLASS_X = 12.0;
const GRILLE_OPEN_X = 12.25;
const GRILLE_CLOSED_X = 11.9;
const GRILLE_S = 8;

const HUB = { x: 12.6, z: 30 };
const RUN_S = 240;
const PRY_S = 2;
const SWEEP_S = 15;
const SWEEP_AMP = 1.2;
const BEAM_R = 9;
const BEAM_HALF = 0.45;
const NEAR = 300;

interface Target { x: number; z: number; yaw: number }
interface Cam { pivot: THREE.Group; cone: THREE.Mesh; mat: THREE.MeshBasicMaterial; mastX: number; mastZ: number; baseYaw: number }

export class AtmSmashGrab implements System {
  static anchor = { x: 12, z: 30, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private cams: Cam[] = [];
  private targets: Target[] = [];
  private kitGeo: THREE.BufferGeometry | null = null;
  private coneGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: HUB.x, z: HUB.z, color: '#ff4444', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private done: boolean[] = [];
  private bonusTaken: boolean[] = [];
  private disposed = false;
  private built = false;
  private glassMat: THREE.MeshBasicMaterial | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private screen2Mat: THREE.MeshBasicMaterial | null = null;
  private grille: THREE.Group | null = null;
  private grilleX = GRILLE_OPEN_X;
  private grilleT = 0;
  private smashCount = 0;
  private vaultCam: THREE.Group | null = null;
  private vaultConeMat: THREE.MeshBasicMaterial | null = null;
  private guard: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private vaultGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).atmSmashGrab = this;
    this.group.name = 'atm-smash-grab';
    this.game.gfx.scene.add(this.group);
    this.buildVault();
    this.ring = inst.add('ring', { x: HUB.x, y: 0.06, z: HUB.z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'Busted - you went down'); });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private pickTargets(): void {
    const raw = ((this.game as any).bank?.atms ?? []) as Target[];
    const out: Target[] = [];
    if (Array.isArray(raw) && raw.length > 0) {
      let hub: Target | undefined = raw.find((a) => Math.abs(a.x - HUB.x) < 1 && Math.abs(a.z - HUB.z) < 1);
      if (!hub) hub = raw[0];
      out.push({ x: hub.x, z: hub.z, yaw: hub.yaw ?? 0 });
      const rest = raw.filter((a) => a !== hub).slice().sort((a, b) =>
        (a.x - out[0].x) ** 2 + (a.z - out[0].z) ** 2 - ((b.x - out[0].x) ** 2 + (b.z - out[0].z) ** 2));
      for (const minD of [22, 10, 0]) {
        for (const a of rest) {
          if (out.length >= 4) break;
          if (out.some((t) => (t.x - a.x) ** 2 + (t.z - a.z) ** 2 < minD * minD)) continue;
          out.push({ x: a.x, z: a.z, yaw: a.yaw ?? 0 });
        }
        if (out.length >= 4) break;
      }
    }
    if (out.length < 4) {
      const fb: Target[] = [
        { x: 12.6, z: 30, yaw: -Math.PI / 2 },
        { x: -12.6, z: 12.6, yaw: Math.PI / 2 },
        { x: 94.6, z: 12.6, yaw: 0 },
        { x: 12.6, z: 94.6, yaw: Math.PI },
      ];
      for (const f of fb) if (!out.some((t) => Math.abs(t.x - f.x) < 1 && Math.abs(t.z - f.z) < 1)) out.push(f);
    }
    this.targets = out.slice(0, 4);
  }

  private buildVault(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(0.3, 3.3, 7.6, 13.2, 1.65, 30); // back wall, against the shop wall
    add(1.3, 3.3, 0.3, 12.45, 1.65, 26.15); // side pillars
    add(1.3, 3.3, 0.3, 12.45, 1.65, 33.85);
    add(2.2, 0.25, 7.8, 12.7, 3.42, 30); // roof slab
    add(0.22, 0.22, 7.6, GLASS_X, 3.12, 30); // header above glass
    add(2.2, 0.08, 7.6, 12.5, 0.04, 30); // floor
    for (let i = 0; i < 4; i++) add(0.14, 3.0, 0.14, GLASS_X, 1.5, 27.6 + i * 1.6); // mullions
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.vaultGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9aa3ad, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      this.group.add(mesh);
    }
    // second real ATM behind the glass, beside the Bank hub ATM
    const ap: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.7, 1.7, 0.5).toNonIndexed(); body.translate(12.6, 0.85, 27.4); ap.push(body);
    const hood = new THREE.BoxGeometry(0.78, 0.22, 0.58).toNonIndexed(); hood.translate(12.6, 1.8, 27.4); ap.push(hood);
    const atmGeo = mergeGeometries(ap, false); ap.forEach((p) => p.dispose());
    if (atmGeo) {
      this.vaultGeos.push(atmGeo);
      const atm = new THREE.Mesh(atmGeo, mats.std({ color: 0x274b52, roughness: 0.45, metalness: 0.55 }));
      atm.castShadow = false; this.group.add(atm);
    }
    const sGeo = new THREE.PlaneGeometry(0.46, 0.62); this.vaultGeos.push(sGeo);
    this.screen2Mat = mats.uniqueBasic({ color: 0x2fbfa8, toneMapped: false });
    const scr = new THREE.Mesh(sGeo, this.screen2Mat);
    scr.position.set(12.33, 1.12, 27.4); scr.rotation.y = -Math.PI / 2; scr.castShadow = false;
    this.group.add(scr);
    // lit glass front + interior glow (emissive-free: uniqueBasic, no new lights)
    const gGeo = new THREE.PlaneGeometry(7.2, 3.0); this.vaultGeos.push(gGeo);
    this.glassMat = mats.uniqueBasic({ color: 0x7fd8ff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
    const glass = new THREE.Mesh(gGeo, this.glassMat);
    glass.position.set(GLASS_X, 1.5, 30); glass.rotation.y = Math.PI / 2; glass.castShadow = false;
    this.group.add(glass);
    const glGeo = new THREE.PlaneGeometry(7.0, 2.6); this.vaultGeos.push(glGeo);
    this.glowMat = mats.uniqueBasic({ color: 0xffc94d, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false });
    const glow = new THREE.Mesh(glGeo, this.glowMat);
    glow.position.set(13.0, 1.3, 30); glow.rotation.y = -Math.PI / 2; glow.castShadow = false;
    this.group.add(glow);
    // sliding grille: bars that slide in x from in front of the glass to flush with it
    const gp: THREE.BufferGeometry[] = [];
    for (let i = 0; i <= 16; i++) { const g = new THREE.BoxGeometry(0.08, 2.6, 0.08).toNonIndexed(); g.translate(0, 1.3, -3.6 + i * 0.45); gp.push(g); }
    for (const y of [0.15, 1.3, 2.45]) { const g = new THREE.BoxGeometry(0.1, 0.12, 7.3).toNonIndexed(); g.translate(0, y, 0); gp.push(g); }
    const grilleGeo = mergeGeometries(gp, false); gp.forEach((p) => p.dispose());
    if (grilleGeo) {
      this.vaultGeos.push(grilleGeo);
      this.grille = new THREE.Group();
      const gm = new THREE.Mesh(grilleGeo, mats.std({ color: 0x3a3f45, roughness: 0.35, metalness: 0.8 }));
      gm.castShadow = false; this.grille.add(gm);
      this.grille.position.set(GRILLE_OPEN_X, 0, 30);
      this.group.add(this.grille);
    }
    // security camera on the east pillar, sweeping the forecourt
    const cg = new THREE.ConeGeometry(3.6, 8, 20, 1, true);
    cg.rotateX(-Math.PI / 2); cg.translate(0, 0, 4);
    this.vaultGeos.push(cg);
    this.vaultCam = new THREE.Group();
    this.vaultCam.position.set(12.45, 3.35, 33.6); this.vaultCam.rotation.y = -Math.PI / 2;
    this.vaultConeMat = mats.uniqueBasic({ color: 0xffc94d, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
    const cone = new THREE.Mesh(cg, this.vaultConeMat);
    cone.castShadow = false; cone.frustumCulled = false;
    this.vaultCam.add(cone);
    this.group.add(this.vaultCam);
    props.add(this.group, 'neon', { x: 12.0, y: 3.95, z: 30, rotY: -Math.PI / 2, text: 'HAVOC BANK', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 10.2, z: 34.8 });
    props.add(this.group, 'barrier', { x: 10.8, z: 35.6, rotY: Math.PI / 2, color: 0xff4444 });
    props.add(this.group, 'cones', { x: 10.8, z: 25.2, rotY: Math.PI / 2, color: 0xff8830 });
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(10.8, 0.9, 24.5), Math.PI / 2, 0xd8c31f);
      v.input.handbrake = true; this.car = v;
    } catch { /* car optional */ }
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.5));
      m.object.position.set(10.4, 0, 25.0); m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.guard = m; this.group.add(m.object);
    } catch { this.guard = null; }
  }

  private setGlass(n: number): void {
    if (this.glassMat) { this.glassMat.opacity = 0.18 + Math.min(4, n) * 0.09; this.glassMat.color.setHex(n >= 3 ? 0xffb03a : n >= 1 ? 0xa8e6ff : 0x7fd8ff); }
    if (this.glowMat) this.glowMat.opacity = 0.05 + Math.min(4, n) * 0.05;
    if (this.screen2Mat) this.screen2Mat.color.setHex(n >= 2 ? 0xffc94d : 0x2fbfa8);
  }

  private buildKit(): void {
    if (this.built || this.targets.length < 4) return;
    this.built = true;
    const parts: THREE.BufferGeometry[] = [];
    const cams: Cam[] = [];
    for (const t of this.targets) {
      const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
      const px = fz, pz = -fx;
      const mx = t.x + px * 2.4, mz = t.z + pz * 2.4;
      const base = new THREE.BoxGeometry(0.7, 0.16, 0.7); base.translate(mx, 0.08, mz); parts.push(base);
      const pole = new THREE.BoxGeometry(0.18, 3.4, 0.18); pole.translate(mx, 1.7, mz); parts.push(pole);
      const head = new THREE.BoxGeometry(0.5, 0.32, 0.4); head.translate(mx + fx * 0.25, 3.4, mz + fz * 0.25); parts.push(head);
      const pivot = new THREE.Group();
      pivot.position.set(mx, 3.35, mz);
      this.group.add(pivot);
      cams.push({ pivot, cone: null as unknown as THREE.Mesh, mat: null as unknown as THREE.MeshBasicMaterial, mastX: mx, mastZ: mz, baseYaw: t.yaw });
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.kitGeo = merged;
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x2e3136, roughness: 0.5, metalness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.userData.noBatch = false;
      this.group.add(mesh);
    }
    const cg = new THREE.ConeGeometry(4.2, 9, 24, 1, true);
    cg.rotateX(-Math.PI / 2);
    cg.translate(0, 0, 4.5);
    this.coneGeo = cg;
    for (const c of cams) {
      const mat = mats.uniqueBasic({ color: 0xffc94d, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false });
      const cone = new THREE.Mesh(cg, mat);
      cone.castShadow = false; cone.receiveShadow = false;
      cone.frustumCulled = false;
      c.cone = cone; c.mat = mat;
      c.pivot.add(cone);
    }
    this.cams = cams;
  }

  private sweepAngle(i: number): number {
    const phase = (((this.elapsed / SWEEP_S + i * 0.13) % 1) + 1) % 1;
    const tri = phase < 0.5 ? -SWEEP_AMP + phase * 4 * SWEEP_AMP : SWEEP_AMP - (phase - 0.5) * 4 * SWEEP_AMP;
    return this.cams[i].baseYaw + tri;
  }

  private beamCovers(i: number): boolean {
    const c = this.cams[i];
    if (!c) return false;
    const p = this.game.player.position;
    const dx = p.x - c.mastX, dz = p.z - c.mastZ;
    if (dx * dx + dz * dz > BEAM_R * BEAM_R) return false;
    let d = Math.atan2(dx, dz) - c.pivot.rotation.y;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d) < BEAM_HALF;
  }

  private startRun(): void {
    if (this.running) return;
    if (!this.inHours()) { this.game.hud.toast('SMASH & GRAB', 'Only 20:00-02:00 - the cameras run then'); return; }
    if (this.targets.length < 4) this.pickTargets();
    this.buildKit();
    if (this.targets.length < 4 || this.cams.length < 4) { this.game.hud.toast('SMASH & GRAB', 'No ATMs in range'); return; }
    this.running = true;
    this.idx = 0;
    this.timeLeft = RUN_S;
    this.elapsed = 0;
    this.grilleT = 0; this.smashCount = 0; this.setGlass(0);
    this.done = this.targets.map(() => false);
    this.bonusTaken = this.targets.map(() => false);
    this.game.bus.emit('mission', { kind: 'start', id: 'atm-smash-grab', text: 'Smash 4 ATMs before time runs out' });
    this.game.hud.toast('SMASH & GRAB', `4 ATMs, ${RUN_S} s - pry each box, dodge the camera sweep`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private caught(i: number): void {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    this.game.hud.toast('CAMERA CAUGHT YOU', '-10 s and +0.5 star heat');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private pry(i: number, bonus: boolean): void {
    if (!this.running || this.disposed) return;
    const t = this.targets[i];
    if (!t) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || (p.x - t.x) ** 2 + (p.z - t.z) ** 2 > 16) return;
    if (bonus && this.bonusTaken[i]) return;
    if (!bonus && (i !== this.idx || this.done[i])) return;
    if (i === 0 && this.grilleT > 0) { this.game.hud.toast('GRILLE SHUT', `Wait ${Math.ceil(this.grilleT)} s for the camera sweep to pass`); return; }
    if (this.beamCovers(i)) { this.caught(i); if (this.timeLeft <= 0) { this.end(false, 'Caught in the beam - time up'); return; } }
    if (bonus) {
      this.bonusTaken[i] = true;
      const pay = Math.floor(PAY.petty / 2);
      this.game.bus.emit('cash', { amount: pay, reason: 'atm re-pry' });
      this.game.hud.toast('SECOND PRY', `+${pay} dollars - half loot`);
    } else {
      this.done[i] = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'atm smash' });
      this.game.hud.toast(`ATM ${i + 1} SMASHED`, `+${PAY.petty} dollars - cash box gone`);
      this.idx++;
      if (this.idx >= this.targets.length) { this.end(true, ''); return; }
    }
    this.smashCount++; this.grilleT = GRILLE_S; this.setGlass(this.smashCount);
    if (this.timeLeft <= 0) this.end(false, 'Time up - the alarm beat you');
  }

  private end(ok: boolean, why: string): void {
    if (!this.running) return;
    this.running = false;
    this.grilleT = 0; this.setGlass(0);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'atm-smash-grab' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'atm smash run' });
      this.game.hud.toast('CROWBAR, CAMERA, GONE', `Run complete - +${PAY.score} dollars score payout`);
    } else {
      this.game.hud.toast('SMASH & GRAB FAILED', why || 'Run over');
    }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private stepVault(dt: number, running: boolean): void {
    if (this.grilleT > 0) this.grilleT -= dt;
    const want = this.grilleT > 0 ? GRILLE_CLOSED_X : GRILLE_OPEN_X;
    if (this.grille && this.grilleX !== want) {
      this.grilleX += Math.sign(want - this.grilleX) * Math.min(Math.abs(want - this.grilleX), 4.5 * dt);
      this.grille.position.x = this.grilleX;
    }
    if (this.vaultCam) this.vaultCam.rotation.y = running ? -Math.PI / 2 + Math.sin((this.elapsed / SWEEP_S) * Math.PI * 2) * 0.7 : -Math.PI / 2;
    if (this.guard && this.game.gfx.camera.position.distanceToSquared(this.guard.object.position) < 14400) this.guard.update(dt);
  }

  busy(): boolean { return this.running; }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.targets.length < 4) { this.pickTargets(); this.buildKit(); }
    const cam = this.game.gfx.camera.position;
    const hubD2 = (cam.x - HUB.x) ** 2 + (cam.z - HUB.z) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.running) {
      this.elapsed += dt;
      this.timeLeft -= dt;
      this.stepVault(dt, true);
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time up - 4 ATMs in 4 minutes'); return; }
      const cur = this.targets[this.idx];
      const curD2 = cur ? (cam.x - cur.x) ** 2 + (cam.z - cur.z) ** 2 : hubD2;
      if (hubD2 > NEAR * NEAR && curD2 > NEAR * NEAR) { this.group.visible = false; return; }
      for (let i = 0; i < this.cams.length; i++) {
        this.cams[i].pivot.rotation.y = this.sweepAngle(i);
        const hot = i === this.idx && this.beamCovers(i);
        this.cams[i].mat.color.setHex(hot ? 0xff3333 : 0xffc94d);
        this.cams[i].mat.opacity = hot ? 0.32 : 0.2;
        this.cams[i].pivot.visible = this.inHours();
      }
      if (cur) {
        this.blip.x = cur.x; this.blip.z = cur.z;
        this.game.frameBlips.push(this.blip);
        this.ring.set(cur.x, 0.06, cur.z, 2.4);
        this.ring.setColor(this.beamCovers(this.idx) ? 0xff3333 : 0xffd23f);
        this.ring.setVisible(true);
      }
      this.group.visible = true;
      const p = this.game.player.position;
      const nearCur = cur && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 <= 16;
      const warn = this.grilleT > 0 && this.idx === 0 ? `  GRILLE SHUT ${Math.ceil(this.grilleT)}s - wait for the sweep` : cur && this.beamCovers(this.idx) && nearCur ? '  CAMERA ON YOU - step out of the beam!' : '';
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`ATM SMASH ${this.idx + 1}/4 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${warn}`);
      if (onFoot && cur && !(this.idx === 0 && this.grilleT > 0)) {
        (this.game as any).interact?.offer({
          id: 'atm-smash-pry', x: cur.x, y: 1, z: cur.z, r: 4, priority: 9, hold: PRY_S,
          label: `Pry ATM ${this.idx + 1} - +${PAY.petty} dollars`,
          act: () => this.pry(this.idx, false),
        });
      }
      if (onFoot) {
        for (let i = 0; i < this.targets.length; i++) {
          if (!this.done[i] || this.bonusTaken[i] || i === this.idx || (i === 0 && this.grilleT > 0)) continue;
          const t = this.targets[i];
          (this.game as any).interact?.offer({
            id: `atm-smash-repry-${i}`, x: t.x, y: 1, z: t.z, r: 3.5, priority: 4, hold: PRY_S,
            label: `Pry ATM ${i + 1} again - +${Math.floor(PAY.petty / 2)} dollars`,
            act: () => this.pry(i, true),
          });
        }
      }
      return;
    }
    // idle
    if (hubD2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.stepVault(dt, false);
    for (const c of this.cams) c.pivot.visible = false;
    this.ring.set(HUB.x, 0.06, HUB.z, 2.4 + Math.sin(this.game.time * 2) * 0.2);
    this.ring.setColor(this.inHours() ? 0xffd23f : 0x888888);
    this.ring.setVisible(true);
    if (onFoot && this.inHours()) {
      (this.game as any).interact?.offer({
        id: 'atm-smash-start', x: HUB.x, y: 1, z: HUB.z, r: 4.5, priority: 8,
        label: 'Start ATM Smash & Grab - 4 ATMs in 4 minutes',
        act: () => this.startRun(),
      });
      this.setHud('ATM SMASH & GRAB - 20:00-02:00 - start at this ATM');
    } else {
      this.setHud(this.inHours() ? '' : 'ATM SMASH & GRAB - 20:00-02:00 only');
    }
  }

  debug(): Record<string, unknown> {
    return {
      active: this.running,
      visible: this.group.visible,
      targets: this.targets.length,
      idx: this.idx,
      timeLeft: Math.round(this.timeLeft),
      inHours: this.inHours(),
      cams: this.cams.length,
      grille: Math.round(this.grilleT),
      glass: this.smashCount,
      vault: !!this.grille,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null; this.guard = null;
    this.game.gfx.scene.remove(this.group);
    this.kitGeo?.dispose();
    this.coneGeo?.dispose();
    this.glassMat?.dispose(); this.glowMat?.dispose(); this.screen2Mat?.dispose(); this.vaultConeMat?.dispose();
    for (const g of this.vaultGeos) g.dispose();
    this.vaultGeos.length = 0;
    for (const c of this.cams) c.mat.dispose();
    this.cams.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).atmSmashGrab;
  }
}
