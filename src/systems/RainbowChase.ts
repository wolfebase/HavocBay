/**
 * S1184 - Rainbow Chase: run the rainbow, catch the pot.
 * 10:00-18:00 at the beach (fallback 164,540; rain preferred via game.weather,
 * else a local rain timer). An on-foot interact offer starts a 4-minute chase
 * of a drifting rainbow arc: follow the blipped arc end and collect 4
 * raindrops in order (hold 1 s each, PAY.petty, double if the drop is taken
 * under 40 s into the chase). The arc fades every 25 s - collecting mid-fade
 * costs 10 s of chase time. A beach ped with an umbrella snatches 10 s if
 * caught within 3 m (cooldown 15 s). All 4 drops unlock the pot at the arc
 * end for PAY.big. One merged arc kit, one inst drop batch, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = 540;
const OPEN_H = 10, CLOSE_H = 18, NEAR = 350;
const ROUND_T = 240, DROPS = 4, HOLD_T = 1, FADE_EVERY = 25, FADE_LEN = 4;
const ARC_R = 30, ARC_Z = 20;
const BANDS = [0xff3b30, 0xff9500, 0xffe600, 0x34d17b, 0x2f9dff, 0xb04dff] as const;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class RainbowChase implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private arcGroup = new THREE.Group();
  private arcMat = mats.uniqueBasic({ vertexColors: true, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  private potMat = mats.unique({ color: 0xc9a227, roughness: 0.35, metalness: 0.85, emissive: 0xaa7700, emissiveIntensity: 0.35 });
  private drops!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private ped!: CharacterModel;
  private umbrella!: THREE.Group;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private collected = 0;
  private left = 0;
  private elapsed = 0;
  private chases = 0;
  private fading = false;
  private fadeCd = 0;
  private hzAcc = 0;
  private rainLocal = false;
  private rainTimer = 90;
  private cx = CX; private cz = CZ;
  private pedX = CX + 6; private pedZ = CZ + 8; private pedYaw = 0; private pedCd = 0;
  private potGot = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).rainbowChase = this;
    this.group.name = 'rainbow-chase';
    this.arcGroup.name = 'rainbow-arc';
    this.arcGroup.visible = false; // arc, pot and drops are run only
    this.group.add(this.arcGroup);
    game.gfx.scene.add(this.group);
    this.buildArc();
    this.buildStartKit();
    this.drops = inst.batch('orb', DROPS, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffd23f, owner: this.group });
    this.beam.setVisible(false);
    this.ped = new CharacterModel(MODELS.woman);
    this.ped.applyLook(randomLook('beach', true, () => 0.31));
    this.ped.object.name = 'rainbow-umbrella-ped';
    this.ped.object.position.set(this.pedX, 0, this.pedZ);
    this.ped.whenReady.then(() => this.ped.play('walk', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.umbrella = new THREE.Group();
    this.umbrella.position.set(0.45, 1.55, 0);
    const umParts: THREE.BufferGeometry[] = [
      paint(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 6).translate(0, -0.55, 0), 0x6b4a2e),
      paint(new THREE.ConeGeometry(0.85, 0.55, 10).translate(0, 0.15, 0), 0xff5a8a),
      paint(new THREE.SphereGeometry(0.09, 8, 6).translate(0, 0.5, 0), 0xffd23f),
    ];
    const umGeo = mergeGeometries(umParts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    umParts.forEach((g) => g.dispose());
    if (umGeo) {
      const umMesh = new THREE.Mesh(umGeo, mats.std({ vertexColors: true, roughness: 0.7 }));
      umMesh.castShadow = false;
      this.umbrella.add(umMesh);
    }
    this.ped.object.add(this.umbrella);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-chase'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rainbow-chase', name: 'RAINBOW', glyph: 'R', bg: '#7a4ad1',
        rows: () => [
          { t: 'Rainbow Chase', s: this.active ? `Drop ${this.idx + 1}/${DROPS} - ${Math.ceil(this.left)}s left` : this.open() ? `4 drops, pot pays ${PAY.big} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start the chase', s: this.active ? 'Chase live' : `Finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    if (w?.name === 'rain' || w?.name === 'storm') return true;
    return this.rainLocal;
  }

  private arcCentre(t: number) {
    this.cx = CX + Math.sin(t * 0.07) * 48;
    this.cz = CZ + Math.cos(t * 0.05) * 30;
  }

  private dropPos(i: number, out: { x: number; z: number }) {
    const a = Math.PI * (0.18 + 0.64 * (i / Math.max(1, DROPS - 1)));
    out.x = this.cx + Math.cos(a) * ARC_R;
    out.z = this.cz + Math.sin(a) * ARC_Z;
  }

  private buildArc() {
    const parts: THREE.BufferGeometry[] = [];
    for (let b = 0; b < BANDS.length; b++) {
      const g = new THREE.TorusGeometry(ARC_R - b * 1.05, 0.55, 8, 40, Math.PI);
      g.rotateZ(0); // torus lies in XY, arc from +X up over to -X: top half
      g.translate(0, 1.6, 0);
      parts.push(paint(g, BANDS[b]));
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.arcMat);
      mesh.name = 'rainbow-arc-kit';
      mesh.castShadow = false; mesh.frustumCulled = false; mesh.renderOrder = 6;
      this.arcGroup.add(mesh);
    }
    // Pot of gold at the east (+X) end of the arc, in arc-local space.
    const potParts: THREE.BufferGeometry[] = [
      paint(new THREE.CylinderGeometry(0.9, 0.65, 1.3, 12).translate(ARC_R, 0.65, 0), 0xb8860b),
      paint(new THREE.CylinderGeometry(1.0, 1.0, 0.22, 12).translate(ARC_R, 1.4, 0), 0xd4af37),
      paint(new THREE.SphereGeometry(0.35, 8, 6).translate(ARC_R - 0.4, 1.65, 0.3), 0xffe600),
      paint(new THREE.SphereGeometry(0.28, 8, 6).translate(ARC_R + 0.35, 1.6, -0.25), 0xffd23f),
      paint(new THREE.SphereGeometry(0.24, 8, 6).translate(ARC_R, 1.62, 0.45), 0xfff09a),
    ];
    const potGeo = mergeGeometries(potParts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    potParts.forEach((g) => g.dispose());
    if (potGeo) {
      const pot = new THREE.Mesh(potGeo, this.potMat);
      pot.name = 'rainbow-pot';
      pot.castShadow = false;
      this.arcGroup.add(pot);
    }
  }

  private buildStartKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10) =>
      parts.push(paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex));
    box(CX - 2.2, 0.7, CZ + 4, 4.4, 1.4, 1.1, 0x2f7a9a);
    box(CX - 2.2, 1.5, CZ + 4, 4.7, 0.14, 1.3, 0x9adfff);
    cyl(CX, 1.5, CZ - 3, 0.09, 3, 0x6b4a2e, 6);
    cyl(CX + 2, 1.5, CZ - 3, 0.09, 3, 0x6b4a2e, 6);
    box(CX + 1, 3.1, CZ - 3, 4.2, 1.1, 0.14, 0x7a4ad1);
    box(CX + 1, 3.1, CZ - 3, 3.4, 0.55, 0.06, 0xffe600);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'rainbow-chase-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('RAINBOW CHASE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('RAINBOW CHASE', 'Go to the rainbow beacon first'); return; }
    this.active = true; this.idx = 0; this.collected = 0; this.left = ROUND_T; this.elapsed = 0;
    this.fading = false; this.fadeCd = 0; this.hzAcc = 0; this.potGot = false; this.pedCd = 0;
    this.pedX = CX + 8; this.pedZ = CZ + 10;
    this.chases++;
    this.game.bus.emit('mission', { kind: 'start', id: 'rainbow-chase', text: 'Follow the rainbow, collect 4 drops, reach the pot' });
    this.game.hud.toast('RAINBOW CHASE!', `4 drops in 4 minutes - pot pays ${PAY.big} dollars${this.raining() ? ' - rain: bright arc' : ' - no rain: dim arc'}`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    try { (this.game as any).music?.setMood?.('cinematic'); } catch { /* optional */ }
  }

  private collect() {
    if (!this.active || this.idx >= DROPS) return;
    const fast = this.elapsed < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'rainbow drop collected' });
    this.game.hud.toast(`DROP ${this.collected + 1}/${DROPS}!`, `+${pay} dollars${fast ? ' - under 40 s: double pay' : ''}${this.fading ? ' - mid-fade: -10 s' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.fading) { this.left = Math.max(1, this.left - 10); this.game.hud.toast('ARC FADING!', 'Mid-fade collect cost 10 s'); }
    this.collected++; this.idx++;
    if (this.idx >= DROPS) this.game.hud.toast('ALL DROPS!', 'Run to the blipped pot at the arc end');
  }

  private grabPot() {
    if (!this.active || this.idx < DROPS || this.potGot) return;
    this.potGot = true;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'rainbow pot of gold' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'rainbow-chase', text: `Pot of gold - +${PAY.big} dollars` });
    this.game.hud.toast('POT OF GOLD!', `+${PAY.big} dollars - you ran the rainbow!`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.7);
    this.active = false; this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rainbow-chase', text: why });
      this.game.hud.toast('CHASE OVER', why);
    }
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private syncDrops() {
    const t = this.game.time;
    const cur = this.active ? this.idx : -1;
    for (let i = 0; i < DROPS; i++) {
      const d = { x: 0, z: 0 };
      this.dropPos(i, d);
      if (!this.active || i < this.collected) {
        this._m.makeScale(0.001, 0.001, 0.001);
        this.drops.setMatrixAt(i, this._m);
        continue;
      }
      const bob = Math.sin(t * 3 + i * 1.4) * 0.18;
      const s = i === cur ? 1.15 + Math.sin(t * 5) * 0.1 : 0.85;
      this._m.makeTranslation(d.x, 1.3 + bob, d.z).scale(new THREE.Vector3(s, s, s));
      this.drops.setMatrixAt(i, this._m);
      this._c.setHex(BANDS[i % BANDS.length]);
      this.drops.setColorAt(i, this._c);
    }
    this.drops.visible = this.active; // drops are run only
    this.drops.count = DROPS;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.arcCentre(this.game.time);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.visible = camD2 < (this.active ? 700 : NEAR) ** 2;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    // Local rain fallback only advances when real weather is absent.
    if (!(this.game as any).weather) {
      this.rainTimer -= dt;
      if (this.rainTimer <= 0) { this.rainLocal = !this.rainLocal; this.rainTimer = this.rainLocal ? 150 : 90; }
    }
    this.arcGroup.position.set(this.cx, 0, this.cz);
    this.arcGroup.visible = this.active; // arc and pot are run only
    // 1 Hz fade / rain checks
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (this.active) {
        const cyc = this.elapsed % FADE_EVERY;
        const nowFading = cyc >= FADE_EVERY - FADE_LEN;
        if (nowFading && !this.fading) this.game.hud.toast('ARC FADING!', 'Collecting now costs 10 s - run!');
        this.fading = nowFading;
        if (this.fading) this.fadeCd = Math.max(0, this.fadeCd - 1);
      }
    }
    const bright = this.raining() ? 0.95 : 0.55;
    const target = (this.active && this.fading) ? 0.18 : bright * (0.92 + Math.sin(this.game.time * 2) * 0.08);
    this.arcMat.opacity += (target - this.arcMat.opacity) * Math.min(1, dt * 4);
    this.potMat.emissiveIntensity = 0.3 + Math.sin(this.game.time * 4) * 0.2;
    this.syncDrops();
    const p = this.game.player.position;
    const inChase = this.active;

    // Umbrella ped: drifts in a small loop near the arc, fleeing after a catch.
    this.pedX += Math.sin(this.game.time * 0.35) * dt * 1.6;
    this.pedZ += Math.cos(this.game.time * 0.28) * dt * 1.6;
    this.pedX = Math.max(CX - 40, Math.min(CX + 55, this.pedX));
    this.pedZ = Math.max(CZ - 35, Math.min(CZ + 40, this.pedZ));
    this.ped.object.position.set(this.pedX, 0, this.pedZ);
    this.pedYaw += ((Math.sin(this.game.time * 0.35) > 0 ? 0.6 : -0.6) - this.pedYaw) * dt * 2;
    this.ped.object.rotation.y = this.pedYaw;
    try { this.ped.update(dt); } catch { /* model may not be ready */ }

    if (!inChase) {
      this.beam.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffd23f : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 60) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'rainbow-chase-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: this.open() ? `Run the rainbow - 4 drops, pot pays ${PAY.big} dollars` : `Rainbow Chase (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `RAINBOW CHASE - 4 drops, pot pays ${PAY.big} dollars${this.raining() ? ' (rain: bright arc)' : ' (no rain - arc still runs)'}${this.chases ? ` - chases ${this.chases}` : ''}`
        : `RAINBOW CHASE - closed (${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    this.elapsed += dt; this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on drop ${Math.min(DROPS, this.idx + 1)} of ${DROPS}`); return; }
    if (this.idx < DROPS) {
      const d = { x: 0, z: 0 };
      this.dropPos(this.idx, d);
      this.ring.set(d.x, 0.08, d.z, 3 + Math.sin(this.game.time * 4) * 0.35);
      this.ring.setColor(this.fading ? 0xff5a3a : BANDS[this.idx % BANDS.length]);
      this.ring.setVisible(true);
      this.beam.setTRS(d.x, 0, d.z, 1.5, 16, 1.5);
      this.beam.setColor(this.fading ? 0xff5a3a : 0xffd23f);
      this.beam.setVisible(true);
      this.blip.x = d.x; this.blip.z = d.z; this.blip.color = this.fading ? '#ff5a3a' : '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'rainbow-chase-drop', x: d.x, y: 1.4, z: d.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Collect drop ${this.idx + 1}/${DROPS} - hold to work, +${this.elapsed < 40 ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.collect(),
        });
      }
      const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
      this.setHud(`${this.fading ? 'FADE! ' : ''}DROP ${this.idx + 1}/${DROPS} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - d.x, p.z - d.z))}m${this.elapsed < 40 ? ' - DOUBLE PAY' : ''}`);
    } else {
      // Pot at the arc end (east end of the arc, in arc-local +X).
      const px = this.cx + ARC_R, pz = this.cz;
      this.ring.set(px, 0.08, pz, 4 + Math.sin(this.game.time * 4) * 0.4);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.beam.setTRS(px, 0, pz, 2, 18, 2); this.beam.setColor(0xffd23f); this.beam.setVisible(true);
      this.blip.x = px; this.blip.z = pz; this.blip.color = '#ffd23f'; this.blip.size = 12;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && (p.x - px) ** 2 + (p.z - pz) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'rainbow-chase-pot', x: px, y: 1.4, z: pz, r: 4.5, priority: 6, hold: HOLD_T,
          label: `Grab the pot - hold to work, +${PAY.big} dollars`,
          act: () => this.grabPot(),
        });
      }
      const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
      this.setHud(`POT OF GOLD - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - px, p.z - pz))}m`);
    }
    // Umbrella catch: within 3 m costs 10 s (cooldown 15 s), then she scampers off.
    if (this.pedCd > 0) this.pedCd -= dt;
    else if (Math.hypot(p.x - this.pedX, p.z - this.pedZ) < 3 && !this.game.player.vehicle) {
      this.pedCd = 15;
      this.left = Math.max(1, this.left - 10);
      this.pedX += 14; this.pedZ -= 8;
      this.game.hud.toast('UMBRELLA!', 'She caught you in the rain -10 s');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      if (this.left <= 0) { this.end(false, 'The umbrella ped stole your last 10 s'); return; }
    }
    void this._v;
  }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, collected: this.collected,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), elapsed: Math.round(this.elapsed * 10) / 10,
      fading: this.fading, raining: this.raining(), open: this.open(), chases: this.chases,
      x: Math.round(this.cx), z: Math.round(this.cz), potX: Math.round(this.cx + ARC_R), potZ: Math.round(this.cz),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.drops.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.arcMat.dispose(); this.potMat.dispose();
    this.umbrella.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ped.object.removeFromParent();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).rainbowChase;
  }
}
