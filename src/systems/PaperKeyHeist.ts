import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Paper Key Heist - the fun is a key that is a picture: photograph the clerk's
// key ring, talk your way to the photocopier, and a copied key opens the safe
// without a pick. Copy, never crack. 4 clerks, 4 minutes, 12:00-20:00, on foot.
// Each clerk is three taps: photo, talk (dialogue choice), open the safe.
// A clerk who notices costs 10 s and adds 15 heat; a key copied pays PAY.job,
// all four pays PAY.heist. Local clerk peds (R9) if game.pedestrians is absent.
// Shopfront on the pavement east of street x = 164 (centre 176, 360, wall
// along z at x = 183, clerks facing the street); Show spot: 176, 2, 375
// looking north at the shopfront. Moved from (116, 434), inside a building.
const CX = 176, CZ = 360;
const NEAR = 320;
const RUN_S = 240, PENALTY_S = 10, NOTICE_HEAT = 15;
const OPEN_H = 12, CLOSE_H = 20;

const CLERKS: { name: string; x: number; z: number }[] = [
  { name: 'Rosa', x: 181, z: 340 }, { name: 'Milo', x: 181, z: 347 },
  { name: 'Tess', x: 181, z: 354 }, { name: 'Otto', x: 181, z: 365 },
];

const _col = new THREE.Color();
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface Clerk {
  name: string; x: number; z: number; stage: 0 | 1 | 2 | 3; // photo, talk, safe, done
  model: CharacterModel; ring: InstHandle; safeLid: THREE.Mesh; safeMat: THREE.MeshBasicMaterial; safeGeo: THREE.BufferGeometry; safeBodyGeo: THREE.BufferGeometry;
}

