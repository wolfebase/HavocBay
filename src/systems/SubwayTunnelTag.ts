import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = 164;
const ENTRY_X = -124, ENTRY_Z = 152;
const FAR = 350;
const RUN_TIME = 240;
const HOLD_S = 1.5;
const TRAIN_CYCLE = 30;
const TRAIN_DUR = 6;
const WALLS: { x: number; z: number; color: number }[] = [
  { x: -152, z: 158.4, color: 0xff2d78 },
  { x: -128, z: 158.4, color: 0x22d8ff },
  { x: -104, z: 158.4, color: 0xffe23f },
  { x: -80, z: 158.4, color: 0x3dff7a },
];
const TAG_COLORS = [0xff2d78, 0x22d8ff, 0xffe23f, 0x3dff7a];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class SubwayTunnelTag implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private trainGroup = new THREE.Group();
  private wallMeshes: THREE.Mesh[] = [];
  private wallMats: THREE.MeshStandardMaterial[] = [];
  private entryRing: InstHandle;
  private targetRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private trainT = 0;
  private guard: CharacterModel | null = null;
  private guardX = -160;
  private guardDir = 1;
  private catchCd = 0;
  private taggedCount = 0;
  private best = 0;
  private subwaySeen = false;
  private pollT = 0;

  constructor(private game: Game) {
    (game as any).subwayTunnelTag = this;
    this.group.name = 'subway-tunnel-tag';
    this.set.name = 'subway-tunnel-tag-set';
    this.trainGroup.name = 'subway-tunnel-tag-train';
    this.trainGroup.visible = false;
    this.group.add(this.set);
    this.set.add(this.trainGroup);
    game.gfx.scene.add(this.group);
    this.buildTunnel();
    this.buildTrain();
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ringThin', { x: WALLS[0].x, y: 0.06, z: WALLS[0].z + 2, scale: 2.2, color: 0xff2d78, owner: this.set });
    this.targetRing.setVisible(false);
    try { const s = JSON.parse(localStorage.getItem('havocbay-subway-tunnel-tag') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - the tag run is over'); });
    this.set.visible = false;
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private buildTunnel() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 110, 0.2, 14, CX, 0, CZ, 0x3a3f45); // floor slab
    box(parts, 110, 4.4, 0.6, CX, 2.2, CZ - 6, 0x565d66); // north wall
    box(parts, 110, 4.4, 0.6, CX, 2.2, CZ + 6, 0x42484f); // south wall
    box(parts, 110, 0.6, 14, CX, 4.6, CZ, 0x6b7280); // ceiling
    for (let i = 0; i < 11; i++) {
      const x = CX - 50 + i * 10;
      box(parts, 0.8, 4.4, 13.2, x, 2.2, CZ, 0x707a85); // arch ribs
      box(parts, 0.5, 0.5, 12, x, 4.15, CZ, 0xffd98a); // lamp strip
      box(parts, 0.7, 1.1, 0.7, x, 0.55, CZ + 3.2, 0x8a3324); // pillars south
      box(parts, 0.7, 1.1, 0.7, x, 0.55, CZ - 3.2, 0x8a3324); // pillars north
      if (i % 2 === 0) box(parts, 1.6, 2.6, 0.3, x + 2.5, 1.3, CZ + 5.7, 0x2e343c); // vent panels
    }
    // rails
    box(parts, 110, 0.12, 0.3, CX, 0.12, CZ - 1.2, 0x9aa3ad);
    box(parts, 110, 0.12, 0.3, CX, 0.12, CZ + 1.2, 0x9aa3ad);
    box(parts, 110, 0.1, 3.2, CX, 0.06, CZ, 0x23272c); // track bed
    // entry stair mouth at west end
    box(parts, 0.8, 4.4, 12, CX - 54, 2.2, CZ, 0x565d66);
    box(parts, 3, 0.3, 3, CX - 52, 0.15, CZ + 7, 0x7a4a22);
    box(parts, 3, 0.3, 3, CX - 52, 0.15, CZ - 7, 0x7a4a22);
    box(parts, 2.4, 1.6, 0.2, CX - 51.8, 1.3, CZ + 4.6, 0xffd23f); // neon sign board
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.set.add(mesh);
    }
    // 4 taggable walls (own materials so tagging can re-skin them)
    for (const w of WALLS) {
      const m = mats.unique({ color: 0x8b939b, roughness: 0.85, emissive: 0x000000 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.8, 0.3), m);
      mesh.position.set(w.x, 1.5, w.z);
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.set.add(mesh);
      this.wallMeshes.push(mesh);
      this.wallMats.push(m);
    }
  }

  private buildTrain() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 18, 2.6, 2.4, 0, 1.6, 0, 0xb8c2cc);
    box(parts, 18, 0.7, 2.5, 0, 3.2, 0, 0xffd23f);
    box(parts, 17.4, 1.6, 0.2, 0, 1.6, 1.25, 0x2b3238); // windows
    box(parts, 17.4, 1.6, 0.2, 0, 1.6, -1.25, 0x2b3238);
    box(parts, 0.3, 1.2, 1.4, 9.1, 1.4, 0, 0xffe9a8); // headlight
    box(parts, 0.3, 1.2, 1.4, -9.1, 1.4, 0, 0xff5544); // tail light
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.35 }));
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.trainGroup.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private startRun() {
    if (this.active || !this.hoursOpen()) return;
    this.set.visible = true;
    this.active = true; this.idx = 0; this.taggedCount = 0; this.timeLeft = RUN_TIME;
    this.trainT = TRAIN_CYCLE; this.catchCd = 0; this.guardX = -160; this.guardDir = 1;
    this.wallMats.forEach((m) => { m.color.set(0x8b939b); m.emissive.set(0x000000); });
    this.spawnGuard();
    this.targetRing.setVisible(true);
    this.targetRing.set(WALLS[0].x, 0.06, WALLS[0].z + 2, 2.2);
    this.targetRing.setColor(WALLS[0].color);
    this.game.bus.emit('mission', { kind: 'start', id: 'subway-tunnel-tag', text: 'Tag 4 tunnel walls before the clock runs out' });
    this.game.hud.toast('TUNNEL TAG', 'Tag 4 walls - dodge trains and the guard');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private spawnGuard() {
    if (this.guard) return;
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(this.guardX, 0, CZ);
    m.whenReady.then(() => { if (!this.disposed && this.guard === m) m.play('walk', 0); }).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private removeGuard() {
    if (!this.guard) return;
    this.group.remove(this.guard.object);
    this.guard = null;
  }

  private tagWall() {
    if (!this.active) return;
    const w = WALLS[this.idx];
    const rumbling = this.trainT < TRAIN_DUR;
    if (rumbling) {
      this.timeLeft -= 10;
      this.game.hud.toast('TRAIN RUMBLE', 'Tagged mid-rumble - 10 seconds lost');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.wallMats[this.idx].color.set(TAG_COLORS[this.idx]);
    this.wallMats[this.idx].emissive.set(TAG_COLORS[this.idx]);
    this.wallMats[this.idx].emissiveIntensity = 0.85;
    this.game.bus.emit('cash', { amount: pay, reason: 'tunnel tag' });
    this.game.wanted.addHeat(18);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.taggedCount++;
    this.idx++;
    if (this.idx >= WALLS.length) { this.endRun(true, ''); return; }
    const next = WALLS[this.idx];
    this.targetRing.set(next.x, 0.06, next.z + 2, 2.2);
    this.targetRing.setColor(next.color);
    this.game.hud.toast(`WALL ${this.taggedCount}/4 TAGGED`, `+${pay} dollars${wanted ? ' (wanted bonus)' : ''}`);
  }

  private endRun(ok: boolean, reason: string) {
    if (!this.active && !ok) return;
    this.set.visible = false;
    this.active = false;
    this.trainGroup.visible = false;
    this.targetRing.setVisible(false);
    this.removeGuard();
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tunnel tag complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'subway-tunnel-tag' });
      this.game.hud.toast('RUN COMPLETE', `All 4 walls tagged - +${PAY.big} dollars`);
      if (this.best < 4) { this.best = 4; try { localStorage.setItem('havocbay-subway-tunnel-tag', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'subway-tunnel-tag' });
      if (reason) this.game.hud.toast('RUN FAILED', reason);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < FAR * FAR;
    this.group.visible = near;
    this.entryRing.setVisible(near && !this.active);
    if (!near) { this.setHud(''); return; }

    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      const s = (this.game as any).subway;
      this.subwaySeen = !!s || this.game.feature('Subway') !== undefined;
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.hoursOpen();
    const inter = (this.game as any).interact;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the tunnels go dark'); return; }
      const w = WALLS[this.idx];
      this.blip.x = w.x; this.blip.z = w.z;
      this.blip.color = '#' + w.color.toString(16).padStart(6, '0');
      this.game.frameBlips.push(this.blip);
      const wanted = this.game.wanted.level > 0;
      this.setHud(`TUNNEL TAG ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - TRAIN ${this.trainT > TRAIN_DUR ? Math.ceil(this.trainT - TRAIN_DUR) + 's' : 'RUMBLING!'}${wanted ? ' - wanted +25%' : ''}`);
      if (onFoot && inter && Math.hypot(p.x - w.x, p.z - (w.z + 2)) < 4) {
        inter.offer({
          id: 'subway-tunnel-tag-wall', x: w.x, y: 1, z: w.z + 2, r: 4, priority: 8, hold: HOLD_S,
          label: `Hold to tag wall ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.tagWall(),
        });
      }
      // train rumble cycle
      this.trainT += dt;
      const rumbling = this.trainT < TRAIN_DUR;
      if (rumbling) {
        this.trainGroup.visible = true;
        this.trainGroup.position.set(-190 + (this.trainT / TRAIN_DUR) * 150, 0, CZ);
      } else {
        this.trainGroup.visible = false;
        if (this.trainT >= TRAIN_CYCLE) { this.trainT = 0; this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg'); }
      }
      // guard patrol
      if (this.guard && dx * dx + dz * dz < 200 * 200) {
        this.guardX += this.guardDir * 3 * dt;
        if (this.guardX > -72) { this.guardX = -72; this.guardDir = -1; }
        if (this.guardX < -168) { this.guardX = -168; this.guardDir = 1; }
        this.guard.object.position.set(this.guardX, 0, CZ + 1);
        this.guard.object.rotation.y = this.guardDir > 0 ? Math.PI / 2 : -Math.PI / 2;
        this.guard.update(dt);
        this.catchCd -= dt;
        if (this.catchCd <= 0 && Math.hypot(p.x - this.guardX, p.z - (CZ + 1)) < 3) {
          this.timeLeft -= 10;
          this.catchCd = 3;
          this.game.hud.toast('CAUGHT BY THE GUARD', '10 seconds lost - run!');
          this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
          if (this.timeLeft <= 0) this.endRun(false, 'Caught with the clock gone');
        }
      }
      return;
    }

    // idle: entry offer on the sidewalk at ENTRY_X/ENTRY_Z, clear of the z = 164 lanes
    const entryDist = Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z);
    if (onFoot && open && inter && entryDist < 6) {
      inter.offer({
        id: 'subway-tunnel-tag-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 6, priority: 6, hold: 1,
        label: `Hold to tag the tunnel - ${PAY.big} dollars if all 4 walls done`,
        act: () => this.startRun(),
      });
      this.setHud(`TUNNEL TAG - 4 walls, 4 minutes${this.subwaySeen ? ' - station hall nearby' : ''}`);
    } else if (entryDist < 12) {
      this.setHud(open ? 'TUNNEL TAG - hold the prompt at the stair mouth' : 'TUNNEL TAG - open 18:00-02:00');
    } else {
      this.setHud('');
    }
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), tagged: this.taggedCount, best: this.best }; }

  dispose() {
    this.disposed = true;
    this.set.visible = false;
    this.active = false;
    this.removeGuard();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.wallMats) m.dispose();
    this.entryRing.remove();
    this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).subwayTunnelTag;
  }
}
