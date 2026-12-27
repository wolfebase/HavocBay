/**
 * S783 - Night Market Fortune Teller. At the (82, -82) fortune tent (hours
 * 18:00-23:00) Hollis runs a 4-minute reading round: 4 blipped fortune
 * stalls in order, hold to work 2 s to read each, each pays PAY.petty and
 * finishing pays PAY.gig. A doubter (35% per stall, guaranteed once) argues
 * the reading - hold to work 1 s to convince them or lose that stall - and
 * a lucky streak (20% per stall) pays double. The NightMarket feature
 * exposes no public stall list (only debug()), so the fortune stalls are
 * built here and the market is probed with `?.`. One blip, at most 4 peds.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = -82;
const HOME_X = 95, HOME_Z = -58; // fortune-teller's wagon on the pavement of street x 82, turned to the street
const NEAR = 280;
const ROUND = 240;
const DOUBTER_WINDOW = 15;
const FORTUNES = [
  { name: 'THE COIN CRYSTAL', card: 'Three of Coins', x: 93, z: -104, color: 0xffd23f }, // 11 m east of the x=82 road
  { name: 'THE CARD TABLE', card: 'The Turning Star', x: 93, z: -60, color: 0xb45cff }, // 11 m east of the x=82 road
  { name: 'THE LANTERN ORACLE', card: 'The Night Road', x: 60, z: -71, color: 0xff7a1a }, // 11 m north of the z=-82 road
  { name: 'THE CRYSTAL ARCH', card: 'The Open Door', x: 104, z: -71, color: 0x35e08a }, // 11 m north of the z=-82 road
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}

export class FortuneTellerShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private crystal: THREE.Mesh | null = null;
  private crystalMat: THREE.MeshStandardMaterial | null = null;
  private homeRing!: InstHandle;
  private rings: InstHandle[] = [];
  private balls: InstHandle[] = [];
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private starting = false;
  private idx = 0;
  private left = 0;
  private doubter = false;
  private doubterT = 0;
  private doubterSeen = false;
  private lucky = false;
  private earned = 0;
  private rounds = 0;
  private clients: CharacterModel[] = [];

  constructor(private game: Game) {
    (game as any).fortuneTellerShift = this;
    this.group.name = 'fortune-teller-shift';
    this.group.userData.noBatch = true;
    this.runGroup.name = 'fortune-teller-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 2.4, color: 0xb45cff, owner: this.group });
    for (const f of FORTUNES) {
      this.rings.push(inst.add('ring', { x: f.x, y: 0.06, z: f.z, scale: 3, color: f.color, owner: this.group, visible: false }));
      this.balls.push(inst.add('orb', { x: f.x, y: 1.35, z: f.z, scale: 0.35, color: 0xb45cff, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, 'You went down'); });
    this.spawnClients();
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = []; // run-only fortune stalls
    const stall = (x: number, z: number, ry: number, hex: number) => {
      const dx = Math.sin(ry), dz = Math.cos(ry);
      parts.push(part(new THREE.BoxGeometry(4, 1.0, 1.1), x, 0.5, z, 0, ry, 0, 0x5a3a22));
      parts.push(part(new THREE.BoxGeometry(4.2, 0.08, 1.3), x, 1.04, z, 0, ry, 0, 0x9a7a4a));
      for (const sx of [-2.05, 2.05]) for (const sz of [-1.0, 1.0])
        parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 1.8, 6), x + dx * sz + Math.cos(ry) * sx, 1.9, z + dz * sz - Math.sin(ry) * sx, 0, 0, 0, 0x2a2430));
      for (let k = 0; k < 5; k++)
        parts.push(part(new THREE.BoxGeometry(0.9, 0.1, 2.6), x + Math.cos(ry) * (-1.8 + k * 0.9), 2.85, z - Math.sin(ry) * (-1.8 + k * 0.9), 0, ry, 0, k % 2 ? 0xfff3d8 : hex));
      parts.push(part(new THREE.BoxGeometry(0.7, 0.08, 0.5), x + dx * 0.4, 1.12, z + dz * 0.4, 0, ry, 0, 0xfff3d8)); // card deck
      parts.push(part(new THREE.SphereGeometry(0.2, 10, 8), x - dx * 0.4, 1.25, z - dz * 0.4, 0, 0, 0, 0xb45cff)); // crystal ball
      parts.push(part(new THREE.BoxGeometry(2.6, 0.6, 0.08), x - dx * 1.2, 3.4, z - dz * 1.2, 0, ry, 0, 0xffd23e)); // sign board
      parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 1.4, 6), x + dx * 0.5, 0.7, z + dz * 0.5, 0, 0, 0, 0xffd23f)); // coin pot
    };
    stall(93, -104, -Math.PI / 2, 0xffd23f);
    stall(93, -60, -Math.PI / 2, 0xb45cff);
    stall(60, -71, Math.PI / 2, 0xff7a1a);
    stall(104, -71, -Math.PI / 2, 0x35e08a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.runGroup.add(mesh);
    }
    // Fortune-teller's wagon, opening to the street (west, -x): round roof,
    // dark violet-brown wood, brass stars, velvet curtain half open, steps.
    const w: THREE.BufferGeometry[] = [];
    const put = (gg: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) =>
      w.push(part(gg, x, y, z, rx, ry, rz, hex));
    put(new THREE.CylinderGeometry(1.7, 1.9, 2.1, 12), HOME_X, 1.05, HOME_Z, 0, 0, 0, 0x4a2f3a); // body
    put(new THREE.SphereGeometry(1.95, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), HOME_X, 2.1, HOME_Z, 0, 0, 0, 0x3a2433); // round roof
    put(new THREE.CylinderGeometry(0.35, 0.45, 0.4, 8), HOME_X, 3.95, HOME_Z, 0, 0, 0, 0xb8924e); // finial
    put(new THREE.BoxGeometry(0.12, 1.6, 1.5), HOME_X - 1.72, 1.1, HOME_Z, 0, 0, 0, 0x2a1a26); // doorway recess
    put(new THREE.BoxGeometry(0.1, 1.5, 0.7), HOME_X - 1.78, 1.05, HOME_Z - 0.55, 0, 0, 0.35, 0x6a1f3a); // curtain, half open
    put(new THREE.BoxGeometry(0.1, 1.5, 0.7), HOME_X - 1.78, 1.05, HOME_Z + 0.55, 0, 0, -0.35, 0x6a1f3a);
    put(new THREE.BoxGeometry(0.9, 0.14, 2.4), HOME_X - 1.15, 1.0, HOME_Z, 0, 0, 0, 0x6b4a33); // table
    put(new THREE.BoxGeometry(0.7, 0.12, 0.9), HOME_X - 1.8, 0.22, HOME_Z, 0, 0, 0, 0x6b4a33); // step 1
    put(new THREE.BoxGeometry(0.6, 0.12, 0.9), HOME_X - 2.3, 0.42, HOME_Z, 0, 0, 0, 0x6b4a33); // step 2
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      put(new THREE.OctahedronGeometry(0.09, 0), HOME_X + Math.sin(a) * 1.88, 2.7 + (i % 2) * 0.35, HOME_Z + Math.cos(a) * 1.88, 0, a, 0, 0xb8924e);
    }
    for (let k = 0; k < 3; k++)
      put(new THREE.CylinderGeometry(0.04, 0.05, 0.2, 6), HOME_X - 1.35, 1.12, HOME_Z - 0.7 + k * 0.7, 0, 0, 0, 0xffe9a0);
    const wgeo = mergeGeometries(w, false);
    w.forEach((g) => g.dispose());
    if (wgeo) {
      const mesh = new THREE.Mesh(wgeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.crystalMat = mats.unique({ color: 0xc9b8ff, emissive: 0x9a6bff, emissiveIntensity: 1.2, roughness: 0.15 });
    this.crystal = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 10), this.crystalMat);
    this.crystal.position.set(HOME_X - 1.2, 1.32, HOME_Z);
    this.crystal.castShadow = false;
    this.group.add(this.crystal);
  }

  private spawnClients() {
    this.dropClients();
    for (let i = 0; i < FORTUNES.length; i++) {
      const f = FORTUNES[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(f.x + (f.x < CX ? -2.2 : 2.2), 0, f.z + (f.z < CZ ? -2.2 : 2.2)); // stand away from both road lines
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.clients.push(m);
    }
  }
  private dropClients() {
    for (const m of this.clients) { this.group.remove(m.object); }
    this.clients.length = 0;
  }

  private async startRound() {
    if (this.live || this.starting || this.game.dead || this.game.player.vehicle) return;
    this.starting = true;
    // Probe the market with `?.`: no public stall list, so only its debug()
    // (open / visible) is used, plus a toast when the lanterns are up.
    const market: any = this.game.feature?.('NightMarket');
    let marketUp = false;
    try { const d = market?.debug?.(); marketUp = !!(d && d.active); } catch { /* probe only */ }
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'hollis', text: 'Hollis: Fortune tent, four stalls, four minutes. Read the cards, take the coins, mind the doubters.' },
          { who: 'hollis', text: 'Hold to work two seconds at each stall. If one argues, hold a second to convince them. Lucky streaks pay double.' },
          { who: 'player', text: 'Four readings, one gig payout. Deal?', choice: [{ label: 'Take the round', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (pick !== 'yes' || this.disposed) { this.starting = false; return; }
      } catch { /* dialogue optional: fall through and run */ }
    }
    this.starting = false;
    this.live = true; this.runGroup.visible = true; this.idx = 0; this.left = ROUND; this.doubter = false; this.doubterT = 0;
    this.doubterSeen = false; this.lucky = false; this.earned = 0;
    this.spawnClients();
    this.game.bus.emit('mission', { kind: 'start', id: 'fortune-teller-shift', text: 'Fortune Teller: read 4 stalls in 4 minutes' });
    this.game.hud.toast('FORTUNE ROUND', marketUp ? 'Night Market lanterns are up - read all 4 stalls' : 'Read all 4 stalls in 4 minutes - hold to work');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HOME_X, 1, HOME_Z) });
  }

  private resolveReading(convinced: boolean) {
    const f = FORTUNES[this.idx];
    const pay = this.lucky ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'fortune reading: ' + f.name });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fortune-teller-shift', text: f.name });
    this.game.hud.toast(this.lucky ? 'LUCKY STREAK!' : convinced ? 'DOUBTER CONVINCED' : `${f.card.toUpperCase()} READS TRUE`,
      `${f.name} - +${pay} dollars${this.lucky ? ' (double)' : ''}`);
    this.advance();
  }

  private advance() {
    this.doubter = false; this.lucky = false;
    this.idx++;
    if (this.idx >= FORTUNES.length) { this.endRound(true, 'All four fortunes read'); return; }
  }

  private endRound(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false; this.runGroup.visible = false; this.doubter = false; this.dropClients();
    for (const r of this.rings) r.setVisible(false);
    for (const b of this.balls) b.setVisible(false);
    if (done) {
      this.rounds++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Fortune Teller round complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fortune-teller-shift' });
      this.game.hud.toast('ROUND COMPLETE', `All 4 fortunes - +${PAY.gig} dollars gig payout`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fortune-teller-shift' });
      this.game.hud.toast('ROUND OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateClients(dt: number) {
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < this.clients.length; i++) {
      const m = this.clients[i];
      if ((cam.x - m.object.position.x) ** 2 + (cam.z - m.object.position.z) ** 2 > 3600) continue;
      if (i === this.idx) m.play('idle', 0.1);
      m.update(dt);
    }
  }


  private waitBase: ({ x: number; y: number; z: number; yaw: number } | null)[] = [];
  private breathePeople(items: readonly (CharacterModel | { model: CharacterModel })[], dt: number) {
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]; if (!item) continue;
      const m = 'model' in item ? item.model : item;
      const o = m.object;
      if (!o.visible) continue;
      const dx = cam.x - o.position.x, dz = cam.z - o.position.z;
      let b = this.waitBase[i];
      if (!b || Math.abs(o.position.x - b.x) > 0.5 || Math.abs(o.position.z - b.z) > 0.5) {
        b = { x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.y };
        this.waitBase[i] = b;
      }
      if (dx * dx + dz * dz > 3600) {
        if (o.rotation.x !== 0 || o.rotation.y !== b.yaw || o.position.y !== b.y) { o.rotation.x = 0; o.rotation.y = b.yaw; o.position.y = b.y; }
        continue;
      }
      try { if (m.current !== 'idle') m.play('idle', 0.15); } catch { /* clip optional */ }
      const ph = i * 1.37;
      if (i % 4 === 2) { o.rotation.y = b.yaw + Math.sin(t * 0.7 + ph) * 0.03; o.rotation.x = 0.09 + Math.sin(t * 0.9 + ph) * 0.02; o.position.y = b.y + Math.sin(t * 1.2 + ph) * 0.006; }
      else if (i % 4 === 3) { o.rotation.y = b.yaw + Math.sin(t * 1.1 + ph) * 0.06; o.rotation.x = 0; o.position.y = b.y + Math.abs(Math.sin(t * 5.5 + ph)) * 0.045; }
      else { o.rotation.y = b.yaw + Math.sin(t * 1.3 + ph) * 0.11; o.rotation.x = 0; o.position.y = b.y + Math.sin(t * 1.05 + ph) * 0.009; }
      try { m.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 18 && hour < 23;
    if (this.crystalMat) this.crystalMat.emissiveIntensity = 1.0 + Math.sin(this.game.time * 1.8) * 0.35;
    const p = this.game.player.position;
    if (!this.live) {
      for (const b of this.balls) b.setVisible(false);
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'fortune-teller-start', x: HOME_X, y: 1, z: HOME_Z, r: 4, priority: 4,
          label: 'Start fortune round - 4 stalls, 4 minutes', act: () => this.startRound() });
      } else if (!open && !this.game.player.vehicle && !this.game.dead && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'fortune-teller-closed', x: HOME_X, y: 1, z: HOME_Z, r: 4, priority: 2,
          label: 'Fortune tent opens 18:00-23:00', act: () => this.game.hud.toast('FORTUNE TENT CLOSED', 'Back after 18:00 - the cards sleep until dark') });
      }
      this.breathePeople(this.clients, dt);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endRound(false, 'Time ran out'); return; }
    const f = FORTUNES[this.idx];
    this.blip.x = f.x; this.blip.z = f.z; this.blip.color = this.doubter ? '#ff4444' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) {
      this.rings[i].setVisible(i === this.idx);
      if (i === this.idx) this.rings[i].set(f.x, 0.06, f.z, this.doubter ? 3.4 : 2.6 + Math.sin(this.game.time * 5) * 0.35);
    }
    for (let i = 0; i < this.balls.length; i++) {
      this.balls[i].setVisible(true);
      this.balls[i].set(FORTUNES[i].x, 1.35, FORTUNES[i].z, 0.32 + Math.sin(this.game.time * 3 + i) * 0.04);
    }
    if (this.doubter) {
      this.doubterT -= dt;
      if (this.doubterT <= 0) {
        this.game.hud.toast('DOUBTER WALKED', `${f.name} - the reading was lost, next stall`);
        this.advance(); return;
      }
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      if (this.doubter) {
        (this.game as any).interact?.offer({ id: 'fortune-teller-convince', x: f.x, y: 1, z: f.z, r: 5, priority: 8, hold: 1,
          label: `Convince the doubter - ${Math.ceil(this.doubterT)} s left`, act: () => { if (this.live && this.doubter) this.resolveReading(true); } });
      } else {
        (this.game as any).interact?.offer({ id: 'fortune-teller-read', x: f.x, y: 1, z: f.z, r: 5, priority: 6, hold: 2,
          label: `Read the ${f.card} at ${f.name} - +${PAY.petty} dollars`, act: () => {
            if (!this.live || this.doubter) return;
            this.lucky = Math.random() < 0.2;
            // 35% per stall, and guarantee one doubter by the last stall so a
            // round always offers a convince moment.
            this.doubter = !this.doubterSeen && this.idx === FORTUNES.length - 1 ? true : Math.random() < 0.35;
            if (this.doubter) {
              this.doubterSeen = true; this.doubterT = DOUBTER_WINDOW;
              this.game.hud.toast('A DOUBTER!', `${f.name} - "Cards? Please. Prove it." Hold to work 1 second to convince them`);
            } else this.resolveReading(false);
          } });
      }
    }
    if (cam.x - f.x > -120 && cam.x - f.x < 120 && cam.z - f.z > -120 && cam.z - f.z < 120) this.updateClients(dt);
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`${this.doubter ? 'CONVINCE THE DOUBTER' : `READ ${f.name} - ${f.card.toUpperCase()}`}  ·  ${this.idx + 1}/4  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live || this.starting; }

  debug() {
    return { active: this.live || this.starting, visible: this.group.visible, stall: this.idx, left: +Math.max(0, this.left).toFixed(1), doubter: this.doubter, earned: this.earned, rounds: this.rounds, clients: this.clients.length };
  }

  dispose() {
    this.disposed = true;
    this.dropClients();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.crystalMat?.dispose();
    this.homeRing.remove();
    for (const r of this.rings) r.remove();
    for (const b of this.balls) b.remove();
    this.hud?.remove();
    delete (this.game as any).fortuneTellerShift;
  }
}
