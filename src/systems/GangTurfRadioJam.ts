import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -424, CZ = -132;
const OPEN_H = 17, CLOSE_H = 23;
const RUN_TIME = 240;
const JAM_HOLD = 1.5;
const REBROADCAST_S = 25;
const BROADCAST_S = 4;
const CATCH_R = 3;
const NEAR = 350;

interface Node {
  x: number; z: number; h: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  ring: InstHandle;
  jammed: boolean;
  nextCast: number;
  casting: number;
}

const TURF_KEYS: Array<[string, number, number]> = [
  ['downtown', 41, 41], ['midtown', -123, -123], ['neon', 123, 123],
  ['docks', -369, 41], ['suburbs', 369, -123], ['beach', 41, 369],
];

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class GangTurfRadioJam implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private nodes: Node[] = [];
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3(CX - 18, 0, CZ - 10);
  private pedTarget = 0;
  private pedCatchCd = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 10 };
  private consoleRing: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private runT = 0;
  private cooldown = 0;
  private wins = 0;
  private castPulse = 0;

  constructor(private game: Game) {
    (game as any).gangTurfRadioJam = this;
    this.group.name = 'gang-turf-radio-jam';
    game.gfx.scene.add(this.group);
    this.buildTowers();
    this.buildNodes();
    this.buildPed();
    this.consoleRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5533, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down - the rival signal held'); });
  }

  private buildTowers() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      geo.translate(x, y, z);
      parts.push(tinted(geo, color));
    };
    const spots: Array<[number, number, number]> = [[-22, -10, 18], [-4, -14, 14], [0, 10, 16], [-20, 12, 12]];
    for (const [ox, oz, h] of spots) {
      const x = CX + ox, z = CZ + oz;
      put(new THREE.BoxGeometry(0.35, h, 0.35), x - 1.1, h / 2, z - 1.1, 0x9aa3ad);
      put(new THREE.BoxGeometry(0.35, h, 0.35), x + 1.1, h / 2, z - 1.1, 0x9aa3ad);
      put(new THREE.BoxGeometry(0.35, h, 0.35), x - 1.1, h / 2, z + 1.1, 0x9aa3ad);
      put(new THREE.BoxGeometry(0.35, h, 0.35), x + 1.1, h / 2, z + 1.1, 0x9aa3ad);
      for (let i = 1; i < 4; i++) {
        const y = (h * i) / 4;
        put(new THREE.BoxGeometry(3, 0.22, 0.22), x, y, z - 1.1, 0x6b7480);
        put(new THREE.BoxGeometry(3, 0.22, 0.22), x, y, z + 1.1, 0x6b7480);
        put(new THREE.BoxGeometry(0.22, 0.22, 3), x - 1.1, y, z, 0x6b7480);
        put(new THREE.BoxGeometry(0.22, 0.22, 3), x + 1.1, y, z, 0x6b7480);
      }
      put(new THREE.BoxGeometry(3.4, 1.1, 3.4), x, 0.55, z, 0x3c4148);
      put(new THREE.BoxGeometry(1.2, 2.6, 1.2), x, h + 1.3, z, 0xc23b2e);
      put(new THREE.CylinderGeometry(1.5, 0.5, 0.5, 10), x, h + 0.6, z, 0xd8dde2);
      put(new THREE.BoxGeometry(0.25, 3.2, 0.25), x, h + 1.6, z, 0xffd23f);
    }
    put(new THREE.BoxGeometry(2.4, 1.3, 1.4), CX, 0.65, CZ, 0x2e6b34);
    put(new THREE.BoxGeometry(0.9, 0.5, 0.9), CX, 1.55, CZ, 0xff5533);
    put(new THREE.BoxGeometry(2, 1, 1.4), CX - 4, 0.5, CZ + 3, 0x5a4632);
    put(new THREE.BoxGeometry(1.6, 0.9, 1.2), CX + 4.5, 0.45, CZ - 3, 0x4a5560);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildNodes() {
    const spots: Array<[number, number, number]> = [[-22, -10, 18], [-4, -14, 14], [0, 10, 16], [-20, 12, 12]];
    for (let i = 0; i < spots.length; i++) {
      const [ox, oz, h] = spots[i];
      const x = CX + ox, z = CZ + oz;
      const mat = mats.unique({ color: 0xff3344, emissive: 0xff3344, emissiveIntensity: 1.2, roughness: 0.4 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.6, 1.1), mat);
      mesh.position.set(x, h + 0.4, z);
      mesh.castShadow = false;
      this.group.add(mesh);
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 3.2, color: 0xff3344, owner: this.group });
      this.nodes.push({ x, z, h, mesh, mat, ring, jammed: false, nextCast: 6 + i * 6, casting: 0 });
    }
  }

  private buildPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.42));
      m.object.position.copy(this.pedPos);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private wantedBonus(): boolean { return this.game.wanted.level > 0; }

  private pay(amount: number, reason: string): number {
    const v = this.wantedBonus() ? Math.round(amount * 1.25) : amount;
    this.game.bus.emit('cash', { amount: v, reason });
    return v;
  }

  private beep(file: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private startRun() {
    if (this.active || this.cooldown > 0 || !this.inHours() || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_TIME; this.runT = 0;
    for (const n of this.nodes) { n.jammed = false; n.casting = 0; n.nextCast = 6 + this.nodes.indexOf(n) * 6; n.mat.emissive.setHex(0xff3344); n.mat.color.setHex(0xff3344); n.ring.setColor(0xff3344); }
    this.game.bus.emit('mission', { kind: 'start', id: 'gang-turf-radio-jam', text: 'Jam 4 rival radio nodes' });
    this.game.hud.toast('RADIO JAM STARTED', `Jam 4 rival nodes in ${RUN_TIME / 60} minutes - hold the prompt at each tower`);
    this.beep('bong_001.ogg', 0.6);
  }

  private jamNode(i: number) {
    if (!this.active || i !== this.idx || this.nodes[i].jammed) return;
    const n = this.nodes[i];
    const wasCasting = n.casting > 0;
    n.jammed = true; n.casting = 0;
    n.mat.emissive.setHex(0x3cdc5a); n.mat.color.setHex(0x3cdc5a);
    n.ring.setColor(0x3cdc5a);
    const got = this.pay(PAY.petty, `radio jam: node ${i + 1}`);
    this.beep('click_001.ogg', 0.6);
    if (wasCasting) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast(`NODE ${i + 1} JAMMED`, `-${10}s - you hit it mid-broadcast · +${got} dollars${this.wantedBonus() ? ' (wanted +25%)' : ''}`);
    } else {
      this.game.hud.toast(`NODE ${i + 1} JAMMED`, `+${got} dollars${this.wantedBonus() ? ' (wanted +25%)' : ''}`);
    }
    this.idx++;
    if (this.idx >= this.nodes.length) this.finishRun();
  }

  private flipBlock() {
    const gt: any = this.game.feature<any>('GangTerritories');
    if (!gt) { this.game.hud.toast('BLOCK CONTESTED', 'GangTerritories is not loaded - radio silenced, block marked contested'); return; }
    let best = TURF_KEYS[0];
    let bd = Infinity;
    for (const t of TURF_KEYS) { const d = (CX - t[1]) ** 2 + (CZ - t[2]) ** 2; if (d < bd) { bd = d; best = t; } }
    const methods = ['flipTerritory', 'claimTerritory', 'flipBlock', 'flip', 'claim', 'takeTerritory'];
    for (const name of methods) {
      const fn = gt[name];
      if (typeof fn !== 'function') continue;
      try {
        const r = fn.call(gt, best[0]);
        if (r !== false) { this.game.hud.toast('BLOCK FLIPPED', `${best[0].toUpperCase()} flipped via GangTerritories`); return; }
      } catch { /* try next shape */ }
      try {
        const r = fn.call(gt, { key: best[0], x: best[1], z: best[2] });
        if (r !== false) { this.game.hud.toast('BLOCK FLIPPED', `${best[0].toUpperCase()} flipped via GangTerritories`); return; }
      } catch { /* try next method */ }
    }
    this.game.hud.toast('BLOCK CONTESTED', 'No claim API on GangTerritories - rival radio silenced, block stays contested');
  }

  private finishRun() {
    const got = this.pay(PAY.big, 'radio jam: block flipped');
    this.wins++;
    this.game.bus.emit('mission', { kind: 'pass', id: 'gang-turf-radio-jam', text: 'All 4 nodes jammed' });
    this.flipBlock();
    this.game.hud.toast('ALL NODES JAMMED', `+${got} dollars${this.wantedBonus() ? ' (wanted +25%)' : ''} - block flipped`);
    this.beep('bong_001.ogg', 0.7);
    this.active = false; this.cooldown = 20;
    this.setHud('');
  }

  private endRun(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false; this.cooldown = 20;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'gang-turf-radio-jam', text: msg });
    this.game.hud.toast(ok ? 'JAM COMPLETE' : 'JAM FAILED', msg);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updatePed(dt: number) {
    if (!this.ped) return;
    const waypoints: Array<[number, number]> = [[-18, -16], [-2, -16], [-2, 16], [-18, 16]];
    const [tx, tz] = waypoints[this.pedTarget % waypoints.length];
    const p = this.ped.object.position;
    const dx = CX + tx - p.x, dz = CZ + tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 1.5) { this.pedTarget++; return; }
    const step = Math.min(2.2 * dt, d);
    p.x += (dx / d) * step; p.z += (dz / d) * step;
    this.ped.object.rotation.y = Math.atan2(dx, dz);
    this.ped.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    const near = !far;
    this.group.visible = near && (this.active || this.inHours());
    if (!near) { this.setHud(''); return; }
    if (!this.active && !this.inHours()) { this.setHud(`RADIO JAM ${OPEN_H}:00-${CLOSE_H}:00 - rival towers at ${CX}, ${CZ}`); return; }
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.ped && this.ped.object) this.ped.object.visible = this.active || this.inHours();
    if (this.active) {
      this.runT += dt; this.timeLeft -= dt;
      if (this.game.dead) { this.endRun(false, 'You went down'); return; }
      if (this.timeLeft <= 0) { this.endRun(false, `Out of time - ${this.idx}/4 nodes jammed`); return; }
      const cur = this.nodes[this.idx];
      if (cur) {
        this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = cur.casting > 0 ? '#ff2222' : '#ff5533';
        this.game.frameBlips.push(this.blip);
        cur.ring.set(cur.x, 0.06, cur.z, 3.2 + Math.sin(this.runT * 6) * 0.4);
        cur.ring.setColor(cur.casting > 0 ? 0xff2222 : 0xff5533);
        cur.mat.emissiveIntensity = cur.casting > 0 ? 1.6 + Math.sin(this.runT * 14) * 0.6 : 1.1;
        if (!this.game.player.vehicle && !this.game.dead && (this.game.player.position.x - cur.x) ** 2 + (this.game.player.position.z - cur.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `radio-jam-node-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 3.5, priority: 6, hold: JAM_HOLD,
            label: `Jam node ${this.idx + 1} - ${PAY.petty} dollars${this.wantedBonus() ? ' (+25% wanted)' : ''}`,
            act: () => this.jamNode(this.idx),
          });
        }
      }
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        if (n.jammed) continue;
        if (n.casting > 0) {
          n.casting -= dt;
          n.mat.emissiveIntensity = 2 + Math.sin(this.runT * 14) * 0.7;
          if (n.casting <= 0) n.nextCast = this.runT + REBROADCAST_S;
        } else if (this.runT >= n.nextCast) {
          n.casting = BROADCAST_S;
          this.castPulse = 1;
          if (i === this.idx) this.game.hud.toast('NODE BROADCASTING', 'Jam it now - mid-broadcast jams cost 10 seconds');
        }
        if (i !== this.idx) n.ring.setColor(0x8a6a55);
      }
      this.updatePed(dt);
      if (this.ped && this.pedCatchCd <= 0) {
        const d2 = (this.game.player.position.x - this.ped.object.position.x) ** 2 + (this.game.player.position.z - this.ped.object.position.z) ** 2;
        if (d2 < CATCH_R * CATCH_R && !this.game.player.vehicle) {
          this.pedCatchCd = 5;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.shake = Math.max(this.game.shake, 0.04);
          this.beep('back_001.ogg', 0.6);
          this.game.hud.toast('CAUGHT BY THE CREW', '-10 seconds - the rival lookout spotted you');
        }
      }
      if (this.pedCatchCd > 0) this.pedCatchCd -= dt;
      this.setHud(`RADIO JAM ${this.idx}/4 - ${Math.ceil(this.timeLeft)}s left${this.wantedBonus() ? ' - WANTED +25%' : ''}`);
      return;
    }
    this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff5533';
    this.game.frameBlips.push(this.blip);
    this.consoleRing.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
    this.updatePed(dt);
    if (!this.game.player.vehicle && !this.game.dead && this.cooldown <= 0 && (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'radio-jam-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: 1,
        label: `Start radio jam - 4 nodes, ${PAY.big} dollars`,
        act: () => this.startRun(),
      });
    }
    this.setHud(this.cooldown > 0 ? `RADIO JAM - next run in ${Math.ceil(this.cooldown)}s` : `RADIO JAM ${OPEN_H}:00-${CLOSE_H}:00 - hold the prompt at the console - finish pays ${PAY.big} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, jammed: this.idx, timeLeft: Math.ceil(this.timeLeft), hour: Math.floor(this.game.gfx.timeOfDay), wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const n of this.nodes) n.mat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.consoleRing.remove();
    for (const n of this.nodes) n.ring.remove();
    this.nodes.length = 0;
    this.ped = null;
    this.hud?.remove();
    delete (this.game as any).gangTurfRadioJam;
  }
}
