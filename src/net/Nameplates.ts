/**
 * S421 [N6] — Nameplates: every stranger has a name.
 * One 2048x1024 canvas atlas (64 slots of 256x64) + one InstancedMesh of
 * billboarding quads. Zero cost in `off` mode: nothing is built until
 * game.net is in loop/ws mode. Canvas slots redraw only on change.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { FLAG } from './protocol';
import type { Remote, SampleOut } from './Net';

const SLOTS = 64;
const COLS = 8;
const SLOT_W = 256;
const SLOT_H = 64;
const MAX_DIST = 60;
const FADE_START = 40;
const FOOT_H = 2.15;
const VEH_H = 2.4; // ~1.2 m above a car top, from the body-centre sample
const CREW_PALETTE = ['#ff5a5a', '#ffa63d', '#ffe14d', '#6dff7a', '#4dffc3', '#4dd8ff', '#5a8dff', '#b06bff', '#ff6bd6', '#ff8a5a', '#c9ff6b', '#ffffff'];

interface SlotState { id: number; name: string; crew: string | undefined; passive: boolean; typing: boolean; }
interface Candidate {
  id: number; x: number; y: number; z: number; distSq: number;
  slot: number; name: string; crew: string | undefined; passive: boolean; typing: boolean; veh: boolean;
}

export class Nameplates implements System {
  /** Fade-out distance (m); the online quality governor lowers it under load. */
  maxDist = MAX_DIST;
  private readonly game: Game;
  private active = false;
  private mat: THREE.ShaderMaterial | null = null;
  private appliedMaxDist = MAX_DIST;
  private plates = 0;
  private redraws = 0;
  private mesh: THREE.InstancedMesh | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private texture: THREE.CanvasTexture | null = null;
  private aSlot: THREE.InstancedBufferAttribute | null = null;
  private readonly slots: SlotState[] = [];
  private readonly slotUsed: boolean[] = new Array(SLOTS).fill(false);
  private readonly candidates: Candidate[] = [];
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly m4 = new THREE.Matrix4();
  private readonly typingUntil = new Map<number, number>();
  private readonly profileBlocked = new Set<unknown>();
  private blockedRefresh = 0;

  constructor(game: Game) {
    (game as any).nameplates = this;
    this.game = game;
    for (let i = 0; i < SLOTS; i++) this.slots.push({ id: -1, name: '', crew: undefined, passive: false, typing: false });
    for (let i = 0; i < SLOTS; i++) this.candidates.push({ id: -1, x: 0, y: 0, z: 0, distSq: 0, slot: -1, name: '', crew: undefined, passive: false, typing: false, veh: false });
    const net = (game as any).net as any;
    if (!net || net.mode === 'off') return;
    this.active = true;
    this.build();
    net.on?.('typing', (msg: any) => {
      const id = msg?.id ?? msg?.playerId;
      if (typeof id === 'number') this.typingUntil.set(id, performance.now() + 3000);
    });
    net.on?.('chat', (msg: any) => {
      const id = msg?.id;
      if (typeof id === 'number') this.typingUntil.delete(id);
    });
    net.on?.('leave', (msg: any) => {
      const id = msg?.id;
      if (typeof id === 'number') {
        this.typingUntil.delete(id);
        for (const s of this.slots) if (s.id === id) { s.id = -1; s.name = ''; s.crew = undefined; s.passive = false; s.typing = false; }
      }
    });
  }

  private build(): void {
    const canvas = document.createElement('canvas');
    canvas.width = SLOT_W * COLS;
    canvas.height = SLOT_H * (SLOTS / COLS);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    this.canvas = canvas;
    this.ctx = ctx;
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 4;
    texture.colorSpace = THREE.SRGBColorSpace;
    this.texture = texture;
    const geometry = new THREE.PlaneGeometry(1.6, 0.4);
    const values = new Float32Array(SLOTS);
    const aSlot = new THREE.InstancedBufferAttribute(values, 1);
    geometry.setAttribute('aSlot', aSlot);
    this.aSlot = aSlot;
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: { uMap: { value: texture }, uMaxDist: { value: MAX_DIST }, uFadeStart: { value: FADE_START } },
      vertexShader: `
        uniform float uMaxDist;
        uniform float uFadeStart;
        attribute float aSlot;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vec3 anchor = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          float dist = length(anchor - cameraPosition);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          float scale = clamp(dist * 0.05, 0.6, 3.2);
          vec3 world = anchor + right * position.x * scale + up * position.y * scale;
          vAlpha = dist > uFadeStart ? clamp(1.0 - (dist - uFadeStart) / max(uMaxDist - uFadeStart, 1.0), 0.0, 1.0) : 1.0;
          float col = mod(aSlot, ${COLS.toFixed(1)});
          float row = floor(aSlot / ${COLS.toFixed(1)});
          vUv = vec2((col + uv.x) / ${COLS.toFixed(1)}, (7.0 - row + uv.y) / ${COLS.toFixed(1)});
          gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
        }`,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vec4 c = texture2D(uMap, vUv);
          if (c.a < 0.02) discard;
          c.a *= vAlpha;
          gl_FragColor = c;
        }`,
    });
    this.mat = material;
    const mesh = new THREE.InstancedMesh(geometry, material, SLOTS);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    mesh.count = 0;
    mesh.name = 'net-nameplates';
    this.game.gfx.scene.add(mesh);
    this.mesh = mesh;
  }

  private crewColour(crew: string): string {
    let h = 0;
    for (let i = 0; i < crew.length; i++) h = (h * 31 + crew.charCodeAt(i)) >>> 0;
    return CREW_PALETTE[h % CREW_PALETTE.length];
  }

  private isBlocked(net: any, remote: Remote): boolean {
    const check = (s: unknown): boolean => s instanceof Set ? (s.has(remote.id) || s.has(remote.name)) : Array.isArray(s) && (s.includes(remote.id) || s.includes(remote.name));
    return check(net?.blocked) || check(net?.blockedIds) || check(net?.blockedSet) || this.profileBlocked.has(remote.id) || this.profileBlocked.has(remote.name);
  }

  private refreshProfileBlocked(): void {
    this.profileBlocked.clear();
    try {
      const profile = (this.game as any).profile;
      const blocked = profile?.get?.('online.social', 'blocked', []) as unknown;
      const blockedIds = profile?.get?.('online.social', 'blockedIds', []) as unknown;
      for (const list of [blocked, blockedIds]) {
        if (Array.isArray(list)) for (const v of list) this.profileBlocked.add(v);
        else if (list && typeof list === 'object') for (const v of Object.values(list as Record<string, unknown>)) this.profileBlocked.add(v);
      }
    } catch { /* profile unavailable: net sets still apply */ }
  }

  private drawSlot(index: number, name: string, crew: string | undefined, passive: boolean, typing: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const ox = (index % COLS) * SLOT_W;
    const oy = Math.floor(index / COLS) * SLOT_H;
    ctx.clearRect(ox, oy, SLOT_W, SLOT_H);
    const label = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16) || 'Stranger';
    const tag = crew ? crew.toUpperCase().slice(0, 5) : '';
    ctx.textBaseline = 'middle';
    ctx.font = "700 34px Rajdhani, 'Segoe UI', sans-serif";
    const nameW = ctx.measureText(label).width;
    let tagW = 0;
    if (tag) {
      ctx.font = "700 22px Rajdhani, 'Segoe UI', sans-serif";
      tagW = ctx.measureText(`[${tag}] `).width;
    }
    const iconW = (passive ? 20 : 0) + (typing ? 26 : 0);
    let size = 34;
    if (tagW + nameW + iconW > SLOT_W - 14) size = 28;
    if (tagW + nameW * 0.82 + iconW > SLOT_W - 14) size = 24;
    ctx.font = `700 ${size}px Rajdhani, 'Segoe UI', sans-serif`;
    const textW = ctx.measureText(label).width;
    const totalW = tagW + textW + iconW;
    let x = ox + (SLOT_W - totalW) / 2;
    const cy = oy + SLOT_H / 2;
    if (totalW > 4 && totalW < SLOT_W - 2) {
      ctx.beginPath();
      const r = 15;
      const anyCtx = ctx as CanvasRenderingContext2D & { roundRect?: (x: number, y: number, w: number, h: number, radius: number) => void };
      if (anyCtx.roundRect) anyCtx.roundRect(x - 8, oy + 9, totalW + 16, SLOT_H - 18, r);
      else ctx.rect(x - 8, oy + 9, totalW + 16, SLOT_H - 18);
      ctx.fillStyle = 'rgba(4, 10, 18, 0.62)';
      ctx.fill();
    }
    if (tag) {
      ctx.font = "700 22px Rajdhani, 'Segoe UI', sans-serif";
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.strokeText(`[${tag}]`, x, cy);
      ctx.fillStyle = this.crewColour(tag);
      ctx.fillText(`[${tag}]`, x, cy);
      x += ctx.measureText(`[${tag}] `).width;
    }
    ctx.font = `700 ${size}px Rajdhani, 'Segoe UI', sans-serif`;
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.strokeText(label, x, cy);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x, cy);
    x += textW;
    if (typing) {
      ctx.fillStyle = '#ffd34d';
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(x + 6 + i * 9, cy, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      x += 26;
    }
    if (passive) {
      ctx.beginPath();
      ctx.moveTo(x + 10, cy - 9);
      ctx.lineTo(x + 18, cy - 6);
      ctx.lineTo(x + 18, cy + 2);
      ctx.quadraticCurveTo(x + 18, cy + 8, x + 10, cy + 11);
      ctx.quadraticCurveTo(x + 2, cy + 8, x + 2, cy + 2);
      ctx.lineTo(x + 2, cy - 6);
      ctx.closePath();
      ctx.fillStyle = '#3fa9ff';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    this.redraws++;
  }

  update(dt: number): void {
    if (!this.active || !this.mesh) return;
    if (this.mat && this.appliedMaxDist !== this.maxDist) {
      this.appliedMaxDist = this.maxDist;
      this.mat.uniforms.uMaxDist.value = this.maxDist;
      this.mat.uniforms.uFadeStart.value = this.maxDist * (FADE_START / MAX_DIST);
    }
    const net = (this.game as any).net as any;
    if (!net?.players || net.players.size === 0) {
      this.mesh.count = 0;
      this.plates = 0;
      return;
    }
    this.blockedRefresh -= dt;
    if (this.blockedRefresh <= 0) {
      this.blockedRefresh = 1;
      this.refreshProfileBlocked();
    }
    const pp = this.game.player?.position;
    const px = pp ? pp.x : 0;
    const py = pp ? pp.y : 0;
    const pz = pp ? pp.z : 0;
    const now = net.serverNow() - 100;
    const nowMs = performance.now();
    let n = 0;
    for (const remote of net.players.values() as Iterable<Remote>) {
      if (n >= this.candidates.length) break;
      if (remote.id === net.localId) continue;
      if (this.isBlocked(net, remote)) continue;
      if (!net.sample(remote.id, now, this.sample)) continue;
      const dx = this.sample.x - px;
      const dy = this.sample.y - py;
      const dz = this.sample.z - pz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > this.maxDist * this.maxDist) continue;
      const c = this.candidates[n++];
      c.id = remote.id;
      c.x = this.sample.x;
      c.y = this.sample.y;
      c.z = this.sample.z;
      c.distSq = distSq;
      c.name = remote.name ?? '';
      c.crew = remote.crew;
      c.passive = !!remote.passive || (this.sample.flags & FLAG.PASSIVE) !== 0;
      c.typing = (this.typingUntil.get(remote.id) ?? 0) > nowMs;
      c.veh = (this.sample.flags & FLAG.VEH) !== 0;
      c.slot = -1;
    }
    for (let i = 1; i < n; i++) {
      const tmp = this.candidates[i];
      let j = i - 1;
      while (j >= 0 && this.candidates[j].distSq > tmp.distSq) {
        this.candidates[j + 1] = this.candidates[j];
        j--;
      }
      this.candidates[j + 1] = tmp;
    }
    for (let i = 0; i < SLOTS; i++) this.slotUsed[i] = false;
    let written = 0;
    let dirty = false;
    for (let i = 0; i < n; i++) {
      const c = this.candidates[i];
      let slot = -1;
      for (let s = 0; s < SLOTS; s++) if (!this.slotUsed[s] && this.slots[s].id === c.id) { slot = s; break; }
      if (slot < 0) for (let s = 0; s < SLOTS; s++) if (!this.slotUsed[s]) { slot = s; break; }
      if (slot < 0) break;
      this.slotUsed[slot] = true;
      c.slot = slot;
      const st = this.slots[slot];
      if (st.id !== c.id || st.name !== c.name || st.crew !== c.crew || st.passive !== c.passive || st.typing !== c.typing) {
        st.id = c.id; st.name = c.name; st.crew = c.crew; st.passive = c.passive; st.typing = c.typing;
        this.drawSlot(slot, c.name, c.crew, c.passive, c.typing);
        dirty = true;
      }
      this.m4.makeTranslation(c.x, c.y + (c.veh ? VEH_H : FOOT_H), c.z);
      if (this.aSlot) this.aSlot.setX(written, slot);
      this.mesh.setMatrixAt(written, this.m4);
      written++;
    }
    for (let s = 0; s < SLOTS; s++) if (!this.slotUsed[s]) { this.slots[s].id = -1; this.slots[s].name = ''; this.slots[s].crew = undefined; this.slots[s].passive = false; this.slots[s].typing = false; }
    this.mesh.count = written;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.aSlot) this.aSlot.needsUpdate = true;
    if (dirty && this.texture) this.texture.needsUpdate = true;
    this.plates = written;
  }

  debug(): { active: boolean; visible: boolean; plates: number; redraws: number } {
    return { active: this.active, visible: this.plates > 0, plates: this.plates, redraws: this.redraws };
  }
}
