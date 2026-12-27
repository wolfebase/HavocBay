import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 208, CZ = -581;
const NEAR = 300;
const RUN_TIME = 360;
const MATURE_AGE = 180;
const OPEN_H = 17, CLOSE_H = 24;
const TAG_COLORS = [0xff2d78, 0x2fd8ff, 0xffe93b, 0x7dff3b, 0xb46bff];
const WALL_OFFS: ReadonlyArray<readonly [number, number]> = [
  [-16, -10], [0, -18], [16, -10], [-18, 8], [18, 8],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _p = new THREE.Vector3();
const NEARBY_R2 = 30 * 30;
const FRESH_AGE = 15;

interface Wall {
  x: number; z: number; yaw: number; y: number;
  tagMesh: THREE.Mesh; tagMat: THREE.MeshBasicMaterial; tex: THREE.CanvasTexture;
  tagged: boolean; tagTime: number; matured: boolean; noticed: boolean;
}
interface Rival {
  model: CharacterModel; x: number; z: number; yaw: number;
  target: number; scrubStart: number; sightCd: number;
}

export class GraffitiTurfTag implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private walls: Wall[] = [];
  private rivals: Rival[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ - 12, color: '#ff2d78', size: 9 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private landed = 0;
  private hzAcc = 0;
  private lastHzT = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private myTex: THREE.Texture[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).graffitiTurfTag = this;
    this.group.name = 'graffiti-turf-tag';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < this.walls.length; i++) {
      _m.makeTranslation(this.walls[i].x, this.walls[i].y + 0.08, this.walls[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(TAG_COLORS[i]));
    }
    _m.makeTranslation(CX, this.gy(CX, CZ - 12) + 0.08, CZ - 12);
    this.rings.setMatrixAt(5, _m);
    this.rings.setColorAt(5, _c.setHex(0xffd23f));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9ec4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.restoreMatured();
  }

  private gy(x: number, z: number): number {
    try { const h = (this.game as any).city?.heightAt?.(x, z); if (typeof h === 'number' && isFinite(h)) return h; } catch { /* flat field fallback */ }
    return 0;
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const col = new THREE.Color(hex);
    const n = (g.attributes.position as THREE.BufferAttribute).count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }
  private remapUv(g: THREE.BufferGeometry, u0: number) {
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, u0 + uv.getX(i) * 0.5);
  }

  private build() {
    const wallMat = mats.std({ vertexColors: true, roughness: 0.9 });
    for (let i = 0; i < WALL_OFFS.length; i++) {
      const [ox, oz] = WALL_OFFS[i];
      const x = CX + ox, z = CZ + oz;
      const yaw = Math.atan2(CX - x, CZ - z);
      const ex = Math.cos(yaw) * 3.65, ez = Math.sin(yaw) * 3.65;
      const y = Math.min(this.gy(x + ex, z - ez), this.gy(x - ex, z + ez));
      const slabHex = i % 2 ? 0x9c9c96 : 0xa34c38;
      const capHex = new THREE.Color(slabHex).multiplyScalar(0.55).getHex();
      const footHex = new THREE.Color(slabHex).multiplyScalar(0.38).getHex();
      const parts: THREE.BufferGeometry[] = [];
      const slab = this.tint(new THREE.BoxGeometry(7, 3, 0.4).toNonIndexed(), slabHex); slab.translate(0, 1.5, 0); parts.push(slab);
      const cap = this.tint(new THREE.BoxGeometry(7.3, 0.2, 0.6).toNonIndexed(), capHex); cap.translate(0, 3.1, 0); parts.push(cap);
      const foot = this.tint(new THREE.BoxGeometry(7.3, 0.5, 0.7).toNonIndexed(), footHex); foot.translate(0, -0.35, 0); parts.push(foot);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) { this.myGeos.push(geo); const mesh = new THREE.Mesh(geo, wallMat); mesh.position.set(x, y, z); mesh.rotation.y = yaw; mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh); }
      const oldTex = this.makeOldAtlas(i); this.myTex.push(oldTex);
      const oldMat = mats.uniqueBasic({ map: oldTex, transparent: true }); this.myMats.push(oldMat);
      const front = new THREE.PlaneGeometry(5, 2.2).toNonIndexed(); this.remapUv(front, 0); front.translate(0, 1.55, 0.22);
      const back = new THREE.PlaneGeometry(5, 2.2).toNonIndexed(); back.rotateY(Math.PI); this.remapUv(back, 0.5); back.translate(0, 1.55, -0.22);
      const oldGeo = mergeGeometries([front, back], false); front.dispose(); back.dispose();
      if (oldGeo) { this.myGeos.push(oldGeo); const oldMesh = new THREE.Mesh(oldGeo, oldMat); oldMesh.position.set(x, y, z); oldMesh.rotation.y = yaw; oldMesh.renderOrder = 2; this.group.add(oldMesh); }
      const tex = this.makeTagTexture(i, true, 0); this.myTex.push(tex);
      const tagMat = mats.uniqueBasic({ map: tex, transparent: true }); this.myMats.push(tagMat);
      const tagGeo = new THREE.PlaneGeometry(5.6, 2.6).toNonIndexed(); tagGeo.translate(0, 1.55, 0.28); this.myGeos.push(tagGeo);
      const tagMesh = new THREE.Mesh(tagGeo, tagMat);
      tagMesh.position.set(x, y, z); tagMesh.rotation.y = yaw; tagMesh.visible = false; tagMesh.renderOrder = 3;
      this.group.add(tagMesh);
      this.walls.push({ x, z, yaw, y, tagMesh, tagMat, tex, tagged: false, tagTime: 0, matured: false, noticed: false });
    }
    const sy = this.gy(CX, CZ - 12);
    const dress: THREE.BufferGeometry[] = [];
    const table = this.tint(new THREE.BoxGeometry(2.4, 0.12, 0.8).toNonIndexed(), 0x6b4a2e); table.translate(-4, 0.88, 0); dress.push(table);
    for (const lx of [-5.1, -2.9]) { const leg = this.tint(new THREE.BoxGeometry(0.12, 0.85, 0.7).toNonIndexed(), 0x3b2a1c); leg.translate(lx, 0.43, 0); dress.push(leg); }
    for (let k = 0; k < 4; k++) { const can = this.tint(new THREE.BoxGeometry(0.28, 0.7, 0.28).toNonIndexed(), TAG_COLORS[k % TAG_COLORS.length]); can.translate(-4.6 + k * 0.45, 1.29, 0); dress.push(can); }
    const crate1 = this.tint(new THREE.BoxGeometry(0.85, 0.85, 0.85).toNonIndexed(), 0x8a6a40); crate1.translate(4.5, 0.43, 0); dress.push(crate1);
    const crate2 = this.tint(new THREE.BoxGeometry(0.7, 0.7, 0.7).toNonIndexed(), 0xa34c38); crate2.translate(4.5, 1.2, 0); dress.push(crate2);
    const crate3 = this.tint(new THREE.BoxGeometry(0.7, 0.7, 0.7).toNonIndexed(), 0x6b4a2e); crate3.translate(5.5, 0.35, 0.3); dress.push(crate3);
    // green barrel: real prop barrel below, at local (2.6, 0) on the dress ground
    const dressGeo = mergeGeometries(dress, false); dress.forEach((g) => g.dispose());
    if (dressGeo) { this.myGeos.push(dressGeo); const dm = new THREE.Mesh(dressGeo, mats.std({ vertexColors: true, roughness: 0.8 })); dm.position.set(CX, sy, CZ - 12); dm.castShadow = false; dm.receiveShadow = true; this.group.add(dm); }
    inst.add(prop('barrel'), { x: CX + 2.6, y: sy, z: CZ - 12, color: 0x2f8f5b, owner: this.group });
  }

  private makeOldAtlas(i: number): THREE.CanvasTexture {
    const f = this.makeTagTexture(i, false, 0), b = this.makeTagTexture(i, false, 1);
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const c = cv.getContext('2d')!;
    c.drawImage(f.image as HTMLCanvasElement, 0, 0); c.drawImage(b.image as HTMLCanvasElement, 256, 0);
    f.dispose(); b.dispose();
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    return tex;
  }

  private makeTagTexture(i: number, fresh: boolean, side = 0): THREE.CanvasTexture {
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 128;
    const c = cv.getContext('2d')!;
    const fade = (hex: number, k: number) => {
      const r = Math.round(((hex >> 16) & 255) * (1 - k) + 128 * k), g = Math.round(((hex >> 8) & 255) * (1 - k) + 128 * k), b = Math.round((hex & 255) * (1 - k) + 128 * k);
      return `rgb(${r},${g},${b})`;
    };
    const css = (hex: number) => fresh ? `#${hex.toString(16).padStart(6, '0')}` : fade(hex, 0.45);
    const c1 = css(TAG_COLORS[(i + side) % TAG_COLORS.length]), c2 = css(TAG_COLORS[(i + 2 + side) % TAG_COLORS.length]), c3 = css(TAG_COLORS[(i + 3 + side) % TAG_COLORS.length]);
    c.globalAlpha = fresh ? 1 : 0.6;
    c.save(); c.translate(128, 64); c.rotate(side ? 0.05 : -0.05);
    c.shadowColor = c1; c.shadowBlur = fresh ? 14 : 0;
    c.beginPath(); c.ellipse(-52, -6, 56, 42, -0.2, 0, Math.PI * 2); c.fillStyle = c1; c.fill(); c.shadowBlur = 0; c.lineWidth = 8; c.strokeStyle = '#111'; c.stroke();
    c.beginPath(); c.ellipse(-68, -18, 22, 12, -0.4, 0, Math.PI * 2); c.fillStyle = 'rgba(255,255,255,.8)'; c.fill();
    c.beginPath();
    for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2 - Math.PI / 2, r = k % 2 ? 14 : 32; const px = 58 + Math.cos(a) * r, py = -24 + Math.sin(a) * r; k ? c.lineTo(px, py) : c.moveTo(px, py); }
    c.closePath(); c.fillStyle = c2; c.fill(); c.lineWidth = 6; c.strokeStyle = '#111'; c.stroke();
    c.beginPath(); c.moveTo(-104, 38); c.bezierCurveTo(-40, 14, 40, 58, 108, 26); c.lineWidth = fresh ? 13 : 11; c.strokeStyle = c3; c.stroke();
    c.beginPath(); c.arc(84, 34, 14, 0, Math.PI * 2); c.fillStyle = c1; c.fill(); c.lineWidth = 5; c.strokeStyle = '#111'; c.stroke();
    c.font = '900 34px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.lineWidth = 9; c.strokeStyle = '#111'; c.strokeText(side ? 'BAY' : 'TAG', 0, 2);
    c.fillStyle = fresh ? '#fff' : 'rgba(255,255,255,.85)'; c.fillText(side ? 'BAY' : 'TAG', 0, 2);
    c.restore();
    if (!fresh) { c.globalAlpha = 0.3; c.fillStyle = '#8a8272'; for (let k = 0; k < 4; k++) c.fillRect(18 + k * 58 + (i % 3) * 6, 8 + (k % 2) * 34, 16, 108); c.globalAlpha = 1; }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    return tex;
  }

  private restoreMatured() {
    try {
      const raw = localStorage.getItem('havocbay-graffiti-matured');
      if (!raw) return;
      for (const i of JSON.parse(raw) as number[]) {
        const w = this.walls[i];
        if (w) { w.tagged = true; w.matured = true; w.tagTime = this.game.time - MATURE_AGE - 1; w.tagMesh.visible = true; }
      }
    } catch { /* first run */ }
  }

  private saveMatured() {
    try {
      const idx: number[] = [];
      this.walls.forEach((w, i) => { if (w.matured) idx.push(i); });
      localStorage.setItem('havocbay-graffiti-matured', JSON.stringify(idx));
    } catch { /* private mode */ }
  }

  busy(): boolean { return this.running; }
  get active(): boolean { return this.running; }
  debug() {
    let responding = 0, scrubbing = 0;
    for (const r of this.rivals) { if (r.target >= 0) responding++; if (r.scrubStart >= 0) scrubbing++; }
    return { active: this.running, visible: this.group.visible, tags: this.landed, timeLeft: Math.ceil(this.timeLeft), walls: this.walls.length, rivals: this.rivals.length, responding, scrubbing, matured: this.walls.filter((w) => w.matured).length };
  }

  start() { void this.startRun(); }
  stop() { if (this.running) this.endRun(false, true); }

  private async startRun() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('TAG FIELD CLOSED', 'Opens 17:00 - 24:00'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Rival', text: 'You spray my walls and I wipe them. Five tags before dark, or get out.' },
          { who: 'player', text: 'Five walls, six minutes. Deal.', choice: [{ label: 'Start tagging', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) return;
      } catch { /* dialogue optional: fall through and start */ }
    }
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.landed = 0;
    this.hzAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'graffiti-turf-tag', text: 'Tag 5 walls before the rivals wipe them' });
    this.game.hud.toast('TAG THE FIELD', `5 walls in ${Math.round(RUN_TIME / 60)} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private tagWall(i: number) {
    const w = this.walls[i];
    if (!this.running || !w || w.tagged) return;
    w.tagged = true; w.tagTime = this.game.time; w.matured = false; w.noticed = false;
    w.tagMesh.visible = true;
    this.landed++;
    this.rings.setColorAt(i, _c.setHex(0xffffff));
    this.game.hud.toast('TAG LANDED', `${this.landed}/5 - let it stand`);
    (this.game as any).pedestrians?.scare?.(_p.set(w.x, 1, w.z), 18);
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/confirm_001.ogg', { volume: 0.4, position: _p.set(w.x, 1, w.z) });
    if (this.rivals.length === 0) this.spawnRivals();
    if (this.landed >= 5) this.endRun(true, false);
  }

  private spawnRivals() {
    for (let i = 0; i < 4; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.17));
      const a = (i / 4) * Math.PI * 2 + 0.6;
      const x = CX + Math.sin(a) * 22, z = CZ + Math.cos(a) * 22;
      model.object.position.set(x, this.gy(x, z), z);
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.rivals.push({ model, x, z, yaw: 0, target: -1, scrubStart: -1, sightCd: 0 });
    }
  }

  private removeRivals() {
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
  }

  private wipeTag(i: number, byRival: boolean) {
    const w = this.walls[i];
    if (!w || !w.tagged || w.matured) return;
    w.tagged = false; w.matured = false; w.noticed = false;
    w.tagMesh.visible = false;
    this.rings.setColorAt(i, _c.setHex(TAG_COLORS[i]));
    if (byRival && this.running) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('TAG WIPED', 'Rival scrubbed it - 10 seconds lost');
    }
    this.saveMatured();
  }

  private endRun(success: boolean, silent: boolean) {
    if (!this.running && !silent) return;
    this.running = false;
    this.removeRivals();
    if (!silent) {
      const anyMatured = this.walls.some((w) => w.matured);
      if (success) {
        const pay = anyMatured ? PAY.job * 2 : PAY.job;
        this.game.bus.emit('cash', { amount: pay, reason: 'graffiti turf tag' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'graffiti-turf-tag' });
        this.game.hud.toast(anyMatured ? 'DOUBLE PAY' : 'TURF TAGGED', `+${pay} dollars`);
      } else if (this.timeLeft <= 0 && this.landed > 0) {
        const pay = this.landed * PAY.petty;
        this.game.bus.emit('cash', { amount: pay, reason: 'partial graffiti tags' });
        this.game.bus.emit('mission', { kind: 'fail', id: 'graffiti-turf-tag' });
        this.game.hud.toast('TIME UP', `${this.landed} tags kept - +${pay} dollars`);
      } else if (this.landed > 0) {
        this.game.bus.emit('mission', { kind: 'abandon', id: 'graffiti-turf-tag' });
      }
      for (let i = 0; i < this.walls.length; i++) if (!this.walls[i].matured) this.wipeTag(i, false);
      this.saveMatured();
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private nearbyCount(i: number): number {
    const w = this.walls[i]; let n = 0;
    for (let j = 0; j < this.walls.length; j++) {
      if (j === i) continue;
      const o = this.walls[j];
      if (o.tagged && !o.matured && (o.x - w.x) ** 2 + (o.z - w.z) ** 2 < NEARBY_R2) n++;
    }
    return n;
  }
  private scrubNeed(i: number): number { return Math.max(1.2, 3.0 - 0.6 * this.nearbyCount(i)); }
  private assignRival(r: Rival, i: number) {
    r.target = i; r.scrubStart = -1;
    if (!this.walls[i].noticed) {
      this.walls[i].noticed = true;
      this.game.hud.toast(`RIVAL ON WALL ${i + 1}`, 'Fresh paint draws the crew - slip away or defend it');
    }
  }
  private dispatchRivals() {
    for (const r of this.rivals) {
      if (r.target < 0 || !this.walls[r.target]?.tagged || this.walls[r.target].matured) { r.target = -1; r.scrubStart = -1; }
    }
    for (const r of this.rivals) {
      if (r.target >= 0) continue;
      let best = -1;
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (!w.tagged || w.matured) continue;
        let taken = false;
        for (const o of this.rivals) if (o !== r && o.target === i) { taken = true; break; }
        if (!taken && (best < 0 || w.tagTime > this.walls[best].tagTime)) best = i;
      }
      if (best >= 0) this.assignRival(r, best);
    }
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (!w.tagged || w.matured) continue;
      let taken = false;
      for (const r of this.rivals) if (r.target === i) { taken = true; break; }
      if (taken) continue;
      let steal: Rival | null = null;
      for (const r of this.rivals) {
        if (r.scrubStart >= 0 || r.target < 0) continue;
        const cur = this.walls[r.target];
        if (cur.tagTime < w.tagTime && (!steal || cur.tagTime < this.walls[steal.target].tagTime)) steal = r;
      }
      if (steal) this.assignRival(steal, i);
    }
  }
  private hzTick() {
    const now = this.game.time;
    if (now - this.lastHzT < 1) return;
    this.lastHzT = now;
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.tagged && !w.matured && now - w.tagTime >= MATURE_AGE) {
        w.matured = true;
        this.game.hud.toast('TAG STANDING', '3 minutes untouched - double pay unlocked');
        this.saveMatured();
      }
    }
    this.dispatchRivals();
    for (const r of this.rivals) {
      if (r.target >= 0 && r.scrubStart >= 0 && now - r.scrubStart >= this.scrubNeed(r.target)) {
        const t = r.target;
        this.wipeTag(t, true);
        r.scrubStart = -1; r.target = -1;
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false, false); }
      else {
        this.setHud(`TAGS ${this.landed}/5 - ${Math.ceil(this.timeLeft)}s`);
        const next = this.walls.findIndex((w) => !w.tagged);
        if (next >= 0) { this.blip.x = this.walls[next].x; this.blip.z = this.walls[next].z; this.game.frameBlips.push(this.blip); }
        for (let i = 0; i < this.walls.length; i++) {
          const w = this.walls[i];
          if (w.tagged) continue;
          if (onFoot && (p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 12.25) {
            (this.game as any).interact?.offer({
              id: `graffiti-wall-${i}`, x: w.x, y: w.y + 1, z: w.z, r: 3.5, priority: 3, hold: 1.2,
              label: `Spray wall ${i + 1}`,
              act: () => this.tagWall(i),
            });
          }
        }
      }
      this.hzAcc += d;
      if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
      this.stepRivals(d);
    } else if (onFoot && (p.x - CX) ** 2 + (p.z - (CZ - 12)) ** 2 < 20.25) {
      this.setHud(`Spray 5 walls - ${PAY.job} dollars`);
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'graffiti-start', x: CX, y: 1, z: CZ - 12, r: 4.5, priority: 3,
        label: `Start tagging - ${PAY.job} dollars`,
        act: () => { void this.startRun(); },
      });
    } else {
      this.setHud('');
    }
    // Matured tags stand on the wall even between runs.
    if (!this.running) this.hzAcc = 0;
  }

  private stepRivals(d: number) {
    const p = this.game.player.position;
    for (const r of this.rivals) {
      r.sightCd -= d;
      if (r.sightCd <= 0 && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 100) {
        r.sightCd = 6;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('RIVAL SPOTTED YOU', '10 seconds lost - slip away');
      }
      if (r.target < 0 || !this.walls[r.target]?.tagged || this.walls[r.target].matured) {
        r.target = -1; r.scrubStart = -1;
        r.model.object.position.set(r.x, this.gy(r.x, r.z), r.z);
        r.model.locomote(0);
        continue;
      }
      const w = this.walls[r.target];
      const tx = w.x - Math.sin(w.yaw) * 1.6, tz = w.z - Math.cos(w.yaw) * 1.6;
      const dx = tx - r.x, dz = tz - r.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.2) {
        const fresh = this.game.time - w.tagTime < FRESH_AGE;
        const sp = (fresh ? 4.6 : 3.4) + (this.nearbyCount(r.target) > 0 ? 0.4 : 0);
        r.x += (dx / dist) * sp * d; r.z += (dz / dist) * sp * d;
        r.yaw = Math.atan2(dx, dz);
        r.model.locomote(sp);
      } else {
        r.yaw = w.yaw;
        r.model.locomote(0);
        if (r.scrubStart < 0) r.scrubStart = this.game.time;
      }
      r.model.object.position.set(r.x, this.gy(r.x, r.z), r.z);
      r.model.object.rotation.y = r.yaw;
      r.model.update(d);
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.removeRivals();
    this.game.gfx.scene.remove(this.group);
    for (const t of this.myTex) t.dispose();
    for (const m of this.myMats) m.dispose();
    for (const g of this.myGeos) g.dispose();
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).graffitiTurfTag;
  }
}
