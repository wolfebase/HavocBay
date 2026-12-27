import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

/* Live gust band: a curtain of wind travels the tube, then the tube goes dead.
   Throw when the band is under the NEXT gate (the first one); a throw while the
   band has passed it flies in its wake, and a throw into the dead pause drops. */
const BAND_SPEED = 8;
const BAND_TRAVEL = 230 / BAND_SPEED;   // CZ - 20 m .. CZ + 210 m
const BAND_DEAD = 6;                    // seconds of dead air after the band passes
const BAND_PERIOD = BAND_TRAVEL + BAND_DEAD;
const BAND_HALF = 16;                   // band covers a gate this far either side of its centre
const BAND_LIFT = 0.5, WAKE_LIFT = -0.45;
type ThrowQuality = 'gust' | 'early' | 'past' | 'dead';
const QUALITY: Record<ThrowQuality, { name: string; lift: number; speed: number; dive: number }> = {
  gust: { name: 'GUST', lift: 1.3, speed: 12.5, dive: 0.55 },
  early: { name: 'CALM', lift: -0.3, speed: 9, dive: 0.2 },
  past: { name: 'WAKE', lift: -1.4, speed: 7.5, dive: 0.2 },
  dead: { name: 'DEAD BAND', lift: -1.6, speed: 7, dive: 1.2 },
};

const CX = 15, CZ = 12;
const COURSE = 200;
const LAUNCH_Y = 11;
const GIG_TIME = 25;
const OPEN_H = 10, CLOSE_H = 18;
const THERMALS = [
  { x: CX, y: 8.5, z: CZ + 45 },
  { x: CX, y: 7.5, z: CZ + 95 },
  { x: CX, y: 9, z: CZ + 145 },
  { x: CX, y: 8, z: CZ + 190 },
];

