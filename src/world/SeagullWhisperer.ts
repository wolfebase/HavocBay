/**
 * S682 Seagull Whisperer - trade chips, not threats.
 * At the pier (262, 620) an interact offer starts a 3-minute gull round:
 * 4 gulls, hold to work 1 s to offer a chip. Docile gulls pay PAY.petty,
 * finishing all four pays PAY.job. A kleptomaniac gull (30% each) steals
 * your wallet instead - hold to work 1 s to trade a chip for it back, or
 * lose PAY.petty when its 45 s grace runs out. SeagullShift exposes no
 * flock/position API (only a player-gull shift), so this spawns its own
 * 4 gull meshes and only peeks at game.seagullShift with ?.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 262, CZ = 620; // pier terminal (FerryCommuter TERM), deck y ~0.35
const DECK = 0.35;
const ROUND = 180, GOAL = 4, STEAL_GRACE = 45;
const HOMES: readonly (readonly [number, number])[] = [
  [CX - 9, CZ + 4], [CX - 3, CZ - 6], [CX + 4, CZ + 6], [CX + 9, CZ - 3],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, 0, 0, hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.scale(sx, sy, sz);
  return part(g, x, y, z, 0, 0, 0, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, rx = 0) {
  return part(new THREE.ConeGeometry(r, h, 10), x, y, z, rx, 0, 0, hex);
}

interface Gull {
  group: THREE.Group; wingL: THREE.Mesh; wingR: THREE.Mesh; ring: InstHandle;
  hx: number; hz: number; x: number; z: number; y: number; heading: number;
  state: 'perched' | 'stolen' | 'done' | 'lost';
  klepto: boolean; stolenT: number; flyT: number; phase: number;
}

export class SeagullWhisperer implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private chips = 0;
  private resolved = 0;
  private jobPaid = false;
  private gulls: Gull[] = [];
  private bodyGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wins = 0;

  constructor(private game: Game) {
    (game as any).seagullWhisperer = this;
    this.group.name = 'seagull-whisperer';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildGulls();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-whisperer') ?? '{}').wins) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRound(false, 'Down - the gulls scatter'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'seagull-whisperer', name: 'GULLS', glyph: 'G', bg: '#2e6e8e',
        rows: () => [
          { t: 'Seagull Whisperer', s: this.active ? `Round running - ${Math.ceil(this.timeLeft)}s left, ${this.resolved}/${GOAL} settled` : `Pier 262, 620 - 4 gulls, ${PAY.job} dollars`, c: '#ffe9a8' },
          { t: 'Start a round', s: this.active ? 'Already whispering' : 'Trade chips, not threats', act: () => this.startRound() },
        ],
      });
    } catch { /* phone not ready */ }
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of HOMES) {
      parts.push(cyl(0.07, 0.09, 0.9, x, DECK + 0.45, z, 0x6a4a2e)); // perch post
      parts.push(box(0.9, 0.08, 0.9, x, DECK + 0.94, z, 0x8a6a46));    // perch slab
    }
    parts.push(box(1.4, 0.7, 1.0, CX - 2, DECK + 0.35, CZ + 11, 0xb08a4a, 0.3)); // chip crate
    parts.push(box(0.8, 0.45, 0.6, CX - 1.4, DECK + 0.22, CZ + 10.2, 0xf2c230, -0.2));
    parts.push(cyl(0.45, 0.35, 0.25, CX + 2.5, DECK + 0.12, CZ + 10.5, 0xd84a3a, 12)); // chip bowl
    parts.push(box(0.5, 0.12, 0.5, CX + 2.1, DECK + 0.28, CZ + 10.2, 0xf2e23a));
    parts.push(box(0.5, 0.12, 0.5, CX + 2.9, DECK + 0.28, CZ + 10.8, 0x2a6ad8));
    parts.push(box(2.6, 0.9, 0.12, CX, DECK + 0.45, CZ - 9, 0x24405a)); // sign board
    parts.push(box(0.09, 1.0, 0.09, CX - 1.1, DECK + 0.5, CZ - 8.9, 0x6a4a2e));
    parts.push(box(0.09, 1.0, 0.09, CX + 1.1, DECK + 0.5, CZ - 8.9, 0x6a4a2e));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildGulls() {
    const parts = [
      sph(0.42, 0, 0, 0, 0xf4f0e6, 1, 0.8, 1.35),
      sph(0.24, 0, 0.22, 0.5, 0xf4f0e6),
      cone(0.09, 0.4, 0, 0.2, 0.85, 0xe8a020, Math.PI / 2),
      sph(0.05, 0.14, 0.3, 0.52, 0x222222), sph(0.05, -0.14, 0.3, 0.52, 0x222222),
    ];
    this.bodyGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const wingGeo = new THREE.BoxGeometry(1.05, 0.05, 0.42);
    const wingMat = mats.std({ color: 0xe8e2d2, roughness: 0.8, side: THREE.DoubleSide });
    const bodyMat = mats.std({ vertexColors: true, roughness: 0.8 });
    HOMES.forEach(([hx, hz], i) => {
      const group = new THREE.Group(); group.name = `whisperer-gull-${i}`;
      const body = new THREE.Mesh(this.bodyGeo ?? new THREE.BoxGeometry(0.5, 0.4, 1), bodyMat);
      body.castShadow = false;
      const wingL = new THREE.Mesh(wingGeo, wingMat); wingL.position.set(0.6, 0.12, -0.05);
      const wingR = new THREE.Mesh(wingGeo, wingMat); wingR.position.set(-0.6, 0.12, -0.05);
      group.add(body, wingL, wingR);
      group.position.set(hx, DECK + 1.05, hz);
      this.group.add(group);
      const ring = inst.add('ringThin', { x: hx, y: DECK + 0.06, z: hz, scale: 1.3, color: 0xffd23f, owner: this.group });
      this.gulls.push({ group, wingL, wingR, ring, hx, hz, x: hx, z: hz, y: DECK + 1.05, heading: i * 1.7, state: 'perched', klepto: false, stolenT: 0, flyT: 0, phase: i * 1.3 });
    });
  }

  private startRound() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    // SeagullShift has no flock/position API to borrow - only note it exists.
    void (this.game as any).seagullShift?.debug?.();
    this.active = true; this.timeLeft = ROUND; this.chips = GOAL; this.resolved = 0; this.jobPaid = false;
    for (const g of this.gulls) {
      g.state = 'perched'; g.klepto = Math.random() < 0.3; g.stolenT = 0; g.flyT = 0;
      g.x = g.hx; g.z = g.hz; g.y = DECK + 1.05; g.group.visible = true;
      g.ring.set(g.hx, DECK + 0.06, g.hz, 1.3); g.ring.setColor(0xffd23f); g.ring.setVisible(true);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-whisperer', text: 'Whisperer: settle all 4 gulls' });
    this.game.hud.toast('SEAGULL WHISPERER', `4 gulls, ${GOAL} chips - hold to offer one`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private offerChip(g: Gull) {
    if (!this.active || g.state === 'done' || g.state === 'lost') return;
    if (this.chips <= 0) { this.game.hud.toast('NO CHIPS LEFT', 'The gulls keep the change'); return; }
    if (g.state === 'perched' && g.klepto) {
      // The chip never lands: the gull snatches the wallet instead. Chip stays yours.
      g.state = 'stolen'; g.stolenT = STEAL_GRACE; g.flyT = 0;
      this.game.hud.toast('WALLET STOLEN!', 'A kleptomaniac gull took it - trade a chip fast');
      (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.4, position: new THREE.Vector3(g.x, 1, g.z) });
      return;
    }
    if (g.state === 'stolen') {
      this.chips--; // the trade itself costs one chip
      g.state = 'done'; g.flyT = 0;
      this.game.hud.toast('WALLET BACK', 'Chip traded - gull forgives you');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(g.x, 1, g.z) });
      this.finishGull(g, true);
      return;
    }
    // docile
    this.chips--;
    g.state = 'done'; g.flyT = 0;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gull whisper chip' });
    this.game.hud.toast('GULL FED', `+${PAY.petty} dollars - ${this.resolved + 1}/${GOAL}`);
    this.finishGull(g, true);
  }

  private finishGull(g: Gull, quiet: boolean) {
    this.resolved++;
    g.ring.setColor(0x3cdc5a);
    if (this.resolved >= GOAL && !this.jobPaid) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seagull whisperer round' });
      this.game.hud.toast('ALL GULLS SETTLED', `Job paid - +${PAY.job} dollars`);
      this.endRound(true, quiet ? 'All four gulls settled' : '');
    }
  }

  private loseWallet(g: Gull) {
    g.state = 'lost'; g.flyT = 0; this.resolved++;
    g.ring.setColor(0x999999);
    if (this.game.player.cash >= PAY.petty) {
      this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'wallet lost to a gull' });
      this.game.hud.toast('WALLET GONE', `Too slow - lost ${PAY.petty} dollars`);
    } else {
      this.game.hud.toast('WALLET GONE', 'Too slow - and your pockets are empty');
    }
    if (this.resolved >= GOAL && !this.jobPaid) { this.jobPaid = true; this.endRound(false, 'A wallet slipped away'); }
  }

  private endRound(win: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    for (const g of this.gulls) {
      if (g.state === 'stolen') { g.state = 'lost'; g.flyT = 0; g.ring.setColor(0x999999); }
      else if (g.state !== 'done') { g.state = 'perched'; }
      g.x = g.hx; g.z = g.hz; g.y = DECK + 1.05; g.group.visible = true;
      g.group.position.set(g.hx, g.y, g.hz);
      g.ring.set(g.hx, DECK + 0.06, g.hz, 1.3); g.ring.setColor(0xffd23f); g.ring.setVisible(true);
    }
    this.setHud('');
    if (win) {
      this.wins++;
      try { localStorage.setItem('havocbay-whisperer', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'seagull-whisperer' });
      this.game.hud.toast('WHISPERER DONE', msg || `+${PAY.job} dollars banked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seagull-whisperer' });
      this.game.hud.toast('ROUND OVER', msg || 'Time up - the gulls scatter');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const camD2 = dx * dx + dz * dz;
    if (camD2 > 600 * 600 && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = camD2 <= 600 * 600 || this.active;
    const p = this.game.player;
    const nearPier = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 30 * 30;

    if (!this.active) {
      if (!this.game.dead && !p.vehicle && nearPier) {
        (this.game as any).interact?.offer({
          id: 'seagull-whisperer', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Whisper to the gulls - ${PAY.job} dollars for all four`,
          act: () => this.startRound(),
        });
        this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
      }
      this.animateIdle(dt);
      return;
    }

    // Round running.
    this.timeLeft -= dt;
    if (this.game.dead) { this.endRound(false, 'Down - the gulls scatter'); return; }
    if (this.timeLeft <= 0) { this.endRound(false, 'Time up - the gulls scatter'); return; }
    for (const g of this.gulls) {
      if (g.state === 'stolen') {
        g.stolenT -= dt;
        if (g.stolenT <= 0) this.loseWallet(g);
      }
    }
    if (!this.active) return; // loseWallet may have ended the round

    // One blip: the nearest unresolved gull.
    let target: Gull | null = null, best = Infinity;
    for (const g of this.gulls) {
      if (g.state === 'done' || g.state === 'lost') continue;
      const d = (p.position.x - g.x) ** 2 + (p.position.z - g.z) ** 2;
      if (d < best) { best = d; target = g; }
    }
    if (target) {
      this.blip.x = target.x; this.blip.z = target.z;
      this.blip.color = target.state === 'stolen' ? '#ff5555' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !p.vehicle && best < 4 * 4) {
        (this.game as any).interact?.offer({
          id: `seagull-whisperer-${this.gulls.indexOf(target)}`, x: target.x, y: 1, z: target.z, r: 4, priority: 4, hold: 1,
          label: target.state === 'stolen'
            ? `Trade a chip for your wallet - ${Math.ceil(target.stolenT)}s`
            : `Offer a chip - ${this.resolved}/${GOAL} settled`,
          act: () => this.offerChip(target!),
        });
      }
    }
    this.animateGulls(dt);
    const stolen = this.gulls.filter((g) => g.state === 'stolen').length;
    this.setHud(`GULL ROUND  ${Math.ceil(this.timeLeft)}s   settled ${this.resolved}/${GOAL}   chips ${this.chips}${stolen ? `   WALLET STOLEN x${stolen}` : ''}`);
  }

  private animateIdle(dt: number) {
    for (const g of this.gulls) {
      g.group.position.set(g.hx, DECK + 1.05 + Math.sin(this.game.time * 1.6 + g.phase) * 0.06, g.hz);
      g.group.rotation.y = g.heading + Math.sin(this.game.time * 0.5 + g.phase) * 0.4;
      g.wingL.rotation.z = 0.08; g.wingR.rotation.z = -0.08;
    }
  }

  private animateGulls(dt: number) {
    const t = this.game.time;
    for (const g of this.gulls) {
      g.flyT += dt;
      if (g.state === 'perched') {
        g.group.position.set(g.hx, DECK + 1.05 + Math.sin(t * 1.6 + g.phase) * 0.06, g.hz);
        g.group.rotation.set(0, g.heading + Math.sin(t * 0.5 + g.phase) * 0.5, 0);
        g.wingL.rotation.z = 0.08; g.wingR.rotation.z = -0.08;
      } else if (g.state === 'done') {
        const hop = g.flyT < 0.6 ? Math.abs(Math.sin(g.flyT * 12)) * 0.25 : Math.sin(t * 1.6 + g.phase) * 0.05;
        g.group.position.set(g.hx, DECK + 1.05 + hop, g.hz);
        g.group.rotation.set(0, g.heading, 0);
        g.wingL.rotation.z = 0.5; g.wingR.rotation.z = -0.5;
      } else if (g.state === 'stolen') {
        // circles above the pier carrying the wallet
        const a = t * 1.1 + g.phase;
        g.x = g.hx + Math.cos(a) * 11; g.z = g.hz + Math.sin(a) * 11;
        g.y = DECK + 4.5 + Math.sin(t * 2 + g.phase) * 0.8;
        g.group.position.set(g.x, g.y, g.z);
        g.group.rotation.set(0, -a, Math.sin(t * 6 + g.phase) * 0.1);
        const flap = Math.sin(t * 11 + g.phase) * 0.65;
        g.wingL.rotation.z = flap; g.wingR.rotation.z = -flap;
        g.ring.set(g.x, DECK + 0.06, g.z, 1.4 + Math.sin(t * 6) * 0.2);
      } else { // lost: flies away and fades from the pier
        const a = g.heading + g.phase;
        g.x = g.hx + Math.sin(a) * g.flyT * 9; g.z = g.hz + Math.cos(a) * g.flyT * 9;
        g.y = DECK + 3 + g.flyT * 0.9;
        g.group.position.set(g.x, g.y, g.z);
        g.group.rotation.set(0, a, 0);
        const flap = Math.sin(t * 11 + g.phase) * 0.65;
        g.wingL.rotation.z = flap; g.wingR.rotation.z = -flap;
        if (g.flyT > 8) { g.group.visible = false; g.ring.setVisible(false); }
      }
    }
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      settled: this.resolved, chips: this.chips,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      stolen: this.gulls.filter((g) => g.state === 'stolen').length,
      wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const g of this.gulls) g.ring.remove();
    this.hud?.remove();
    this.bodyGeo?.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).seagullWhisperer;
  }
}
