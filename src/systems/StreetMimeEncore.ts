/**
 * S2695 - Street Mime Encore, a kerb theatre at (-120, -142).
 * (Relocated S2892: old centre (-24, -24) had a tree through the stage and a second
 * stall in it; now in the midtown park around (-123, -123), 6 m north of its south edge so the backdrop car stays in the park. Show spot: -134,2,-152,16,-120,2,-142.)
 * A striped canopy over a stage, a real car parked behind as backdrop, a chalk
 * set of four props (statue, wall, bird, car-lift) and a hat that fills with
 * coins. The chalk set IS the script: work the props in order (hold offer at
 * each) and each one lights the next. A heckler ped walks in from the side;
 * if he lands before the script is done he resets it and the hat empties.
 * Finish all four for PAY.job. Idle, the mime auto-plays the script so the
 * theatre always looks alive. No new lights: prop glow is emissive only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -120, CZ = -142, NEAR = 260, SET_SECS = 90, HOLD = 1.2;
const SCRIPT = [
  { name: 'Stone Statue', dx: -3.2, dz: -1.2, color: 0x9fb4c8, accent: 0x6ec6ff },
  { name: 'Invisible Wall', dx: 0, dz: -2.0, color: 0xd8d2c4, accent: 0xffd23f },
  { name: 'Chalk Bird', dx: 3.2, dz: -1.2, color: 0xe8e8e8, accent: 0xff8a3c },
  { name: 'Lifting a Car', dx: 0, dz: 3.1, color: 0xb8c4cc, accent: 0x7dff6e },
] as const;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  const ni = g.index ? g.toNonIndexed() : g;
  ni.deleteAttribute('uv');
  return ni;
}
function bx(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
  g.translate(x, y, z);
  return tint(g, hex);
}

export class StreetMimeEncore implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private propRings: InstHandle[] = [];
  private propOrbs: InstHandle[] = [];
  private propMats: THREE.MeshStandardMaterial[] = [];
  private coins: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private coinCount = -1;
  private danceT = 0;
  private hecklerWalking = false;
  private ambientT = 0;
  private ambientIdx = 0;
  private hecklerX = CX - 6.5;
  private hecklerZ = CZ + 3.2;
  private mime: CharacterModel | null = null;
  private heckler: CharacterModel | null = null;
  private crowd: CharacterModel[] = [];
  private crowdBuilt = false;
  private backdrop: Vehicle | null = null;
  private setsDone = 0;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).streetMimeEncore = this;
    this.group.name = 'street-mime-encore';
    this.game.gfx.scene.add(this.group);
    this.buildTheatre();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < SCRIPT.length; i++) {
      this.propRings.push(inst.add('ring', { x: CX + SCRIPT[i].dx, y: 0.06, z: CZ + SCRIPT[i].dz, scale: 1.5, color: SCRIPT[i].accent, owner: this.group, visible: false }));
      this.propOrbs.push(inst.add('orb', { x: CX + SCRIPT[i].dx, y: 2.1, z: CZ + SCRIPT[i].dz, scale: 0.32, color: SCRIPT[i].accent, owner: this.group, visible: false }));
    }
    this.coins = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.1, 0.1, 0.1), color: 0xffd23f });
    this.coins.count = 0;
    this.buildMimeAndHeckler();
    this.spawnBackdrop();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endSet(false, 'The set is over'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'mime', name: 'MIME ENCORE', glyph: 'M', bg: '#c0392b',
      rows: () => [
        { t: 'Kerb Theatre', s: this.active ? `Script ${this.idx}/4 - heckler coming` : this.active === false ? `Sets done: ${this.setsDone}` : 'Closed', c: '#ffd23f' },
        { t: 'Start an encore', s: `Finish the script for ${PAY.job} dollars`, act: () => this.startSet() },
      ],
    });
  }

  private buildTheatre() {
    props.add(this.group, 'stage', { x: CX, z: CZ - 1.6, scale: 0.85, text: 'MIME ENCORE', color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX - 5.6, z: CZ + 3.4 });
    props.add(this.group, 'neon', { x: CX, y: 3.9, z: CZ - 4.6, text: 'MIME', color: 0xffd23f });
    props.add(this.group, 'bench', { x: CX + 5.4, z: CZ + 3.2, rotY: -0.3 });
    props.add(this.group, 'crates', { x: CX - 5.2, z: CZ - 2.4, rotY: 0.25 });
    props.add(this.group, 'cones', { x: CX - 4.6, z: CZ + 1.2, rotY: 0.3, color: 0xff5533 });
    props.add(this.group, 'cones', { x: CX + 4.6, z: CZ + 1.2, rotY: -0.3, color: 0xff5533 });
    // striped canopy over the stage + hat, one merged vertex-coloured mesh
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) parts.push(bx(0.95, 0.08, 3.1, CX - 3.3 + i * 0.95, 3.15, CZ - 1.6, i % 2 ? 0xefe6d0 : 0xc23028));
    for (const sx of [-3.6, 3.6]) for (const sz of [-3.0, -0.2]) parts.push(bx(0.14, 3.15, 0.14, CX + sx, 1.58, CZ + sz, 0x5a4632));
    parts.push(bx(1.15, 0.1, 1.15, CX + 1.8, 0.05, CZ + 1.6, 0x8a5a3a, 0.4)); // hat brim
    parts.push(bx(0.55, 0.22, 0.55, CX + 1.8, 0.2, CZ + 1.6, 0x2a2a2a, 0.4)); // hat crown
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // chalk props: one merged mesh each, own unique material so lighting is on use only
    for (let i = 0; i < SCRIPT.length; i++) {
      const s = SCRIPT[i], x = CX + s.dx, z = CZ + s.dz, p: THREE.BufferGeometry[] = [];
      if (i === 0) { // statue
        p.push(new THREE.BoxGeometry(0.9, 0.5, 0.9).translate(x, 0.25, z));
        p.push(new THREE.BoxGeometry(0.55, 1.1, 0.4).translate(x, 1.05, z));
        p.push(new THREE.SphereGeometry(0.24, 10, 8).translate(x, 1.85, z));
      } else if (i === 1) { // wall
        p.push(new THREE.BoxGeometry(2.4, 1.9, 0.14).translate(x, 0.95, z));
        p.push(new THREE.BoxGeometry(2.5, 0.1, 0.18).translate(x, 1.95, z));
      } else if (i === 2) { // bird
        p.push(new THREE.SphereGeometry(0.45, 10, 8).scale(1, 0.85, 1.3).translate(x, 0.55, z));
        p.push(new THREE.SphereGeometry(0.24, 10, 8).translate(x, 1.0, z + 0.5));
        p.push(new THREE.ConeGeometry(0.1, 0.3, 8).rotateX(Math.PI / 2).translate(x, 1.0, z + 0.82));
        p.push(new THREE.BoxGeometry(0.12, 0.5, 0.55).rotateX(0.5).translate(x, 0.6, z - 0.55));
      } else { // car-lift outline
        p.push(new THREE.BoxGeometry(0.16, 1.6, 0.16).translate(x - 1.3, 0.8, z));
        p.push(new THREE.BoxGeometry(0.16, 1.6, 0.16).translate(x + 1.3, 0.8, z));
        p.push(new THREE.BoxGeometry(2.8, 0.14, 0.14).translate(x, 1.6, z));
        p.push(new THREE.BoxGeometry(2.2, 0.45, 1.0).translate(x, 1.28, z));
        p.push(new THREE.BoxGeometry(1.1, 0.4, 0.95).translate(x, 1.6, z));
      }
      const g = mergeGeometries(p.map((q) => q.index ? q.toNonIndexed() : q), false);
      p.forEach((q) => q.dispose());
      if (!g) continue;
      this.geos.push(g);
      const mat = mats.unique({ color: s.color, roughness: 0.85, emissive: s.accent, emissiveIntensity: 0.04 });
      this.propMats.push(mat);
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      if (i === 0) mesh.userData.hero = true;
      this.group.add(mesh);
    }
  }

  private buildMimeAndHeckler() {
    this.mime = new CharacterModel(MODELS.man);
    this.mime.applyLook(randomLook('casual', false, () => 0.35));
    this.mime.object.position.set(CX, 0, CZ + 0.3);
    this.mime.object.rotation.y = 0;
    this.mime.whenReady.then(() => this.mime?.play('idle', 0)).catch(() => {});
    this.group.add(this.mime.object);
    this.heckler = new CharacterModel(MODELS.woman);
    this.heckler.applyLook(randomLook('gang', true, () => 0.6));
    this.heckler.object.position.set(this.hecklerX, 0, this.hecklerZ);
    this.heckler.object.rotation.y = Math.atan2(CX - this.hecklerX, CZ - this.hecklerZ);
    this.heckler.whenReady.then(() => this.heckler?.play('idle', 0)).catch(() => {});
    this.group.add(this.heckler.object);
  }

  private buildCrowd() {
    if (this.crowdBuilt) return;
    this.crowdBuilt = true;
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      const a = (i / 6 - 0.5) * 1.4;
      const x = CX + Math.sin(a) * 6.5, z = CZ + 6.5;
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crowd.push(m);
    }
  }

  private spawnBackdrop() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, CZ - 7.5), 0, 0xd8322a);
      v.input.handbrake = true;
      this.backdrop = v;
    } catch { this.backdrop = null; }
  }

  private setCoins(n: number) {
    if (n === this.coinCount) return;
    this.coinCount = n;
    const m = new THREE.Matrix4();
    for (let i = 0; i < 12; i++) {
      m.makeTranslation(CX + 1.8 + ((i % 4) - 1.5) * 0.18, 0.34 + Math.floor(i / 4) * 0.11, CZ + 1.6 + ((Math.floor(i / 4) % 2) - 0.5) * 0.18);
      this.coins.setMatrixAt(i, m);
    }
    this.coins.count = Math.max(0, Math.min(12, n));
  }

  private lightProp(i: number, on: boolean) {
    const mat = this.propMats[i]; if (mat) mat.emissiveIntensity = on ? 1.3 : 0.04;
    this.propOrbs[i]?.setVisible(on);
    if (on) this.propOrbs[i]?.setColor(SCRIPT[i].accent);
    this.propRings[i]?.setVisible(on);
    if (on) this.propRings[i]?.setColor(0x7dff6e);
  }
  private dimAll() { for (let i = 0; i < SCRIPT.length; i++) this.lightProp(i, false); }
  private refreshRings() {
    for (let i = 0; i < SCRIPT.length; i++) {
      const lit = i < this.idx;
      if (lit) this.lightProp(i, true);
      else if (i === this.idx) { this.propRings[i]?.setVisible(true); this.propRings[i]?.setColor(SCRIPT[i].accent); this.propOrbs[i]?.setVisible(false); }
      else { this.propRings[i]?.setVisible(false); this.propOrbs[i]?.setVisible(false); if (this.propMats[i]) this.propMats[i].emissiveIntensity = 0.04; }
    }
  }

  private startSet() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.timeLeft = SET_SECS; this.idx = 0; this.hecklerWalking = false;
    this.hecklerX = CX - 6.5; this.hecklerZ = CZ + 3.2;
    this.dimAll(); this.setCoins(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'street-mime-encore', text: 'Kerb theatre: work the chalk script before the heckler lands' });
    this.game.hud.toast('KERB THEATRE', 'Work the chalk script in order - do not let the heckler land');
    this.playSound(0.5);
  }

  private useProp(i: number) {
    if (!this.active || i !== this.idx) return;
    this.lightProp(i, true);
    this.idx++;
    this.setCoins(this.idx * 3);
    this.danceT = 1.6;
    try { this.mime?.play('dance', 0); } catch { /* not ready */ }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'mime chalk prop' });
    this.game.hud.toast(`${SCRIPT[i].name} LIT`, `+${PAY.petty} dollars - hat ${this.idx * 3} coins`);
    this.playSound(0.6);
    if (this.idx >= SCRIPT.length) this.endSet(true, 'Script complete');
    else this.refreshRings();
  }

  private heckleLands() {
    this.idx = 0;
    this.dimAll(); this.setCoins(0);
    this.hecklerX = CX - 6.5; this.hecklerZ = CZ + 3.2;
    this.hecklerWalking = false;
    try { this.heckler?.play('idle', 0); } catch { /* not ready */ }
    this.game.hud.toast('HECKLED!', 'The heckler reset the chalk script - hat emptied');
    this.playSound(0.35);
  }

  private endSet(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.dimAll();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'street-mime-encore' });
    if (ok) {
      this.setsDone++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mime encore' });
      this.game.hud.toast('ENCORE COMPLETE', `Script done - gig paid +${PAY.job} dollars`);
      this.playSound(0.8);
    } else this.game.hud.toast('SET OVER', why);
    this.setHud('');
  }

  private playSound(vol: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.crowdBuilt) this.buildCrowd();
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    try { this.mime?.update(dt); } catch { /* not ready */ }
    try { this.heckler?.update(dt); } catch { /* not ready */ }
    for (const c of this.crowd) { try { c.update(dt); } catch { /* not ready */ } }
    if (this.danceT > 0) {
      this.danceT -= dt;
      if (this.danceT <= 0) { try { this.mime?.play('idle', 0); } catch { /* not ready */ } }
    }

    if (!this.active) {
      // ambient show: the mime works the chalk set on his own, hat fills, then resets
      this.ambientT += dt;
      if (this.ambientT > 3.2) {
        this.ambientT = 0;
        if (this.ambientIdx >= SCRIPT.length) { this.dimAll(); this.setCoins(0); this.ambientIdx = 0; }
        else { this.lightProp(this.ambientIdx, true); this.setCoins((this.ambientIdx + 1) * 3); this.danceT = 1.4; try { this.mime?.play('dance', 0); } catch { /* not ready */ } this.ambientIdx++; }
      }
      if (this.heckler) this.heckler.object.position.set(this.hecklerX, 0, this.hecklerZ);
      this.ring.set(CX, 0.06, CZ, 2.2 + Math.sin(this.game.time * 3) * 0.25);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      this.setHud(playerNear ? `MIME ENCORE - work the chalk script, finish pays ${PAY.job} dollars` : '');
      if (playerNear && !this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({ id: 'street-mime-start', x: CX, y: 1, z: CZ, r: 4, priority: 4, label: `Start mime encore - finish pays ${PAY.job} dollars`, act: () => this.startSet() });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endSet(false, 'Out of time'); return; }
    if (this.game.dead || this.game.player.vehicle) { this.endSet(false, 'Set interrupted'); return; }
    // heckler walks in from the side; landing resets the script
    const tx = CX, tz = CZ + 0.3;
    const hdx = tx - this.hecklerX, hdz = tz - this.hecklerZ, hd = Math.hypot(hdx, hdz);
    if (hd < 1.3) { this.heckleLands(); }
    else {
      this.hecklerX += (hdx / hd) * dt * 0.55;
      this.hecklerZ += (hdz / hd) * dt * 0.55;
      if (this.heckler) { this.heckler.object.position.set(this.hecklerX, 0, this.hecklerZ); this.heckler.object.rotation.y = Math.atan2(hdx, hdz); }
      if (!this.hecklerWalking) { this.hecklerWalking = true; try { this.heckler?.play('walk', 0); } catch { /* not ready */ } }
    }
    const cur = SCRIPT[this.idx];
    this.blip.x = CX + cur.dx; this.blip.z = CZ + cur.dz; this.blip.color = '#ff5577'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(CX + cur.dx, 0.06, CZ + cur.dz, 1.6 + Math.sin(this.game.time * 5) * 0.2);
    this.ring.setColor(cur.accent); this.ring.setVisible(true);
    if ((p.x - (CX + cur.dx)) ** 2 + (p.z - (CZ + cur.dz)) ** 2 < 10.24) {
      (this.game as any).interact?.offer({ id: 'street-mime-pose', x: CX + cur.dx, y: 1.2, z: CZ + cur.dz, r: 3.2, priority: 8, hold: HOLD, label: `Work ${cur.name} ${this.idx + 1}/4 - lights the next prop`, act: () => this.useProp(this.idx) });
    }
    this.setHud(`${cur.name.toUpperCase()} ${this.idx + 1}/4 - hat ${this.idx * 3} coins - heckler ${Math.max(0, Math.round(hd))}m - ${Math.ceil(this.timeLeft)}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, script: this.idx, coins: Math.max(0, this.coinCount), heckler: this.active, setsDone: this.setsDone, spot: { x: CX, z: CZ } };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.backdrop && !this.backdrop.destroyed && this.game.player.vehicle !== this.backdrop) {
      try { this.game.removeVehicle(this.backdrop); } catch { /* already gone */ }
    }
    this.backdrop = null;
    if (this.mime) this.group.remove(this.mime.object);
    if (this.heckler) this.group.remove(this.heckler.object);
    for (const c of this.crowd) this.group.remove(c.object);
    this.crowd.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.propMats) m.dispose();
    this.ring.remove();
    for (const h of this.propRings) h.remove();
    for (const h of this.propOrbs) h.remove();
    this.coins.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).streetMimeEncore;
  }
}
