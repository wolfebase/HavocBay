import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -1100, CZ = -1400;
const NEAR = 300;
const OPEN = 10, CLOSE = 15;
const CHASE_T = 300;
const STEP = 0.22; // mirror turn per offer press (rad)
const HIT = 0.12; // ideal-yaw tolerance (rad)

interface Mirror {
  x: number; y: number; z: number;
  bx: number; by: number; bz: number; // beacon
  yaw: number; ideal: number; align: number;
  pivot: THREE.Group; lampMat: THREE.MeshStandardMaterial;
  ring: InstHandle; orb: InstHandle;
}

export class SunChaserMirrors implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private mirrors: Mirror[] = [];
  private disposed = false;
  private chase = false;
  private next = 0;
  private timeLeft = 0;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).sunChaserMirrors = this;
    this.group.name = 'sun-chaser-mirrors';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private h(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 80.6;
  }

  private build() {
    const gy = this.h(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'SUN CHASE', color: 0xffc53d });
    props.add(this.group, 'neon', { x: CX - 4, y: gy + 4.2, z: CZ - 6, rotY: Math.PI / 2, text: 'SUN', color: 0xffb52e });
    props.add(this.group, 'crates', { x: CX + 7, z: CZ + 5, rotY: 0.3, color: 0xc98a3d });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ + 6, rotY: -0.2, color: 0x9a6a33 });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ - 5, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX - 11, z: CZ + 3, rotY: 0.4, color: 0xff6a2a });

    const steel: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const plateGeo = new THREE.BoxGeometry(2.3, 1.5, 0.14);
    this.myGeos.push(plateGeo);
    const chrome = mats.look('chrome');
    const footGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    this.myGeos.push(footGeo);

    for (let i = 0; i < 4; i++) {
      const mx = CX - 12 + i * 18;
      const mz = CZ + (i % 2 === 0 ? -7 : 7);
      const my = this.h(mx, mz);
      const bx = mx + 24;
      const bz = CZ + (i * 8 - 12);
      const by = this.h(bx, bz);

      const post = new THREE.BoxGeometry(0.32, 2.1, 0.32).toNonIndexed();
      post.translate(mx, my + 1.05, mz); steel.push(post);
      const foot = new THREE.BoxGeometry(1.6, 0.35, 1.6).toNonIndexed();
      foot.translate(mx, my + 0.18, mz); dark.push(foot);
      const pole = new THREE.BoxGeometry(0.28, 3.6, 0.28).toNonIndexed();
      pole.translate(bx, by + 1.8, bz); steel.push(pole);
      const base = new THREE.BoxGeometry(1.4, 0.4, 1.4).toNonIndexed();
      base.translate(bx, by + 0.2, bz); dark.push(base);

      const pivot = new THREE.Group();
      pivot.position.set(mx, my + 2.3, mz);
      const plate = new THREE.Mesh(plateGeo, chrome);
      plate.castShadow = false;
      pivot.add(plate);
      this.group.add(pivot);

      const lampMat = mats.unique({ color: 0x201508, emissive: 0xffa028, emissiveIntensity: 0.2 });
      this.myMats.push(lampMat);
      const lamp = new THREE.Mesh(footGeo, lampMat);
      lamp.scale.setScalar(0.7); lamp.position.set(0, -1.05, 0.45);
      pivot.add(lamp);

      const ring = inst.add('ring', { x: bx, y: by + 0.06, z: bz, scale: 2.4, color: 0x8a8f96, owner: this.group });
      const orb = inst.add('orb', { x: bx, y: by + 3.9, z: bz, sx: 0.7, sy: 0.7, sz: 0.7, color: 0xffd23f, owner: this.group });
      orb.setVisible(false);
      this.mirrors.push({ x: mx, y: my, z: mz, bx, by, bz, yaw: 0, ideal: 0, align: 0, pivot, lampMat, ring, orb });
    }
    const steelGeo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (steelGeo) { this.myGeos.push(steelGeo); const m = new THREE.Mesh(steelGeo, mats.look('metal')); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    const darkGeo = mergeGeometries(dark, false);
    dark.forEach((g) => g.dispose());
    if (darkGeo) { this.myGeos.push(darkGeo); const m = new THREE.Mesh(darkGeo, mats.std({ color: 0x2c2f33, roughness: 0.85 })); m.castShadow = false; this.group.add(m); }
  }

  busy(): boolean { return this.chase; }

  private inHours(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 12;
    return h >= OPEN && h < CLOSE;
  }

  private sunBlocked(): boolean {
    const w = (this.game as any).weather;
    const cur = w?.cur as { rain?: number; overcast?: number } | undefined;
    return (cur?.rain ?? 0) > 0.55 || (cur?.overcast ?? 0) > 0.85;
  }

  private startChase() {
    if (this.chase || this.disposed) return;
    if (!this.inHours()) {
      this.game.hud.toast('SUN CHASE CLOSED', `The sun runs 10:00 to 15:00`);
      return;
    }
    if (this.sunBlocked()) this.game.hud.toast('CLOUDS OVER THE RIDGE', 'Light still works, but the sun is weak');
    this.chase = true; this.next = 0; this.timeLeft = CHASE_T; this.acc = 0;
    for (const m of this.mirrors) { m.orb.setVisible(false); m.ring.setColor(0x8a8f96); }
    this.game.bus.emit('mission', { kind: 'start', id: 'sun-chaser', text: 'Light 4 beacons in order' });
    this.game.hud.toast('SUN CHASE', 'Angle each mirror to the sun, in order');
  }

  private stopChase(ok: boolean) {
    if (!this.chase) return;
    this.chase = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'sun chaser mirrors' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sun-chaser' });
      this.game.hud.toast('RIDGE LIT', `+${PAY.big} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.h(CX, CZ) + 2, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sun-chaser' });
      this.game.hud.toast('SUN CHASE OVER', this.next > 0 ? `You lit ${this.next} of 4` : 'The light faded');
    }
  }

  private angleMirror(m: Mirror) {
    if (!this.chase) return;
    const before = m.align;
    m.yaw += STEP;
    m.pivot.rotation.y = m.yaw;
    this.sunTick(); // refresh alignment for this mirror right away
    if (before >= 0.6 && m.align < 0.35) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SUN MISS', 'The beam wandered off - 10 seconds');
    }
  }

  private sunTick() {
    const sd = this.game.gfx?.sunDir;
    if (!sd) return;
    for (const m of this.mirrors) {
      const bdx = m.bx - m.x, bdz = m.bz - m.z;
      const bl = Math.hypot(bdx, bdz) || 1;
      const sx = sd.x, sz = sd.z;
      const sl = Math.hypot(sx, sz) || 1;
      // Mirror normal should bisect the direction to the beacon and the direction to the sun.
      m.ideal = Math.atan2(bdx / bl + sx / sl, bdz / bl + sz / sl);
      const diff = Math.atan2(Math.sin(m.yaw - m.ideal), Math.cos(m.yaw - m.ideal));
      m.align = Math.cos(diff);
      m.lampMat.emissiveIntensity = m.align > 0.9 ? 2.4 : m.align > 0.6 ? 1.1 : 0.2;
    }
  }

  private autoLight() {
    if (this.sunBlocked()) return;
    for (let i = 0; i < this.mirrors.length; i++) {
      const m = this.mirrors[i];
      if (Math.abs(m.align) < Math.cos(HIT)) continue;
      if (i !== this.next) {
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.next = 0;
        for (const o of this.mirrors) { o.orb.setVisible(false); o.ring.setColor(0x8a8f96); }
        this.game.hud.toast('OUT OF ORDER', 'The chain reset - 10 seconds');
        return;
      }
      m.orb.setVisible(true);
      m.ring.setColor(0xffd23f);
      this.next++;
      this.game.hud.toast(`BEACON ${this.next} LIT`, this.next >= 4 ? 'Ridge complete' : `Next mirror, ${CHASE_T - Math.round(this.timeLeft)}s gone`);
      if (this.next >= this.mirrors.length) this.stopChase(true);
      return;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;

    const p = this.game.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead;

    if (onFoot && p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 42) {
      if (this.chase) {
        (this.game as any).interact?.offer({ id: 'sun-chaser-abandon', x: CX, y: this.h(CX, CZ) + 1, z: CZ, r: 4, priority: 2, label: 'Abandon the chase', act: () => this.stopChase(false) });
      } else {
        (this.game as any).interact?.offer({ id: 'sun-chaser-start', x: CX, y: this.h(CX, CZ) + 1, z: CZ, r: 4, priority: 3, label: this.inHours() ? 'Start the sun chase - 4 beacons' : 'Sun chase 10:00 to 15:00', act: () => this.startChase() });
      }
    }

    if (this.chase && onFoot && p) {
      for (let i = 0; i < this.mirrors.length; i++) {
        const m = this.mirrors[i];
        if ((p.x - m.x) ** 2 + (p.z - m.z) ** 2 < 16) {
          (this.game as any).interact?.offer({ id: `sun-chaser-mirror-${i}`, x: m.x, y: m.y + 1.5, z: m.z, r: 3, priority: 3, label: i === this.next ? `Angle mirror ${i + 1} to the sun` : `Angle mirror ${i + 1}`, act: () => this.angleMirror(m) });
        }
      }
    }

    if (this.chase) {
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.stopChase(false); return; }
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        this.sunTick();
        this.autoLight();
      }
      this.blip.x = this.mirrors[this.next]?.x ?? CX;
      this.blip.z = this.mirrors[this.next]?.z ?? CZ;
      this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.setHud(`SUN CHASE ${this.next}/4 beacons - ${Math.ceil(this.timeLeft)}s left`);
    } else if (onFoot && p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      this.setHud(this.inHours() ? 'SUN CHASE - light 4 beacons in order' : 'SUN CHASE opens 10:00');
    } else {
      this.setHud('');
    }
  }

  debug() {
    return { active: this.chase, visible: this.group.visible, lit: this.next, next: this.next, timeLeft: Math.max(0, Math.round(this.timeLeft)), hour: this.game.gfx?.timeOfDay ?? -1, mirrors: this.mirrors.length };
  }

  dispose() {
    this.disposed = true;
    this.chase = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const m of this.mirrors) { m.ring.remove(); m.orb.remove(); }
    this.mirrors.length = 0;
    this.hud?.remove();
    delete (this.game as any).sunChaserMirrors;
  }
}
