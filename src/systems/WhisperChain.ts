import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The fun is telephone: you whisper a 3-detail secret to an ear, they pass it
// on, and every hop one detail can garble. Route the chain through the
// steadiest ears first (their garble % is on the prompt) - a secret that
// survives 3+ of 5 hops pays, all 5 pays the gig, a hop-1 garble costs 10 s.
const CX = 104, CZ = 69; // moved +22 x, +1 z: 22 m off x=82 road, 13 m off z=82 road
const NEAR = 120;
const RUN_T = 240;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Ear { x: number; z: number; garble: number; name: string; model: CharacterModel | null; state: 0 | 1 | 2 } // 0 pending, 1 survived, 2 garbled
const EARS: { x: number; z: number; garble: number; name: string }[] = [
  { x: 92, z: CZ, garble: 0.1, name: 'Steady' },
  { x: 99, z: CZ, garble: 0.22, name: 'Careful' },
  { x: 104, z: CZ, garble: 0.38, name: 'Chatty' },
  { x: 109, z: CZ, garble: 0.52, name: 'Rumour' },
  { x: 116, z: CZ, garble: 0.68, name: 'Gossip' },
];
const SECRETS: string[][] = [
  ['the mayor', 'a red van', 'behind the harbour'],
  ['the vault code', 'a blue key', 'under the bench'],
  ['the race fix', 'a golden trophy', 'at midnight'],
  ['the smuggler', 'a silver lockbox', 'past the pier'],
  ['the hidden tunnel', 'a green crate', 'beneath the arcade'],
];
const GARBLE_WORDS = ['someone', 'a mystery thing', 'over there', 'last Tuesday'];

