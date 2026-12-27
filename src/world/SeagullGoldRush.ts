/**
 * S758 Seagull Gold Rush - crumbs, coins, chaos.
 * Neon plaza (192, 132), hours 11:00-17:00. A hold-to-start offer
 * opens a 240 s rush: 5 coin drops in order, each blipped. Hold to work 1 s to scoop
 * a coin before a beach ped (at most 4) walks over and steals it. Each scoop pays
 * PAY.petty (shiny coins, 20%, pay double); 40% of drops draw a swooping seagull -
 * hold to work 1 s to shoo it or lose the drop. Scoop all 5 to bank PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { terrainHeight } from './Layout';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 192, CZ = 132; // neon plaza, 55 x 55 m around x 205, z 123
const POST_X = 192, POST_Z = 128; // bronze gull statue, idle offer spot
const NEAR = 600;
const OPEN_H = 11, CLOSE_H = 17;
const RUSH_LEN = 240, DROPS = 5;
const GOLD = 0xffd23f, SHINY = 0x6ae8ff;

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

interface Drop { x: number; z: number; shiny: boolean; swoop: boolean }
interface GullPed { model: CharacterModel; hx: number; hz: number; x: number; z: number; phase: number }

export class SeagullGoldRush implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // deck, rails, bowls, crumbs, lamps: rush only
  private disposed = false;
  private active = false;
  private visible = false;
  private timeLeft = 0;
  private dropIdx = 0;
  private scooped = 0;
  private drops: Drop[] = [];
  private curShiny = false;
  private thief = -1;
  private thiefGrace = 0;
  private swoopState: 'none' | 'circle' | 'dive' = 'none';
  private swoopT = 0;
  private best = 0;
  private peds: GullPed[] = [];
  private ring!: InstHandle;
  private coins!: InstBatch;
  private dummy = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private coinBatch: ReturnType<typeof inst.batch> | null = null;
  private coinGlint: THREE.Mesh | null = null;
  private gull!: THREE.Group;
  private gullBody!: THREE.Mesh;
  private wingL!: THREE.Mesh; private wingR!: THREE.Mesh;
  private prevH = -1;

  constructor(private game: Game) {
    (game as any).seagullGoldRush = this;
    this.group.name = 'seagull-gold-rush';
    this.runGroup.name = 'gold-rush-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.buildStatic();
    this.buildStatue();
    this.buildGull();
    this.buildPeds();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: GOLD, owner: this.group });
    this.coins = inst.batch('orb', DROPS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.38, 0.38), color: GOLD });
    this.hideCoins();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-goldrush') ?? '{}').best) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRush(false, 'Busted'); });
  }

  private gy(x: number, z: number) { return terrainHeight(x, z); }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const y = this.gy(CX, CZ);
    parts.push(box(14, 0.22, 14, CX, y + 0.11, CZ, 0x9a7a52)); // boardwalk deck
    for (let i = -2; i <= 2; i++) {
      parts.push(box(14.4, 0.12, 0.5, CX, y + 0.27, CZ + i * 2.8, 0x6a4a2e));
      parts.push(box(0.5, 1.1, 0.5, CX + i * 3.4 - 1.7, y + 0.55, CZ - 7.2, 0x6a4a2e));
      parts.push(box(0.5, 1.1, 0.5, CX + i * 3.4 - 1.7, y + 0.55, CZ + 7.2, 0x6a4a2e));
    }
    parts.push(cyl(0.5, 0.55, 0.5, CX - 3, y + 0.25, CZ + 5.5, 0xffffff)); // crumb bowls
    parts.push(cyl(0.5, 0.55, 0.5, CX + 3.2, y + 0.25, CZ - 5.5, 0xffffff));
    parts.push(sph(0.28, CX - 3, y + 0.55, CZ + 5.5, 0xf2c230, 1.4, 0.5, 1.4)); // crumbs
    parts.push(sph(0.28, CX + 3.2, y + 0.55, CZ - 5.5, 0xf2c230, 1.4, 0.5, 1.4));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
    for (let i = 0; i < 6; i++) { // PropKit lamps around the deck, rush only
      const a = (i / 6) * Math.PI * 2;
      props.add(this.runGroup, 'lamp', { x: CX + Math.cos(a) * 8, z: CZ + Math.sin(a) * 8 });
    }
    props.add(this.runGroup, 'crates', { x: CX - 5.5, z: CZ + 4.5, rotY: 0.4, color: 0x3f9a4d });
    props.add(this.runGroup, 'crates', { x: CX + 5.5, z: CZ - 4.5, rotY: -0.3, color: 0xd86a2a });
    props.add(this.runGroup, 'stall', { x: CX - 6, z: CZ - 5.5, text: 'CRUMBS', color: 0xffd23f });
    // One sign stays and marks the start while idle.
    props.add(this.group, 'sign', { x: CX, z: CZ - 7.5, text: 'GOLD\nRUSH', color: 0x8a6d2a });
  }

  /** Bronze gull on a stone post (1.1 m), wings half open, gold coin in its beak; 30 brass coins trail to it; a live gull looks up. */
  private buildStatue() {
    const y = this.gy(POST_X, POST_Z);
    const BRONZE = 0x8a6a3a, STONE = 0x8a8578, GOLD = 0xd9a92e, WHITE = 0xf4f0e6, GREY = 0xb9bcc0;
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, yy: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, yy, z); parts.push(part(g, 0, 0, 0, 0, 0, 0, hex));
    };
    // round stone post + bronze gull, proud, facing -z (towards the ring/start)
    parts.push(cyl(0.28, 0.34, 0.18, POST_X, y + 0.09, POST_Z, STONE));
    parts.push(cyl(0.16, 0.22, 1.1, POST_X, y + 0.73, POST_Z, STONE));
    parts.push(cyl(0.24, 0.2, 0.14, POST_X, y + 1.32, POST_Z, STONE));
    const top = y + 1.39;
    parts.push(sph(0.2, POST_X, top + 0.12, POST_Z, BRONZE, 1, 0.85, 1.3)); // body
    parts.push(sph(0.11, POST_X, top + 0.3, POST_Z - 0.18, BRONZE)); // head, raised
    parts.push(cone(0.035, 0.28, POST_X, top + 0.3, POST_Z - 0.38, GOLD, Math.PI / 2)); // beak
    parts.push(cyl(0.05, 0.05, 0.05, POST_X, top + 0.3, POST_Z - 0.52, GOLD, 0)); // coin in beak
    put(new THREE.BoxGeometry(0.62, 0.03, 0.26), BRONZE, POST_X - 0.38, top + 0.22, POST_Z + 0.02, 0, 0, 0.5); // wing L half-open
    put(new THREE.BoxGeometry(0.62, 0.03, 0.26), BRONZE, POST_X + 0.38, top + 0.22, POST_Z + 0.02, 0, 0, -0.5); // wing R
    parts.push(sph(0.1, POST_X - 0.06, top + 0.32, POST_Z - 0.16, 0x1a1a1a, 1, 1, 1)); // eye
    parts.push(sph(0.1, POST_X + 0.06, top + 0.32, POST_Z - 0.16, 0x1a1a1a));
    // live gull standing 1.4 m away, head tilted up at the coin
    const gx = POST_X + 1.5, gz = POST_Z + 1.2, gy2 = this.gy(gx, gz);
    parts.push(sph(0.18, gx, gy2 + 0.28, gz, WHITE, 1, 0.85, 1.25));
    parts.push(sph(0.1, gx, gy2 + 0.44, gz - 0.16, WHITE));
    parts.push(cone(0.03, 0.2, gx, gy2 + 0.44, gz - 0.32, 0xe8a020, Math.PI / 2));
    parts.push(sph(0.07, gx - 0.02, gy2 + 0.52, gz - 0.18, GREY));
    parts.push(sph(0.07, gx + 0.02, gy2 + 0.52, gz - 0.18, GREY));
    parts.push(cyl(0.015, 0.015, 0.2, gx, gy2 + 0.08, gz + 0.05, 0xe8a020));
    parts.push(cyl(0.015, 0.015, 0.2, gx, gy2 + 0.08, gz - 0.05, 0xe8a020));
    parts.push(box(0.3, 0.03, 0.16, gx - 0.2, gy2 + 0.3, gz + 0.02, WHITE, 0.4));
    parts.push(box(0.3, 0.03, 0.16, gx + 0.2, gy2 + 0.3, gz + 0.02, WHITE, -0.4));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'gold-rush-gull-statue';
      this.group.add(mesh);
    }
    // 30 brass coins set flat into the paving, trailing from the start ring to the post
    this.coinBatch = inst.batch('box', 30, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.03, 0.28), color: 0xb8924e });
    for (let i = 0; i < 30; i++) {
      const t = i / 29;
      this.dummy.makeTranslation(POST_X + Math.sin(t * 9) * 0.9, this.gy(POST_X, CZ) + 0.03, CZ - 0.5 - t * (CZ - POST_Z - 0.5));
      this.coinBatch.setMatrixAt(i, this.dummy);
    }
    this.coinBatch.instanceMatrix.needsUpdate = true;
    // small warm glint on the beak coin at night (one mesh)
    this.coinGlint = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mats.uniqueBasic({ color: 0xffd98a }));
    this.coinGlint.position.set(POST_X, top + 0.3, POST_Z - 0.52); this.coinGlint.castShadow = false;
    this.group.add(this.coinGlint);
  }

  private buildGull() {
    const parts = [
      sph(0.42, 0, 0, 0, 0xf4f0e6, 1, 0.8, 1.35),
      sph(0.24, 0, 0.22, 0.5, 0xf4f0e6),
      cone(0.09, 0.4, 0, 0.2, 0.85, 0xe8a020, Math.PI / 2),
      sph(0.05, 0.14, 0.3, 0.52, 0x222222), sph(0.05, -0.14, 0.3, 0.52, 0x222222),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.gullBody = new THREE.Mesh(geo ?? new THREE.BoxGeometry(0.5, 0.4, 1), mats.std({ vertexColors: true, roughness: 0.8 }));
    this.gullBody.castShadow = false;
    const wingGeo = new THREE.BoxGeometry(1.15, 0.05, 0.45);
    const wingMat = mats.std({ color: 0xe8e2d2, roughness: 0.8, side: THREE.DoubleSide });
    this.wingL = new THREE.Mesh(wingGeo, wingMat); this.wingL.position.set(0.65, 0.12, -0.05); this.wingL.castShadow = false;
    this.wingR = new THREE.Mesh(wingGeo, wingMat); this.wingR.position.set(-0.65, 0.12, -0.05); this.wingR.castShadow = false;
    this.gull = new THREE.Group(); this.gull.name = 'gold-rush-gull'; this.gull.visible = false;
    this.gull.add(this.gullBody, this.wingL, this.wingR);
    this.group.add(this.gull);
  }

  private buildPeds() {
    const spots: [number, number][] = [[CX - 8, CZ - 8], [CX + 8, CZ + 8], [CX + 8, CZ - 8], [CX - 8, CZ + 8]];
    for (let i = 0; i < spots.length; i++) {
      const [hx, hz] = spots[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.25 + i * 0.13));
      m.object.position.set(hx, this.gy(hx, hz), hz);
      m.object.rotation.y = i * 1.3;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, hx, hz, x: hx, z: hz, phase: i * 1.7 });
    }
  }

  private hideCoins() {
    for (let i = 0; i < DROPS; i++) { this.dummy.makeTranslation(CX, -50, CZ); this.coins.setMatrixAt(i, this.dummy); }
  }

  private showCoin(x: number, z: number, shiny: boolean) {
    this.dummy.makeTranslation(x, this.gy(x, z) + 0.55 + Math.sin(this.game.time * 3) * 0.08, z);
    this.coins.setMatrixAt(0, this.dummy);
    this.coins.setColorAt(0, this.tmpC.set(shiny ? SHINY : GOLD));
    for (let i = 1; i < DROPS; i++) { this.dummy.makeTranslation(CX, -50, CZ); this.coins.setMatrixAt(i, this.dummy); }
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private startRush() {
    if (this.active || this.game.dead || this.game.player.vehicle || !this.inHours()) return;
    this.active = true; this.timeLeft = RUSH_LEN; this.dropIdx = 0; this.scooped = 0;
    this.drops = [];
    for (let i = 0; i < DROPS; i++) {
      const a = (i / DROPS) * Math.PI * 2 + 0.4, r = 16 + (i % 3) * 7;
      this.drops.push({ x: Math.min(216, Math.max(184, CX + Math.cos(a) * r)), z: Math.min(142, Math.max(106, CZ + Math.sin(a) * r)), shiny: Math.random() < 0.2, swoop: Math.random() < 0.4 });
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-gold-rush', text: 'Gold rush: scoop 5 coins' });
    if (this.game.feature('Seagulls')) this.game.hud.toast('GOLD RUSH', 'The gulls are hungry - scoop 5 coins');
    else this.game.hud.toast('GOLD RUSH', 'Scoop 5 coins before the gulls steal them');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.nextDrop();
  }

  private nextDrop() {
    this.thief = -1; this.swoopState = 'none'; this.swoopT = 0; this.thiefGrace = 4;
    if (this.dropIdx >= this.drops.length) { this.endRush(this.scooped >= DROPS, 'All drops resolved'); return; }
    const d = this.drops[this.dropIdx];
    this.curShiny = d.shiny;
    if (d.swoop) { this.swoopState = 'circle'; this.swoopT = 3.5; this.gull.visible = true; }
    else this.gull.visible = false;
    this.showCoin(d.x, d.z, d.shiny);
  }

  private scoop() {
    if (!this.active) return;
    const d = this.drops[this.dropIdx]; if (!d) return;
    const pay = this.curShiny ? PAY.petty * 2 : PAY.petty;
    this.scooped++;
    this.game.bus.emit('cash', { amount: pay, reason: this.curShiny ? 'shiny gold rush coin' : 'gold rush coin' });
    this.game.hud.toast(this.curShiny ? 'SHINY COIN!' : 'COIN SCOOPED', `${this.scooped}/${DROPS} - +${pay} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.35, position: this.game.player.position.clone() });
    this.dropIdx++;
    if (this.scooped > this.best) { this.best = this.scooped; try { localStorage.setItem('havocbay-goldrush', JSON.stringify({ best: this.scooped })); } catch { /* private */ } }
    this.nextDrop();
  }

  private loseDrop(reason: string) {
    if (!this.active) return;
    const d = this.drops[this.dropIdx];
    this.game.hud.toast('COIN STOLEN', `${reason} - drop ${this.dropIdx + 1} lost`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35 });
    if (d && this.swoopState !== 'none') { /* gull keeps the coin */ }
    this.gull.visible = false;
    this.dropIdx++;
    this.nextDrop();
  }

  private shoo() {
    if (!this.active || this.swoopState === 'none') return;
    this.swoopState = 'none'; this.gull.visible = false;
    this.game.hud.toast('GULL SHOOED', 'The coin is yours - scoop it');
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.3, position: this.game.player.position.clone() });
    // thief keeps hunting; scoop offer is live again
  }

  private endRush(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.gull.visible = false; this.hideCoins();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'seagull-gold-rush' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gold rush complete' });
      this.game.hud.toast('GOLD RUSH COMPLETE', `All 5 coins - bonus +${PAY.gig} dollars`);
    } else this.game.hud.toast('RUSH OVER', `${why} - ${this.scooped}/${DROPS} scooped`);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.visible = camD2 < NEAR * NEAR;
    this.group.visible = this.visible;
    this.runGroup.visible = this.active;
    if (!this.visible) { this.setHud(''); return; }
    if (this.coinGlint) { // warm glint at night, only while the camera is near
      const night = this.game.gfx.timeOfDay < 6 || this.game.gfx.timeOfDay >= 19;
      const s = night ? 0.7 + Math.sin(this.game.time * 2.4) * 0.35 : 0.001;
      this.coinGlint.scale.setScalar(s);
    }
    const p = this.game.player.position;
    const canAct = !this.game.dead && !this.game.player.vehicle;
    const h = this.game.gfx.timeOfDay;
    if (h < this.prevH - 12) { /* clock jumped back: not a new day */ }
    this.prevH = h;

    if (!this.active) {
      this.ring.setVisible(false); // ring is run only; the statue + sign mark the start
      this.blip.x = POST_X; this.blip.z = POST_Z; this.blip.color = '#ffd23f'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      if (canAct && (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 < 36) {
        if (this.inHours()) {
          (this.game as any).interact?.offer({ id: 'gold-rush-start', x: POST_X, y: 1, z: POST_Z, r: 6, priority: 4,
            label: `Start gold rush - 5 coins, finish pays ${PAY.gig} dollars`, act: () => this.startRush() });
        } else {
          (this.game as any).interact?.offer({ id: 'gold-rush-closed', x: POST_X, y: 1, z: POST_Z, r: 6, priority: 3,
            label: 'Gold rush is 11:00-17:00', act: () => this.game.hud.toast('CLOSED', 'Gold rush runs 11:00-17:00') });
        }
      }
      this.setHud(this.inHours() ? '' : 'Gold rush runs 11:00-17:00');
      if (camD2 < 14400) for (const ped of this.peds) this.wanderPed(ped, dt);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRush(false, 'Time up'); return; }
    const d = this.drops[this.dropIdx];
    if (!d) { this.endRush(this.scooped >= DROPS, 'Done'); return; }

    this.blip.x = d.x; this.blip.z = d.z; this.blip.color = this.curShiny ? '#6ae8ff' : '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(d.x, this.gy(d.x, d.z) + 0.06, d.z, 2 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(this.curShiny ? SHINY : GOLD); this.ring.setVisible(true);
    this.showCoin(d.x, d.z, this.curShiny);

    // swooping seagull: circle, then dive on the coin
    if (this.swoopState === 'circle') {
      this.swoopT -= dt;
      const a = this.game.time * 2.2;
      this.gull.position.set(d.x + Math.cos(a) * 4.5, this.gy(d.x, d.z) + 6, d.z + Math.sin(a) * 4.5);
      this.gull.rotation.y = -a;
      const flap = Math.sin(this.game.time * 9) * 0.55;
      this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap;
      if (this.swoopT <= 0) { this.swoopState = 'dive'; this.swoopT = 4; }
    } else if (this.swoopState === 'dive') {
      this.swoopT -= dt;
      this.gull.position.set(d.x, this.gy(d.x, d.z) + 1.6 + Math.max(0, this.swoopT) * 0.8, d.z);
      this.gull.rotation.y = Math.sin(this.game.time * 3);
      const flap = Math.sin(this.game.time * 14) * 0.7;
      this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap;
      if (canAct && (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 16) {
        (this.game as any).interact?.offer({ id: 'gold-rush-shoo', x: d.x, y: 1.2, z: d.z, r: 4, priority: 9, hold: 1,
          label: `Shoo the seagull - hold to work - ${Math.ceil(this.swoopT)}s`, act: () => this.shoo() });
      }
      if (this.swoopT <= 0) this.loseDrop('Seagull snatched it');
      if (!this.active) return;
    }

    // thief ped: nearest beach ped heads for the coin after a grace period
    if (this.thief < 0 && this.thiefGrace > 0) {
      this.thiefGrace -= dt;
      if (this.thiefGrace <= 0) {
        let bestI = 0, bestD = Infinity;
        for (let i = 0; i < this.peds.length; i++) { const dd = (this.peds[i].x - d.x) ** 2 + (this.peds[i].z - d.z) ** 2; if (dd < bestD) { bestD = dd; bestI = i; } }
        this.thief = bestI;
        try { this.peds[bestI].model.play('run', 0.1); } catch { /* not ready */ }
      }
    }
    if (this.thief >= 0) {
      const ped = this.peds[this.thief];
      const dx = d.x - ped.x, dz = d.z - ped.z, dist = Math.hypot(dx, dz);
      if (dist > 1.1) {
        const step = Math.min(dist, 2.1 * dt);
        ped.x += (dx / dist) * step; ped.z += (dz / dist) * step;
        ped.model.object.position.set(ped.x, this.gy(ped.x, ped.z), ped.z);
        ped.model.object.rotation.y = Math.atan2(dx, dz);
        if (camD2 < 14400) { try { ped.model.update(dt); } catch { /* not ready */ } }
      } else { this.loseDrop('A beach ped grabbed it'); return; }
    }

    if (canAct && this.swoopState === 'none' && (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({ id: 'gold-rush-scoop', x: d.x, y: 1, z: d.z, r: 3.5, priority: 6, hold: 1,
        label: `Scoop coin ${this.dropIdx + 1}/${DROPS} - hold to work - +${this.curShiny ? PAY.petty * 2 : PAY.petty} dollars`, act: () => this.scoop() });
    }

    if (camD2 < 14400) for (let i = 0; i < this.peds.length; i++) if (i !== this.thief) this.wanderPed(this.peds[i], dt);

    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`COIN ${this.dropIdx + 1}/${DROPS} - SCOOPED ${this.scooped} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - d.x, p.z - d.z))}m${this.curShiny ? ' - SHINY DOUBLE' : ''}`);
  }

  private wanderPed(ped: GullPed, dt: number) {
    ped.phase += dt * 0.35;
    const tx = ped.hx + Math.cos(ped.phase) * 3, tz = ped.hz + Math.sin(ped.phase * 1.3) * 3;
    const dx = tx - ped.x, dz = tz - ped.z, dist = Math.hypot(dx, dz);
    if (dist > 0.3) {
      const step = Math.min(dist, 1.1 * dt);
      ped.x += (dx / dist) * step; ped.z += (dz / dist) * step;
      ped.model.object.position.set(ped.x, this.gy(ped.x, ped.z), ped.z);
      ped.model.object.rotation.y = Math.atan2(dx, dz);
      try { ped.model.update(dt); } catch { /* not ready */ }
    }
  }

  busy() { return this.active; }

  debug() { return { active: this.active, visible: this.visible, scooped: this.scooped, drop: this.dropIdx + 1, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), inHours: this.inHours() }; }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.coins.dispose(); this.coinBatch?.dispose(); } catch { /* gone */ }
    for (const ped of this.peds) { try { this.group.remove(ped.model.object); } catch { /* gone */ } }
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).seagullGoldRush;
  }
}
