import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 205, CZ = 176, NEAR = 260;
const START_H = 8, END_H = 17;
const RESCUE_SECS = 240, TIDE_EVERY = 30, TIDE_PUSH_SECS = 3;
const OTTER_SPOTS: [number, number][] = [[184, 104], [226, 120], [184, 142], [226, 142]]; // plaza trees, run only
const TIDE_DIRS: [number, number][] = [[1, 0], [0.7, 0.7], [-1, 0], [-0.7, -0.7]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function otterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.24, 0.19, 0.58); body.translate(0, 0.18, 0);
  parts.push(tint(flat(body), 0xffffff));
  const belly = new THREE.SphereGeometry(1, 10, 8); belly.scale(0.22, 0.16, 0.52); belly.translate(0, 0.13, 0.03);
  parts.push(tint(flat(belly), 0xe8ddc8));
  const head = new THREE.SphereGeometry(0.17, 11, 8); head.translate(0, 0.30, 0.52);
  parts.push(tint(flat(head), 0xf2ead8));
  const muzzle = new THREE.SphereGeometry(0.10, 9, 7); muzzle.scale(1, 0.75, 1.1); muzzle.translate(0, 0.27, 0.67);
  parts.push(tint(flat(muzzle), 0xd8c8a8));
  for (const s of [-1, 1]) {
    const ear = new THREE.SphereGeometry(0.05, 7, 6); ear.translate(s * 0.11, 0.42, 0.48);
    parts.push(tint(flat(ear), 0xffffff));
    const paw = new THREE.BoxGeometry(0.10, 0.06, 0.20); paw.translate(s * 0.14, 0.06, 0.42);
    parts.push(tint(flat(paw), 0xd8c8a8));
  }
  const tail = new THREE.CylinderGeometry(0.05, 0.09, 0.42, 7); tail.rotateX(Math.PI / 2 - 0.25); tail.translate(0, 0.20, -0.62);
  parts.push(tint(flat(tail), 0xffffff));
  return mergeGeometries(parts, false)!;
}

