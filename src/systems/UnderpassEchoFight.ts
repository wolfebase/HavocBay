/**
 * S1716 Underpass Echo Fight - hear the punch coming.
 * The fun is delayed sound: the rival's punch echoes off the underpass
 * 0.4 s before it lands, so you dodge on the echo (not the wind-up) and
 * counter inside 0.6 s of landing. 5 echoed counters knock him down.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = -148, CZ = 358; // ring under the echo deck
const NEAR = 300;
const BOUT_S = 240;
const NEED = 5;
const ECHO_LEAD = 0.4; // echo fires this long before the punch lands
const COUNTER_WINDOW = 0.6;
const EAT_COST = 10; // seconds stripped off the bout clock when a punch lands
const RING_R = 3.2;
const START_R = 7;
const ABORT_R = 26;

const _v = new THREE.Vector3();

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

export class UnderpassEchoFight implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private rival: CharacterModel | null = null;
  private second: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private timeLeft = 0;
  private counters = 0;
  private punches = 0;
  private phase: 'idle' | 'windup' | 'echoed' | 'landed' | 'counter' | 'done' = 'idle';
  private phaseT = 0; // seconds left in current phase
  private dodged = false;
  private pollT = 0; // 1 Hz bookkeeping
  private nearbyPeds = 0;
  private cooldown = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).underpassEchoFight = this;
    this.group.name = 'underpass-echo-fight';
    this.dyn.name = 'underpass-echo-fight-dyn';
    this.build();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: RING_R, color: 0x35e0ff, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.ensurePeds();
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      counters: this.counters,
      need: NEED,
      punches: this.punches,
      phase: this.phase,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      hoursOpen: this.hoursOpen(),
      nearbyPeds: this.nearbyPeds,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // ring floor + painted circle under the echo deck
    parts.push(part(new THREE.BoxGeometry(8.4, 0.24, 8.4), CX, 0.12, CZ, 0x4a4238));
    parts.push(part(new THREE.BoxGeometry(7.4, 0.1, 7.4), CX, 0.28, CZ, 0x6b5a44));
    parts.push(part(new THREE.CylinderGeometry(3.1, 3.1, 0.06, 24), CX, 0.35, CZ, 0x35e0ff));
    // underpass deck: two piers and a slab overhead (the echo surface)
    parts.push(part(new THREE.BoxGeometry(1.6, 5.2, 1.6), CX - 7, 2.6, CZ, 0x5c6670));
    parts.push(part(new THREE.BoxGeometry(1.6, 5.2, 1.6), CX + 7, 2.6, CZ, 0x5c6670));
    parts.push(part(new THREE.BoxGeometry(16.4, 0.7, 9.2), CX, 5.55, CZ, 0x77828c));
    parts.push(part(new THREE.BoxGeometry(16.4, 0.18, 9.2), CX, 5.15, CZ, 0x39434e));
    // deck trim / hanging pipes
    for (let i = -2; i <= 2; i++) parts.push(part(new THREE.BoxGeometry(0.25, 0.25, 8.6), CX + i * 3.2, 4.75, CZ, 0xd8322a));
    // ground clutter around the ring
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 1.2), CX - 6.5, 0.55, CZ + 5.4, 0x8a5a3a, 0.3));
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.4, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: CX - 5, z: CZ + 3, rotY: 0.6, color: 0xf0b01c });
    props.add(this.group, 'floodlight', { x: CX + 8.6, z: CZ - 3, rotY: -2.5, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX - 5, z: CZ + 5.2, rotY: -0.2, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX + 8.4, z: CZ + 5.2, rotY: 0.25, color: 0xd8322a });
    props.add(this.group, 'crates', { x: CX + 8.2, z: CZ + 6.8, rotY: -0.3 });
    props.add(this.group, 'barrier', { x: CX - 5.5, z: CZ + 6.2, rotY: 0.15, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX + 5.5, z: CZ + 6.4 });
  }

  private makePed(female: boolean, kind: 'gang' | 'casual', seed: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(kind, female, () => 0.12 + seed * 0.17));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    this.dyn.add(m.object);
    return m;
  }

  private ensurePeds() {
    if (this.rival) return;
    this.rival = this.makePed(false, 'gang', 11);
    this.rival.object.position.set(CX, 0, CZ - 1.2);
    this.rival.object.rotation.y = Math.PI;
    this.second = this.makePed(true, 'gang', 13);
    this.second.object.position.set(CX + 5.5, 0, CZ + 5.2);
    this.second.object.rotation.y = -Math.PI / 4;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: _v.set(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private play(m: CharacterModel | null, key: 'idle' | 'punch' | 'hit' | 'die' | 'walk') {
    if (!m) return;
    try { m.play(key, 0.05, key !== 'idle'); } catch { /* not ready */ }
  }

  private start() {
    if (this.active || this.cooldown > 0 || this.game.player.vehicle || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('ECHO FIGHT CLOSED', 'The underpass fights 18:00-23:00'); return; }
    this.ensurePeds();
    this.active = true;
    this.timeLeft = BOUT_S;
    this.counters = 0;
    this.punches = 0;
    this.phase = 'windup';
    this.phaseT = 1.2;
    this.dodged = false;
    this.pollT = 0;
    this.ring?.setColor(0x35e0ff);
    if (this.rival) { this.rival.object.visible = true; this.rival.object.position.set(CX, 0, CZ - 1.2); this.rival.object.rotation.y = Math.PI; }
    if (this.second) { this.second.object.visible = true; this.play(this.second, 'idle'); }
    this.game.bus.emit('mission', { kind: 'start', id: 'underpass-echo-fight', text: `Dodge on the echo, counter ${NEED} punches` });
    this.game.hud.toast('ECHO FIGHT', `Dodge on the echo - ${NEED} counters, knockdown pays ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
  }

  private finish(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.phase = 'idle';
    if (ok) {
      if (this.rival) { this.play(this.rival, 'die'); this.rival.object.position.set(CX, 0, CZ - 1.2); }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'underpass echo knockdown' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'underpass-echo-fight' });
      this.game.hud.toast('KNOCKDOWN!', `Echo fight won - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-impact-sounds/impactPunch_heavy_000.ogg', 0.8);
      try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'underpass-echo-fight' });
      this.game.hud.toast('ECHO FIGHT OVER', why || 'The underpass moved on');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
    this.cooldown = 15;
    this.ring?.setColor(0x35e0ff);
    this.setHud('');
  }

  private dodge() {
    if (!this.active || this.phase !== 'echoed' || this.dodged) return;
    this.dodged = true;
    this.ring?.setColor(0x3cdc5a);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
    this.game.hud.toast('DODGED ON THE ECHO', 'Counter now - before it lands!');
  }

  private counter() {
    if (!this.active || this.phase !== 'counter') return;
    this.counters++;
    this.play(this.rival, 'hit');
    this.game.bus.emit('cash', { amount: PAY.job, reason: `echo counter ${this.counters}/${NEED}` });
    this.game.hud.toast(`ECHO COUNTER ${this.counters}/${NEED}`, `+${PAY.job} dollars - clean hit`);
    this.sound('/assets/audio/kenney-impact-sounds/impactPunch_medium_000.ogg', 0.7);
    this.phase = 'windup';
    this.phaseT = Math.max(1.4, 2.3 - this.counters * 0.15);
    this.dodged = false;
    if (this.counters >= NEED) this.finish(true);
  }

  private landPunch() {
    this.punches++;
    if (this.dodged) {
      this.phase = 'counter';
      this.phaseT = COUNTER_WINDOW;
      this.ring?.setColor(0xffd23f);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - EAT_COST);
      this.phase = 'windup';
      this.phaseT = Math.max(1.4, 2.3 - this.counters * 0.15);
      this.ring?.setColor(0xff4444);
      this.game.hud.toast('PUNCH LANDED', `You ate it - -${EAT_COST} seconds`);
      this.sound('/assets/audio/kenney-impact-sounds/impactPunch_heavy_001.ogg', 0.8);
      try { this.game.player.notifyHit?.(); } catch { /* optional */ }
      if (this.timeLeft <= 0) { this.finish(false, 'Clock ran out - too many punches eaten'); return; }
    }
    this.dodged = false;
  }

  private updatePeds(dt: number) {
    // rival bobs in the ring; second waits at the barrier
    if (this.rival && this.rival.object.visible) {
      const bob = this.active ? Math.sin(this.game.time * 5) * 0.18 : Math.sin(this.game.time * 1.6) * 0.08;
      this.rival.object.position.set(CX + bob, 0, CZ - 1.2);
      try { this.rival.update(dt); } catch { /* not ready */ }
    }
    if (this.second && this.second.object.visible) {
      try { this.second.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    this.dyn.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.active) this.finish(false, 'You were knocked out');
      this.setHud('');
      return;
    }
    // 1 Hz: hours / nearby pedestrian count (verify game.pedestrians, optional)
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 1;
      this.nearbyPeds = 0;
      const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      for (const q of peds) if ((q.position.x - CX) ** 2 + (q.position.z - CZ) ** 2 < 900) this.nearbyPeds++;
    }
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the bout ended'); return; }
      if (p.vehicle || Math.hypot(p.position.x - CX, p.position.z - CZ) > ABORT_R) {
        this.finish(false, 'Bout abandoned - back to the ring'); return;
      }
      this.phaseT -= dt;
      if (this.phase === 'windup' && this.phaseT <= 0) {
        // echo fires ECHO_LEAD before landing: this is the cue to dodge
        this.phase = 'echoed';
        this.phaseT = ECHO_LEAD;
        this.ring?.setColor(0xffd23f);
        this.play(this.rival, 'punch');
        this.sound('/assets/audio/kenney-impact-sounds/impactPunch_medium_002.ogg', 0.85);
        this.game.hud.toast('ECHO!', 'A punch echoes off the deck - dodge now');
      } else if (this.phase === 'echoed' && this.phaseT <= 0) {
        // echo window passed: the punch lands now
        this.landPunch();
        if (!this.active) return;
      } else if (this.phase === 'counter' && this.phaseT <= 0) {
        this.game.hud.toast('COUNTER MISSED', 'Too slow - the rival resets');
        this.phase = 'windup';
        this.phaseT = Math.max(1.4, 2.3 - this.counters * 0.15);
        this.ring?.setColor(0x35e0ff);
      }
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`ECHO FIGHT - counters ${this.counters}/${NEED} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.phase === 'counter' ? ' - COUNTER NOW!' : this.phase === 'echoed' ? ' - DODGE!' : ''}`);
      const inter = (this.game as any).interact;
      if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < RING_R + 3) {
        if (this.phase === 'echoed' && !this.dodged) {
          inter.offer({ id: 'echo-dodge', x: CX, y: 1, z: CZ, r: RING_R + 3, priority: 9, label: 'Dodge on the echo!', act: () => this.dodge() });
        } else if (this.phase === 'counter') {
          inter.offer({ id: 'echo-counter', x: CX, y: 1, z: CZ, r: RING_R + 3, priority: 9, label: `Counter! - +${PAY.job} dollars`, act: () => this.counter() });
        }
      }
      this.game.frameBlips.push(this.blip);
      this.updatePeds(dt);
      return;
    }
    // idle: peds visible even when closed, so the show spot always has life
    this.dyn.visible = near;
    this.updatePeds(dt);
    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `ECHO FIGHT - next bout in ${Math.ceil(this.cooldown)}s` : `ECHO FIGHT - dodge on the echo, ${NEED} counters pays ${PAY.gig} dollars`)
      : 'ECHO FIGHT - open 18:00-23:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < START_R) {
      inter.offer({
        id: 'underpass-echo-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5,
        label: this.hoursOpen()
          ? (this.cooldown > 0 ? `Echo fight in ${Math.ceil(this.cooldown)}s` : `Start echo fight - ${NEED} counters, knockdown pays ${PAY.gig} dollars`)
          : 'Echo fight - open 18:00-23:00',
        act: () => this.start(),
      });
    }
    if (this.hoursOpen()) this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.rival = null;
    this.second = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    delete (this.game as any).underpassEchoFight;
  }
}
