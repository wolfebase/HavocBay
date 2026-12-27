import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 1020, CZ = 60;
const NEAR = 300;
const BASIN_R = 3.2;
const EXIT_R = 4.2;
const MAX_STAY = 90;
const COIN_SLOTS = 24;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const COIN_SPOTS: Array<[number, number]> = [];
for (let i = 0; i < COIN_SLOTS; i++) {
  const a = (i / COIN_SLOTS) * Math.PI * 2;
  const r = 0.7 + ((i * 37) % 10) * 0.16;
  COIN_SPOTS.push([Math.cos(a) * r, Math.sin(a) * r]);
}

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class CoinFountainHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private guardRing!: InstHandle;
  private coins!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private stay = 0;
  private pot = 0;
  private heatAdded = 0;
  private acc = 0;
  private seeT = 0;
  private alert = 0;
  private guardAng = 0;
  private guardX = CX + 6.5;
  private guardZ = CZ;
  private guardYaw = 0;
  private shownCoins = -1;
  private bestPot = 0;
  private bestStay = 0;
  private peds: CharacterModel[] = [];
  private guard: CharacterModel | null = null;
  private waterMat: THREE.MeshStandardMaterial | null = null;
  private geoToDispose: THREE.BufferGeometry[] = [];

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  constructor(private game: Game) {
    (game as any).coinFountainHeist = this;
    this.group.name = 'coin-fountain-heist';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.loadBest();
    this.build();
    this.makePeds();
    this.ring = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: BASIN_R + 0.4, color: 0xffd23f, owner: this.group, visible: false });
    this.guardRing = inst.add('ring', { x: this.guardX, y: this.ground(this.guardX, this.guardZ) + 0.07, z: this.guardZ, scale: 2.2, color: 0x66ff99, owner: this.group, visible: false });
    this.coins = inst.batch('sphere', COIN_SLOTS, { owner: this.group, color: 0xffd23f });
    this.refreshCoins();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'coinfountain', name: 'COINS', glyph: 'C', bg: '#8a6a00',
        rows: () => [
          { t: 'Coin Fountain', s: this.active ? `In the pot: ${this.pot} dollars - ${this.stay}s` : (this.inHours() ? `Open 11:00-17:00 - stay, pot grows to ${PAY.heist}` : 'Closed - back 11:00'), c: '#ffd23f' },
          { t: 'Enter the fountain', s: `Best ${this.bestPot} dollars in ${this.bestStay}s`, act: () => this.begin() },
        ],
      });
    }
  }

  private loadBest() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-coin-fountain') ?? '{}'); this.bestPot = Number(s.bestPot) || 0; this.bestStay = Number(s.bestStay) || 0; } catch { /* first run */ }
  }
  private saveBest() {
    if (this.pot > this.bestPot) this.bestPot = this.pot;
    if (this.stay > this.bestStay) this.bestStay = this.stay;
    try { localStorage.setItem('havocbay-coin-fountain', JSON.stringify({ bestPot: this.bestPot, bestStay: this.bestStay })); } catch { /* private mode */ }
  }
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1.5, CZ) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private cityPeds(): number {
    try { return (this.game as any).pedestrians?.peds?.length ?? 0; } catch { return 0; }
  }

  private build() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const plaza = new THREE.CylinderGeometry(5.2, 5.4, 0.12, 24); flatTint(plaza, 0xb8b2a4); plaza.translate(CX, gy + 0.06, CZ); parts.push(plaza);
    const basin = new THREE.CylinderGeometry(3.4, 3.7, 0.7, 24); flatTint(basin, 0x8a8f96); basin.translate(CX, gy + 0.35, CZ); parts.push(basin);
    const rim = new THREE.TorusGeometry(3.3, 0.18, 8, 28).rotateX(Math.PI / 2); flatTint(rim, 0xd9b24a); rim.translate(CX, gy + 0.72, CZ); parts.push(rim);
    const ped = new THREE.CylinderGeometry(0.55, 0.7, 1.5, 14); flatTint(ped, 0x9aa0a8); ped.translate(CX, gy + 0.75, CZ); parts.push(ped);
    const bowl = new THREE.CylinderGeometry(1.15, 0.7, 0.35, 18); flatTint(bowl, 0xd9b24a); bowl.translate(CX, gy + 1.65, CZ); parts.push(bowl);
    const finial = new THREE.SphereGeometry(0.28, 12, 8); flatTint(finial, 0xffd23f); finial.translate(CX, gy + 2.05, CZ); parts.push(finial);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      const post = new THREE.CylinderGeometry(0.09, 0.09, 1.0, 8); flatTint(post, 0x6b7078);
      post.translate(CX + Math.cos(a) * 3.3, gy + 1.2, CZ + Math.sin(a) * 3.3); parts.push(post);
      const orb = new THREE.SphereGeometry(0.16, 10, 8); flatTint(orb, 0xffd23f);
      orb.translate(CX + Math.cos(a) * 3.3, gy + 1.78, CZ + Math.sin(a) * 3.3); parts.push(orb);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'coin-fountain';
      this.group.add(mesh);
    }
    const waterGeo = new THREE.CylinderGeometry(3.05, 3.05, 0.1, 24);
    this.geoToDispose.push(waterGeo);
    this.waterMat = mats.unique({ color: 0x35c1c9, roughness: 0.15, metalness: 0.2, emissive: 0xd9a72e, emissiveIntensity: 0.55 });
    const water = new THREE.Mesh(waterGeo, this.waterMat);
    water.position.set(CX, gy + 0.58, CZ); water.castShadow = false; water.userData.noBatch = true;
    this.group.add(water);
    props.add(this.group, 'stall', { x: CX - 7, y: this.ground(CX - 7, CZ + 1), z: CZ + 1, rotY: 0.25, text: 'COIN STALL', color: 0xd9a72e });
    props.add(this.group, 'lamp', { x: CX + 6.5, y: this.ground(CX + 6.5, CZ + 1.5), z: CZ + 1.5 });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ - 3, text: 'COINS', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 7, y: this.ground(CX + 7, CZ - 3.5), z: CZ - 3.5, rotY: -0.3, color: 0x8a6a40 });
    props.add(this.group, 'bench', { x: CX - 6.5, y: this.ground(CX - 6.5, CZ + 4.5), z: CZ + 4.5, rotY: 0.2, color: 0x8a5a3a });
  }

  private makePeds() {
    const spots: Array<[number, number, number, boolean]> = [
      [CX - 4.6, CZ - 2.2, 0.8, false], [CX + 4.6, CZ - 1.6, -0.6, true], [CX - 1.5, CZ + 4.6, Math.PI, false],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, z, yaw, female] = spots[i];
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => 0.15 + i * 0.23));
      m.object.position.set(x, this.ground(x, z), z); m.object.rotation.y = yaw;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
    const guard = new CharacterModel(MODELS.man);
    guard.applyLook(randomLook('police', false, () => 0.4));
      guard.object.position.set(this.guardX, this.ground(this.guardX, this.guardZ), this.guardZ);
    guard.whenReady.then(() => guard.play('walk', 0)).catch(() => {});
    this.group.add(guard.object);
    this.peds.push(guard);
    this.guard = guard;
  }

  private refreshCoins() {
    if (!this.coins) return;
    const count = this.active ? 6 + Math.floor((Math.min(this.stay, MAX_STAY) / MAX_STAY) * (COIN_SLOTS - 6)) : 6;
    if (count === this.shownCoins) return;
    this.shownCoins = count;
    for (let i = 0; i < COIN_SLOTS; i++) {
      const [dx, dz] = COIN_SPOTS[i];
      const s = i < count ? 0.09 : 0.001;
      _m.compose(_p.set(CX + dx, this.ground(CX, CZ) + 0.68, CZ + dz), _q.identity(), _s.set(s, s * 0.55, s));
      this.coins.setMatrixAt(i, _m);
      this.coins.setColorAt(i, _col.setHex(0xffd23f));
    }
    this.coins.instanceMatrix.needsUpdate = true;
    this.coins.instanceColor.needsUpdate = true;
  }

  async start() { this.begin(); }
  stop() { this.end(false); }
  cancel() { this.end(false); }
  abort() { this.end(false); }

  private begin() {
    if (this.active || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and dive in on foot'); return; }
    this.active = true; this.stay = 0; this.pot = 0; this.heatAdded = 0; this.acc = 0; this.alert = 0; this.seeT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'coin-fountain-heist', text: 'Grab coins - step out before the guard spots you' });
    this.game.hud.toast('COIN FOUNTAIN', 'Stay to grow the pot - heat climbs every second');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
    this.refreshCoins();
  }

  private potFor(stay: number): number {
    return Math.round(PAY.job + (PAY.heist - PAY.job) * Math.min(1, stay / MAX_STAY));
  }

  private tick() {
    if (!this.active) return;
    this.stay++;
    this.pot = this.potFor(this.stay);
    const heat = 3 + Math.floor(this.stay / 18);
    this.heatAdded += heat;
    this.addHeat(heat);
    this.refreshCoins();
    if (this.stay % 10 === 0) this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    if (this.stay >= MAX_STAY) { this.end(true); return; }
  }

  private endClean() {
    if (!this.active) return;
    this.active = false; this.alert = 0;
    if (this.stay <= 0 || this.pot <= 0) { this.game.hud.toast('NO COINS YET', 'Get in the water and grab some coins first'); this.setHud(''); return; }
    const amount = this.pot;
    this.saveBest();
    this.game.bus.emit('mission', { kind: 'pass', id: 'coin-fountain-heist' });
    this.game.bus.emit('cash', { amount, reason: 'coin fountain heist' });
    this.game.hud.toast('POT BANKED', `+${amount} dollars after ${this.stay}s in the fountain`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.pot = 0; this.stay = 0; this.heatAdded = 0; this.setHud('');
    this.refreshCoins();
  }

  private endCaught() {
    if (!this.active) return;
    this.active = false;
    this.game.wanted?.addHeat(15);
    this.game.bus.emit('mission', { kind: 'fail', id: 'coin-fountain-heist' });
    this.game.hud.toast('GUARD SPOTTED YOU', 'Pot lost - and +15 heat');
    this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg');
    this.pot = 0; this.stay = 0; this.heatAdded = 0; this.alert = 0; this.setHud('');
    this.refreshCoins();
  }

  private end(ok: boolean) {
    if (!this.active) return;
    if (ok) this.endClean(); else { this.active = false; this.pot = 0; this.stay = 0; this.heatAdded = 0; this.alert = 0; this.setHud(''); this.refreshCoins(); }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, pot: this.pot, stay: this.stay, heatAdded: this.heatAdded, alert: Math.round(this.alert * 100) / 100, open: this.inHours(), cityPeds: this.cityPeds(), localPeds: this.peds.length, bestPot: this.bestPot, bestStay: this.bestStay, wantedLevel: (this.game as any).wanted?.level ?? 0 };
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring?.remove(); this.guardRing?.remove(); this.coins?.dispose(); } catch { /* already gone */ }
    this.setHud(''); this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    this.waterMat?.dispose();
    delete (this.game as any).coinFountainHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.waterMat) this.waterMat.emissiveIntensity = 0.45 + Math.sin(this.game.time * 2) * 0.2;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const interact = (this.game as any).interact;

    // guard patrols a ring around the fountain at all times
    this.guardAng += d * 0.22;
    const prevX = this.guardX, prevZ = this.guardZ;
    this.guardX = CX + Math.cos(this.guardAng) * 6.5;
    this.guardZ = CZ + Math.sin(this.guardAng) * 6.5;
    this.guardYaw = Math.atan2(this.guardX - prevX, this.guardZ - prevZ);
    if (this.guard) {
      this.guard.object.position.set(this.guardX, this.ground(this.guardX, this.guardZ), this.guardZ);
      this.guard.object.rotation.y = this.guardYaw;
    }
    const camNear = dx * dx + dz * dz < 120 * 120;
    if (camNear) for (const m of this.peds) { try { m.update(d); } catch { /* model not ready */ } }

    if (!this.active) {
      this.guardRing.setVisible(false);
      const open = this.inHours();
      const nearPlayer = distSq < 49;
      this.ring.setVisible(open && onFoot && nearPlayer);
      if (open && onFoot && nearPlayer && interact?.offer) {
        interact.offer({ id: 'coin-fountain-enter', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 5, priority: 5, label: `Dive in - pot grows to ${PAY.heist} dollars over 90s`, act: () => this.begin() });
      }
      if (distSq < 36) this.game.frameBlips.push(this.blip);
      this.setHud(nearPlayer && !open ? 'Coin fountain closed - back 11:00 to 17:00' : nearPlayer ? 'Coin fountain open - dive in and push your luck' : '');
      return;
    }

    // live heist: 1 Hz pot / heat, exit pays, guard watches
    if (this.game.player.vehicle) { this.endCaught(); return; }
    const inside = distSq < BASIN_R * BASIN_R;
    if (inside) {
      this.acc += d;
      if (this.acc >= 1) { this.acc -= 1; this.tick(); if (!this.active) return; }
    } else if (distSq > EXIT_R * EXIT_R) {
      this.endClean();
      return;
    }
    // exit offer for thumbs (and a second way out for desktop)
    if (onFoot && distSq < 30.25 && interact?.offer) {
      interact.offer({ id: 'coin-fountain-exit', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 5, priority: 7, label: `Step out with ${this.pot} dollars - ${this.stay}s in`, act: () => this.endClean() });
    }
    // guard spotting: throttled angle + line-of-sight check, alert builds only while you are in the water
    this.guardRing.setVisible(true);
    this.guardRing.set(this.guardX, this.ground(this.guardX, this.guardZ) + 0.07, this.guardZ, 2.2);
    this.seeT -= d;
    let sees = false;
    if (this.seeT <= 0 && inside && this.stay > 4) {
      this.seeT = 0.2;
      const gdx = p.x - this.guardX, gdz = p.z - this.guardZ;
      const gd = Math.hypot(gdx, gdz);
      const off = Math.atan2(gdx, gdz) - this.guardYaw;
      const inCone = gd < 10 && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 0.65;
      sees = inCone && los(this.game, _eye.set(this.guardX, 1.6, this.guardZ), _you.set(p.x, p.y + 0.6, p.z));
    }
    this.alert = Math.max(0, Math.min(1, this.alert + (sees ? 0.9 * d : -0.35 * d)));
    this.guardRing.setColor(this.alert > 0.6 ? 0xff4433 : this.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (this.alert >= 1) { this.endCaught(); return; }
    this.game.frameBlips.push(this.blip);
    this.setHud(`COIN FOUNTAIN ${this.pot} dollars - ${this.stay}s - heat +${this.heatAdded} - guard ${Math.round(this.alert * 100)}% - step out while you can`);
  }
}