export class WhisperChain implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5ce1', size: 9 };
  private ears: Ear[] = [];
  private batch!: InstBatch;
  private dirty = true;
  private run = false;
  private left = 0;
  private hops = 0;
  private survived = 0;
  private secret: string[] = [];
  private heard: string[] = [];
  private tickAcc = 0;
  private starting = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private myTex: THREE.Texture[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).whisperChain = this;
    this.group.name = 'whisper-chain';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.batch = inst.batch('orb', EARS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    for (let i = 0; i < EARS.length; i++) {
      const e: Ear = { x: EARS[i].x, z: EARS[i].z, garble: EARS[i].garble, name: EARS[i].name, model: null, state: 0 };
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
        m.object.position.set(e.x, 0, e.z);
        m.object.rotation.y = Math.PI; // face the road (south)
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        e.model = m;
      } catch { /* dressing only: markers and offers still run */ }
      this.ears.push(e);
    }
    this.refreshBatch();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, true); });
  }

  private buildStatic() {
    const places: { kind: PropKind; x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'stall', x: CX, z: CZ, color: 0xff5ce1, text: 'WHISPER' },
      { kind: 'lamp', x: 98, z: CZ + 1, color: 0xffd98a },
      { kind: 'neon', x: CX, y: 4.2, z: CZ - 1.5, color: 0xff5ce1, text: 'WHISPER' },
      { kind: 'crates', x: 110, z: CZ - 2, color: 0x8a6a40 },
      { kind: 'bench', x: CX, z: CZ + 3, rotY: Math.PI },
    ];
    const lit: THREE.BufferGeometry[] = [], metal: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    const put = (src: THREE.BufferGeometry | null, bucket: THREE.BufferGeometry[], x: number, y: number, z: number, rotY: number) => {
      if (!src) return;
      let g = src.clone();
      if (g.index) { const ni = g.toNonIndexed(); g.dispose(); g = ni; }
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(rotY).setPosition(x, y, z));
      bucket.push(g);
    };
    for (const p of places) {
      const b = props.geometry(p.kind, p.color);
      put(b.lit, lit, p.x, p.y ?? 0, p.z, p.rotY ?? 0);
      put(b.metal, metal, p.x, p.y ?? 0, p.z, p.rotY ?? 0);
      put(b.glow, glow, p.x, p.y ?? 0, p.z, p.rotY ?? 0);
      if (!p.text) continue;
      const cs = Math.cos(p.rotY ?? 0), sn = Math.sin(p.rotY ?? 0);
      for (const pan of b.panels) {
        const geo = new THREE.PlaneGeometry(pan.w, pan.h);
        const tex = this.makeSign(p.text, pan.look, p.color ?? 0xff5ce1, pan.w, pan.h);
        const mat = mats.uniqueBasic({ map: tex });
        this.myMats.push(mat);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(p.x + pan.x * cs + pan.z * sn, (p.y ?? 0) + pan.y, p.z - pan.x * sn + pan.z * cs);
        mesh.rotation.y = (p.rotY ?? 0) + pan.ry;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.group.add(mesh);
        this.myGeos.push(geo);
      }
    }
    const finish = (parts: THREE.BufferGeometry[], mat: THREE.Material, cast: boolean) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    finish(lit, mats.std({ vertexColors: true, roughness: 0.75 }), true);
    finish(metal, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }), false);
    finish(glow, mats.basic({ vertexColors: true }), false);
  }

  private makeSign(text: string, look: 'board' | 'neon' | 'poster', col: number, pw: number, ph: number): THREE.CanvasTexture {
    const W = 512, H = Math.max(64, Math.min(256, Math.round(W * ph / pw / 4) * 4));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const c = cv.getContext('2d')!;
    const css = (k: number) => `rgb(${Math.round(((col >> 16) & 255) * k)},${Math.round(((col >> 8) & 255) * k)},${Math.round((col & 255) * k)})`;
    if (look === 'neon') {
      c.fillStyle = '#0a0b10'; c.fillRect(0, 0, W, H);
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
      c.font = `700 ${Math.min(H * 0.74, 190)}px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif`;
      c.shadowColor = css(1); c.shadowBlur = 16; c.strokeStyle = css(0.9); c.lineWidth = 6; c.strokeText(text, W / 2, H / 2);
      c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = 2; c.strokeText(text, W / 2, H / 2);
    } else {
      const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8');
      c.fillStyle = g; c.fillRect(0, 0, W, H);
      c.strokeStyle = css(0.8); c.lineWidth = 5; c.strokeRect(8, 8, W - 16, H - 16);
      c.fillStyle = css(0.55); c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `700 ${Math.min(H * 0.74, 190)}px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif`;
      c.fillText(text, W / 2, H / 2);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.myTex.push(tex);
    return tex;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }
  busy() { return this.run; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(x: number, z: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }

  private refreshBatch() {
    for (let i = 0; i < this.ears.length; i++) {
      const e = this.ears[i];
      _m.makeTranslation(e.x, 1.9, e.z);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _col.setHex(e.state === 1 ? 0x3cdc5a : e.state === 2 ? 0xff4433 : this.run ? 0xffd23f : 0xff5ce1));
    }
    this.dirty = false;
  }

  start() { void this.startRun(); }
  stop() { this.endRun(false); }

  private async startRun() {
    if (this.run || this.starting) return;
    this.starting = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Steady', text: 'Whisper the secret down the line. Five ears, one truth. Garble it and the payout dies.' },
        { who: 'player', text: 'Deal. Steadiest ears first.', choice: [{ label: 'Start the chain', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || pick !== 'yes') { this.starting = false; return; }
    }
    this.starting = false;
    if (this.run || this.disposed) return;
    // Real crowd peds near the hub, if any, lend their ears; local chain peds
    // carry the run regardless so phones/stream never depend on the crowd.
    const crowd = (this.game as any).pedestrians?.peds as { position: THREE.Vector3 }[] | undefined;
    if (crowd?.length) {
      let near = 0;
      for (const p of crowd) if ((p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 3600) near++;
      if (near >= 2) this.game.hud.toast('CROWD LISTENING', `${near} locals nearby - the chain hears you`);
    }
    this.ears.forEach((e) => { e.state = 0; });
    this.secret = [...SECRETS[Math.floor(Math.random() * SECRETS.length)]];
    this.heard = [...this.secret];
    this.run = true; this.left = RUN_T; this.hops = 0; this.survived = 0; this.tickAcc = 0;
    this.dirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'whisper-chain', text: 'Whisper the secret through 5 ears' });
    this.game.hud.toast('WHISPER CHAIN', `Secret: ${this.secret.join(', ')}`);
    this.sound(CX, CZ);
  }

  private whisper(e: Ear) {
    if (!this.run || e.state !== 0) return;
    this.hops++;
    if (Math.random() < e.garble) {
      e.state = 2;
      const d = Math.floor(Math.random() * this.heard.length);
      this.heard[d] = GARBLE_WORDS[Math.floor(Math.random() * GARBLE_WORDS.length)];
      if (this.hops === 1) { this.left = Math.max(0, this.left - 10); this.game.hud.toast('DIED AT HOP 1', '-10 seconds - the secret garbled immediately'); }
      else this.game.hud.toast(`${e.name} GARBLING`, `Heard: ${this.heard.join(', ')}`);
    } else {
      e.state = 1; this.survived++;
      this.game.hud.toast(`${e.name} HEARD IT`, `${this.survived}/5 hops survived`);
    }
    this.dirty = true;
    this.sound(e.x, e.z);
    if (this.hops >= this.ears.length) this.finish();
  }

  private finish() {
    this.run = false;
    let ok = false;
    if (this.survived >= 5) { this.game.bus.emit('cash', { amount: PAY.gig, reason: 'whisper chain - perfect' }); this.game.hud.toast('PERFECT CHAIN', `All 5 ears - +${PAY.gig} dollars`); ok = true; }
    else if (this.survived >= 3) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'whisper chain' }); this.game.hud.toast('SECRET SURVIVED', `${this.survived}/5 hops - +${PAY.job} dollars`); ok = true; }
    else this.game.hud.toast('SECRET LOST', `Only ${this.survived}/5 hops survived`);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'whisper-chain' });
  }

  private endRun(silent = false, died = false) {
    if (!this.run) return;
    this.run = false;
    this.ears.forEach((e) => { e.state = 0; });
    this.dirty = true;
    if (!silent) this.game.bus.emit('mission', { kind: 'abandon', id: 'whisper-chain' });
    if (died) this.game.hud.toast('CHAIN BROKEN', 'You went down mid-whisper');
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.dirty) this.refreshBatch();
    for (const e of this.ears) e.model?.update(dt);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearHub = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (onFoot && this.open() && !this.run && !this.starting && nearHub) {
      (this.game as any).interact?.offer({ id: 'whisper-chain-start', x: CX, y: 1, z: CZ, r: 4, priority: 3, label: `Start Whisper Chain - ${PAY.gig} dollars if perfect`, act: () => void this.startRun() });
    } else if (onFoot && !this.open() && nearHub && !this.run) {
      this.setHud('WHISPER CHAIN - opens 10:00');
    } else if (!this.run) this.setHud('');
    if (this.run) {
      this.game.frameBlips.push(this.blip);
      for (const e of this.ears) {
        if (e.state === 0 && onFoot && (p.x - e.x) ** 2 + (p.z - e.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({ id: `whisper-ear-${e.name}`, x: e.x, y: 1, z: e.z, r: 3.5, priority: 4, label: `Whisper to ${e.name} - garble ${Math.round(e.garble * 100)}%`, act: () => this.whisper(e) });
        }
      }
    }
    if (this.run) {
      this.left -= dt;
      if (this.left <= 0) { this.run = false; this.ears.forEach((e) => { e.state = 0; }); this.dirty = true; this.game.hud.toast('TIME UP', `${this.survived}/5 hops survived - no payout`); this.game.bus.emit('mission', { kind: 'fail', id: 'whisper-chain' }); return; }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        this.setHud(`WHISPER ${this.survived}/${this.ears.length} SURVIVED - ${Math.ceil(this.left)}s - ${this.hops}/${this.ears.length} hops`);
      }
    }
  }

  debug() {
    return { active: this.run, visible: this.group.visible, open: this.open(), hops: this.hops, survived: this.survived, left: Math.ceil(this.left), ears: this.ears.length, busy: this.run };
  }

  dispose() {
    this.disposed = true;
    this.endRun(true);
    this.batch.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const t of this.myTex) t.dispose();
    for (const m of this.myMats) m.dispose();
    this.myGeos.length = 0; this.myTex.length = 0; this.myMats.length = 0;
    this.hud?.remove();
    delete (this.game as any).whisperChain;
  }
}
