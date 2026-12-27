// Country dance crew on the thump: the thump is the floor. Six dancers and a
// drummer at a forest clearing (500, -1500) only dance while the bass drum
// thumps, so you join on the thump, never on arrival. An off-thump join costs
// 10 s of the dance; six thump joins pay PAY.job. Dances auto-start every
// 6 real minutes, 14:00-21:00, lasting 60-90 s.
// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 500, CZ = -1500;
const NEAR = 300;
const BEAT = 0.5; // 120 bpm
const THUMP_WIN = 0.18;
const JOINS = 6;
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CountryThumpCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private gy = 61.6;
  private ring!: InstHandle;
  private flash!: InstHandle;
  private peds: CharacterModel[] = [];
  private drummer: CharacterModel | null = null;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc83d, emissiveIntensity: 0.6, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private live = false;
  private danceT = 0;
  private joins = 0;
  private paid = false;
  private thump = false;
  private thumpAcc = 0;
  private joinCd = 0;
  private nextAuto = 15;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).countryThumpCrew = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 61.6 */ }
    this.group.name = 'country-thump-crew';
    game.gfx.scene.add(this.group);
    this.buildStage();
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.2, z: CZ - 8, text: 'DANCE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 6 });
    props.add(this.group, 'stall', { x: CX + 8, z: CZ - 5, rotY: -Math.PI / 2, text: 'COUNTRY DANCE', color: 0xd8a41c });
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3.4, color: 0xffd23f, owner: this.group });
    this.flash = inst.add('disc', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3.4, color: 0xffd23f, owner: this.group });
    this.flash.setVisible(false);
    this.spawnCrew();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.live; }
  start() { this.startDance(); }
  stop() { this.endDance(false); }

  debug() {
    return { active: this.live, visible: this.group.visible, thump: this.thump, joins: this.joins, danceT: Math.round(this.danceT * 10) / 10, busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slope fallback */ }
    return this.gy;
  }
  private onThump(): boolean {
    if (!this.live) return false;
    const ph = (this.game.time - this.danceT0) % BEAT;
    return ph < THUMP_WIN;
  }
  private danceT0 = 0;

  private buildStage() {
    // One merged mesh: speaker stacks, bass drum, stone foot and trim.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g, hex)); };
    const stone = new THREE.BoxGeometry(7, 0.5, 3.4); stone.translate(CX, this.gy + 0.25, CZ - 4); add(stone, 0x8a7f6e);
    const stone2 = new THREE.BoxGeometry(7, 0.3, 0.3); stone2.translate(CX, this.gy + 0.55, CZ - 2.5); add(stone2, 0x6e6355);
    for (const sx of [-2.6, 2.6]) {
      const cab = new THREE.BoxGeometry(1.4, 2.6, 1.1); cab.translate(CX + sx, this.gy + 1.8, CZ - 4); add(cab, 0x2b2320);
      const top = new THREE.BoxGeometry(1.5, 0.25, 1.2); top.translate(CX + sx, this.gy + 3.2, CZ - 4); add(top, 0x8a4a22);
      const grill = new THREE.BoxGeometry(1.1, 1.8, 0.08); grill.translate(CX + sx, this.gy + 1.8, CZ - 3.42); add(grill, 0x17120f);
      const cone = new THREE.CylinderGeometry(0.42, 0.42, 0.1, 14); cone.rotateX(Math.PI / 2); cone.translate(CX + sx, this.gy + 2.2, CZ - 3.36); add(cone, 0xd8a41c);
      const cone2 = new THREE.CylinderGeometry(0.3, 0.3, 0.1, 12); cone2.rotateX(Math.PI / 2); cone2.translate(CX + sx, this.gy + 1.2, CZ - 3.36); add(cone2, 0xb8862e);
    }
    const drum = new THREE.CylinderGeometry(0.85, 0.85, 0.7, 18); drum.rotateX(Math.PI / 2); drum.translate(CX, this.gy + 1.1, CZ - 3.2); add(drum, 0xb03a24);
    const head = new THREE.CylinderGeometry(0.78, 0.78, 0.06, 18); head.rotateX(Math.PI / 2); head.translate(CX, this.gy + 1.1, CZ - 2.82); add(head, 0xf0e2c4);
    const rim = new THREE.TorusGeometry(0.78, 0.05, 8, 20); rim.translate(CX, this.gy + 1.1, CZ - 2.8); add(rim, 0xd8a41c);
    const stand = new THREE.CylinderGeometry(0.07, 0.07, 1.0, 8); stand.translate(CX, this.gy + 0.5, CZ - 3.4); add(stand, 0x39434a);
    const pole = new THREE.CylinderGeometry(0.06, 0.08, 4.2, 8); pole.translate(CX - 5.5, this.gy + 2.1, CZ - 4); add(pole, 0x6e6355);
    const lampHeadGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(lampHeadGeo);
    const lampHead = new THREE.Mesh(lampHeadGeo, this.lampMat);
    lampHead.position.set(CX - 5.5, this.gy + 4.3, CZ - 4);
    lampHead.castShadow = false;
    this.group.add(lampHead);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnCrew() {
    const spots: [number, number, number][] = [
      [-3.2, 1.2, 0], [-1.1, 2.6, 1], [1.1, 2.6, 2], [3.2, 1.2, 3],
      [-2.1, -1.4, 4], [2.1, -1.4, 5],
    ];
    try {
      for (let i = 0; i < spots.length; i++) {
        const [ox, oz, k] = spots[i];
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13 + k * 0.01));
        m.object.position.set(CX + ox, this.groundY(CX + ox, CZ + oz), CZ + oz);
        m.object.rotation.y = Math.atan2(CX - (CX + ox), (CZ - 4) - (CZ + oz));
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      }
      const d = new CharacterModel(MODELS.man);
      d.applyLook(randomLook('worker', false, () => 0.42));
      d.object.position.set(CX, this.groundY(CX, CZ - 2.2), CZ - 2.2);
      d.object.rotation.y = Math.PI;
      d.whenReady.then(() => d.play('idle', 0)).catch(() => {});
      this.group.add(d.object);
      this.drummer = d;
    } catch { /* crew stays as built */ }
  }

  private startDance() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.danceT = 60 + Math.random() * 30;
    this.danceT0 = this.game.time;
    this.joins = 0; this.paid = false; this.thump = false; this.thumpAcc = 0; this.joinCd = 0;
    this.ring.setColor(0x3cdc5a);
    this.game.bus.emit('mission', { kind: 'start', id: 'country-thump-crew', text: 'Dance on the thump - six thump joins pay' });
    this.game.hud.toast('THUMP TIME!', 'Join on the bass drum - not between beats');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
  }

  private endDance(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.thump = false;
    this.flash.setVisible(false);
    this.ring.setColor(0xffd23f);
    for (const p of this.peds) try { p.dance(0); } catch { /* idle */ }
    if (this.drummer) try { this.drummer.dance(0); } catch { /* idle */ }
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'country thump crew' });
      this.game.hud.toast('CREW JAMMED', `6 thump joins - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'country-thump-crew', text: 'Joined on six thumps' });
    } else if (this.joins > 0) {
      this.game.hud.toast('DANCE OVER', `${this.joins}/6 thump joins`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'country-thump-crew', text: 'The dance ended early' });
    }
  }

  private join() {
    if (!this.live || this.joinCd > 0 || this.game.player.vehicle || this.game.dead) return;
    this.joinCd = 0.5;
    if (!this.onThump()) {
      this.danceT = Math.max(0, this.danceT - 10);
      this.game.hud.toast('OFF THUMP', 'No beat, no join - 10 s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
      return;
    }
    this.joins++;
    this.game.hud.toast(`THUMP JOIN ${this.joins}/${JOINS}`, this.joins >= JOINS ? 'Full crew!' : 'On the beat - join again on the next thump');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
    if (this.joins >= JOINS && !this.paid) { this.paid = true; this.endDance(true); }
  }

  private sampleThump() {
    this.thumpAcc = 0;
    const now = this.onThump();
    if (now === this.thump) { this.flash.setVisible(now); return; }
    this.thump = now;
    if (now) {
      this.flash.setVisible(true);
      this.flash.set(CX, this.gy + 0.08, CZ, 3.4);
      this.lampMat.emissiveIntensity = 1.6;
      for (const p of this.peds) try { p.dance(2, 120); } catch { /* idle */ }
      if (this.drummer) try { this.drummer.dance(2, 120); } catch { /* idle */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
    } else {
      this.flash.setVisible(false);
      this.lampMat.emissiveIntensity = 0.5;
      for (const p of this.peds) try { p.dance(0); } catch { /* idle */ }
      if (this.drummer) try { this.drummer.dance(0); } catch { /* idle */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const d2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = d2 <= NEAR * NEAR;
    if (d2 > NEAR * NEAR) { this.setHud(''); return; }
    if (this.joinCd > 0) this.joinCd -= d;
    if (!this.live) {
      this.lampMat.emissiveIntensity = 0.45 + Math.sin(this.game.time * 2.3) * 0.15;
      this.nextAuto -= d;
      const h = this.game.gfx.timeOfDay;
      if (this.nextAuto <= 0) {
        if (h >= 14 && h < 21) this.startDance();
        this.nextAuto = 360;
      }
      if (d2 < 144) this.setHud(`Country dance - next thump set pays ${PAY.job} dollars`);
      else this.setHud('');
      if (d2 < 120 * 120) {
        for (const p of this.peds) p.update(d);
        if (this.drummer) this.drummer.update(d);
      }
      return;
    }
    this.danceT -= d;
    if (this.danceT <= 0) { this.endDance(false); return; }
    this.thumpAcc += d;
    if (this.thumpAcc >= 0.1) this.sampleThump();
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'country-thump-join', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
        label: this.thump ? `JOIN ON THE THUMP ${this.joins}/${JOINS}` : `Wait for the thump ${this.joins}/${JOINS}`,
        act: () => this.join(),
      });
    }
    this.setHud(this.thump ? `THUMP! Join ${this.joins}/${JOINS} - ${Math.ceil(this.danceT)}s left` : `Wait for the thump ${this.joins}/${JOINS} - ${Math.ceil(this.danceT)}s left`);
    if (d2 < 120 * 120) {
      for (const p2 of this.peds) p2.update(d);
      if (this.drummer) this.drummer.update(d);
    }
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.flash.remove();
    this.hud?.remove();
    delete (this.game as any).countryThumpCrew;
  }
}