export class PaperPlaneWindTunnel implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing: InstHandle;
  private plane: THREE.Mesh;
  private planeGeo: THREE.BufferGeometry;
  private planeMat = mats.unique({ color: 0xfff6d8, roughness: 0.55, side: THREE.DoubleSide });
  private hoops: InstBatch;
  private startRing: InstHandle;
  private finishRing: InstHandle;
  private gustBeam: InstHandle;
  private bandRing: InstHandle;
  private fan: THREE.Mesh | null = null;
  private bandZ = CZ - 20;
  private bandDead = false;
  private bandShownZ = 9999;
  private bandShownDead = true;
  private quality: ThrowQuality = 'early';
  private throwLift = -0.45;
  private throwSpeed = 9;
  private gatesBanked = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private px = CX; private py = LAUNCH_Y; private pz = CZ + 2; // pz is down the tube, CZ..CZ+COURSE
  private speed = 10;
  private pitch = 0; private pitchV = 0;
  private latV = 0;
  private glideT = 0; private gigPaid = false;
  private windAcc = 0; private gustLift = 0; private gustLat = 0; private gustPhase = 0;
  private cooldown = 0;
  private caught: boolean[] = THERMALS.map(() => false);
  private thermalsCaught = 0;
  private nudgeCd = 0;
  private best = 0;
  private geos: THREE.BufferGeometry[] = [];
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).paperPlaneWindTunnel = this;
    this.group.name = 'paper-plane-wind-tunnel';
    this.runGroup.name = 'paper-plane-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the PLANE sign and a 2.5 m ring at CX, CZ. Everything below is run-only.
    props.add(this.group, 'sign', { x: CX, z: CZ + 1.5, rotY: Math.PI, text: 'PLANE', color: 0xffd23f });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.buildDressing();
    this.planeGeo = this.buildPlaneGeometry();
    this.plane = new THREE.Mesh(this.planeGeo, this.planeMat);
    this.plane.castShadow = false;
    this.plane.visible = false;
    this.plane.userData.noBatch = true;
    this.runGroup.add(this.plane);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 3, scale: 3, color: 0xffd23f, owner: this.runGroup });
    this.finishRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + COURSE, scale: 4, color: 0x3cdc5a, owner: this.runGroup });
    this.gustBeam = inst.add('beam', { x: CX, y: 0, z: CZ + 3, sx: 5, sy: 16, sz: 1.2, color: 0x3cdc5a, owner: this.runGroup });
    this.bandRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 3, scale: 5, color: 0x3cdc5a, owner: this.runGroup });
    this.hoops = inst.batch('hoop', THERMALS.length, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(4, 4, 4), color: 0xff9f2e });
    for (let i = 0; i < THERMALS.length; i++) {
      const t = THERMALS[i];
      this._m.makeTranslation(t.x, t.y, t.z);
      this.hoops.setMatrixAt(i, this._m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud region missing */ }
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-paper-plane') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private buildPlaneGeometry(): THREE.BufferGeometry {
    const s = new THREE.Shape();
    s.moveTo(0, 1.15); s.lineTo(0.5, -0.35); s.lineTo(0.16, -0.6); s.lineTo(0, -0.45);
    s.lineTo(-0.16, -0.6); s.lineTo(-0.5, -0.35); s.closePath();
    const geo = new THREE.ShapeGeometry(s, 4);
    geo.rotateX(Math.PI / 2);
    this.geos.push(geo);
    return geo;
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    add(0.35, 4.4, 0.35, CX - 2.4, 2.2, CZ);
    add(0.35, 4.4, 0.35, CX + 2.4, 2.2, CZ);
    add(5.6, 0.5, 0.5, CX, 4.4, CZ);
    add(1.6, 0.25, 3.2, CX - 2.4, 0.12, CZ + 1.2);
    add(1.6, 0.25, 3.2, CX + 2.4, 0.12, CZ + 1.2);
    for (let i = 0; i < 5; i++) {
      add(0.25, 3.4, 0.25, CX - 3.4, 1.7, CZ + 12 + i * 42);
      add(0.25, 3.4, 0.25, CX + 3.4, 1.7, CZ + 12 + i * 42);
      add(0.25, 0.25, 2.2, CX, 3.4, CZ + 12 + i * 42);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.look('concrete'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const fan = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.25, 18), mats.std({ color: 0x8a8f96, roughness: 0.5, metalness: 0.5 }));
    this.geos.push(fan.geometry);
    fan.rotation.x = Math.PI / 2;
    fan.position.set(CX, 2.2, CZ - 0.4);
    fan.castShadow = false;
    this.fan = fan;
    this.runGroup.add(fan);
    props.add(this.runGroup, 'lamp', { x: 12, z: CZ + 12 });
  }

  private open(): boolean {
    const h = (this.game.gfx as any)?.timeOfDay;
    if (typeof h !== 'number') return true;
    return h >= OPEN_H && h < CLOSE_H;
  }

  /** Where the band is right now: it sweeps the tube, then the tube is dead for BAND_DEAD s. */
  private refreshBand() {
    const phase = ((this.game.time % BAND_PERIOD) + BAND_PERIOD) % BAND_PERIOD;
    const dead = phase >= BAND_TRAVEL;
    const z = dead ? CZ - 20 : CZ - 20 + phase * BAND_SPEED;
    if (dead === this.bandShownDead && Math.abs(z - this.bandShownZ) < 0.25) return;
    this.bandDead = dead; this.bandZ = z;
    this.bandShownDead = dead; this.bandShownZ = z;
    if (dead) {
      this.gustBeam.setVisible(false);
      this.bandRing.set(CX, 0.06, CZ + 2, 5); this.bandRing.setColor(0xff4444); this.bandRing.setVisible(true);
    } else {
      this.gustBeam.setTRS(CX, 0, z, 5, 16, 1.2); this.gustBeam.setColor(0x3cdc5a); this.gustBeam.setVisible(true);
      this.bandRing.set(CX, 0.06, z, 5); this.bandRing.setColor(0x3cdc5a); this.bandRing.setVisible(true);
    }
  }

  /** The next gate is always the first uncaught one; at the mouth that is gate 1. */
  private nextGate(): number { return THERMALS[0].z; }

  /** What this throw locks in, judged against the live band: gust / not yet / passed / dead. */
  private evaluateThrow(): ThrowQuality {
    this.refreshBand();
    if (this.bandDead) return 'dead';
    const d = this.bandZ - this.nextGate();
    if (Math.abs(d) <= BAND_HALF) return 'gust';
    return d > BAND_HALF ? 'past' : 'early';
  }

  private bandLabel(): string {
    if (this.bandDead) return 'DEAD BAND - wait';
    const d = Math.round(this.bandZ - this.nextGate());
    if (Math.abs(d) <= BAND_HALF) return 'GUST BAND AT THE GATE - fold now!';
    return d > BAND_HALF ? `BAND ${d} m PAST THE GATE - wait` : `BAND ${-d} m BEFORE THE GATE - wait`;
  }

  start() {
    if (this.active || this.disposed) return;
    if (this.cooldown > 0) { this.game.hud.toast('FOLDING A PLANE', `${Math.ceil(this.cooldown)} seconds`); return; }
    const p = this.game.player;
    if (p.vehicle || this.game.dead) { this.game.hud.toast('ON FOOT', 'Fold a plane on foot at the tunnel mouth'); return; }
    this.active = true;
    this.quality = this.evaluateThrow();
    const q = QUALITY[this.quality];
    this.throwLift = q.lift; this.throwSpeed = q.speed;
    this.gatesBanked = false;
    this.px = CX; this.py = LAUNCH_Y; this.pz = CZ + 2;
    this.speed = q.speed; this.pitch = 0; this.pitchV = q.dive; this.latV = 0;
    this.glideT = 0; this.gigPaid = false; this.nudgeCd = 0; this.windAcc = 1;
    this.caught = THERMALS.map(() => false);
    this.thermalsCaught = 0;
    for (let i = 0; i < this.hoops.handles.length; i++) this.hoops.handles[i].setColor(0xff9f2e);
    this.plane.visible = true;
    this.plane.position.set(this.px, this.py, this.pz);
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-plane', text: 'Glide 200 m down the wind tunnel' });
    if (this.quality === 'gust') this.game.hud.toast('GUST BAND AT THE GATE!', 'Ride it - glide 200 m, thread the gates');
    else if (this.quality === 'dead') this.game.hud.toast('DEAD BAND!', 'No wind - the plane drops');
    else if (this.quality === 'past') this.game.hud.toast('BAND PAST THE GATE!', 'You threw into the wake - it sinks');
    else this.game.hud.toast('BAND NOT AT THE GATE YET', 'Calm air - it will sag');
    this.blip.x = this.px; this.blip.z = this.pz;
  }

  stop() { this.endGlide(false); }

  private endGlide(landed: boolean) {
    if (!this.active) return;
    this.active = false;
    this.plane.visible = false;
    this.setHud('');
    if (landed) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-plane', text: `Glide ${this.glideT.toFixed(1)} s, ${this.thermalsCaught} thermals` });
      if (this.glideT > this.best) {
        this.best = this.glideT;
        try { localStorage.setItem('havocbay-paper-plane', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
      }
    }
  }

  busy(): boolean { return this.active; }

  private nudge(kind: 'up' | 'down' | 'centre') {
    if (!this.active || this.nudgeCd > 0) return;
    this.nudgeCd = 0.55;
    if (kind === 'up') this.pitchV -= 1.5;
    else if (kind === 'down') this.pitchV += 1.5;
    else this.latV += (CX - this.px) * 0.45;
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.35, position: this.game.player.position }); } catch { /* silent */ }
  }

  private checkWind() {
    this.gustPhase += 0.9;
    const w = (this.game as any).weather;
    const cur = w?.cur;
    let lift = Math.sin(this.gustPhase) * 0.35 + Math.sin(this.gustPhase * 0.37 + 1.3) * 0.2;
    let lat = Math.cos(this.gustPhase * 0.62) * 0.3;
    if (cur && typeof cur.wind === 'number') {
      lift += (cur.wind - 0.3) * 0.8;
      const v = w.wind;
      if (v && typeof v.x === 'number') lat += Math.max(-1, Math.min(1, v.x * 0.25));
      if (cur.rain > 0.4) lift -= 0.5;
    }
    // The throw wrote the lift (band under the gate / wake / dead); the live band still
    // writes the flight: inside the curtain it lifts, behind it (wake) or in the dead
    // pause it sinks, ahead of it is calm. The band keeps moving after the throw.
    this.refreshBand();
    lift += this.throwLift;
    if (this.bandDead) lift -= 0.8;
    else if (Math.abs(this.pz - this.bandZ) < 18) lift += BAND_LIFT;
    else if (this.pz > this.bandZ + 18) lift += WAKE_LIFT;
    this.gustLift = Math.max(-1.6, Math.min(1.8, lift));
    this.gustLat = Math.max(-1.2, Math.min(1.2, lat));
  }

  private stepGlide(d: number) {
    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; this.checkWind(); }
    this.nudgeCd = Math.max(0, this.nudgeCd - d);
    this.glideT += d;
    this.pitchV += (-this.pitch * 2.6 - this.pitchV * 1.15 + this.gustLift * 0.35) * d;
    this.pitch += this.pitchV * d;
    this.pitch = Math.max(-0.85, Math.min(0.85, this.pitch));
    if (this.pitch > 0.25) this.speed = Math.min(16, this.speed + d * 2.6);
    else if (this.pitch < -0.25) this.speed = Math.max(5, this.speed - d * 2.2);
    else this.speed += (this.throwSpeed - this.speed) * d * 0.25;
    const vy = -Math.sin(this.pitch) * this.speed * 0.75 + this.gustLift * 1.15;
    this.py += vy * d;
    this.latV += (this.gustLat * 0.8 - this.latV * 0.9) * d;
    this.px += this.latV * d;
    this.pz += this.speed * d;
    this.plane.position.set(this.px, this.py, this.pz);
    this.plane.rotation.set(this.pitch, 0, -this.latV * 0.35);
    for (let i = 0; i < THERMALS.length; i++) {
      if (this.caught[i]) continue;
      const t = THERMALS[i];
      if (Math.abs(this.pz - t.z) < 3.5 && Math.abs(this.px - t.x) < 4.2 && Math.abs(this.py - t.y) < 3) {
        this.caught[i] = true;
        this.thermalsCaught++;
        this.pitchV -= 1.1;
        this.py += 0.6;
        this.hoops.handles[i].setColor(0x3cdc5a);
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'paper plane thermal' });
        this.game.hud.toast(`THERMAL ${this.thermalsCaught}/${THERMALS.length}`, `+${PAY.petty} dollars - updraft!`);
        try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* silent */ }
      }
    }
    if (!this.gigPaid && this.glideT >= GIG_TIME) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper plane 25 second glide' });
      this.game.hud.toast('25 SECOND GLIDE!', `+${PAY.gig} dollars`);
    }
    if (this.py <= 0.35) {
      if (this.pz >= CZ + COURSE) this.finish(true);
      else {
        this.bankGates();
        this.game.hud.toast('GROUND STRIKE!', 'Plane folded - 10 second refold');
        this.game.bus.emit('mission', { kind: 'fail', id: 'paper-plane', text: `Hit the ground at ${Math.round(this.pz - CZ - 2)} m` });
        this.cooldown = 10;
        this.endGlide(false);
      }
      return;
    }
    if (this.pz >= CZ + COURSE) this.finish(this.py > 1.2);
    this.blip.x = this.px; this.blip.z = this.pz;
  }

  /** Threading three or more gates banks a bonus once per throw, however the plane lands. */
  private bankGates() {
    if (this.gatesBanked || this.thermalsCaught < 3) return;
    this.gatesBanked = true;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper plane three gates banked' });
    this.game.hud.toast('THREE GATES BANKED!', `+${PAY.gig} dollars - ${this.thermalsCaught}/${THERMALS.length} gates threaded`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* silent */ }
  }

  private finish(good: boolean) {
    this.bankGates();
    if (!good) {
      this.game.hud.toast('SHORT LANDING', `200 m reached low - +${PAY.job} dollars`);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'paper plane 200 m glide' });
    } else if (!this.gigPaid) {
      this.game.hud.toast('200 METRES!', `+${PAY.job} dollars - stay airborne ${GIG_TIME} s for the gig`);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'paper plane 200 m glide' });
    } else {
      this.game.hud.toast('200 METRES!', 'Clean landing - thermals and gig banked');
    }
    this.endGlide(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    if (!near && !this.active) { this.group.visible = false; this.runGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.runGroup.visible = this.active;
    if (this.active) {
      this.refreshBand();
      if (this.fan) this.fan.rotation.y += d * (this.bandDead ? 1 : 10);
    }
    this.cooldown = Math.max(0, this.cooldown - d);
    const p = this.game.player;
    const interact = (this.game as any).interact;
    if (this.active) {
      this.stepGlide(d);
      if (this.active) {
        this.game.frameBlips.push(this.blip);
        const pd = Math.hypot(p.position.x - this.px, p.position.z - this.pz);
        if (interact && !p.vehicle && !this.game.dead && pd < 20) {
          if (Math.abs(this.px - CX) > 2.5) {
            interact.offer({ id: 'paper-plane-centre', x: this.px, y: 1, z: this.pz, r: 20, priority: 6, label: 'Nudge plane back to centre', act: () => this.nudge('centre') });
          } else if (this.pitch > 0.18) {
            interact.offer({ id: 'paper-plane-up', x: this.px, y: 1, z: this.pz, r: 20, priority: 5, label: 'Pitch up - ride the wind', act: () => this.nudge('up') });
          } else if (this.pitch < -0.18) {
            interact.offer({ id: 'paper-plane-down', x: this.px, y: 1, z: this.pz, r: 20, priority: 5, label: 'Pitch down - bank speed', act: () => this.nudge('down') });
          } else {
            interact.offer({ id: 'paper-plane-nudge', x: this.px, y: 1, z: this.pz, r: 20, priority: 4, label: 'Nudge pitch', act: () => this.nudge(this.pitch >= 0 ? 'up' : 'down') });
          }
        }
        const secs = Math.floor(this.glideT);
        this.setHud(`PAPER PLANE ${Math.round(this.pz - CZ - 2)} m/${COURSE} m - ${QUALITY[this.quality].name} - gates ${this.thermalsCaught}/${THERMALS.length} - ${secs}s - ${this.pitch > 0.1 ? 'DIVING' : this.pitch < -0.1 ? 'CLIMBING' : 'LEVEL'}`);
      }
      return;
    }
    if (interact && !p.vehicle && !this.game.dead && this.cooldown <= 0) {
      if (Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
        this.refreshBand();
        interact.offer({
          id: 'paper-plane-fold', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: this.open() ? `Fold a paper plane - ${this.bandLabel()}, ${GIG_TIME} s pays ${PAY.gig} dollars` : `Fold a paper plane - ${this.bandLabel()}, best ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
        this.setHud(`${this.bandLabel()} (3 gates bank ${PAY.gig})`);
        return;
      }
    }
    this.setHud('');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible && this.plane.visible,
      glide: this.active, distance: Math.round(this.pz - CZ - 2), height: +this.py.toFixed(1),
      speed: +this.speed.toFixed(1), pitch: +this.pitch.toFixed(2),
      thermals: this.thermalsCaught, gates: this.thermalsCaught, glideT: +this.glideT.toFixed(1),
      gust: QUALITY[this.quality].name, quality: this.quality, bandZ: Math.round(this.bandZ), bandDead: this.bandDead,
      bandAtGate: !this.bandDead && Math.abs(this.bandZ - this.nextGate()) <= BAND_HALF, gatesBanked: this.gatesBanked,
      best: +this.best.toFixed(1), open: this.open(), cooldown: Math.ceil(this.cooldown),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.plane.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.planeMat.dispose();
    this.restRing.remove();
    this.startRing.remove();
    this.finishRing.remove();
    this.gustBeam.remove();
    this.bandRing.remove();
    this.hoops.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).paperPlaneWindTunnel;
  }
}
