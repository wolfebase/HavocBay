/**
 * S1437 - Bouquet Bandit: hide the cash in the flowers.
 * The fun is a dog that smells money, not you. A 3-minute run over 5 flower
 * stalls on the east pavement of street x -328, z 92 to 132, start ring at (-316, 94): take a cash bundle,
 * hide it in a bouquet for PAY.petty, then walk empty-handed to the next stall.
 * A patrol dog works the same line: carrying a bundle bare through its 6 m
 * line adds 50 heat, and a close pass gets grabbed for -10 s. Hands empty, the
 * dog loses interest and sits on the nearest flower pot instead. Hide all 5
 * for PAY.gig. Hours 09:00-18:00, on foot. One dog, at most 4 florist peds,
 * one bouquet batch, one blip, 1 Hz dog check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -316, CZ = 94; // start ring and board on the east pavement of street x -328, 12 m off its centre
const NEAR = 300;
const RUN_SECONDS = 180;
const COUNT = 5;
const DOG_LINE = 6; // metres: the dog's smell line
const DOG_GRAB = 3; // metres: close enough to snatch a bare bundle
const PATROL_Z0 = 92, PATROL_Z1 = 136, PATROL_X = -317;
const FLOWER_COLORS = [0xff5a8a, 0xffd23f, 0xff7a3c, 0xc77dff, 0xffffff, 0xff4a4a];

const STALLS: { x: number; z: number }[] = [
  { x: -317, z: 132 }, { x: -317, z: 92 }, { x: -317, z: 102 }, { x: -317, z: 112 }, { x: -317, z: 122 },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class BouquetBandit implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private bundle!: InstHandle;
  private bouquets!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff7ad9', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private hidden = 0;
  private carrying = false;
  private timeLeft = 0;
  private wins = 0;
  private dogX = PATROL_X;
  private dogZ = PATROL_Z0;
  private dogDir = 1;
  private dogSpeed = 3.1;
  private dogSitting = false;
  private sitT = 0;
  private sitX = 0;
  private sitZ = 0;
  private dogAcc = 0;
  private grabCd = 0;
  private wasInLine = false;
  private crossings = 0;
  private florists: CharacterModel[] = [];
  private crateHandles: InstHandle[] = [];
  private dogMesh: THREE.Group | null = null;
  private signMat = mats.unique({ color: 0x1c0f18, emissive: 0xff7ad9, emissiveIntensity: 1, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).bouquetBandit = this;
    this.group.name = 'bouquet-bandit';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xff7ad9, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xff7ad9, owner: this.group, visible: false });
    this.bundle = inst.add('box', { x: CX, y: 1.2, z: CZ, sx: 0.42, sy: 0.22, sz: 0.3, color: 0x2fbf5a, owner: this.group, visible: false });
    this.bouquets = inst.batch('sphere', COUNT * 2, { owner: this.group });
    this.layoutBouquets();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8e2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bouquet-bandit', name: 'BOUQUET BANDIT', glyph: 'B', bg: '#8a2a5a',
        rows: () => [
          { t: 'Bouquet Bandit', s: this.active ? `Hidden ${this.hidden}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '09:00-18:00, 5 stalls, finish pays gig', c: '#ff7ad9' },
          { t: 'Start a run', s: this.active ? 'Run live' : `Hide 5 bundles, finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    void (game as any).pedestrians?.peds; // city peds checked first; local florists below are the guarantee
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of STALLS) {
      part(parts, new THREE.BoxGeometry(4.6, 1.05, 1.1), 0x7a4a2e, s.x, 0.55, s.z + 1.6); // counter
      part(parts, new THREE.BoxGeometry(4.8, 0.14, 1.3), 0x5a3420, s.x, 1.14, s.z + 1.6);
      for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.92, 0.16, 3.4), i % 2 ? 0xffd23f : 0xe84a6a, s.x - 2.1 + i * 1.05, 2.6, s.z + 0.1); // striped awning
      for (const dx of [-2.2, 2.2]) part(parts, new THREE.BoxGeometry(0.14, 2.6, 0.14), 0x6b4a2e, s.x + dx, 1.3, s.z - 1.6);
      for (const dx of [-1.8, -0.6, 0.6, 1.8]) { // flower pots in front of the counter
        part(parts, new THREE.CylinderGeometry(0.42, 0.34, 0.55, 8), 0xb8543a, s.x + dx, 0.28, s.z + 0.6);
        part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.18, 8), 0x3a2a1a, s.x + dx, 0.62, s.z + 0.6);
      }
      // crate stack: real prop('crate'), foot on the ground (lower 1.0x0.9x0.9, upper 0.9x0.7x0.7 on top of it)
      this.crateHandles.push(
        inst.add(prop('crate'), { x: s.x + 3.4, y: 0, z: s.z + 1.4, sx: 1, sy: 0.9, sz: 0.9, owner: this.group }),
        inst.add(prop('crate'), { x: s.x + 3.4, y: 0.9, z: s.z + 1.4, sx: 0.9, sy: 0.7, sz: 0.7, owner: this.group }),
      );
    }
    part(parts, new THREE.BoxGeometry(1.0, 1.5, 0.7), 0xff7ad9, CX, 2.4, CZ - 2.4); // start sign board
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'bouquet-stalls'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 5.6), this.signMat);
    sign.position.set(CX + 2.4, 4.2, CZ - 2.4); sign.castShadow = false;
    this.group.add(sign);
    this.buildDog();
    for (let i = 0; i < 4; i++) this.makeFlorist(i);
  }

  private buildDog() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.55, 0.5, 1.15), 0xc9a06a, 0, 0.62, 0); // body
    part(parts, new THREE.BoxGeometry(0.48, 0.46, 0.42), 0xd8b080, 0, 0.78, 0.72); // head
    part(parts, new THREE.BoxGeometry(0.2, 0.2, 0.34), 0xd8b080, 0, 0.62, 1.02); // snout
    part(parts, new THREE.BoxGeometry(0.12, 0.3, 0.08), 0x8a5a30, -0.18, 1.12, 0.66); // ears
    part(parts, new THREE.BoxGeometry(0.12, 0.3, 0.08), 0x8a5a30, 0.18, 1.12, 0.66);
    part(parts, new THREE.BoxGeometry(0.12, 0.42, 0.12), 0x8a5a30, -0.2, 0.21, 0.42); // legs
    part(parts, new THREE.BoxGeometry(0.12, 0.42, 0.12), 0x8a5a30, 0.2, 0.21, 0.42);
    part(parts, new THREE.BoxGeometry(0.12, 0.42, 0.12), 0x8a5a30, -0.2, 0.21, -0.42);
    part(parts, new THREE.BoxGeometry(0.12, 0.42, 0.12), 0x8a5a30, 0.2, 0.21, -0.42);
    part(parts, new THREE.BoxGeometry(0.1, 0.1, 0.5), 0xc9a06a, 0, 0.82, -0.78, 0.5); // tail
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = geo ? new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 })) : null;
    if (mesh) { mesh.castShadow = false; mesh.matrixAutoUpdate = false; }
    const g = new THREE.Group(); g.name = 'bouquet-dog';
    if (mesh) g.add(mesh);
    this.dogMesh = g;
    this.group.add(g);
  }

  private makeFlorist(i: number) {
    try {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.23 + i * 0.11)); } catch { /* default look */ }
      const s = STALLS[i];
      m.object.position.set(s.x - 1.4, 0, s.z + 2.4);
      m.object.rotation.y = Math.PI; // face the street / player
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.florists.push(m);
    } catch { /* florists are dressing only */ }
  }

  private layoutBouquets() {
    for (let i = 0; i < COUNT; i++) {
      for (let j = 0; j < 2; j++) {
        const k = i * 2 + j;
        _m.makeTranslation(STALLS[i].x - 1.1 + j * 2.2, 1.05, STALLS[i].z + 0.6);
        _m.multiply(new THREE.Matrix4().makeScale(0.42, 0.5, 0.42)); // one-time build: allocation is fine here
        this.bouquets.setMatrixAt(k, _m);
        this.bouquets.setColorAt(k, _c.setHex(FLOWER_COLORS[(i * 2 + j) % FLOWER_COLORS.length]));
      }
    }
    this.bouquets.count = COUNT * 2;
    this.bouquets.visible = true;
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private current(): { x: number; z: number } | null { return STALLS[this.index] ?? null; }

  start() { this.startRun(true); }

  private startRun(force = false) {
    if (this.disposed || this.active || this.game.dead) return;
    const p = this.game.player.position;
    if (!force && this.game.player.vehicle) return;
    if (!force && Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('BOUQUET BANDIT', 'Go to the start ring first'); return; }
    if (!force && !this.openHours()) { this.game.hud.toast('FLOWER ROW CLOSED', 'Open 09:00-18:00'); return; }
    this.index = 0; this.hidden = 0; this.carrying = false; this.timeLeft = RUN_SECONDS;
    this.crossings = 0; this.dogAcc = 0; this.grabCd = 0; this.wasInLine = false;
    this.dogSitting = false; this.dogX = PATROL_X; this.dogZ = PATROL_Z0; this.dogDir = 1;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'bouquet-bandit', text: 'Hide 5 cash bundles in bouquets - watch the dog' });
    this.game.hud.toast('BOUQUET BANDIT', `Hide 5 bundles in 3 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.endRun(false, 'Run called off'); }

  private takeBundle() {
    if (!this.active || this.carrying) return;
    this.carrying = true;
    this.game.hud.toast('BUNDLE TAKEN', 'Cash in hand - the dog can smell it. Hide it fast.');
  }

  private hideBundle() {
    if (!this.active || !this.carrying) return;
    const s = this.current(); if (!s) return;
    this.carrying = false; this.hidden++; this.crossings++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `bouquet ${this.hidden} hidden` });
    this.game.hud.toast(`HIDDEN ${this.hidden}/${COUNT}`, `+${PAY.petty} dollars - bundle buried in the bouquet`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.ring.set(s.x, 0.06, s.z, 1.6); this.ring.setColor(0x3cdc5a);
    if (this.hidden >= COUNT) this.finishRun();
    else this.index++;
  }

  private finishRun() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bouquet bandit complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bouquet-bandit', text: `5 bundles hidden - +${PAY.gig} dollars` });
    this.game.hud.toast('GIG BANKED!', `All 5 bundles hidden - +${PAY.gig} dollars`);
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.carrying = false;
    this.ring.setVisible(false); this.beam.setVisible(false); this.bundle.setVisible(false);
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'bouquet-bandit', text: why }); this.game.hud.toast('RUN OVER', why); }
  }

  private dogCheck() {
    // 1 Hz: heat / grab / distraction decisions only; movement runs every frame.
    const p = this.game.player.position;
    const d = Math.hypot(p.x - this.dogX, p.z - this.dogZ);
    this.grabCd = Math.max(0, this.grabCd - 1);
    if (d >= DOG_LINE) { this.wasInLine = false; return; }
    if (this.carrying) {
      if (!this.wasInLine) {
        this.wasInLine = true; this.crossings++;
        this.addHeat(50);
        this.game.hud.toast('DOG ON THE SCENT!', '+50 heat - bare bundle in the dog line');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
      if (d < DOG_GRAB && this.grabCd <= 0) {
        this.grabCd = 5; this.timeLeft -= 10;
        this.game.hud.toast('DOG GRABBED THE BUNDLE!', '-10 seconds - hide it before the dog closes in');
      }
    } else if (this.hidden > 0 && !this.dogSitting) {
      // Hands empty: the dog loses the scent and sits on the nearest hidden pot.
      let best = 0, bd = Infinity;
      for (let i = 0; i < this.hidden; i++) { const dd = (STALLS[i].x - this.dogX) ** 2 + (STALLS[i].z - this.dogZ) ** 2; if (dd < bd) { bd = dd; best = i; } }
      this.dogSitting = true; this.sitT = 4; this.sitX = STALLS[best].x; this.sitZ = STALLS[best].z + 0.6;
      this.game.hud.toast('DOG DISTRACTED', 'It sits on a flower pot - walk to the next stall');
    }
  }

  private updateDog(dt: number) {
    const g = this.dogMesh; if (!g) return;
    if (this.dogSitting) {
      this.sitT -= dt;
      const dx = this.sitX - this.dogX, dz = this.sitZ - this.dogZ, d = Math.hypot(dx, dz);
      if (d > 0.4) {
        this.dogX += (dx / d) * Math.min(d, this.dogSpeed * 1.4 * dt);
        this.dogZ += (dz / d) * Math.min(d, this.dogSpeed * 1.4 * dt);
        g.rotation.y = Math.atan2(dx, dz);
      } else if (this.sitT <= 0) this.dogSitting = false;
      g.position.set(this.dogX, 0, this.dogZ);
      return;
    }
    if (!this.active) { this.dogSpeed = 2.2; } else { this.dogSpeed = 3.1; }
    this.dogZ += this.dogDir * this.dogSpeed * dt;
    if (this.dogZ > PATROL_Z1) { this.dogZ = PATROL_Z1; this.dogDir = -1; }
    if (this.dogZ < PATROL_Z0) { this.dogZ = PATROL_Z0; this.dogDir = 1; }
    g.position.set(this.dogX, Math.abs(Math.sin(this.game.time * 6)) * 0.03, this.dogZ);
    g.rotation.y = this.dogDir > 0 ? 0 : Math.PI;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const d = Math.min(dt, 0.05);
    this.signMat.emissiveIntensity = 0.75 + Math.sin(this.game.time * 3) * 0.25;
    if (camNear) {
      for (const f of this.florists) { try { f.update(d); } catch { /* not ready */ } }
    }
    this.updateDog(d);
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      this.bundle.setVisible(false);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ff7ad9' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'bouquet-bandit-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Hide cash in bouquets - 5 stalls, finish pays ${PAY.gig} dollars` : 'Flower row closed - open 09:00-18:00',
          act: () => this.startRun(),
        });
      }
      this.setHud(camNear ? `BOUQUET BANDIT - 5 stalls, each ${PAY.petty} dollars, finish ${PAY.gig} dollars - gigs ${this.wins}` : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, `Out of time - ${this.hidden}/${COUNT} hidden`); return; }
    const s = this.current();
    if (s) {
      this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ff7ad9'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.x, 0.06, s.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setVisible(true);
      this.beam.setTRS(s.x, 0, s.z, 1.2, 16, 1.2); this.beam.setVisible(true);
      const dist = Math.hypot(p.x - s.x, p.z - s.z);
      if (!this.game.dead && !this.game.player.vehicle && dist < 4) {
        if (!this.carrying) {
          (this.game as any).interact?.offer({
            id: 'bouquet-bandit-take', x: s.x, y: 1.2, z: s.z, r: 4, priority: 6, hold: 0.5,
            label: `Take a cash bundle ${this.index + 1}/${COUNT} - the dog patrols this line`,
            act: () => this.takeBundle(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'bouquet-bandit-hide', x: s.x, y: 1.2, z: s.z, r: 4, priority: 6, hold: 1,
            label: `Hide bundle in bouquet ${this.index + 1}/${COUNT} - hold, +${PAY.petty} dollars`,
            act: () => this.hideBundle(),
          });
        }
      }
    } else { this.ring.setVisible(false); this.beam.setVisible(false); }
    this.bundle.set(p.x, 1.25, p.z, 1); this.bundle.setVisible(this.carrying);
    this.dogAcc += d;
    if (this.dogAcc >= 1) { this.dogAcc = 0; this.dogCheck(); }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`BOUQUET BANDIT ${this.hidden}/${COUNT} - ${this.carrying ? 'CARRYING BUNDLE - hide it!' : 'hands empty - take a bundle'} - ${mins}:${String(secs).padStart(2, '0')} left${this.dogSitting ? ' - dog distracted' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hidden: this.hidden, index: this.index,
      carrying: this.carrying, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins,
      open: this.openHours(), dogSitting: this.dogSitting, crossings: this.crossings,
      dog: { x: Math.round(this.dogX * 10) / 10, z: Math.round(this.dogZ * 10) / 10 },
      florists: this.florists.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-bouquet-bandit') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-bouquet-bandit', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true; this.active = false;
    for (const h of this.crateHandles) h.remove();
    this.crateHandles.length = 0;
    try { this.ring.remove(); this.beam.remove(); this.bundle.remove(); } catch { /* already gone */ }
    try { this.bouquets.dispose(); } catch { /* already gone */ }
    for (const f of this.florists) { try { this.group.remove(f.object); } catch { /* gone */ } }
    this.florists = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bouquetBandit;
  }
}
