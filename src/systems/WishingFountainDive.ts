/**
 * S1272 Wishing Fountain Dive - scoop the coins, skip the wish.
 * Fountain kit on the pavement west of street x = 0 at (-14, 48) (show spot
 * (-19, 2, 48)), 10:00-20:00, on foot: a 4-minute dive. Scoop 4
 * blipped coin rings in order, holding 1.5 s at each to dive and grab the
 * ring (PAY.petty each, double for a scoop under 40 s). A fountain jet
 * every 25 s: diving mid-jet costs 10 s. A fisher ped patrols the pool -
 * caught within 3 m costs 10 s and 25 heat. All 4 rings pay PAY.petty and
 * drain the fountain. WishingFountain owns no public pool/coin API (only a
 * debug() summary), so the dive kit is a local merged fountain from mats,
 * falling back to (-14, 48) on the pavement, clear of the x = 0 carriageway.
 * At rest only a WISH sign + one ring (scale 2.5) show; the fountain, water,
 * coin rings and jets are in `dyn`, visible only while a dive is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -14, CZ = 48; // pavement west of street x = 0, clear of the lanes
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1.5;
const PENALTY = 10;
const JET_PERIOD = 25;
const JET_LEN = 6;
const FAST_S = 40;
const CATCH_R = 3;
const CATCH_CD = 4;
const FISHER_SPEED = 2.2;
const COOLDOWN = 20;
const POOL_R = 2.2;

const RINGS: readonly (readonly [number, number])[] = [
  [CX - POOL_R, CZ - POOL_R], [CX + POOL_R, CZ - POOL_R], [CX + POOL_R, CZ + POOL_R], [CX - POOL_R, CZ + POOL_R],
];
const RING_NAMES = ['NORTH-WEST COIN', 'NORTH-EAST COIN', 'SOUTH-EAST COIN', 'SOUTH-WEST COIN'];
const FISH_WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX + 4.5, CZ], [CX, CZ + 5.5], [CX - 4.5, CZ], [CX, CZ - 5.5],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WishingFountainDive implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private waterMat: THREE.MeshStandardMaterial;
  private jetMat: THREE.MeshStandardMaterial;
  private fountainRing: InstHandle | null = null;
  private ringHandle: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private ringTime = 0;
  private cooldown = 0;
  private pollT = 0;
  private jetT = JET_PERIOD;
  private jetLeft = 0;
  private catchCd = 0;
  private fisherWp = 0;
  private fisherPause = 0;
  private disposed = false;
  private dives = 0;
  private drained = false;
  private rings: THREE.Mesh[] = [];
  private water: THREE.Mesh | null = null;
  private jetColumn: THREE.Mesh | null = null;
  private fisher: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).wishingFountainDive = this;
    this.group.name = 'wishing-fountain-dive';
    this.dyn.name = 'wishing-fountain-dive-dyn';
    this.dyn.visible = false;
    this.waterMat = mats.unique({ color: 0x3fb9d8, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85, emissive: 0x1a5a70, emissiveIntensity: 0.4 });
    this.jetMat = mats.unique({ color: 0xbfe8ff, emissive: 0x7fd4ff, emissiveIntensity: 1.6, roughness: 0.3 });
    this.buildFountain();
    this.buildRings();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.fountainRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.ringHandle = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'You went down in the pool'); });
    try { this.dives = Number(JSON.parse(localStorage.getItem('havocbay-wishing-fountain-dive') ?? '{}').dives) || 0; } catch { /* first run */ }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'fountain-dive', name: 'FOUNTAIN DIVE', glyph: 'F', bg: '#1a6a8a',
        rows: () => [
          { t: 'Wishing Fountain Dive', s: this.state === 'active' ? `Ring ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : '10:00-20:00, scoop 4 coin rings', c: '#ffd23f' },
          { t: 'Start the dive', s: this.state === 'active' ? 'Dive live' : `Finish pays ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      ring: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), jetting: this.jetLeft > 0, drained: this.drained, dives: this.dives, x: CX, z: CZ,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }

  private buildFountain() {
    const stone = 0xcfc4ae, trim = 0xdccf9e, gold = 0xffc83a;
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(3.1, 3.3, 0.55, 28), CX, 0.28, CZ, stone),
      part(new THREE.TorusGeometry(3.0, 0.22, 8, 36), CX, 0.55, CZ, trim),
      part(new THREE.CylinderGeometry(0.55, 0.85, 1.7, 12), CX, 1.3, CZ, stone),
      part(new THREE.CylinderGeometry(1.7, 1.3, 0.28, 20), CX, 2.15, CZ, trim),
      part(new THREE.CylinderGeometry(0.3, 0.45, 1.0, 10), CX, 2.8, CZ, stone),
      part(new THREE.SphereGeometry(0.42, 12, 8), CX, 3.55, CZ, gold),
      part(new THREE.ConeGeometry(0.5, 0.5, 12), CX, 3.95, CZ, gold),
    ];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8), CX + Math.cos(a) * 1.45, 2.35, CZ + Math.sin(a) * 1.45, trim));
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(part(new THREE.BoxGeometry(0.28, 0.7, 0.28), CX + Math.cos(a) * 3.9, 0.35, CZ + Math.sin(a) * 3.9, 0x8a8378));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.14, 0.5), CX + Math.cos(a) * 3.9, 0.77, CZ + Math.sin(a) * 3.9, gold));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dyn.add(mesh); // run-only: dyn is hidden at rest
    }
    const waterGeo = new THREE.CircleGeometry(2.85, 28).rotateX(-Math.PI / 2);
    this.geos.push(waterGeo);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.position.set(CX, 0.42, CZ);
    this.water.castShadow = false;
    this.dyn.add(this.water); // run-only: dyn is hidden at rest
    const jetGeo = new THREE.CylinderGeometry(0.18, 0.35, 4.2, 10);
    this.geos.push(jetGeo);
    this.jetColumn = new THREE.Mesh(jetGeo, this.jetMat);
    this.jetColumn.position.set(CX, 2.4, CZ);
    this.jetColumn.visible = false;
    this.jetColumn.castShadow = false;
    this.dyn.add(this.jetColumn);
    // At rest: this WISH sign + the one ring on the group, facing the x = 0
    // street; no collider, so 2 m stays free to walk. Fountain stays in dyn.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'WISH', color: 0xffd23f });
  }

  private buildRings() {
    const geo = new THREE.TorusGeometry(0.55, 0.14, 8, 20);
    this.geos.push(geo);
    for (let i = 0; i < RINGS.length; i++) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffc83a, roughness: 0.3, metalness: 0.9 }));
      mesh.position.set(RINGS[i][0], 0.7, RINGS[i][1]);
      mesh.rotation.x = Math.PI / 2;
      mesh.castShadow = false;
      this.rings.push(mesh);
      this.dyn.add(mesh);
    }
  }

  private ensureFisher() {
    if (this.fisher) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.4));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    m.object.position.set(FISH_WAYPOINTS[0][0], 0, FISH_WAYPOINTS[0][1]);
    m.object.visible = false;
    this.dyn.add(m.object);
    this.fisher = m;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('FOUNTAIN CLOSED', 'The dive runs 10:00-20:00'); return; }
    this.ensureFisher();
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION; this.ringTime = 0;
    this.jetT = JET_PERIOD; this.jetLeft = 0; this.catchCd = 0; this.pollT = 0; this.fisherPause = 0;
    this.fisherWp = 0;
    for (const r of this.rings) r.visible = true;
    if (this.fisher) { this.fisher.object.visible = true; this.fisher.object.position.set(FISH_WAYPOINTS[0][0], 0, FISH_WAYPOINTS[0][1]); }
    this.dyn.visible = true;
    this.markRing();
    this.game.bus.emit('mission', { kind: 'start', id: 'wishing-fountain-dive', text: 'Scoop 4 coin rings - skip the wish' });
    let where = 'the dive pool';
    try { const d = (this.game as any).wishingFountain?.debug?.(); if (d && typeof d.x === 'number') where = `the wishing fountain (${Math.round(d.x)}, ${Math.round(d.z)})`; } catch { /* optional */ }
    this.game.hud.toast('DIVE LIVE', `Scoop 4 rings in ${DURATION / 60} minutes near ${where} - finish pays ${PAY.petty} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private markRing() {
    if (this.idx >= RINGS.length) { this.ringHandle?.setVisible(false); return; }
    const [x, z] = RINGS[this.idx];
    this.ringHandle?.set(x, 0.06, z, 2.4);
    this.ringHandle?.setColor(this.jetLeft > 0 ? 0xff3d3d : 0xffd23f);
    this.ringHandle?.setVisible(true);
    this.blip.x = x; this.blip.z = z;
    this.blip.color = this.jetLeft > 0 ? '#ff5a3a' : '#ffd23f';
    this.blip.size = 9;
  }

  private scoop() {
    if (this.state !== 'active' || this.idx >= RINGS.length) return;
    const ring = this.rings[this.idx];
    if (ring) ring.visible = false;
    const fast = this.ringTime < FAST_S;
    const pay = fast ? PAY.petty * 1.5 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `coin ring ${RING_NAMES[this.idx]} scooped` });
    try { (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(RINGS[this.idx][0], 0.8, RINGS[this.idx][1]), { count: 20, intensity: 1.3, color: 0xffd23a }); } catch { /* fx optional */ }
    if (this.jetLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`RING ${this.idx + 1}/4 SCOOPED`, `+${pay} dollars${fast ? ' (fast - double!)' : ''} - mid-jet: -${PENALTY} seconds`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    } else {
      this.game.hud.toast(`RING ${this.idx + 1}/4 SCOOPED`, `+${pay} dollars${fast ? ' (under 40 s - double!)' : ''} - ${RING_NAMES[this.idx]} in hand`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    }
    this.idx++;
    this.ringTime = 0;
    if (this.idx >= RINGS.length) { this.finish(true); return; }
    this.markRing();
    if (this.timeLeft <= 0) this.finish(false, 'Out of time - the coins sank');
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle'; this.jetLeft = 0;
    if (this.jetColumn) this.jetColumn.visible = false;
    if (ok) {
      this.dives++;
      try { localStorage.setItem('havocbay-wishing-fountain-dive', JSON.stringify({ dives: this.dives })); } catch { /* private mode */ }
      this.drained = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wishing fountain dive complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wishing-fountain-dive' });
      this.game.hud.toast('FOUNTAIN DRAINED!', `All 4 rings scooped - dive bonus +${PAY.petty} dollars, no wish needed`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wishing-fountain-dive' });
      this.game.hud.toast('DIVE OVER', why || 'Out of time - the coins sank');
    }
    for (const r of this.rings) r.visible = false;
    if (this.fisher) this.fisher.object.visible = false;
    this.dyn.visible = false;
    this.ringHandle?.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateFisher(dt: number) {
    if (!this.fisher || this.state !== 'active') return;
    const o = this.fisher.object;
    o.visible = true;
    if (this.fisherPause > 0) {
      this.fisherPause -= dt;
      try { this.fisher.play('idle', 0.1); this.fisher.update(dt); } catch { /* not ready */ }
      return;
    }
    const [tx, tz] = FISH_WAYPOINTS[this.fisherWp];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.1) {
      this.fisherPause = 3;
      this.fisherWp = (this.fisherWp + 1) % FISH_WAYPOINTS.length;
      return;
    }
    const sp = Math.min(dist, FISHER_SPEED * dt);
    o.position.x += (dx / dist) * sp;
    o.position.z += (dz / dist) * sp;
    o.rotation.y = Math.atan2(dx, dz);
    try { this.fisher.play('walk', 0.1); this.fisher.update(dt); } catch { /* not ready */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    const pp = this.game.player.position;
    this.group.visible = near || this.state === 'active'; // rest: sign + ring only
    this.dyn.visible = this.state === 'active'; // fountain / water / jets / rings: run only
    const wantOpacity = this.drained && this.cooldown > 0 ? 0.3 : 0.85;
    if (Math.abs(this.waterMat.opacity - wantOpacity) > 0.01) this.waterMat.opacity += (wantOpacity - this.waterMat.opacity) * Math.min(1, dt * 2);
    if (this.drained && this.cooldown <= 0 && this.state === 'idle') this.drained = false;
    if (!near && this.state !== 'active') { this.setHud(''); return; }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.state === 'active') this.finish(false, 'You went down in the pool');
      this.setHud('');
      return;
    }

    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.ringTime += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the coins sank'); return; }
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        if (this.jetLeft > 0) {
          this.jetLeft -= 1;
          if (this.jetLeft <= 0) { this.jetT = JET_PERIOD; if (this.jetColumn) this.jetColumn.visible = false; this.markRing(); }
        } else {
          this.jetT -= 1;
          if (this.jetT <= 0) {
            this.jetLeft = JET_LEN;
            if (this.jetColumn) this.jetColumn.visible = true;
            this.game.hud.toast('FOUNTAIN JET!', `A jet is bursting - diving now costs ${PENALTY} s`);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
            this.markRing();
          }
        }
        if (this.catchCd <= 0 && this.fisher) {
          const o = this.fisher.object;
          if (Math.hypot(p.position.x - o.position.x, p.position.z - o.position.z) < CATCH_R) {
            this.catchCd = CATCH_CD;
            this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
            try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ }
            this.game.hud.toast('FISHER CAUGHT YOU', `Spotted at the pool - -${PENALTY} seconds, +25 heat`);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
            if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the coins sank'); return; }
          }
        }
      }
      if (this.jetColumn && this.jetLeft > 0) this.jetColumn.scale.set(1, 1 + Math.sin(this.game.time * 18) * 0.08, 1);
      if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 130 * 130) {
        this.updateFisher(dt);
        const cur = this.rings[this.idx];
        if (cur && cur.visible) { cur.rotation.z += dt * 0.9; cur.position.y = 0.7 + Math.sin(this.game.time * 3) * 0.12; }
      }
      const secs = Math.ceil(this.timeLeft);
      const fastPay = this.ringTime < FAST_S ? PAY.petty * 1.5 : PAY.petty;
      this.setHud(`RING ${Math.min(this.idx + 1, 4)}/4 - ${RING_NAMES[this.idx] ?? ''} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - hold ${HOLD_S} s to dive${this.jetLeft > 0 ? ' - JET!' : this.ringTime < FAST_S ? ` - fast scoop pays ${fastPay} dollars` : ''}`);
      const inter = (this.game as any).interact;
      if (inter && !p.vehicle && this.idx < RINGS.length) {
        const [x, z] = RINGS[this.idx];
        if (Math.hypot(p.position.x - x, p.position.z - z) < 3.5) {
          inter.offer({
            id: 'wishing-fountain-dive-scoop', x, y: 1.2, z, r: 3.5, priority: 9, hold: HOLD_S,
            label: `Dive for ring ${this.idx + 1}/4 - ${RING_NAMES[this.idx]} - hold to dive, +${fastPay} dollars${this.jetLeft > 0 ? ' (JET - costs 10 s!)' : ''}`,
            act: () => this.scoop(),
          });
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }

    if (near) {
      this.fountainRing?.setVisible(true); // fixed scale 2.5, set once in the constructor
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.hoursOpen() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
    } else {
      this.fountainRing?.setVisible(false);
    }
    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `FOUNTAIN DIVE - next dive in ${Math.ceil(this.cooldown)}s${this.dives ? ` - dives: ${this.dives}` : ''}` : `FOUNTAIN DIVE - 4 rings, each ${PAY.petty} dollars (double under 40 s), finish ${PAY.petty} dollars`)
      : 'FOUNTAIN DIVE - open 10:00-20:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
      inter.offer({
        id: 'wishing-fountain-dive-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
        label: this.hoursOpen()
          ? (this.cooldown > 0 ? `Fountain dive - next dive in ${Math.ceil(this.cooldown)}s` : `Dive for 4 coin rings - finish ${PAY.petty} dollars`)
          : 'Fountain dive - open 10:00-20:00',
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.fountainRing?.remove(); this.fountainRing = null;
    this.ringHandle?.remove(); this.ringHandle = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.waterMat.dispose(); this.jetMat.dispose();
    this.rings.length = 0;
    this.fisher = null;
    delete (this.game as any).wishingFountainDive;
  }
}
