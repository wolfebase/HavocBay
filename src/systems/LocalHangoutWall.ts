/**
 * S514 — The local hangout wall: chalkboards that only your city sees.
 * Single-player only: update() returns early unless game.net?.mode === 'off',
 * nothing is ever sent over the network, text only. Four chalkboards stand
 * outside existing venue doors (Club Marea and Pixel & Pixels via
 * interiorSpots(), plus the dealership lot and the pier gantry). Local peds
 * leave one-line chalk messages generated from live state (weather, wanted,
 * businesses owned); the player adds a line of their own from a hud.region('bc')
 * panel. Messages live 10 real minutes, max 6 per board. One merged frame
 * mesh plus one chalk-face plane per door; faces redraw only when their
 * message list changes, never per frame.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { interiorSpots } from '../world/Interiors';
import { globalUniforms } from '../render/Gfx';

const MAX_PER_BOARD = 6;
const MESSAGE_TTL = 600;
const PED_CHANCE = 0.12;
const PED_RANGE = 90;

const NAMES = ['Mara', 'Theo', 'June', 'Rafi', 'Lena', 'Omar', 'Priya', 'Kit', 'Sable', 'Hugo', 'Nia', 'Ezra', 'Wren', 'Bex', 'Tomas', 'Ivy', 'Cal', 'Rosa', 'Dez', 'Mina'];

interface Msg { text: string; author: string; mine: boolean; expires: number }
interface Board {
  id: string; title: string; x: number; y: number; z: number; nx: number; nz: number;
  group: THREE.Group; face: THREE.Mesh; tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D;
  msgs: Msg[]; sig: string; visible: boolean;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class LocalHangoutWall implements System {
  private group = new THREE.Group();
  private boards: Board[] = [];
  private resolved = false;
  private tick = 0;
  private panel: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private openBoard: Board | null = null;
  private panelSig = '';
  private now = 0;

  constructor(private game: Game) {
    (game as any).hangoutWall = this;
    this.group.name = 'hangout-wall';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.seedFallbackBoards();
  }

  debug() {
    let messages = 0; let visible = false;
    for (const b of this.boards) { messages += b.msgs.length; if (b.visible) visible = true; }
    return { active: this.openBoard !== null || messages > 0, visible, boards: this.boards.length, messages };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  /** Doors from interiorSpots() when available; static fallbacks keep the boards standing before City finishes. */
  private seedFallbackBoards() {
    this.addBoard('club', 'CLUB MAREA', -146.4, 0, 1918, -1, 0);
    this.addBoard('arcade', 'PIXEL & PIXELS', 113.6, 0.18, -123, -1, 0);
    this.addBoard('dealership', 'CROWN HEIGHTS MOTORS', 12.4, 0, -37.6, -1, 0) /* pavement, not the lane */;
    this.addBoard('pier', 'PIER GANTRY', 290, 2, 611, -1, 0);
    for (const b of this.boards) {
      if (b.id !== 'pier') b.y = this.ground(b.x, b.z); // pier board stands on the carnival deck (y 2), not terrain
      for (let i = 0; i < 3; i++) this.pushMsg(b, this.makeLine(false), false, MESSAGE_TTL - i * 130, true);
      this.drawFace(b);
    }
  }

  private resolveBoards() {
    if (this.resolved) return;
    this.resolved = true;
    try {
      const spots = interiorSpots();
      const find = (pred: (s: ReturnType<typeof interiorSpots>[number]) => boolean) => spots.find(pred);
      const place = (b: Board, s: ReturnType<typeof interiorSpots>[number] | undefined, off: number) => {
        if (!s) return;
        b.x = s.door[0] + s.doorOut[0] * off; b.z = s.door[2] + s.doorOut[1] * off;
        b.y = s.door[1]; b.nx = s.doorOut[0]; b.nz = s.doorOut[1];
        b.group.position.set(b.x, b.y, b.z); b.group.rotation.y = Math.atan2(b.nx, b.nz);
      };
      place(this.boards[0], find((s) => s.name === 'Club Marea' || s.id === 'club'), 1.7);
      place(this.boards[1], find((s) => s.id === 'arcade' || /Pixel/i.test(s.name)), 1.7);
    } catch { /* keep fallback positions */ }
  }

  private addBoard(id: string, title: string, x: number, y: number, z: number, nx: number, nz: number) {
    const group = new THREE.Group();
    group.name = `hangout-wall:${id}`;
    group.position.set(x, y, z);
    group.rotation.y = Math.atan2(nx, nz);
    const parts: THREE.BufferGeometry[] = [];
    const W = 2.1, H = 1.35, D = 0.08;
    parts.push(part(new THREE.BoxGeometry(W + 0.18, H + 0.14, D + 0.06), 0, 1.45, -0.02, 0, 0, 0, 0x6b4a2a));
    parts.push(part(new THREE.BoxGeometry(W, H, D), 0, 1.45, 0, 0, 0, 0, 0x2f4a3c));
    parts.push(part(new THREE.BoxGeometry(W + 0.34, 0.16, 0.22), 0, 2.2, 0, 0, 0, 0, 0xc9a227));
    parts.push(part(new THREE.BoxGeometry(W + 0.16, 0.09, 0.14), 0, 0.72, 0.06, 0, 0, 0, 0x8a6a3a));
    for (const sx of [-1, 1]) {
      parts.push(part(new THREE.BoxGeometry(0.12, 0.72, 0.12), sx * (W / 2 + 0.06), 0.36, 0, 0, 0, 0, 0x4a3826));
      parts.push(part(new THREE.BoxGeometry(0.1, 0.1, 0.1), sx * (W / 2 + 0.06), 0.06, 0, 0, 0, 0, 0xd8d8d8));
    }
    const merged = mergeGeometries(parts, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
      mesh.name = `hangout-frame:${id}`; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      group.add(mesh);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 320;
    const ctx = canvas.getContext('2d')!;
    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(W - 0.14, H - 0.14),
      new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
    );
    face.position.set(0, 1.45, D / 2 + 0.005);
    face.name = `hangout-face:${id}`; face.castShadow = false; face.matrixAutoUpdate = false; face.updateMatrix();
    group.add(face);
    this.group.add(group);
    const b: Board = { id, title, x, y, z, nx, nz, group, face, tex, ctx, msgs: [], sig: '', visible: false };
    this.boards.push(b);
  }

  private wantedLevel(): number { try { return this.game.wanted.level || 0; } catch { return 0; } }
  private ownedCount(): number {
    try { const d = (this.game as any).businesses?.debug?.(); return typeof d?.owned === 'number' ? d.owned : 0; } catch { return 0; }
  }
  private weatherWord(): string {
    const wet = globalUniforms.uWet.value;
    if (wet > 0.6) return 'raining cats and dogs';
    if (wet > 0.3) return 'drizzling on the bay';
    if (this.game.gfx.night > 0.7) return 'pitch black out there';
    if (this.game.gfx.night > 0.3) return 'golden hour, go outside';
    return 'dry and bright';
  }

  private makeLine(mine: boolean): string {
    const hour = Math.floor(this.game.gfx.timeOfDay);
    const wet = globalUniforms.uWet.value;
    const wanted = this.wantedLevel();
    const owned = this.ownedCount();
    const pool: string[] = [
      `weather: ${this.weatherWord()} - ${hour}:00 and counting`,
      wanted > 0 ? `heat is on (${wanted} stars) - keep your head down, friends` : 'no heat in the city today - go enjoy it',
      owned > 0 ? `${owned} front${owned === 1 ? '' : 's'} paying rent - the city works for you` : 'no fronts yet - first one is the hardest',
      wet > 0.3 ? 'puddles everywhere - splash responsibly' : 'sidewalks dry - bring the good shoes',
      'best fish tacos in the bay, do not argue',
      'parade route is clear - bring a flag',
      'pier lights at night are worth the walk',
      'the tide brings back what the bay steals',
      'if the drone show starts, stay for the heart shape',
      'coffee at the grotto fixes almost anything',
      'street chess on the avenue - challenge accepted',
      'lanterns go up at dusk, bring a coin',
      'cops are busy downtown - beach is quiet',
      'the ferry is slow but the view is free',
      'found a doubloon where the map said not to look',
      'night market haggling: offer low, smile, win',
      'the storm lab made it rain again - typical',
      'whoever fed the pier seals, thank you',
      'best sunset spot: the bridge tower, hands down',
      'keep your keys on you - the city moves fast',
    ];
    return pool[Math.floor(Math.random() * pool.length)];
  }

  private pushMsg(b: Board, text: string, mine: boolean, ttl: number, seed = false) {
    const author = mine ? 'YOU' : NAMES[Math.floor(Math.random() * NAMES.length)];
    b.msgs.push({ text, author, mine, expires: this.now + (seed ? ttl : MESSAGE_TTL) });
    while (b.msgs.length > MAX_PER_BOARD) b.msgs.shift();
    this.drawFace(b);
  }

  private drawFace(b: Board) {
    const sig = b.msgs.map((m) => `${m.author}|${m.text}|${m.mine}`).join('~');
    if (sig === b.sig) return;
    b.sig = sig;
    const ctx = b.ctx;
    ctx.fillStyle = '#274336'; ctx.fillRect(0, 0, 512, 320);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    for (let y = 24; y < 320; y += 28) ctx.fillRect(28, y, 456, 2);
    ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold 30px Rajdhani, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(b.title, 28, 42);
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = '18px Rajdhani, sans-serif';
    ctx.fillText('HANGOUT WALL - only this city sees it', 28, 68);
    ctx.font = '22px Rajdhani, sans-serif';
    let y = 108;
    for (const m of b.msgs) {
      ctx.fillStyle = m.mine ? '#8ef0c8' : '#f4f4e8';
      ctx.fillText(`~ ${m.author}: ${m.text}`, 28, y);
      y += 30;
    }
    if (!b.msgs.length) { ctx.fillStyle = '#f4f4e8'; ctx.fillText('~ nobody has written yet...', 28, y); }
    b.tex.needsUpdate = true;
  }

  private buildPanel() {
    if (this.panel) return;
    const el = document.createElement('div');
    el.style.cssText = 'font-family:Rajdhani,sans-serif;color:#fff;background:rgba(10,16,22,.88);border:2px solid #c9a227;border-radius:12px;padding:12px 14px;width:340px;pointer-events:auto;box-shadow:0 8px 30px rgba(0,0,0,.5)';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;letter-spacing:2px;font-size:18px;color:#ffe9a8';
    title.textContent = 'HANGOUT WALL';
    const list = document.createElement('div');
    list.style.cssText = 'font-size:16px;line-height:1.45;margin:8px 0;min-height:110px;max-height:160px;overflow:auto';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px';
    const input = document.createElement('input');
    input.maxLength = 42; input.placeholder = 'Chalk a line...';
    input.style.cssText = 'flex:1;min-width:0;padding:7px 9px;border-radius:8px;border:1px solid #c9a227;background:#10241b;color:#fff;font-family:inherit;font-size:15px';
    const add = document.createElement('button');
    add.textContent = 'Chalk it';
    add.style.cssText = 'padding:7px 12px;border-radius:8px;border:0;background:#c9a227;color:#1a1405;font-weight:700;font-family:inherit;cursor:pointer';
    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:13px;color:#bcd;margin-top:8px';
    hint.textContent = 'Lines fade after 10 minutes. Max 6 per board.';
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.style.cssText = 'margin-top:8px;padding:6px 12px;border-radius:8px;border:1px solid #888;background:transparent;color:#fff;font-family:inherit;cursor:pointer';
    add.addEventListener('click', () => this.submitLine());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.submitLine(); } });
    close.addEventListener('click', () => this.closePanel());
    row.append(input, add);
    el.append(title, list, row, hint, close);
    try { this.game.hud.region('bc').appendChild(el); } catch { document.body.appendChild(el); }
    this.panel = el; this.listEl = list; this.inputEl = input;
    el.style.display = 'none';
  }

  private submitLine() {
    if (!this.openBoard || !this.inputEl) return;
    const text = this.inputEl.value.trim().replace(/[<>&]/g, '').replace(/\s+/g, ' ').slice(0, 42);
    this.inputEl.value = '';
    if (!text) return;
    this.pushMsg(this.openBoard, text, true, MESSAGE_TTL);
    this.panelSig = '';
    this.refreshPanel(true);
  }

  private openPanel(b: Board) {
    this.openBoard = b;
    this.buildPanel();
    if (!this.panel) return;
    this.panel.style.display = 'block';
    this.panelSig = '';
    this.refreshPanel(true);
    this.inputEl?.focus();
  }
  private closePanel() {
    this.openBoard = null;
    if (this.panel) this.panel.style.display = 'none';
  }
  private refreshPanel(force: boolean) {
    if (!this.openBoard || !this.listEl) return;
    const sig = this.openBoard.msgs.map((m) => `${m.author}|${m.text}|${m.mine}`).join('~');
    if (!force && sig === this.panelSig) return;
    this.panelSig = sig;
    this.listEl.textContent = '';
    for (const m of this.openBoard.msgs) {
      const line = document.createElement('div');
      line.textContent = `~ ${m.author}: ${m.text}`;
      if (m.mine) line.style.color = '#8ef0c8';
      this.listEl.appendChild(line);
    }
    if (!this.openBoard.msgs.length) {
      const line = document.createElement('div'); line.textContent = 'Nobody has written yet.';
      this.listEl.appendChild(line);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    if ((this.game as any).net?.mode !== 'off') {
      if (this.openBoard) this.closePanel();
      if (this.group.visible) this.group.visible = false;
      return;
    }
    this.now += dt;
    this.resolveBoards();
    const p = this.game.player.position;
    let anyNear = false;
    for (const b of this.boards) {
      const near = Math.hypot(p.x - b.x, p.z - b.z) <= 600;
      if (near !== b.visible) { b.visible = near; b.group.visible = near; }
      if (near) anyNear = true;
    }
    if (this.group.visible !== anyNear) this.group.visible = anyNear;
    if (!anyNear && !this.openBoard) return;
    // Expire messages (cheap, 4 boards) and redraw only on change.
    for (const b of this.boards) {
      if (b.msgs.length && b.msgs[0].expires <= this.now) {
        b.msgs = b.msgs.filter((m) => m.expires > this.now);
        this.drawFace(b);
      }
    }
    // Offers every frame: Interact resets its inbox each frame.
    if (!this.game.player.vehicle && !this.game.dead) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        for (const b of this.boards) {
          if (Math.hypot(p.x - b.x, p.z - b.z) < 3.4) {
            interact.offer({ id: 'hangout-wall-' + b.id, x: b.x, y: b.y + 1.2, z: b.z, r: 3.4, priority: 4, label: `${b.title} - chalk the wall`, act: () => this.openPanel(b) });
          }
        }
      }
    }
    // 1 Hz: ped chalk + panel refresh.
    this.tick += dt;
    if (this.tick < 1) return;
    this.tick = 0;
    if (!this.game.player.vehicle && !this.game.dead) {
      for (const b of this.boards) {
        if (Math.hypot(p.x - b.x, p.z - b.z) <= PED_RANGE && Math.random() < PED_CHANCE) {
          this.pushMsg(b, this.makeLine(false), false, MESSAGE_TTL);
        }
      }
    }
    if (this.openBoard) this.refreshPanel(false);
  }
}
