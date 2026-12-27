import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { buildHeli, animateHeli, type HeliModel } from '../entities/Aircraft';

const CX = 451, CZ = -41;
const DURATION = 240;
const FLARE_EVERY = 25;
const RING_R = 6;
const _v = new THREE.Vector3();

interface Crate {
  x: number; z: number;
  mesh: THREE.Mesh;
  ring: InstHandle;
  state: 'ground' | 'slung' | 'done';
}

export class HeliSlingChase implements System {
  static anchor = { x: CX, z: -41, r: 110 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private crates: Crate[] = [];
  private crateGeo: THREE.BoxGeometry | null = null;
  private cable: THREE.Mesh | null = null;
  private cableGeo: THREE.CylinderGeometry | null = null;
  private flareMesh: THREE.Mesh | null = null;
  private flareGeo: THREE.SphereGeometry | null = null;
  private startRing!: InstHandle;
  private hoop!: InstHandle;
  private rival: HeliModel | null = null;
  private rivalPos = new THREE.Vector3(CX + 20, 30, CZ - 20);
  private shadowTarget = new THREE.Vector3(CX + 20, 30, CZ - 20);
  private shadowA = 0.8;
  private shadowAcc = 0;

  private active = false;
  private phase: 'hook' | 'ring' = 'hook';
  private crateIdx = 0;
  private ringIdx = 0;
  private rings: { x: number; y: number; z: number }[] = [];
  private timeLeft = DURATION;
  private flareCd = FLARE_EVERY;
  private flareT = -1;
  private flareFrom = new THREE.Vector3();
  private delivered = 0;

  constructor(private game: Game) {
    (game as any).heliSlingChase = this;
    this.group.name = 'heli-sling-chase';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
  }

  private build() {
    const offsets: [number, number][] = [[0, -69], [69, 0], [0, 71]];
    this.crateGeo = new THREE.BoxGeometry(2.6, 2, 2.6);
    const crateMat = mats.std({ color: 0xb5772e, roughness: 0.85 });
    const lidMat = mats.std({ color: 0x6b4a1d, roughness: 0.9 });
    for (let i = 0; i < 3; i++) {
      const mesh = new THREE.Mesh(this.crateGeo, crateMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(CX + offsets[i][0], 1.2, CZ + offsets[i][1]);
      mesh.userData.lid = null;
      this.group.add(mesh);
      const lid = new THREE.Mesh(this.crateGeo, lidMat);
      lid.scale.set(1.05, 0.25, 1.05);
      lid.position.set(0, 1.1, 0);
      lid.castShadow = false;
      mesh.add(lid);
      const ring = inst.add('ring', { x: mesh.position.x, y: 0.06, z: mesh.position.z, scale: 3.2, color: 0xffd23f, owner: this.group });
      this.crates.push({ x: mesh.position.x, z: mesh.position.z, mesh, ring, state: 'ground' });
    }
    this.cableGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 6);
    this.cable = new THREE.Mesh(this.cableGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.6 }));
    this.cable.visible = false;
    this.cable.castShadow = false;
    this.group.add(this.cable);
    this.flareGeo = new THREE.SphereGeometry(0.35, 10, 8);
    this.flareMesh = new THREE.Mesh(this.flareGeo, mats.unique({ color: 0xff8833, emissive: 0xff4400, emissiveIntensity: 2.4 }));
    this.flareMesh.visible = false;
    this.group.add(this.flareMesh);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 9, color: 0x7fd1ff, owner: this.group });
    this.hoop = inst.add('hoopThick', { x: CX, y: 18, z: CZ, scale: RING_R, color: 0xffd23f, owner: this.group });
    this.hoop.setVisible(false);
    this.rival = buildHeli('police');
    this.rival.gun.visible = false;
    this.rival.group.name = 'heli-sling-rival';
    this.rival.group.visible = false;
    this.group.add(this.rival.group);
  }

  busy() { return this.active; }

  debug() { return { active: this.active, visible: this.group.visible }; }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 20; }

  private flyingHeli(): { position: THREE.Vector3; speed?: number } | null {
    return ((this.game as any).flying ?? null) as { position: THREE.Vector3; speed?: number } | null;
  }

  private start() {
    if (this.active || !this.inHours()) return;
    const heli = this.flyingHeli();
    if (!heli) { this.game.hud.toast('NEED A HELICOPTER', 'Fly in first'); return; }
    this.active = true;
    this.phase = 'hook';
    this.crateIdx = 0;
    this.ringIdx = 0;
    this.timeLeft = DURATION;
    this.flareCd = FLARE_EVERY;
    this.flareT = -1;
    this.delivered = 0;
    for (const c of this.crates) {
      c.state = 'ground';
      c.mesh.visible = true;
      c.mesh.position.set(c.x, 1.2, c.z);
      c.ring.setVisible(true);
    }
    this.rivalPos.set(heli.position.x + 26, heli.position.y + 8, heli.position.z - 26);
    this.shadowTarget.copy(this.rivalPos);
    if (this.rival) { this.rival.group.visible = true; this.rival.group.position.copy(this.rivalPos); }
    (this.game as any).wanted?.addHeat?.(80);
    this.game.bus.emit('mission', { kind: 'start', id: 'heli-sling-chase', text: 'Sling 3 crates through the drop rings' });
    this.game.hud.toast('HELI SLING CHASE', 'Hook the blipped crate, then thread 2 rings');
  }

  private makeRings(c: Crate) {
    const a = Math.atan2(c.z - CZ, c.x - CX);
    this.rings = [
      { x: c.x + Math.cos(a) * 28, y: 17, z: c.z + Math.sin(a) * 28 },
      { x: c.x + Math.cos(a + 0.7) * 52, y: 21, z: c.z + Math.sin(a + 0.7) * 52 },
    ];
  }

  private attach() {
    const c = this.crates[this.crateIdx];
    const heli = this.flyingHeli();
    if (!this.active || !c || !heli || c.state !== 'ground') return;
    const dy = heli.position.y - c.mesh.position.y;
    if (dy > 32 || dy < 3) { this.game.hud.toast('WRONG HEIGHT', 'Hover lower, over the crate'); return; }
    c.state = 'slung';
    this.phase = 'ring';
    this.ringIdx = 0;
    this.makeRings(c);
    c.ring.setVisible(false);
    this.hoop.setVisible(true);
    this.game.hud.toast('SLUNG', 'Fly through both rings');
  }

  private dropCrate(reason: string) {
    const c = this.crates[this.crateIdx];
    if (!c || c.state !== 'slung') return;
    c.state = 'ground';
    c.mesh.position.set(c.x, 1.2, c.z);
    c.ring.setVisible(true);
    this.phase = 'hook';
    this.ringIdx = 0;
    this.hoop.setVisible(false);
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('SLING CUT', `${reason} - 10 seconds lost`);
  }

  private deliver() {
    const c = this.crates[this.crateIdx];
    const heli = this.flyingHeli();
    const speed = heli?.speed ?? 0;
    const pay = speed > 12 ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'sling delivery' });
    this.game.hud.toast(speed > 12 ? 'SPEED BONUS' : 'RING THREADED', `+${pay} dollars`);
    this.ringIdx++;
    if (this.ringIdx >= 2) {
      if (c) { c.state = 'done'; c.mesh.visible = false; }
      this.delivered++;
      this.crateIdx++;
      this.phase = 'hook';
      this.hoop.setVisible(false);
      if (this.crateIdx >= 3) this.finish(true);
      else {
        this.crates[this.crateIdx].ring.setVisible(true);
        this.game.hud.toast('CRATE DELIVERED', `Next crate ${this.crateIdx + 1} of 3`);
      }
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.hoop.setVisible(false);
    if (this.cable) this.cable.visible = false;
    if (this.flareMesh) this.flareMesh.visible = false;
    if (this.rival) this.rival.group.visible = false;
    for (const c of this.crates) c.ring.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'heli sling chase finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'heli-sling-chase' });
      this.game.hud.toast('SLING CHASE DONE', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'heli-sling-chase' });
      this.game.hud.toast('CHASE LOST', 'Get back in a heli and try again');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateRival(dt: number) {
    const heli = this.flyingHeli();
    if (!this.rival || !heli) return;
    this.shadowAcc += dt;
    if (this.shadowAcc >= 1) {
      this.shadowAcc = 0;
      this.shadowA += 0.55;
      const r = Math.max(19, 30 - this.delivered * 3.5);
      _v.set(Math.cos(this.shadowA) * r, 0, Math.sin(this.shadowA) * r);
      this.shadowTarget.copy(heli.position).add(_v);
      this.shadowTarget.y += 8;
      this.shadowTarget.y = Math.max(this.shadowTarget.y, 14);
    }
    this.rivalPos.lerp(this.shadowTarget, Math.min(1, 2.2 * dt));
    this.rival.group.position.copy(this.rivalPos);
    _v.subVectors(heli.position, this.rivalPos);
    if (_v.lengthSq() > 0.1) this.rival.group.rotation.y = Math.atan2(_v.x, _v.z);
    this.rival.group.rotation.z = Math.sin(this.game.time * 1.3) * 0.06;
    animateHeli(this.rival, 1, this.game.time, dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    const hours = this.inHours();
    if (!this.active) {
      this.group.visible = hours && !far;
      this.startRing.setVisible(hours && !far);
      for (const c of this.crates) { c.mesh.visible = hours; c.ring.setVisible(false); }
      this.setHud(hours ? 'HELI SLING CHASE 11:00-20:00 - fly a heli near the marker' : 'HELI SLING CHASE opens 11:00');
      const heli = this.flyingHeli();
      if (heli && hours && (heli.position.x - CX) ** 2 + (heli.position.z - CZ) ** 2 < 150 * 150 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'heli-sling-start', x: heli.position.x, y: heli.position.y, z: heli.position.z, r: 12, priority: 5, vehicleOk: true,
          label: `Start heli sling chase - finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.group.visible = true;
    this.startRing.setVisible(false);
    const heli = this.flyingHeli();
    if (!heli || this.game.dead) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    // hook offer
    const cur = this.crates[this.crateIdx];
    if (this.phase === 'hook' && cur && cur.state === 'ground') {
      this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'heli-sling-hook', x: cur.x, y: 2, z: cur.z, r: 18, priority: 8, vehicleOk: true, hold: 1.5,
        label: `Hook crate ${this.crateIdx + 1} of 3 - hold to sling`,
        act: () => this.attach(),
      });
    } else if (this.phase === 'ring' && this.rings[this.ringIdx]) {
      const r = this.rings[this.ringIdx];
      this.blip.x = r.x; this.blip.z = r.z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.hoop.set(r.x, r.y, r.z, RING_R, Math.atan2(r.x - heli.position.x, r.z - heli.position.z));
      this.hoop.setColor(0x3cdc5a);
      // slung crate hangs 6.5 m below the heli
      if (cur && cur.state === 'slung') {
        cur.mesh.position.set(heli.position.x, heli.position.y - 6.5, heli.position.z);
        cur.mesh.rotation.y += dt * 0.4;
        if (this.cable) {
          this.cable.visible = true;
          this.cable.position.set(heli.position.x, heli.position.y - 3.25, heli.position.z);
          this.cable.scale.set(1, 6.5, 1);
        }
        const d = Math.hypot(cur.mesh.position.x - r.x, cur.mesh.position.y - r.y, cur.mesh.position.z - r.z);
        if (d < RING_R) this.deliver();
      }
    }
    // rival + flare
    this.updateRival(dt);
    if (this.flareT >= 0 && this.flareMesh) {
      this.flareT += dt;
      const k = Math.min(1, this.flareT / 0.9);
      this.flareMesh.visible = true;
      this.flareMesh.position.lerpVectors(this.flareFrom, heli.position, k);
      if (this.flareT >= 0.9) {
        this.flareMesh.visible = false;
        this.flareT = -1;
        this.flareCd = FLARE_EVERY;
        if (this.rivalPos.distanceTo(heli.position) < 20 && this.crates[this.crateIdx]?.state === 'slung') {
          this.dropCrate('Flare cut the cable');
        } else {
          this.game.hud.toast('FLARE MISSED', 'Keep the rival heli over 20 m away');
        }
      }
    } else {
      this.flareCd -= dt;
      if (this.flareCd <= 0) {
        this.flareCd = FLARE_EVERY;
        this.flareT = 0;
        this.flareFrom.copy(this.rivalPos);
        this.flareFrom.y -= 1.5;
        this.game.hud.toast('INCOMING FLARE', 'Rival heli fired - get clear');
      }
    }
    this.setHud(`SLING ${this.crateIdx + 1}/3 ${this.phase === 'hook' ? 'HOOK' : `RING ${this.ringIdx + 1}/2`}  ${Math.ceil(this.timeLeft)}s`);
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.crateGeo?.dispose(); this.cableGeo?.dispose(); this.flareGeo?.dispose();
    for (const c of this.crates) c.ring.remove();
    this.startRing.remove(); this.hoop.remove();
    this.rival?.dispose();
    this.hud?.remove();
    delete (this.game as any).heliSlingChase;
  }
}
