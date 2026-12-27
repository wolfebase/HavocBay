import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { buildHeli, animateHeli, type HeliModel } from '../entities/Aircraft';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 770, CZ = 170;
const DURATION = 240;
const PENDULUM_S = 12;
const SWING_MAX_DEG = 38;
const HOOK_LIMIT_DEG = 20;
const CABLE_LEN = 12;
const HOVER_Y = 14;
const NEAR = 300;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface CrateState {
  x: number; z: number;
  mesh: THREE.Mesh;
  ring: InstHandle;
  state: 'ground' | 'slung' | 'done';
}

export class HeliCableScoop implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private crates: CrateState[] = [];
  private crateGeo = new THREE.BoxGeometry(2.6, 2, 2.6);
  private cable: THREE.Mesh | null = null;
  private cableGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
  private dropRing!: InstHandle;
  private startRing!: InstHandle;
  private scripted: HeliModel | null = null;
  private scriptedPos = new THREE.Vector3(CX, 1.75, CZ);
  private crew: CharacterModel | null = null;
  private crewWp = 0;
  private crewCd = 0;

  private active = false;
  private phase: 'hook' | 'ferry' = 'hook';
  private crateIdx = 0;
  private timeLeft = DURATION;
  private crateAge = 0;
  private delivered = 0;
  private swingDeg = 0;
  private swingAcc = 0;
  private swingBad = false;

  constructor(private game: Game) {
    (game as any).heliCableScoop = this;
    this.group.name = 'heli-cable-scoop';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
  }

  private build() {
    const padOffsets: [number, number][] = [[-45, -30], [45, -35], [-40, 35], [45, 40]];
    const crateMat = mats.std({ color: 0xb5772e, roughness: 0.85 });
    for (let i = 0; i < 4; i++) {
      const x = CX + padOffsets[i][0], z = CZ + padOffsets[i][1];
      const mesh = new THREE.Mesh(this.crateGeo, crateMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(x, 1.2, z);
      this.group.add(mesh);
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 3.4, color: 0xffd23f, owner: this.group });
      this.crates.push({ x, z, mesh, ring, state: 'ground' });
    }
    this.dropRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5, color: 0x3cdc5a, owner: this.group });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 9, color: 0x7fd1ff, owner: this.group });
    this.cable = new THREE.Mesh(this.cableGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.6 }));
    this.cable.visible = false;
    this.cable.castShadow = false;
    this.cable.frustumCulled = false;
    this.group.add(this.cable);
    this.scripted = buildHeli('civil');
    this.scripted.gun.visible = false;
    this.scripted.group.name = 'heli-cable-scoop-scripted';
    this.scripted.group.position.copy(this.scriptedPos);
    this.group.add(this.scripted.group);
    const crew = new CharacterModel(MODELS.man);
    crew.applyLook(randomLook('worker', false, () => 0.31));
    crew.object.position.set(CX - 48, 0, CZ - 28);
    crew.whenReady.then(() => { if (!this.disposed) { try { crew.play('walk', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(crew.object);
    this.crew = crew;
  }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, phase: this.phase, crate: this.crateIdx, swing: Math.round(this.swingDeg), left: Math.ceil(this.timeLeft) }; }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  private realHeli(): { position: THREE.Vector3; speed?: number } | null {
    const f = (this.game as any).flying as { position: THREE.Vector3; speed?: number } | null | undefined;
    return f?.position ? f : null;
  }

  private heliPos(out: THREE.Vector3): { real: boolean; speed: number } {
    const real = this.realHeli();
    if (real) { out.copy(real.position); return { real: true, speed: real.speed ?? 0 }; }
    out.copy(this.scriptedPos);
    return { real: false, speed: 0 };
  }

  private crewWaypoints(): { x: number; z: number }[] {
    return [
      { x: CX - 48, z: CZ - 28 }, { x: CX + 48, z: CZ - 30 },
      { x: CX + 48, z: CZ + 42 }, { x: CX - 48, z: CZ + 42 },
    ];
  }

  private start() {
    if (this.active || !this.inHours()) return;
    this.active = true;
    this.phase = 'hook';
    this.crateIdx = 0;
    this.timeLeft = DURATION;
    this.crateAge = 0;
    this.delivered = 0;
    this.swingAcc = 0;
    this.crewCd = 0;
    for (const c of this.crates) {
      c.state = 'ground';
      c.mesh.visible = true;
      c.mesh.position.set(c.x, 1.2, c.z);
      c.mesh.rotation.set(0, 0, 0);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'heli-cable-scoop', text: 'Hook 4 swinging crates and ferry them to the drop pad' });
    this.game.hud.toast('HELI CABLE SCOOP', 'Hook the blipped crate, then ferry it to the green drop pad');
    this.playTone();
  }

  private hook() {
    if (!this.active || this.phase !== 'hook') return;
    const cur = this.crates[this.crateIdx];
    const heli = this.realHeli();
    if (!cur || cur.state !== 'ground') return;
    const hp = _v;
    this.heliPos(hp);
    const horiz = Math.hypot(hp.x - cur.x, hp.z - cur.z);
    const alt = hp.y - 1.2;
    if (heli && (horiz > 13 || alt < 5 || alt > 24)) { this.game.hud.toast('WRONG HEIGHT', 'Hover 5-24 m above the crate'); return; }
    if (!heli && horiz > 13) return;
    if (Math.abs(this.swingDeg) > HOOK_LIMIT_DEG) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SWING TOO WIDE', `Swing ${Math.round(this.swingDeg)} degrees - wait for under 20. -10 seconds`);
      return;
    }
    cur.state = 'slung';
    this.phase = 'ferry';
    cur.ring.setVisible(false);
    const pay = this.crateAge < 40 ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'cable scoop hook' });
    this.game.hud.toast(this.crateAge < 40 ? 'FAST HOOK - DOUBLE PAY' : 'HOOKED', `+${pay} dollars - ferry it to the drop pad`);
    this.playTone();
  }

  private deliver() {
    if (!this.active || this.phase !== 'ferry') return;
    const cur = this.crates[this.crateIdx];
    if (!cur || cur.state !== 'slung') return;
    if (Math.abs(this.swingDeg) > HOOK_LIMIT_DEG) { this.game.hud.toast('SWING TOO WIDE', `Wait for the swing to settle under 20 degrees`); return; }
    const hp = _v;
    this.heliPos(hp);
    if (Math.hypot(hp.x - CX, hp.z - CZ) > 16 || hp.y < 3 || hp.y > 22) { this.game.hud.toast('NOT OVER THE DROP PAD', 'Fly lower over the green pad'); return; }
    cur.state = 'done';
    cur.mesh.position.set(CX - 4 + this.delivered * 2.8, 1.2, CZ - 2.5);
    cur.mesh.rotation.set(0, 0.3 * this.delivered, 0);
    this.delivered++;
    if (this.cable) this.cable.visible = false;
    this.game.hud.toast('CRATE DELIVERED', `${this.delivered} of 4 landed`);
    this.playTone();
    if (this.crateIdx >= 3) { this.finish(true); return; }
    this.crateIdx++;
    this.phase = 'hook';
    this.crateAge = 0;
    this.crates[this.crateIdx].ring.setVisible(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (this.cable) this.cable.visible = false;
    for (const c of this.crates) c.ring.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'heli cable scoop finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'heli-cable-scoop' });
      this.game.hud.toast('SCOOP COMPLETE', `All 4 crates - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'heli-cable-scoop' });
      this.game.hud.toast('SCOOP LOST', 'Out of time - get back in a heli and try again');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private playTone() {
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private updateScripted(dt: number) {
    if (!this.scripted) return;
    const show = !this.realHeli();
    this.scripted.group.visible = show;
    if (!show) return;
    let tx = CX, tz = CZ, ty = 1.75;
    if (this.active) {
      const target = this.phase === 'hook' ? this.crates[this.crateIdx] : null;
      tx = target ? target.x : CX;
      tz = target ? target.z : CZ;
      ty = HOVER_Y + Math.sin(this.game.time * 1.2) * 0.4;
    }
    const dx = tx - this.scriptedPos.x, dz = tz - this.scriptedPos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 2.5) {
      const step = Math.min(dist, 14 * dt);
      this.scriptedPos.x += (dx / dist) * step;
      this.scriptedPos.z += (dz / dist) * step;
      this.scripted.group.rotation.y = Math.atan2(dx, dz);
    }
    this.scriptedPos.y += (ty - this.scriptedPos.y) * Math.min(1, 1.6 * dt);
    this.scripted.group.position.copy(this.scriptedPos);
    animateHeli(this.scripted, this.active ? 1 : 0.25, this.game.time, dt);
  }

  private updateCrew(dt: number) {
    if (!this.crew) return;
    const wps = this.crewWaypoints();
    const wp = wps[this.crewWp];
    const o = this.crew.object;
    const dx = wp.x - o.position.x, dz = wp.z - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 2) { this.crewWp = (this.crewWp + 1) % wps.length; return; }
    const step = 2.2 * dt;
    o.position.x += (dx / dist) * step;
    o.position.z += (dz / dist) * step;
    o.rotation.y = Math.atan2(dx, dz);
    try { this.crew.update(dt); } catch { /* model still loading */ }
  }

  private swingCheck1Hz() {
    this.swingBad = Math.abs(this.swingDeg) > HOOK_LIMIT_DEG;
    if (!this.active) return;
    this.crewCd = Math.max(0, this.crewCd - 1);
    if (this.crewCd > 0 || !this.crew) return;
    const o = this.crew.object.position;
    const nearPad = this.crates.some((c) => Math.hypot(o.x - c.x, o.z - c.z) < 5) || Math.hypot(o.x - CX, o.z - CZ) < 5;
    if (!nearPad) return;
    this.crewCd = 12;
    try { this.game.wanted?.addHeat?.(25); } catch { /* heat optional */ }
    this.game.hud.toast('CREW SPOTTED YOU', 'Ground crew flagged the scoop - +25 heat');
  }

  private updateSlungCrate() {
    const cur = this.crates[this.crateIdx];
    if (!cur || cur.state !== 'slung') { if (this.cable) this.cable.visible = false; return; }
    const hp = _v;
    const src = this.heliPos(hp);
    void src;
    const rad = (this.swingDeg * Math.PI) / 180;
    const axisA = this.game.time * 0.12;
    const ax = Math.cos(axisA), az = Math.sin(axisA);
    const sway = Math.sin(rad) * CABLE_LEN;
    const crateX = hp.x + ax * sway;
    const crateZ = hp.z + az * sway;
    const crateY = hp.y - 1.6 - CABLE_LEN * Math.cos(rad);
    cur.mesh.position.set(crateX, Math.max(1.2, crateY), crateZ);
    cur.mesh.rotation.y += 0.15;
    if (this.cable) {
      const topX = hp.x, topY = hp.y - 1.6, topZ = hp.z;
      _v2.set(cur.mesh.position.x, cur.mesh.position.y + 1, cur.mesh.position.z).sub(_v.set(topX, topY, topZ));
      const len = _v2.length();
      this.cable.visible = len > 0.5;
      if (len > 0.5) {
        this.cable.position.set((topX + cur.mesh.position.x) / 2, (topY + cur.mesh.position.y + 1) / 2, (topZ + cur.mesh.position.z) / 2);
        this.cable.scale.set(1, len, 1);
        this.cable.quaternion.setFromUnitVectors(_up, _v2.normalize());
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    const hours = this.inHours();
    this.group.visible = true;
    this.swingDeg = Math.sin((this.game.time * 2 * Math.PI) / PENDULUM_S) * SWING_MAX_DEG;
    this.swingAcc += dt;
    if (this.swingAcc >= 1) { this.swingAcc = 0; this.swingCheck1Hz(); }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 150 * 150) {
      this.updateCrew(dt);
    }
    if (!this.active) {
      this.startRing.setVisible(hours);
      this.dropRing.setVisible(hours);
      for (const c of this.crates) { c.mesh.visible = hours; c.ring.setVisible(false); }
      if (this.cable) this.cable.visible = false;
      this.updateScripted(dt);
      this.setHud(hours ? 'HELI CABLE SCOOP 08:00-20:00 - hook 4 swinging crates, finish pays 2500 dollars' : 'HELI CABLE SCOOP opens 08:00');
      if (!hours || this.game.dead) return;
      const heli = this.realHeli();
      if (heli && Math.hypot(heli.position.x - CX, heli.position.z - CZ) < 160) {
        (this.game as any).interact?.offer({
          id: 'heli-cable-scoop-start', x: heli.position.x, y: heli.position.y, z: heli.position.z, r: 12, priority: 5, vehicleOk: true,
          label: `Start heli cable scoop - 4 crates, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      } else {
        const p = this.game.player.position;
        if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 10) {
          (this.game as any).interact?.offer({
            id: 'heli-cable-scoop-start-ground', x: CX, y: 1, z: CZ, r: 10, priority: 5,
            label: `Start heli cable scoop - scripted heli, finish pays ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      }
      return;
    }
    this.startRing.setVisible(false);
    this.dropRing.setVisible(true);
    this.timeLeft -= dt;
    this.crateAge += dt;
    if (this.timeLeft <= 0 || this.game.dead) { this.finish(false); return; }
    this.updateScripted(dt);
    const cur = this.crates[this.crateIdx];
    if (this.phase === 'hook' && cur) {
      for (let i = 0; i < this.crates.length; i++) this.crates[i].ring.setVisible(i === this.crateIdx && this.crates[i].state === 'ground');
      this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'heli-cable-scoop-hook', x: cur.x, y: 2, z: cur.z, r: 18, priority: 8, vehicleOk: true, hold: 1.5,
        label: `Hook crate ${this.crateIdx + 1} of 4 - hold to drop the cable${Math.abs(this.swingDeg) > HOOK_LIMIT_DEG ? ` (swing ${Math.round(this.swingDeg)} degrees - too wide!)` : ` (swing ${Math.round(this.swingDeg)} degrees)`}`,
        act: () => this.hook(),
      });
      if (this.cable) this.cable.visible = false;
    } else if (this.phase === 'ferry') {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.updateSlungCrate();
      (this.game as any).interact?.offer({
        id: 'heli-cable-scoop-drop', x: CX, y: 2, z: CZ, r: 18, priority: 8, vehicleOk: true, hold: 1.5,
        label: `Drop crate ${this.crateIdx + 1} of 4 on the drop pad - hold to release`,
        act: () => this.deliver(),
      });
    }
    this.setHud(`CABLE SCOOP ${this.delivered + (this.phase === 'ferry' ? 1 : 0)}/4 ${this.phase === 'hook' ? 'HOOK' : 'FERRY'} - swing ${Math.round(this.swingDeg)} degrees - ${Math.ceil(this.timeLeft)}s left`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.scripted?.dispose();
    if (this.crew) { this.group.remove(this.crew.object); this.crew = null; }
    for (const c of this.crates) c.ring.remove();
    this.dropRing.remove();
    this.startRing.remove();
    this.crateGeo.dispose();
    this.cableGeo.dispose();
    this.hud?.remove();
    delete (this.game as any).heliCableScoop;
  }
}
