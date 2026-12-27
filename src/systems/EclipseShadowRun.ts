/**
 * S1189 - Eclipse Shadow Run. A dark umbral band drifts through the blocks
 * around (164, -205) at dusk. Work 4 shadow pockets in order while the band
 * covers them; hiding in the dark melts wanted heat, sunlight exposes you,
 * and a camera van watches the bright ground. Real Eclipse state (game.eclipse)
 * widens the shadow when totality is live, else a local 17:00-19:00 timer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 164, CZ = -205, NEAR = 350;
const RUN_S = 240, HOLD_S = 1.5, RADIUS = 30, POCKET_R = 5, SUN_LIMIT = 10;
const POCKETS: { x: number; z: number; name: string }[] = [
  { x: CX - 52, z: CZ - 30, name: 'Quay Steps' },
  { x: CX - 16, z: CZ + 22, name: 'Neon Arch' },
  { x: CX + 24, z: CZ - 20, name: 'Crate Alley' },
  { x: CX + 60, z: CZ + 32, name: 'Rooftop Lane' },
];
const VAN_SPOTS: { x: number; z: number; yaw: number }[] = [
  { x: CX - 6, z: CZ - 12, yaw: Math.PI / 2 },
  { x: CX + 34, z: CZ + 8, yaw: Math.PI },
  { x: CX - 30, z: CZ + 14, yaw: -Math.PI / 2 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
}
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class EclipseShadowRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private shadowGroup = new THREE.Group();
  private pockets!: ReturnType<typeof inst.batch>;
  private startRing!: InstHandle;
  private arrow!: InstHandle;
  private blip: Blip = { x: POCKETS[0].x, z: POCKETS[0].z, color: '#7ddcff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private runT = 0;
  private hz = 0;
  private inShadow = false;
  private sunT = 0;
  private vanSee = 0;
  private van: any = null;
  private vanSpot = 0;
  private vanT = 0;
  private wins = 0;
  private shadowX = POCKETS[0].x;
  private shadowZ = POCKETS[0].z;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).eclipseShadowRun = this;
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-eclipse-shadow') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.group.name = 'eclipse-shadow-run';
    this.game.gfx.scene.add(this.group);
    this.shadowGroup.name = 'eclipse-shadow-band';
    this.group.add(this.shadowGroup);
    this.buildShadowKit();
    this.pockets = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(POCKETS[i].x, 0.06, POCKETS[i].z);
      this.pockets.setMatrixAt(i, _m);
      this.pockets.setColorAt(i, _c.setHex(0x7ddcff));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.arrow = inst.add('arrow', { x: POCKETS[0].x, y: 5, z: POCKETS[0].z, scale: 2.4, color: 0x7ddcff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildShadowKit() {
    const parts: THREE.BufferGeometry[] = [];
    const ring = new THREE.TorusGeometry(26, 0.22, 8, 48); ring.rotateX(Math.PI / 2); ring.scale(1, 1, 0.8); parts.push(tint(flat(ring), 0x7ddcff));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2, px = Math.cos(a) * 26, pz = Math.sin(a) * 20.8;
      parts.push(box(0.5, 4.4, 0.5, px, 2.2, pz, 0x2b3f66));
      parts.push(box(0.9, 0.5, 0.9, px, 4.6, pz, 0x7ddcff));
    }
    parts.push(box(34, 0.18, 0.35, 0, 4.9, -20.4, 0x7ddcff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, emissive: 0x0a1830, emissiveIntensity: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = false; mesh.renderOrder = 2;
    mesh.userData.noBatch = true;
    this.shadowGroup.add(mesh);
    // Soft dark ground tint under the band (unique so opacity pulses freely).
    const tintGeo = new THREE.CircleGeometry(27, 32); tintGeo.rotateX(-Math.PI / 2); tintGeo.scale(1, 1, 0.82);
    this.myGeos.push(tintGeo);
    const tintMesh = new THREE.Mesh(tintGeo, mats.uniqueBasic({ color: 0x05070f, transparent: true, opacity: 0.42, depthWrite: false }));
    tintMesh.position.y = 0.08; tintMesh.renderOrder = 1; tintMesh.castShadow = false;
    this.shadowGroup.add(tintMesh);
  }

  private eclipseCover(): number {
    const e = (this.game as any).eclipse;
    if (!e || typeof e.debug !== 'function') return 0;
    try { const d = e.debug() as { active?: boolean; cover?: number }; return d?.active ? Math.max(0, Math.min(1, d.cover ?? 0)) : 0; } catch { return 0; }
  }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return (h >= 17 && h < 19) || this.eclipseCover() > 0.05; }
  private shadowRadius() { return RADIUS + this.eclipseCover() * 8; }

  private pathLength(): number {
    let L = 0;
    for (let i = 1; i < POCKETS.length; i++) L += Math.hypot(POCKETS[i].x - POCKETS[i - 1].x, POCKETS[i].z - POCKETS[i - 1].z);
    return L;
  }
  private shadowAt(t: number): void {
    const L = this.pathLength();
    const half = RUN_S / 2;
    const phase = t % (half * 2);
    const d = phase <= half ? (phase / half) * L : ((half * 2 - phase) / half) * L;
    let acc = 0;
    for (let i = 1; i < POCKETS.length; i++) {
      const seg = Math.hypot(POCKETS[i].x - POCKETS[i - 1].x, POCKETS[i].z - POCKETS[i - 1].z);
      if (d <= acc + seg) {
        const f = seg > 0 ? (d - acc) / seg : 0;
        this.shadowX = POCKETS[i - 1].x + (POCKETS[i].x - POCKETS[i - 1].x) * f;
        this.shadowZ = POCKETS[i - 1].z + (POCKETS[i].z - POCKETS[i - 1].z) * f;
        return;
      }
      acc += seg;
    }
    this.shadowX = POCKETS[3].x; this.shadowZ = POCKETS[3].z;
  }
  private atShadow(x: number, z: number): boolean {
    const r = this.shadowRadius();
    return (x - this.shadowX) ** 2 + (z - this.shadowZ) ** 2 <= r * r;
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.runT = 0;
    this.sunT = 0; this.vanSee = 0; this.vanT = 0;
    this.shadowAt(0);
    this.spawnVan();
    this.game.bus.emit('mission', { kind: 'start', id: 'eclipse-shadow-run', text: 'Follow the shadow edge - work 4 pockets in the dark' });
    this.game.hud.toast('ECLIPSE SHADOW RUN', `4 pockets - ${RUN_S / 60} minutes - finish pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private spawnVan() {
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const s = VAN_SPOTS[0];
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(s.x, 0.9, s.z), s.yaw, 0x222831);
      if (this.van?.input) this.van.input.handbrake = true;
    } catch { this.van = null; }
  }
  private relocateVan() {
    if (!this.van || this.van.destroyed || this.game.player.vehicle === this.van) return;
    this.vanSpot = (this.vanSpot + 1) % VAN_SPOTS.length;
    const s = VAN_SPOTS[this.vanSpot];
    try {
      this.van.body.setTranslation({ x: s.x, y: 1.2, z: s.z }, true);
      this.van.body.setRotation({ x: 0, y: Math.sin(s.yaw / 2), z: 0, w: Math.cos(s.yaw / 2) }, true);
    } catch { /* van already gone */ }
  }
  private dropVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
  }

  private workPocket() {
    if (!this.active) return;
    const wanted = this.game.wanted?.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'eclipse shadow pocket' });
    this.game.hud.toast(`${POCKETS[this.idx].name} WORKED`, `+${pay} dollars${wanted ? ' - wanted +25%' : ''} - ${this.idx + 1}/4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    this.idx++;
    if (this.idx >= POCKETS.length) this.finish(true);
  }
  private finish(ok: boolean) {
    this.active = false; this.setHud(''); this.dropVan();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'eclipse-shadow-run' });
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-eclipse-shadow', JSON.stringify({ wins: this.wins })); } catch { /* private */ }
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'eclipse shadow run complete' });
      this.game.hud.toast('SHADOW RUN BANKED', `All 4 pockets - +${PAY.big} dollars - the dark pays`);
    } else {
      this.game.hud.toast('THE SUN WINS', 'Out of time - the shadow band moved on');
    }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); this.startRing.setVisible(false); this.arrow.setVisible(false); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.hoursOpen();

    if (!this.active) {
      this.shadowGroup.visible = open && !camFar;
      if (open) this.shadowAt((this.game.time ?? 0) % RUN_S);
      else this.shadowAt(0);
      this.shadowGroup.position.set(this.shadowX, 0, this.shadowZ);
      this.pockets.visible = open && !camFar;
      this.startRing.setVisible(open && !camFar);
      this.arrow.setVisible(false);
      if (open && onFoot && Math.hypot(p.x - CX, p.z - CZ) < 12) {
        (this.game as any).interact?.offer({
          id: 'eclipse-shadow-start', x: CX, y: 1, z: CZ, r: 12, priority: 5,
          label: `Start Eclipse Shadow Run - 4 pockets, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`ECLIPSE SHADOW RUN - 17:00-19:00 (eclipse cover ${Math.round(this.eclipseCover() * 100)}%) - wins: ${this.wins}`);
      } else {
        this.setHud(open ? `ECLIPSE SHADOW RUN - start at the marker (${CX}, ${CZ}) - 4 pockets, finish ${PAY.big} dollars` : `ECLIPSE SHADOW RUN - 17:00-19:00, eclipse cover ${Math.round(this.eclipseCover() * 100)}% - wins: ${this.wins}`);
      }
      return;
    }

    this.runT += dt; this.timeLeft -= dt;
    this.shadowAt(this.runT);
    this.shadowGroup.position.set(this.shadowX, 0, this.shadowZ);
    this.shadowGroup.visible = true;
    this.pockets.visible = true;
    this.startRing.setVisible(false);
    const cur = POCKETS[this.idx];
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    const pulse = 2.3 + Math.sin(this.runT * 4) * 0.35;
    this.arrow.set(cur.x, 5, cur.z, pulse);
    this.arrow.setColor(this.inShadow ? 0x7ddcff : 0xff8855);
    this.arrow.setVisible(true);
    for (let i = 0; i < 4; i++) this.pockets.setColorAt(i, _c.setHex(i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0x7ddcff));
    if (this.timeLeft <= 0) { this.finish(false); return; }

    const dPocket = Math.hypot(p.x - cur.x, p.z - cur.z);
    const shadowNow = this.atShadow(p.x, p.z);
    if (onFoot && dPocket < POCKET_R && shadowNow) {
      const wanted = this.game.wanted?.level > 0;
      (this.game as any).interact?.offer({
        id: `eclipse-shadow-pocket-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: POCKET_R, priority: 8, hold: HOLD_S,
        label: `Hold to work ${cur.name} ${this.idx + 1}/4 - +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${wanted ? ' (wanted +25%)' : ''}`,
        act: () => this.workPocket(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${cur.name} ${this.idx + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(this.shadowX - p.x, this.shadowZ - p.z))}m to shadow - ${shadowNow ? 'IN SHADOW - heat melting' : 'SUNLIGHT - get to the dark'} - wanted ${this.game.wanted?.level ?? 0}`);

    // 1 Hz: heat drain, sunlight exposure, camera-van sight, van patrol.
    this.hz += dt;
    if (this.hz < 1) return;
    this.hz = 0;
    this.inShadow = this.atShadow(p.x, p.z);
    if (this.inShadow) {
      this.sunT = 0;
      if (this.game.wanted && this.game.wanted.level > 0) this.game.wanted.addHeat(-4);
    } else {
      this.sunT++;
      if (this.sunT >= SUN_LIMIT) {
        this.sunT = 0;
        this.game.wanted?.addHeat(50);
        this.game.hud.toast('EXPOSED TO SUNLIGHT', '+50 heat - stay in the shadow band');
      }
    }
    this.vanT += 1;
    if (this.vanT >= 12) { this.vanT = 0; this.relocateVan(); }
    if (this.van && !this.van.destroyed && !this.inShadow && this.game.player.vehicle !== this.van) {
      try {
        const vp = this.van.position as THREE.Vector3;
        const dx = p.x - vp.x, dz = p.z - vp.z, dist = Math.hypot(dx, dz);
        const s = VAN_SPOTS[this.vanSpot];
        const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
        if (dist < 38 && dist > 0.1 && (fx * dx + fz * dz) / dist > 0.4) {
          this.vanSee++;
          if (this.vanSee >= 5) {
            this.vanSee = 0;
            this.game.wanted?.addHeat(50);
            this.game.hud.toast('CAMERA VAN FLAGGED YOU', 'Spotted in sunlight - +50 heat');
            this.relocateVan();
          }
        } else this.vanSee = Math.max(0, this.vanSee - 1);
      } catch { /* van gone */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), inShadow: this.inShadow, shadowX: Math.round(this.shadowX), shadowZ: Math.round(this.shadowZ), wins: this.wins, hoursOpen: this.hoursOpen(), eclipseCover: +this.eclipseCover().toFixed(3) }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropVan();
    this.pockets.dispose();
    this.startRing.remove();
    this.arrow.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    delete (this.game as any).eclipseShadowRun;
  }
}
