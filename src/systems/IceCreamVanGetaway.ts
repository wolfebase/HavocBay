/**
 * S922 - Ice-Cream Van Getaway: scoop it, sell it, outrun it.
 * Hours 10:00-18:00 a pink van parks at (-205, -232) in the midtown park.
 * Show spot: -205,2,-247,12,-205,2,-232. Steal it for a
 * 4-minute melt run: 4 blipped flavour stops in order, hold 1.5 s at
 * each to scoop a tub for PAY.petty. Finishing pays PAY.gig, double
 * on a clean run. A rival ped chases on foot - within 3 m costs
 * 10 s off the melt timer. One van, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -205, CZ = -232;
const NEAR = 320;
const RUN_S = 240;
const HOLD_S = 1.5;
const ARRIVE_R = 9;
const CATCH_R = 3;
const CATCH_COST = 10;
const COOLDOWN_S = 20;
const VAN_KINDS = ['van', 'delivery', 'sedan'];

interface StopDef { name: string; x: number; z: number; color: string; hex: number; }

const STOPS: StopDef[] = [
  { name: 'STRAWBERRY', x: CX - 28, z: CZ, color: '#ff5a8a', hex: 0xff5a8a },
  { name: 'MINT CHIP', x: CX, z: CZ - 32, color: '#3ad68a', hex: 0x3ad68a },
  { name: 'MANGO', x: CX + 41, z: CZ - 5, color: '#ffb03a', hex: 0xffb03a },
  { name: 'CHOCOLATE', x: CX, z: CZ + 45, color: '#9a5a2e', hex: 0x9a5a2e },
];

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

export class IceCreamVanGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a8a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private van: Vehicle | null = null;
  private parkedVan = false;
  private index = 0;
  private timeLeft = 0;
  private earned = 0;
  private scooped = 0;
  private caught = false;
  private catchCd = 0;
  private cooldown = 0;
  private spawnCd = 0;
  private rival: CharacterModel | null = null;
  private rivalPos = new THREE.Vector3();
  private rivalReady = false;


  constructor(private game: Game) {
    (game as any).iceCreamVanGetaway = this;
    this.group.name = 'ice-cream-van-getaway';
    game.gfx.scene.add(this.group);
    this.buildKiosk();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5a8a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3cf;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-run'); });
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('casual', false, () => 0.31)); } catch { /* default look */ }
    m.object.visible = false;
    m.whenReady.then(() => { this.rivalReady = true; try { m.play('run', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.rival = m;
    this.group.add(m.object);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ice-cream-getaway', name: 'ICE CREAM VAN', glyph: 'S', bg: '#8a2450',
        rows: () => [
          { t: 'Ice-Cream Van Getaway', s: this.active ? `Stop ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left${this.caught ? ' - caught!' : ''}` : '10:00-18:00, steal the pink van in the midtown park', c: '#ff5a8a' },
          { t: 'Steal the van', s: this.active ? 'Run live' : `4 flavours, finish pays ${PAY.gig} dollars`, act: () => this.trySteal() },
        ],
      });
    } catch { /* phone optional */ }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stop: this.index + 1, stops: STOPS.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned, scooped: this.scooped,
      caught: this.caught, hasVan: !!this.van, parked: this.parkedVan, open: this.open(), x: CX, z: CZ };
  }

  busy(): boolean { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(12, 0.18, 6), 0xff8fb4, CX, 3.1, CZ + 2);
    for (const dx of [-5.5, 5.5]) for (const dz of [-1, 4]) part(parts, new THREE.BoxGeometry(0.22, 3.1, 0.22), 0xfff0f5, CX + dx, 1.55, CZ + dz);
    part(parts, new THREE.BoxGeometry(8, 2.3, 3.4), 0xfff0f5, CX - 1.5, 1.15, CZ - 3.6);
    part(parts, new THREE.BoxGeometry(8.4, 0.25, 4), 0xff5a8a, CX - 1.5, 2.45, CZ - 3.6);
    for (let i = 0; i < 5; i++) part(parts, new THREE.ConeGeometry(0.4, 0.7, 8), [0xff5a8a, 0x3ad68a, 0xffb03a, 0x9a5a2e, 0xffffff][i], CX - 4.4 + i * 1.5, 3.5, CZ + 2);
    part(parts, new THREE.BoxGeometry(9, 0.5, 1.4), 0xff5a8a, CX, 0.25, CZ + 5.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = 'ice-cream-kiosk'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 0.2, text: 'ICE CREAM', color: 0xff5a8a });
    props.add(this.group, 'crates', { x: CX + 5.2, z: CZ - 2.4, rotY: 0.4 });
    props.add(this.group, 'stall', { x: CX - 6.5, z: CZ + 5.2, rotY: Math.PI, text: 'SCOOPS', color: 0xff5a8a });
  }

  private spawnParkedVan() {
    if (this.van && !this.van.destroyed) return;
    const kind = VAN_KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 7, 0.9, CZ - 2), Math.PI / 2, 0xff8fb4);
      v.input.handbrake = true;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.5, 5.2), mats.std({ color: 0xffffff, roughness: 0.4, emissive: 0xff8fb4, emissiveIntensity: 0.25 }));
      stripe.position.set(0, 1.35, 0.2); stripe.castShadow = false; v.mesh.add(stripe);
      const scoop = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, 1.2), mats.std({ color: 0xff5a8a, roughness: 0.35, emissive: 0xff5a8a, emissiveIntensity: 0.4 }));
      scoop.position.set(0, 2.6, 0.4); scoop.castShadow = false; v.mesh.add(scoop);
      this.van = v; this.parkedVan = true;
    } catch { this.van = null; this.parkedVan = false; }
  }

  private trySteal() {
    if (this.disposed || this.active || this.game.dead || !this.parkedVan || !this.van || this.van.destroyed) return;
    if (!this.open()) { this.game.hud.toast('ICE-CREAM VAN', 'The van is out 10:00-18:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.van.position.x, p.z - this.van.position.z) > 9) {
      this.game.hud.toast('PINK VAN', 'Get right up to the parked van first'); return;
    }
    if (this.game.player.vehicle !== this.van) {
      try { this.game.player.enter(this.van); } catch { /* already seated */ }
    }
    if (this.game.player.vehicle !== this.van) { this.game.hud.toast('PINK VAN', 'Hop in the van first'); return; }
    this.startRun();
  }

  private startRun() {
    this.active = true; this.index = 0; this.timeLeft = RUN_S; this.earned = 0;
    this.scooped = 0; this.caught = false; this.catchCd = 0; this.parkedVan = false;
    if (this.rival) {
      this.rivalPos.set(this.van!.position.x - 8, 0, this.van!.position.z + 6);
      this.rival.object.position.copy(this.rivalPos);
      this.rival.object.rotation.y = 0.6; this.rival.object.visible = true;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-cream-van-getaway', text: 'Scoop 4 flavours before the tubs melt' });
    this.game.hud.toast('VAN STOLEN!', `4 flavours, ${RUN_S / 60} minutes to melt - finish pays ${PAY.gig} dollars, clean run doubles it`);
    try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
    try { this.game.bus.emit('crime', { kind: 'ice-cream-van-theft', heat: 60, position: this.game.player.position.clone() }); } catch { /* optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showStop();
  }

  private current(): StopDef | null { return STOPS[this.index] ?? null; }

  private showStop() {
    const s = this.current();
    if (!s) { this.ring.setVisible(false); return; }
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = s.color; this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.6); this.ring.setColor(s.hex); this.ring.setVisible(true);
  }

  private scoop() {
    const s = this.current(); if (!s || !this.active) return;
    this.scooped++;
    this.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `ice-cream ${s.name.toLowerCase()}` });
    this.game.hud.toast(`${s.name} SCOOPED`, `+${PAY.petty} dollars - ${this.scooped}/4 tubs`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= STOPS.length) this.finishRun();
    else this.showStop();
  }

  private finishRun() {
    const clean = !this.caught;
    const bonus = clean ? PAY.gig * 2 : PAY.gig;
    this.game.bus.emit('cash', { amount: bonus, reason: 'ice-cream van getaway complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ice-cream-van-getaway', text: clean ? `Clean run! +${bonus} dollars` : `Run done - +${bonus} dollars` });
    this.game.hud.toast('ALL 4 SCOOPED!', `${clean ? 'CLEAN RUN - double pay! ' : ''}+${bonus} dollars on top of tub sales`);
    this.endRun(true, '');
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.rival) this.rival.object.visible = false;
    this.ring.setVisible(false);
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-cream-van-getaway', text: why });
      this.game.hud.toast('RUN OVER', why);
    }
    if (this.van && !this.van.destroyed && this.game.player.vehicle === this.van) {
      try { this.game.player.exit(); } catch { /* already out */ }
    }
    if (this.van && !this.van.destroyed) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null; this.parkedVan = false; this.cooldown = COOLDOWN_S; this.spawnCd = 2;
    this.setHud('');
  }

  private updateRival(dt: number) {
    if (!this.rival || !this.van) return;
    const target = this.game.player.vehicle === this.van ? this.van.position : this.game.player.position;
    const dx = target.x - this.rivalPos.x, dz = target.z - this.rivalPos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 90) {
      this.rivalPos.set(target.x + 16, 0, target.z + 12);
    } else if (dist > 0.01) {
      const speed = 9;
      const step = Math.min(dist, speed * dt);
      this.rivalPos.x += (dx / dist) * step;
      this.rivalPos.z += (dz / dist) * step;
    }
    this.rival.object.position.set(this.rivalPos.x, 0, this.rivalPos.z);
    if (dist > 0.01) this.rival.object.rotation.y = Math.atan2(dx, dz);
    if (this.rivalReady && Math.hypot(this.game.gfx.camera.position.x - this.rivalPos.x, this.game.gfx.camera.position.z - this.rivalPos.z) < 120) {
      try { this.rival.update(dt); } catch { /* not ready */ }
    }
    if (this.catchCd > 0) { this.catchCd -= dt; return; }
    if (dist < CATCH_R) {
      this.caught = true; this.catchCd = 8; this.timeLeft -= CATCH_COST;
      this.game.hud.toast('RIVAL CAUGHT YOU!', `${CATCH_COST} seconds melted off - shake the rival ped`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); this.ring.setVisible(false); return; }

    if (!this.active) {
      if (this.cooldown > 0) this.cooldown -= dt;
      else if (this.spawnCd > 0) this.spawnCd -= dt;
      if (this.open() && !this.van && this.cooldown <= 0 && this.spawnCd <= 0 && camNear) this.spawnParkedVan();
      if (!this.open() && this.parkedVan && this.van && !this.van.destroyed) {
        try { this.game.removeVehicle(this.van); } catch { /* gone */ }
        this.van = null; this.parkedVan = false;
      }
      if (this.parkedVan && this.van) {
        this.blip.x = this.van.position.x; this.blip.z = this.van.position.z; this.blip.color = '#ff5a8a'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(this.van.position.x, 0.06, this.van.position.z, 3 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xff5a8a); this.ring.setVisible(true);
        const p = this.game.player.position;
        if (!this.game.dead && Math.hypot(p.x - this.van.position.x, p.z - this.van.position.z) < 9) {
          (this.game as any).interact?.offer({
            id: 'ice-cream-van-steal', x: this.van.position.x, y: 1, z: this.van.position.z, r: 9, priority: 4, vehicleOk: true,
            label: `Steal the ice-cream van - 4 flavours, finish pays ${PAY.gig} dollars`,
            act: () => this.trySteal(),
          });
        }
        this.setHud(`ICE-CREAM VAN - 10:00-18:00 - steal it, scoop 4 flavours, dodge the rival - clean run pays double`);
      } else {
        this.ring.setVisible(false);
        this.setHud(this.open() ? (this.cooldown > 0 ? `ICE-CREAM VAN - next van in ${Math.ceil(this.cooldown)}s` : `ICE-CREAM VAN - pink van parking at ${CX}, ${CZ}`) : 'ICE-CREAM VAN - 10:00-18:00 - the pink van comes at opening time');
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'The tubs melted before all 4 flavours were scooped'); return; }
    if (!this.van || this.van.destroyed || this.game.player.vehicle !== this.van) {
      this.endRun(false, this.van?.destroyed ? 'The van broke down' : 'You left the van - run abandoned');
      return;
    }
    const s = this.current(); if (!s) return;
    this.game.frameBlips.push(this.blip);
    const dist = Math.hypot(this.van.position.x - s.x, this.van.position.z - s.z);
    this.ring.set(s.x, 0.06, s.z, 2.6 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(s.hex); this.ring.setVisible(true);
    this.updateRival(dt);
    if (dist < ARRIVE_R && Math.abs(this.van.speed) < 5 && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: `ice-cream-scoop-${this.index}`, x: this.van.position.x, y: 1.2, z: this.van.position.z, r: 10, priority: 6, hold: HOLD_S, vehicleOk: true,
        label: `Scoop ${s.name} - stop ${this.index + 1}/4 - hold to work - +${PAY.petty} dollars`,
        act: () => this.scoop(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SCOOP ${this.index + 1}/4 - ${s.name} - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars${this.caught ? ' - caught by the rival' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    if (this.rival) this.rival.object.visible = false;
    if (this.van && !this.van.destroyed) {
      if (this.game.player.vehicle === this.van) { try { this.game.player.exit(); } catch { /* already out */ } }
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null; this.parkedVan = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).iceCreamVanGetaway;
  }
}