export class PaperKeyHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private copied = 0;
  private talking = false;
  private clerks: Clerk[] = [];
  private wallGeo: THREE.BufferGeometry | null = null;
  private copierMat: THREE.MeshBasicMaterial | null = null;
  private copierGeo: THREE.BufferGeometry | null = null;
  private copier: THREE.Mesh | null = null;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CLERKS[0].x, z: CLERKS[0].z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pedsProbed = false;
  private pedsPresent = false;

  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[232, 288, 'the stamp shop'], [150, 214, "the locksmith's hatch"]], 120, 'copied keys');
    (game as any).paperKeyHeist = this;
    this.group.name = 'paper-key-heist';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildShop();
    this.buildClerks();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'paperkeyheist', name: 'KEY COPY', glyph: 'K', bg: '#7a5a1f',
        rows: () => [{ t: 'Paper Key Heist', s: this.active ? `${this.copied}/4 keys - ${Math.ceil(this.timeLeft)}s` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - photograph a key ring` : `Opens ${OPEN_H}:00`), act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private buildShop() {
    // Shopfront on the east pavement of street x = 164: wall runs along z at
    // x = 183.2, clerks face west toward the street; street stays free.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(paint(g, hex));
    };
    box(1.2, 5.4, 29, 183.2, 2.7, CZ - 7.5, 0x4a3f33); // main wall
    box(1.8, 0.7, 29, 183.2, 5.7, CZ - 7.5, 0x2e2721); // cornice
    box(3.0, 0.25, 29, 182.9, 0.12, CZ - 7.5, 0x6b655c); // foot
    for (const c of CLERKS) {
      box(0.4, 3.4, 3.2, 182.8, 1.7, c.z, 0x59616b); // window frame
      box(0.2, 2.9, 2.7, 182.6, 1.7, c.z, 0x1c2733); // dark glass
      box(1.2, 0.3, 3.8, 181.4, 0.15, c.z, 0x8a6a3a); // step
    }
    box(1.4, 0.5, 7, 182.8, 0.25, CZ, 0x8a6a3a); // centre plinth
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.wallGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: 182.6, y: 4.3, z: CZ, rotY: -Math.PI / 2, text: 'COPY', color: 0xffc93c });
    props.add(this.group, 'stall', { x: 175, z: CZ - 16, rotY: Math.PI / 2, text: 'KEY COPY', color: 0xffc93c });
    props.add(this.group, 'desk', { x: 175, z: CZ + 16, rotY: Math.PI / 2, text: 'COPIES' });
    props.add(this.group, 'lamp', { x: 175, z: CZ - 6 });
    props.add(this.group, 'lamp', { x: 175, z: CZ + 6 });
    props.add(this.group, 'crates', { x: 175, z: CZ - 16, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: 175, z: CZ + 16, rotY: 0.1 });
    // Photocopier hero: a PropKit desk with a pulsing lamp orb on top.
    props.add(this.group, 'desk', { x: CX + 1, z: CZ, rotY: -Math.PI / 2, text: 'COPY' });
    this.copierGeo = new THREE.SphereGeometry(0.3, 12, 10);
    this.copierMat = mats.uniqueBasic({ color: 0xffd23f });
    this.copier = new THREE.Mesh(this.copierGeo, this.copierMat);
    this.copier.position.set(CX + 1, 1.35, CZ);
    this.copier.castShadow = false; this.copier.userData.noBatch = true; this.copier.userData.hero = true;
    this.group.add(this.copier);
  }

  private buildClerks() {
    for (let i = 0; i < CLERKS.length; i++) {
      const c = CLERKS[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.3 + i * 0.11)); } catch { /* look optional */ }
      m.object.position.set(c.x - 1.2, 0, c.z);
      m.object.rotation.y = -Math.PI / 2; // face west toward the street
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      // Safe: a steel box on the desk line, lid pivots open once copied.
      const pivot = new THREE.Group();
      pivot.position.set(c.x - 1.6, 0.85, c.z);
      const bodyGeo = new THREE.BoxGeometry(0.9, 0.7, 0.7);
      const body = new THREE.Mesh(bodyGeo, mats.std({ color: 0x5d6a76, roughness: 0.35, metalness: 0.85 }));
      body.position.y = 0.35; body.castShadow = false; body.userData.noBatch = true;
      const lidMat = mats.uniqueBasic({ color: 0xffd23f });
      const lidGeo = new THREE.BoxGeometry(0.9, 0.12, 0.7); lidGeo.translate(0, 0.06, 0);
      const lid = new THREE.Mesh(lidGeo, lidMat);
      lid.position.y = 0.7; lid.castShadow = false; lid.userData.noBatch = true;
      pivot.add(body); pivot.add(lid);
      this.group.add(pivot);
      const ring = inst.add('ring', { x: c.x - 1.2, y: 0.06, z: c.z, scale: 2.2, color: 0xffd23f, owner: this.group });
      this.clerks.push({ name: c.name, x: c.x, z: c.z, stage: 0, model: m, ring, safeLid: lid, safeMat: lidMat, safeGeo: lidGeo, safeBodyGeo: bodyGeo });
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private near(x: number, z: number, r: number): boolean { const p = this.game.player.position; return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r; }
  private addHeat(h: number) { try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat optional */ } }
  private playSfx(name: string) { try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ } }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private current(): Clerk | undefined { return this.clerks[this.idx]; }

  async start() {
    if (this.active || this.talking || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('COPY SHOP SHUT', `The shop copies ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Rosa', text: 'Four key rings, four safes. Photograph the ring, I will walk you to the photocopier. No picks, promise?' },
        { who: 'player', text: 'How much?', choice: [{ label: `Copy 4 keys - ${PAY.heist} dollars for all`, value: 'yes' }, { label: 'Not today', value: 'no' }] },
      ]).catch(() => undefined);
      if (this.disposed || this.active || pick === 'no') return;
    }
    this.active = true; this.timeLeft = RUN_S; this.idx = 0; this.copied = 0;
    for (const c of this.clerks) {
      c.stage = 0; c.ring.setColor(0xffd23f); c.ring.setVisible(true); c.safeMat.color.setHex(0xffd23f);
      c.safeLid.rotation.x = 0;
    }
    if (this.copierMat) this.copierMat.color.setHex(0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-key-heist', text: 'Paper Key Heist: photograph, talk, copy - 4 keys' });
    this.game.hud.toast('PAPER KEY HEIST', `Photograph, talk, copy - ${PAY.job} dollars a key, ${PAY.heist} dollars for all 4`);
    this.playSfx('bong_001.ogg');
  }
  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active || this.talking; }

  private snapPhoto() {
    const c = this.current(); if (!c || c.stage !== 0) return;
    c.stage = 1;
    c.ring.setColor(0x35e0ff);
    this.game.hud.toast(`PHOTO TAKEN - ${c.name.toUpperCase()}`, 'Key ring photographed. Now talk your way to the photocopier');
    this.playSfx('select_001.ogg');
  }

  private async talkToCopier() {
    const c = this.current(); if (!c || c.stage !== 1 || this.talking) return;
    this.talking = true;
    const dlg = (this.game as any).dialogue;
    let pick: string | null | undefined = 'copy';
    if (dlg && typeof dlg.play === 'function') {
      pick = await dlg.play([
        { who: c.name, text: 'A photocopier? Sure - but I watch the desk. Say it smooth.' },
        { who: 'player', text: 'One copy, quick as you like.', choice: [
          { label: 'Ask for a photocopy of the ring', value: 'copy' },
          { label: 'Flash the photo in their face', value: 'flash' },
          { label: 'Walk away and re-shoot', value: 'leave' },
        ] },
      ]).catch(() => undefined);
    }
    this.talking = false;
    if (this.disposed || !this.active || this.current() !== c || c.stage !== 1) return;
    if (pick === 'flash') {
      // Clerk noticed: 10 s off the clock, +15 heat, photo ruined - shoot again.
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.addHeat(NOTICE_HEAT);
      c.stage = 0; c.ring.setColor(0xff4444);
      this.game.hud.toast(`${c.name.toUpperCase()} NOTICED YOU`, `${PENALTY_S} seconds off the clock, +${NOTICE_HEAT} heat - re-shoot from a distance`);
      this.game.bus.emit('crime', { kind: 'key-heist-noticed', heat: NOTICE_HEAT, position: this.game.player.position.clone() });
      this.playSfx('error_001.ogg');
      if (this.timeLeft <= 0) this.end(false, 'The clock beat you');
      return;
    }
    if (pick === 'leave') { this.game.hud.toast('RE-SHOOT', 'Step back and photograph the ring again'); c.stage = 0; c.ring.setColor(0xffd23f); return; }
    // 'copy' (or no dialogue system): the paper key is made.
    c.stage = 2;
    c.ring.setColor(0x3cdc5a);
    if (this.copierMat) this.copierMat.color.setHex(0x3cdc5a);
    this.game.hud.toast(`KEY COPIED - ${c.name.toUpperCase()}`, 'Paper key made. Open the safe - no pick needed');
    this.playSfx('confirmation_001.ogg');
  }

  private openSafe() {
    const c = this.current(); if (!c || c.stage !== 2) return;
    c.stage = 3;
    c.safeLid.rotation.x = -1.15;
    c.safeMat.color.setHex(0x3cdc5a);
    this.copied++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'paper key - safe opened' });
    this.game.hud.toast('SAFE OPEN', `+${PAY.job} dollars - ${this.copied}/4 keys copied`);
    this.playSfx('confirmation_001.ogg');
    if (this.copied >= this.clerks.length) {
      this.setHud('');
      this.getaway.start(() => { this.game.bus.emit('cash', { amount: PAY.heist, reason: 'paper key heist - all four keys' }); this.end(true, ''); }, () => this.end(false, 'The keys never got away'));
    } else this.idx++;
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false; this.talking = false;
    this.getaway.stop();
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'paper-key-heist' });
    if (win) this.game.hud.toast('ALL FOUR KEYS COPIED', `Every safe opened with paper - +${PAY.heist} dollars on top`);
    else if (reason) this.game.hud.toast('HEIST RUN OVER', reason);
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.pedsProbed) {
      this.pedsProbed = true;
      const peds = (this.game as any).pedestrians?.peds;
      this.pedsPresent = Array.isArray(peds) && peds.length > 0;
    }
    for (const c of this.clerks) {
      try { c.model.update(d); } catch { /* clip optional */ }
      if (c.stage === 0) c.ring.setColor(0xffd23f);
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      if (this.copierMat && this.copier) this.copierMat.color.setHSL(0.12, 0.85, 0.55 + Math.sin(this.game.time * 4) * 0.08);
      const c = this.current();
      if (c) {
        this.blip.x = c.x; this.blip.z = c.z; this.game.frameBlips.push(this.blip);
        const stage = c.stage === 0 ? 'PHOTOGRAPH THE KEY RING' : c.stage === 1 ? 'TALK TO THE CLERK' : c.stage === 2 ? 'OPEN THE SAFE WITH THE PAPER KEY' : 'DONE';
        this.setHud(`${stage} - ${c.name} - ${this.copied}/4 - ${Math.ceil(this.timeLeft)}s`);
      } else this.setHud('');
    } else {
      this.setHud(onFoot && this.near(CX, CZ, 10) ? (this.isOpen() ? 'Paper Key Heist - photograph a key ring' : `Copy shop opens ${OPEN_H}:00-${CLOSE_H}:00`) : '');
    }
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !onFoot) return;
    if (!this.active) {
      if (this.near(CX, CZ, 6)) inter.offer({ id: 'paperkey-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: this.isOpen() ? `Start paper key heist - 4 keys, ${PAY.heist} dollars for all` : `Copy shop opens ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.start() });
      return;
    }
    const c = this.current(); if (!c) return;
    if (c.stage === 0 && this.near(c.x, c.z, 5)) inter.offer({ id: `paperkey-photo-${this.idx}`, x: c.x, y: 1, z: c.z, r: 5, priority: 6, label: `Photograph ${c.name}'s key ring`, act: () => this.snapPhoto() });
    else if (c.stage === 1 && this.near(c.x, c.z, 5) && !this.talking) inter.offer({ id: `paperkey-talk-${this.idx}`, x: c.x, y: 1, z: c.z, r: 5, priority: 6, label: `Talk to ${c.name} about the photocopier`, act: () => void this.talkToCopier() });
    else if (c.stage === 2 && this.near(c.x - 1.6, c.z, 5)) inter.offer({ id: `paperkey-safe-${this.idx}`, x: c.x - 1.6, y: 1, z: c.z, r: 5, priority: 6, label: `Open ${c.name}'s safe with the paper key`, act: () => this.openSafe() });
  }

  debug() {
    const c = this.current();
    return { active: this.active, visible: this.group.visible, copied: this.copied, idx: this.idx, timeLeft: Math.ceil(this.timeLeft), stage: c ? c.stage : -1, talking: this.talking, open: this.isOpen(), clerks: this.clerks.length, pedsPresent: this.pedsPresent };
  }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.active = false; this.talking = false;
    for (const c of this.clerks) { c.ring.remove(); c.safeMat.dispose(); c.safeGeo.dispose(); c.safeBodyGeo.dispose(); }
    this.clerks.length = 0;
    this.startRing?.remove();
    if (this.copierMat) this.copierMat.dispose();
    if (this.copierGeo) this.copierGeo.dispose();
    if (this.wallGeo) this.wallGeo.dispose();
    this.game.gfx.scene.remove(this.group);
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).paperKeyHeist;
  }
}
