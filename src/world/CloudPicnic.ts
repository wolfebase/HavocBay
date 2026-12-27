/**
 * S659 - Cloud Kitchen Picnic: lunch above the skyline.
 * A checkered blanket on the plaza lawn at (-30, -64). 12:00-14:00 only:
 * the Cloud Kitchen sends three food peds to serve a seated picnic - sit
 * for 60 s, eat 3 courses (each costs PAY.petty), and the final course
 * banks PAY.job with calm music that is handed back when the picnic ends.
 * Outside hours the blanket is packed away and only the hours hint remains.
 * One merged static mesh, 3 peds.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import type { MusicBus } from '../audio/MusicBus';

const CX = -30, CZ = -64; // plaza lawn, Crown Heights plaza (x -68..-14, z -68..-14)
const NEAR = 600;
const START_H = 12, END_H = 14;
const PICNIC_SECS = 60;
const SERVE_SECS = 4;
const COURSES = ['Starter - sky-garden soup', 'Main - cloud-kitchen roast', 'Dessert - whaleberry pavlova'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => tint(flat(new THREE.BoxGeometry(w, h, d).translate(x, y, z)), hex);
const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) => tint(flat(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z)), hex);
const ball = (r: number, x: number, y: number, z: number, hex: number, sy = 1) => { const g = new THREE.SphereGeometry(r, 12, 9); g.scale(1, sy, 1); return tint(flat(g.translate(x, y, z)), hex); };

interface Ped { model: CharacterModel; home: THREE.Vector3; face: number; phase: number; }

export class CloudPicnic implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private dress = new THREE.Group(); // blanket, cloud deck, lanterns: 12:00-14:00 only
  private ring!: InstHandle;
  private plates: InstHandle[] = [];
  private peds: Ped[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'await' | 'serving' | 'done' = 'idle';
  private picnicLeft = 0;
  private serveLeft = 0;
  private course = 0;
  private savedStation: string | null = null;
  private musicTouched = false;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private tmp = new THREE.Vector3();
  private target = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).cloudPicnic = this;
    this.group.name = 'cloud-picnic';
    this.dress.name = 'cloud-picnic-dress';
    this.group.add(this.dress);
    this.game.gfx.scene.add(this.group);
    this.build();
    props.add(this.group, 'sign', { x: CX + 3.6, z: CZ - 3.6, rotY: Math.PI / 4, text: 'CLOUD PICNIC', color: 0xd8452e }); // the one sign at rest
    this.buildPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private kitchenDebug(): Record<string, unknown> | undefined { return (this.game as any).cloudKitchen?.debug?.() as Record<string, unknown> | undefined; }
  private whaleDebug(): Record<string, unknown> | undefined { return (this.game as any).cloudWhale?.debug?.() as Record<string, unknown> | undefined; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Puffy cloud deck under the blanket (flattened spheres, one merged mesh).
    for (const [x, z, r] of [[-1.6, -1.2, 2.6], [1.5, -0.8, 2.3], [0.2, 1.4, 2.4], [-1.2, 1.1, 1.8], [1.7, 1.2, 1.6]] as const) parts.push(ball(r, CX + x, 0.35, CZ + z, 0xf4f8fc, 0.42));
    // Checkered blanket: 4x4 thin squares, red / cream.
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) parts.push(box(0.95, 0.06, 0.95, CX - 1.9 + i, 0.92, CZ - 1.9 + j, (i + j) % 2 ? 0xf6ead2 : 0xd8452e));
    // Cushions, basket, jars and a tray at the head of the blanket.
    parts.push(box(1.1, 0.28, 0.6, CX - 1.3, 1.1, CZ - 0.9, 0x2fa84f));
    parts.push(box(1.1, 0.28, 0.6, CX + 1.3, 1.1, CZ - 0.9, 0x22b8c8));
    parts.push(box(0.9, 0.42, 0.55, CX, 1.16, CZ - 1.55, 0x9a6a34));
    parts.push(box(0.7, 0.12, 0.45, CX, 1.42, CZ - 1.55, 0xd8452e));
    parts.push(cyl(0.16, 0.16, 0.42, 8, CX - 1.1, 1.16, CZ + 1.55, 0xffd23a));
    parts.push(cyl(0.16, 0.16, 0.42, 8, CX + 1.1, 1.16, CZ + 1.55, 0xff9a3d));
    parts.push(cyl(0.34, 0.34, 0.08, 12, CX, 1.0, CZ, 0xf6ead2));
    // Two lantern poles and a low skyline-coloured fence hint at the deck edge.
    for (const s of [-1, 1]) {
      parts.push(cyl(0.06, 0.06, 2.6, 6, CX + s * 2.9, 2.2, CZ - 2.6, 0x5a4632));
      parts.push(box(0.5, 0.5, 0.5, CX + s * 2.9, 3.6, CZ - 2.6, 0xffd76a));
      parts.push(box(0.12, 0.7, 0.12, CX + s * 2.9, 3.15, CZ - 2.6, 0x5a4632));
    }
    for (let i = -2; i <= 2; i++) parts.push(box(0.18, 0.8, 0.18, CX + i * 1.6, 1.3, CZ + 2.9, 0x5a4632));
    parts.push(box(6.6, 0.14, 0.14, CX, 1.66, CZ + 2.9, 0x7a5a3a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'cloud-picnic-blanket';
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dress.add(mesh);
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < 3; i++) {
      const plate = inst.add('disc', { x: CX - 0.9 + i * 0.9, y: 1.02, z: CZ + 0.4, scale: 0.42, color: i === 2 ? 0xff9a3d : 0xf6ead2, owner: this.group });
      plate.setVisible(false);
      this.plates.push(plate);
    }
  }

  private buildPeds() {
    const spots: [number, number, number][] = [[-3.6, 0.9, 0.9], [3.4, 1.4, -0.4], [-3.2, 1.4, -1.6]];
    spots.forEach((s, i) => {
      const female = i % 2 === 1;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook(i === 0 ? 'worker' : 'casual', female, () => 0.22 + i * 0.13 + this.peds.length * 0.07));
      m.object.position.set(CX + s[0], 0.85, CZ + s[1]);
      m.object.rotation.y = s[2];
      m.object.visible = false;
      this.group.add(m.object);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.peds.push({ model: m, home: new THREE.Vector3(CX + s[0], 0.85, CZ + s[1]), face: s[2], phase: i * 1.7 });
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private audio() { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) }); }

  private startPicnic() {
    if (this.phase !== 'idle' || this.game.player.cash < PAY.petty) {
      if (this.game.player.cash < PAY.petty) this.toast('CLOUD PICNIC', `Each course is ${PAY.petty} dollars - you cannot afford lunch yet`);
      return;
    }
    const m = this.music();
    if (m?.available) { this.savedStation = m.station; this.musicTouched = true; m.setMood('calm'); }
    this.phase = 'await'; this.course = 0; this.picnicLeft = PICNIC_SECS;
    this.game.player.teleport(new THREE.Vector3(CX + 1.6, 0.95, CZ + 0.2));
    this.game.player.facing = Math.atan2(CX - (CX + 1.6), CZ - (CZ + 0.2));
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-picnic', text: 'Lunch picnic - 3 courses' });
    const kd = this.kitchenDebug();
    const wd = this.whaleDebug();
    this.toast('PICNIC SET', kd ? `Cloud Kitchen is serving (${kd.active ? 'open' : 'closed'})${wd?.active ? ' - the whale is overhead' : ''} - eat all 3 courses` : 'Lunch is served - eat all 3 courses');
    this.audio();
  }

  private eatCourse() {
    if (this.phase !== 'await') return;
    if (this.game.player.cash < PAY.petty) { this.toast('CLOUD PICNIC', `Course costs ${PAY.petty} dollars`); return; }
    this.pay(-PAY.petty, `cloud picnic course ${this.course + 1}`);
    this.phase = 'serving'; this.serveLeft = SERVE_SECS;
    const ped = this.peds[this.course] ?? this.peds[0];
    if (ped) ped.model.whenReady.then(() => ped.model.play('walk', 0.15)).catch(() => {});
    this.toast('COURSE SERVED', `${COURSES[this.course]} - ${PAY.petty} dollars`);
  }

  private finishPicnic(ok: boolean) {
    if (this.phase === 'idle') return;
    const wasDone = ok && this.phase === 'done';
    this.phase = 'idle'; this.course = 0;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.plates.forEach((p) => p.setVisible(false));
    if (wasDone) {
      this.pay(PAY.job, 'cloud picnic lunch');
      this.game.bus.emit('mission', { kind: 'pass', id: 'cloud-picnic' });
      this.toast('PICNIC COMPLETE', `3 courses banked - ${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cloud-picnic' });
      if (!ok) this.toast('PICNIC OVER', 'Lunch ended early - no final payout');
    }
    const m = this.music();
    if (this.musicTouched && m?.available && this.savedStation && m.station !== this.savedStation) m.play(this.savedStation);
    this.musicTouched = false; this.savedStation = null;
  }

  busy() { return this.phase !== 'idle'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    this.dress.visible = !camFar && this.inHours(); // blanket lies on the lawn only 12:00-14:00
    this.ring.setVisible(!camFar); // at rest: one sign + one 3 m pavement ring
    if (camFar && this.phase === 'idle') { this.setHud(''); return; }
    if (camFar) return; // sitting player is at the spot, so this only guards a teleport glitch

    const p = this.game.player;
    const open = this.inHours();
    if (this.phase !== 'idle') {
      this.picnicLeft -= dt;
      if (this.phase === 'serving') {
        this.serveLeft -= dt;
        const ped = this.peds[this.course];
        if (ped) {
          this.tmp.copy(ped.home).lerp(this.target.set(CX - 0.6, 0.85, CZ + 0.4), 1 - Math.max(0, this.serveLeft / SERVE_SECS));
          ped.model.object.position.copy(this.tmp);
          ped.model.object.rotation.y = Math.atan2(CX - ped.model.object.position.x, CZ - ped.model.object.position.z);
        }
        if (this.serveLeft <= 0) {
          this.plates[this.course]?.setVisible(true);
          this.course++;
          if (this.course >= 3) { this.phase = 'done'; this.finishPicnic(true); return; }
          this.phase = 'await';
          const ped = this.peds[this.course - 1];
          if (ped) ped.model.whenReady.then(() => ped.model.play('idle', 0.2)).catch(() => {});
        }
      }
      this.setHud(this.phase === 'serving' ? `Picnic - serving ${COURSES[this.course]} - ${Math.ceil(this.picnicLeft)} s left`
        : `Picnic - eat ${COURSES[this.course]} (${PAY.petty} dollars) - ${Math.ceil(this.picnicLeft)} s left`);
      if (this.picnicLeft <= 0 || !open) { this.finishPicnic(false); return; }
      if (!p.vehicle && !this.game.dead) {
        if (this.phase === 'await') (this.game as any).interact?.offer({ id: 'cloud-picnic-eat', x: CX, y: 1.2, z: CZ, r: 4, priority: 3, label: `Eat ${COURSES[this.course].split(' - ')[0]} - ${PAY.petty} dollars`, act: () => this.eatCourse() });
        else (this.game as any).interact?.offer({ id: 'cloud-picnic-leave', x: CX, y: 1.2, z: CZ, r: 4, priority: 3, label: 'Leave the picnic', act: () => this.finishPicnic(false) });
      }
      this.updatePeds(dt, true);
      return;
    }

    // Idle: peds idle only in lunch hours and only when close.
    this.updatePeds(dt, open);
    const dist = Math.hypot(p.position.x - CX, p.position.z - CZ);
    if (!open) {
      if (dist < 60 && !p.vehicle && !this.game.dead) this.setHud(`Cloud Kitchen picnic - lunch only, ${START_H}:00-${END_H}:00`);
      else this.setHud('');
      return;
    }
    this.setHud(dist < 8 ? `Cloud Kitchen picnic - ${COURSES.length} courses, ${PAY.petty} dollars each, ${PAY.job} dollars at the end` : '');
    if (dist < 150) this.game.frameBlips.push(this.blip);
    if (dist < 6 && !p.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({ id: 'cloud-picnic-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, label: `Sit for lunch - ${PAY.petty} dollars a course`, act: () => this.startPicnic() });
    }
  }

  private updatePeds(dt: number, show: boolean) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120;
    for (const ped of this.peds) {
      ped.model.object.visible = show && near;
      if (!show || !near) continue;
      ped.model.update(dt);
      if (this.phase !== 'serving' && ped.model.object.position.distanceToSquared(ped.home) > 0.01) {
        ped.model.object.position.lerp(ped.home, Math.min(1, dt * 2));
        ped.model.object.rotation.y += Math.sin(this.game.time * 0.6 + ped.phase) * 0.003;
      }
    }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      course: this.course, hours: this.inHours(), peds: this.peds.length,
      kitchenActive: this.kitchenDebug()?.active ?? false, whaleActive: this.whaleDebug()?.active ?? false,
      x: CX, z: CZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.phase !== 'idle') { this.phase = 'idle'; this.game.player.frozen = false; }
    const m = this.music();
    if (this.musicTouched && m?.available && this.savedStation) m.play(this.savedStation);
    this.musicTouched = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.ring.remove(); this.plates.forEach((p) => p.remove());
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) mesh.geometry.dispose(); });
    delete (this.game as any).cloudPicnic;
  }
}
