/**
 * S3571 - Taxi Dispatch, now a radio booth on the x = 82 kerb.
 * The radio is the fare: a fare only clears while the squawk is clear, so you
 * take the clear call, not the loud one. One offer at the glass booth starts a
 * 120-second shift. Hold 1 s to take a fare only while the squawk is clear for
 * PAY.petty; a busy squawk costs 10 s, and a missed fare raises no heat but
 * loses 10 s. Six clear fares bank the shift for PAY.job. Two real cabs wait on
 * the pavement west of the street and a dispatcher works the brass mic.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 69, CZ = 41; // pavement, 13 m west of street x = 82
const NEAR = 300;
const SHIFT_S = 120, FARE_WINDOW = 8, TARGET = 6, PENALTY = 10;
const CLEAR_S = 3.6, CYCLE_S = 6; // squawk: clear 3.6 s, busy 2.4 s

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
};

export class TaxiDispatch implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private lampMat = mats.unique({ color: 0x223311, emissive: 0x3cdc5a, emissiveIntensity: 1 });
  private ped: CharacterModel | null = null;
  private cabs: Vehicle[] = [];
  private shift: { left: number; taken: number; missed: number; fareLeft: number; nextIn: number } | null = null;
  private squawkT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).taxiDispatch = this;
    this.group.name = 'taxi-dispatch';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnCabs();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'taxi-dispatch', name: 'TAXI DISPATCH', glyph: 'T', bg: '#1f6b4a',
          rows: () => this.shift
            ? [{ t: `Dispatch ${this.shift.taken}/${TARGET} clear fares`, s: `${Math.ceil(this.shift.left)}s left - hold at the booth while the squawk is clear`, c: '#ffd23f' }]
            : [{ t: 'Taxi Dispatch', s: `120s shift - 6 clear fares pay ${PAY.job} dollars`, act: () => this.startShift() }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private squawkClear(): boolean { return (this.squawkT % CYCLE_S) < CLEAR_S; }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: this._v.set(CX, 1, CZ) }); } catch { /* no audio yet */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Crown Heights stone plinth, green frame, gold roof trim.
    parts.push(box(3.8, 0.35, 3.0, CX, 0.18, CZ, 0x9a938a));
    parts.push(box(3.4, 0.14, 2.6, CX, 0.42, CZ, 0x6e675e));
    for (const [px, pz] of [[-1.55, -1.15], [1.55, -1.15], [-1.55, 1.15], [1.55, 1.15]] as const) {
      parts.push(box(0.16, 2.5, 0.16, CX + px, 1.6, CZ + pz, 0x1f6b4a));
    }
    parts.push(box(3.7, 0.18, 2.9, CX, 2.9, CZ, 0x1f6b4a)); // roof slab
    parts.push(box(3.9, 0.12, 3.1, CX, 3.06, CZ, 0xc9a227)); // gold trim
    parts.push(box(3.5, 0.5, 0.08, CX, 2.55, CZ + 1.22, 0xc9a227)); // header band
    parts.push(box(2.6, 0.9, 1.0, CX, 0.9, CZ - 0.3, 0x37414d)); // interior counter
    parts.push(box(2.7, 0.08, 1.1, CX, 1.38, CZ - 0.3, 0xc9a227));
    // Brass mic on its stand, inside the booth.
    parts.push(box(0.07, 1.15, 0.07, CX + 0.6, 2.0, CZ + 0.35, 0xd4af37));
    parts.push(box(0.22, 0.34, 0.22, CX + 0.6, 2.68, CZ + 0.35, 0xd4af37));
    parts.push(box(0.3, 0.06, 0.3, CX + 0.6, 1.44, CZ + 0.35, 0x8a6d1f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glass shell (one shared-material mesh, transparent).
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(3.1, 2.35, 2.3),
      mats.std({ color: 0xbfd8d2, transparent: true, opacity: 0.32, roughness: 0.12, metalness: 0.1 }),
    );
    glass.position.set(CX, 1.62, CZ); glass.castShadow = false;
    this.group.add(glass);
    // One unique emissive material: squawk lamp + booth lamp breathe and pulse together.
    const squawk = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), this.lampMat);
    squawk.position.set(CX + 1.35, 3.3, CZ + 1.15); squawk.castShadow = false;
    this.group.add(squawk);
    const boothLamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.35), this.lampMat);
    boothLamp.position.set(CX, 2.72, CZ); boothLamp.castShadow = false;
    this.group.add(boothLamp);
    // PropKit: neon TAXI, lamp, floodlight, desk, sign, cones (6).
    props.add(this.group, 'neon', { x: CX + 1.8, y: 3.9, z: CZ, rotY: Math.PI / 2, text: 'TAXI', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 3.2, z: CZ + 3.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 4.6, z: CZ - 3.6, rotY: Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'desk', { x: CX + 2.6, z: CZ + 2.6, rotY: Math.PI / 2, text: 'FARES', color: 0x1f6b4a });
    props.add(this.group, 'sign', { x: CX - 2.6, z: CZ - 2.4, rotY: Math.PI / 2, text: 'CLEAR\nSQUAWK', color: 0x1f6b4a });
    props.add(this.group, 'cones', { x: CX + 3.6, z: CZ + 4.4, rotY: Math.PI / 2, color: 0xff7a1a });
    // Dispatcher ped, facing the street.
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.3));
      m.object.position.set(CX - 0.5, 0, CZ + 0.5); m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.ped = m; this.group.add(m.object);
    } catch { /* ped optional: booth still reads */ }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private spawnCabs() {
    const spots: [number, number, number][] = [[CX - 4, CZ + 6, Math.PI], [CX - 4, CZ + 12, 0]];
    for (const [x, z, yaw] of spots) {
      try {
        const v = this.game.spawnVehicle('taxi', new THREE.Vector3(x, 0.9, z), yaw, 0xffd23a);
        v.input.handbrake = true; this.cabs.push(v);
      } catch { /* taxi kind unavailable: dispatch still works on paper */ }
    }
  }

  private startShift() {
    if (this.shift || this.disposed || this.game.player.vehicle || this.game.dead) return;
    this.shift = { left: SHIFT_S, taken: 0, missed: 0, fareLeft: FARE_WINDOW, nextIn: 0 };
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.game.bus.emit('mission', { kind: 'start', id: 'taxi-dispatch', text: 'Clear Squawk: take fares only while the squawk is clear' });
    this.game.hud.toast('DISPATCH SHIFT', `120 seconds - ${TARGET} clear fares pay ${PAY.job} dollars`);
  }

  private takeFare() {
    const s = this.shift; if (!s || this.disposed) return;
    if (!this.squawkClear()) {
      s.left = Math.max(0.5, s.left - PENALTY);
      s.fareLeft = 0; s.nextIn = 1.2;
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
      this.game.hud.toast('SQUAWK BUSY', `Loud call - no fare, -${PENALTY} seconds`);
      return;
    }
    s.taken++; s.fareLeft = 0; s.nextIn = 1.2;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clear squawk fare' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.game.hud.toast('CLEAR FARE', `+${PAY.petty} dollars - ${s.taken}/${TARGET} clear fares`);
    if (s.taken >= TARGET) this.finishShift(true);
  }

  private missFare() {
    const s = this.shift; if (!s) return;
    s.missed++; s.fareLeft = 0; s.nextIn = 1.5;
    s.left = Math.max(0.5, s.left - PENALTY);
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg');
    this.game.hud.toast('FARE MISSED', `No heat - -${PENALTY} seconds`);
  }

  private finishShift(ok: boolean) {
    const s = this.shift; this.shift = null; this.setHud('');
    if (!s) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'taxi-dispatch' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'taxi dispatch shift' });
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      this.game.hud.toast('SHIFT BANKED', `+${PAY.job} dollars shift pay - ${s.missed} missed fare(s)`);
    } else {
      this.game.hud.toast('SHIFT OVER', `${s.taken} clear fares kept - ${s.missed} missed`);
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.squawkT += dt;
    // One material: booth lamp breathes always; the squawk lamp pulses hard when busy.
    const clear = this.squawkClear();
    this.lampMat.emissive.setHex(clear ? 0x3cdc5a : 0xff4433);
    this.lampMat.emissiveIntensity = 0.7 + 0.35 * Math.sin(this.game.time * 2.2) + (clear ? 0.4 : 1.4 + 1.3 * Math.sin(this.game.time * 14));
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(dt);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atBooth = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const s = this.shift;
    if (s) {
      s.left -= dt;
      if (s.left <= 0) { this.finishShift(false); return; }
      if (s.fareLeft > 0) {
        s.fareLeft -= dt;
        if (s.fareLeft <= 0) this.missFare();
      } else if (s.nextIn > 0) {
        s.nextIn -= dt;
        if (s.nextIn <= 0) s.fareLeft = FARE_WINDOW;
      }
      if (onFoot && atBooth && s.fareLeft > 0) {
        (this.game as any).interact?.offer({
          id: 'taxi-fare', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
          label: clear ? `Hold to take the fare - clear squawk +${PAY.petty} dollars` : 'Hold to take the fare - SQUAWK BUSY, costs 10 seconds',
          act: () => this.takeFare(),
        });
      }
      this.setHud(`DISPATCH ${s.taken}/${TARGET} - ${Math.ceil(s.left)}s - SQUAWK ${clear ? 'CLEAR' : 'BUSY'}${s.fareLeft > 0 ? ` - fare ${Math.ceil(s.fareLeft)}s` : ''}`);
    } else {
      this.setHud('');
      if (onFoot && atBooth) {
        (this.game as any).interact?.offer({
          id: 'taxi-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start a dispatch shift - 120 seconds, ${TARGET} clear fares pay ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.game.frameBlips.push(this.blip);
    }
  }

  busy(): boolean { return !!this.shift; }

  debug() {
    return { active: !!this.shift, visible: this.group.visible, squawkClear: this.squawkClear(), taken: this.shift?.taken ?? 0, left: this.shift ? Math.ceil(this.shift.left) : 0, fareActive: !!this.shift && this.shift.fareLeft > 0, cabs: this.cabs.length };
  }

  dispose() {
    this.disposed = true;
    this.shift = null;
    for (const v of this.cabs) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.cabs.length = 0;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).taxiDispatch;
  }
}