export class OtterColonyRescue implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private moving = new THREE.Group();
  private runProps = new THREE.Group();
  private otters: THREE.Mesh[] = [];
  private bathPair: THREE.Group | null = null;
  private trapper: CharacterModel | null = null;
  private trapperX = CX + 14; private trapperZ = CZ + 8; private trapperYaw = 0; private trapperWp = 0;
  private trapperCd = 0;
  private bankX = CX; private bankZ = CZ; private bankY = 0;
  private spotY: number[] = [0, 0, 0, 0];
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a2e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private idx = 0; // next otter to rescue
  private carrying = false;
  private carrySince = 0;
  private loaded = 0;
  private remain = 0;
  private tideAcc = 0; private tidePush = 0; private tideStep = 0;
  private acc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).otterColonyRescue = this;
    this.group.name = 'otter-colony-rescue';
    this.moving.name = 'otter-rescue-bank';
    this.runProps.name = 'otter-rescue-props';
    this.runProps.visible = false;
    this.moving.visible = false;
    this.group.add(this.runProps);
    this.group.add(this.moving);
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildBath();
    this.buildRunProps();
    this.buildBank();
    this.buildOtters();
    this.buildTrapper();
    if (this.trapper) this.trapper.object.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRescue(false, 'You were taken down'); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private buildStatic() {
    // Idle: one start sign on the pavement (south of street z=164) only.
    // Reeds and posts are run-only and are built in buildRunProps().
    const plate = props.add(this.group, 'sign', { x: CX - 1.6, z: CZ - 1.4, rotY: 0, text: 'OTTER\nRESCUE', color: 0xefe4cc });
    plate.scale.setScalar(0.55); // small white enamel plate, not a board
    for (let i = 0; i < 4; i++) {
      const [x, z] = OTTER_SPOTS[i];
      this.spotY[i] = this.gy(x, z);
    }
  }

  private buildBath() {
    const parts: THREE.BufferGeometry[] = [];
    const tub = new THREE.BoxGeometry(2.6, 0.55, 1.1); tub.translate(CX, 0.42, CZ);
    parts.push(tint(flat(tub), 0x9aa2a8));
    const rim = new THREE.BoxGeometry(2.7, 0.08, 1.2); rim.translate(CX, 0.72, CZ);
    parts.push(tint(flat(rim), 0xb8c0c6));
    const water = new THREE.BoxGeometry(2.45, 0.05, 0.95); water.translate(CX, 0.68, CZ);
    parts.push(tint(flat(water), 0x4f9a94));
    for (const dx of [-1.15, 1.15]) for (const dz of [-0.4, 0.4]) {
      const paw = new THREE.BoxGeometry(0.22, 0.18, 0.28); paw.translate(CX + dx, 0.09, CZ + dz);
      parts.push(tint(flat(paw), 0x6a5238));
    }
    const slide = new THREE.BoxGeometry(0.45, 0.06, 1.6); slide.rotateX(0.5); slide.translate(CX + 2.0, 0.45, CZ);
    parts.push(tint(flat(slide), 0x8a6a40));
    const shelf = new THREE.BoxGeometry(1.2, 0.06, 0.5); shelf.translate(CX - 2.0, 0.85, CZ);
    parts.push(tint(flat(shelf), 0x6a5238));
    for (let i = 0; i < 3; i++) {
      const towel = new THREE.BoxGeometry(0.45, 0.07, 0.4); towel.translate(CX - 2.1 + i * 0.1, 0.92 + i * 0.08, CZ);
      parts.push(tint(flat(towel), [0xefe4cc, 0xd9705a, 0x4f9a94][i]));
    }
    const fish = new THREE.BoxGeometry(0.34, 0.08, 0.14); fish.translate(CX - 1.85, 0.92, CZ + 0.15);
    parts.push(tint(flat(fish), 0x8a9aa8));
    const barrel = new THREE.CylinderGeometry(0.36, 0.32, 0.7, 12); barrel.translate(CX + 1.1, 0.35, CZ + 1.1);
    parts.push(tint(flat(barrel), 0x7a5a38));
    const geo = mergeGeometries(parts, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const og = otterGeometry(), om = mats.std({ vertexColors: true, roughness: 0.85 });
    this.bathPair = new THREE.Group();
    for (const dx of [-0.5, 0.5]) {
      const m = new THREE.Mesh(og, om); m.castShadow = false;
      m.position.set(CX + dx, 0.72, CZ); m.rotation.y = Math.PI / 2; m.rotation.z = Math.PI / 2;
      this.bathPair.add(m);
    }
    this.group.add(this.bathPair);
    const edge = new THREE.Mesh(og, om); edge.position.set(CX + 1.05, 0.78, CZ - 0.35); edge.rotation.y = -0.5;
    this.group.add(edge);
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), mats.std({ color: 0xd8c8a8, roughness: 0.5 }));
    shell.position.set(CX + 1.2, 0.85, CZ - 0.15); shell.castShadow = false; this.group.add(shell);
    const peek = new THREE.Mesh(og, om); peek.position.set(CX + 1.1, 0.75, CZ + 1.1); peek.rotation.y = Math.PI; peek.scale.setScalar(0.85);
    this.group.add(peek);
  }

  private buildRunProps() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 40; i++) {
      const a = (i * 2.399) % (Math.PI * 2), r = 10 + (i % 5) * 2 + (i % 3);
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r * 0.8;
      if (Math.hypot(x - CX, z - CZ) < 7) continue;
      if (Math.abs(x - Math.round(x / 82) * 82) < 11 || Math.abs(z - Math.round(z / 82) * 82) < 11) continue;
      const blade = new THREE.ConeGeometry(0.16, 1.5 + (i % 3) * 0.4, 5);
      blade.translate(x, this.gy(x, z) + 0.7, z);
      parts.push(tint(flat(blade), i % 2 ? 0x3d7a34 : 0x4d8f3a));
    }
    for (let i = 0; i < 4; i++) {
      const x = CX - 9 + i * 6, z = CZ + 11;
      const post = new THREE.CylinderGeometry(0.12, 0.14, 1.6, 7); post.translate(x, this.gy(x, z) + 0.8, z);
      parts.push(tint(flat(post), 0x6a5238));
      const top = new THREE.BoxGeometry(0.7, 0.5, 0.7); top.translate(x, this.gy(x, z) + 1.85, z);
      parts.push(tint(flat(top), 0x8a6a40));
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runProps.add(mesh);
    }
  }

  private buildBank() {
    const parts: THREE.BufferGeometry[] = [];
    const crate = new THREE.BoxGeometry(1.4, 0.9, 1.1); crate.translate(0, 0.45, 0);
    parts.push(tint(flat(crate), 0x8a6a40));
    const lid = new THREE.BoxGeometry(1.5, 0.12, 1.2); lid.translate(0, 0.96, 0);
    parts.push(tint(flat(lid), 0x6a5238));
    const band = new THREE.BoxGeometry(1.46, 0.14, 1.16); band.translate(0, 0.6, 0);
    parts.push(tint(flat(band), 0xffb04a));
    const post = new THREE.CylinderGeometry(0.1, 0.12, 2.2, 7); post.translate(1.2, 1.1, -0.8);
    parts.push(tint(flat(post), 0x6a5238));
    const flag = new THREE.BoxGeometry(0.9, 0.5, 0.04); flag.translate(1.65, 2.0, -0.8);
    parts.push(tint(flat(flag), 0x3cdc5a));
    const geo = mergeGeometries(parts, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'otter-crate';
      this.moving.add(mesh);
    }
    this.bankY = this.gy(CX, CZ);
    this.moving.position.set(CX, this.bankY, CZ);
    this.ring = inst.add('ring', { x: CX, y: this.bankY + 0.06, z: CZ, scale: 2.4, color: 0x3cdc5a, owner: this.group, visible: false });
  }

  private buildOtters() {
    const geo = otterGeometry();
    const mat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0 });
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = false; m.visible = false; m.name = 'rescue-otter-' + i;
      this.group.add(m);
      this.otters.push(m);
    }
  }

  private buildTrapper() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.35));
      m.object.position.set(this.trapperX, this.gy(this.trapperX, this.trapperZ), this.trapperZ);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.trapper = m;
    } catch { this.trapper = null; }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRescue() {
    if (this.active) return;
    this.active = true; this.idx = 0; this.loaded = 0; this.carrying = false;
    this.remain = RESCUE_SECS; this.tideAcc = 0; this.tidePush = 0; this.tideStep = 0;
    this.bankX = CX; this.bankZ = CZ; this.bankY = this.gy(CX, CZ);
    this.runProps.visible = true; this.moving.visible = true; this.ring.setVisible(true);
    this.moving.position.set(CX, this.bankY, CZ);
    this.ring.set(CX, this.bankY + 0.06, CZ, 2.4);
    this.game.bus.emit('mission', { kind: 'start', id: 'otter-rescue', text: 'Rescue 4 otters for the safe bank' });
    this.game.hud.toast('OTTER RESCUE', 'Ferry 4 otters to the safe bank before the tide wins');
  }

  private endRescue(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.carrying = false;
    this.runProps.visible = false; this.moving.visible = false; this.ring.setVisible(false);
    if (this.trapper) this.trapper.object.visible = false;
    for (const m of this.otters) m.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'otter-rescue' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'otter rescue gig' });
      this.game.hud.toast('RESCUE COMPLETE', `All 4 otters safe - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('RESCUE FAILED', why);
    }
    this.setHud('');
  }

  private pickup() {
    if (!this.active || this.carrying || this.idx >= 4) return;
    this.carrying = true; this.carrySince = this.game.time;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
    this.game.hud.toast('OTTER PICKED UP', 'Carry it to the safe bank');
  }

  private deposit() {
    if (!this.active || !this.carrying) return;
    const quick = this.game.time - this.carrySince < 40;
    const pay = quick ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'otter delivered' });
    this.game.hud.toast(quick ? 'FAST DELIVERY!' : 'OTTER LOADED', `+${pay} dollars${quick ? ' (double - under 40 s)' : ''}`);
    this.carrying = false; this.loaded++; this.idx++;
    if (this.loaded >= 4) this.endRescue(true, '');
  }

  private tideShift() {
    const [dx, dz] = TIDE_DIRS[this.tideStep % TIDE_DIRS.length];
    this.tideStep++;
    const nx = THREE.MathUtils.clamp(this.bankX + dx * 8, CX - 12, CX + 12);
    const nz = THREE.MathUtils.clamp(this.bankZ + dz * 8, CZ - 2, CZ + 12);
    const p = this.game.player.position;
    const wasLoading = this.active && this.carrying && Math.hypot(p.x - this.bankX, p.z - this.bankZ) < 4;
    this.bankX = nx; this.bankZ = nz; this.bankY = this.gy(nx, nz);
    this.moving.position.set(nx, this.bankY, nz);
    this.ring.set(nx, this.bankY + 0.06, nz, 2.4);
    this.tidePush = TIDE_PUSH_SECS;
    if (wasLoading) {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('TIDE PUSH!', 'The bank shifted mid-load - 10 seconds lost');
    } else if (this.active) {
      this.game.hud.toast('TIDE PUSH', 'The safe bank is shifting - follow the green ring');
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.bathPair) this.bathPair.position.y = Math.sin(this.game.time * 1.6) * 0.04;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= START_H && hour < END_H;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.active) {
      this.remain -= dt;
      if (this.remain <= 0) { this.endRescue(false, 'The tide drove the otters off'); return; }
      this.tideAcc += dt;
      if (this.tideAcc >= TIDE_EVERY) { this.tideAcc = 0; this.tideShift(); }
      this.tidePush = Math.max(0, this.tidePush - dt);
      this.trapperCd = Math.max(0, this.trapperCd - dt);
      // Caught by the trapper while carrying.
      if (this.carrying && this.trapperCd <= 0 && Math.hypot(p.x - this.trapperX, p.z - this.trapperZ) < 3) {
        this.trapperCd = 10;
        this.remain = Math.max(0, this.remain - 10);
        this.game.wanted.addHeat(25);
        this.game.hud.toast('TRAPPER SPOTTED YOU', '-10 seconds and heat rises');
      }
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && onFoot && open) {
        if (!this.carrying && this.idx < 4) {
          const [x, z] = OTTER_SPOTS[this.idx];
          if ((p.x - x) ** 2 + (p.z - z) ** 2 < 16) {
            interact.offer({ id: 'otter-pickup', x, y: this.spotY[this.idx], z, r: 4, priority: 4, hold: 1,
              label: `Hold to pick up otter ${this.idx + 1} of 4`, act: () => this.pickup() });
          }
        } else if (this.carrying) {
          if ((p.x - this.bankX) ** 2 + (p.z - this.bankZ) ** 2 < 16) {
            interact.offer({ id: 'otter-deposit', x: this.bankX, y: this.bankY, z: this.bankZ, r: 4, priority: 4, hold: 1,
              label: `Hold to load otter into the crate (+${PAY.petty} dollars, double under 40 s)`, act: () => this.deposit() });
          }
        }
      }
      // Blip the current target only.
      if (this.carrying) { this.blip.x = this.bankX; this.blip.z = this.bankZ; this.blip.color = '#3cdc5a'; }
      else if (this.idx < 4) { this.blip.x = OTTER_SPOTS[this.idx][0]; this.blip.z = OTTER_SPOTS[this.idx][1]; this.blip.color = '#ff9a2e'; }
      this.game.frameBlips.push(this.blip);
      // Otter meshes: waiting ones bob at their spots, the carried one rides beside the player.
      const t = this.game.time;
      for (let i = 0; i < 4; i++) {
        const m = this.otters[i];
        if (i < this.idx) { m.visible = false; continue; }
        if (i === this.idx && this.carrying) {
          m.visible = true;
          m.position.set(p.x - Math.sin(this.game.player.facing) * 1.1, p.y + 0.05, p.z - Math.cos(this.game.player.facing) * 1.1);
          m.rotation.y = this.game.player.facing;
        } else if (i === this.idx) {
          const [x, z] = OTTER_SPOTS[i];
          m.visible = true;
          m.position.set(x, this.spotY[i] + 0.05 + Math.sin(t * 2 + i * 1.7) * 0.05, z);
          m.rotation.y = Math.sin(t * 0.5 + i) * 0.4;
        } else {
          const [x, z] = OTTER_SPOTS[i];
          m.visible = true;
          m.position.set(x, this.spotY[i] + 0.05 + Math.sin(t * 2 + i * 1.7) * 0.05, z);
          m.rotation.y = Math.sin(t * 0.5 + i) * 0.4;
        }
      }
      this.setHud(`OTTERS ${this.loaded}/4  -  ${Math.ceil(this.remain)} s left${this.tidePush > 0 ? '  -  TIDE PUSH!' : ''}`);
    } else {
      for (const m of this.otters) m.visible = false;
      if (onFoot && open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'otter-rescue-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Start otter rescue - 4 minutes, +${PAY.gig} dollars`, act: () => this.startRescue() });
      } else if (!open) {
        this.setHud('Otter Rescue 08:00-17:00');
      } else this.setHud('');
    }

    if (!this.active) { this.runProps.visible = false; this.moving.visible = false; this.ring.setVisible(false); if (this.trapper) this.trapper.object.visible = false; }
    // Trapper patrols the reeds only during a run, when the camera is close.
    this.acc += dt;
    if (this.active && this.trapper && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 150 * 150) {
      this.trapper.object.visible = true;
      const wps: [number, number][] = [[CX + 14, CZ + 8], [CX + 26, CZ + 18], [CX - 8, CZ + 18], [CX - 18, CZ + 6]];
      const [tx, tz] = wps[this.trapperWp % wps.length];
      const dx = tx - this.trapperX, dz = tz - this.trapperZ, d = Math.hypot(dx, dz);
      if (d < 1.2) this.trapperWp++;
      else {
        const step = Math.min(d, 1.6 * dt);
        this.trapperX += (dx / d) * step; this.trapperZ += (dz / d) * step;
        this.trapperYaw = Math.atan2(dx, dz);
      }
      this.trapper.object.position.set(this.trapperX, this.gy(this.trapperX, this.trapperZ), this.trapperZ);
      this.trapper.object.rotation.y = this.trapperYaw;
      this.trapper.update(dt);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, loaded: this.loaded, idx: this.idx,
      carrying: this.carrying, remain: Math.round(this.remain), bankX: this.bankX, bankZ: this.bankZ,
      trapperX: Math.round(this.trapperX), trapperZ: Math.round(this.trapperZ) };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).otterColonyRescue;
  }
}
