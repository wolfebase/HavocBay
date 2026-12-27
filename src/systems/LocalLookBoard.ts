/**
 * S540 - Local look board: the city rates your outfit.
 * Single-player only (net.online returns early, nothing is sent anywhere).
 * Four rating boards stand beside existing venue doors (Club Marea and
 * Pixel & Pixels resolved from interiorSpots(), plus the dealership lot and
 * the pier gantry, offset sideways from the hangout-wall chalkboards).
 * Each board draws the player's current Look (profile 'player.look',
 * falling back to player.model.look) and a 1-5 star rating. Asking for tips
 * opens a 3-tip panel; a 4+ star rating pays PAY.petty once per in-game day.
 * One merged frame + one canvas face per board; faces redraw only when the
 * look signature or rating changes. Peds are names only - no new models.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game } from '../core/Game';
import { PAY } from './Bank';
import { mats } from '../render/Mats';
import { interiorSpots } from '../world/Interiors';

interface Board {
  id: string; title: string; x: number; y: number; z: number; nx: number; nz: number;
  group: THREE.Group; tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D;
  sig: string; rating: number; voters: string[]; visible: boolean; paidDay: number;
}
interface LookInfo { top: number; bottom: number; hair: string; hairColor: number; hat: string; jacket: boolean; shoes: boolean; skin: number }

const VOTER_NAMES = ['Mara', 'Theo', 'June', 'Rafi', 'Lena', 'Omar', 'Priya', 'Kit', 'Sable', 'Hugo', 'Nia', 'Ezra', 'Wren', 'Bex', 'Tomas', 'Ivy', 'Cal', 'Rosa', 'Dez', 'Mina'];
const HAIR_WORDS: Record<string, string> = {
  Hair_Buns: 'buns', Hair_Buzzed: 'buzz cut', Hair_BuzzedFemale: 'buzz cut', Hair_Long: 'long hair',
  Hair_SimpleParted: 'parted hair',
};
const HAT_WORDS: Record<string, string> = { cap: 'cap', beanie: 'beanie', hardhat: 'hard hat', chef: 'chef hat' };

function hexNum(c: unknown): number {
  if (typeof c === 'number' && Number.isFinite(c)) return c >>> 0;
  if (typeof c === 'string') { const n = parseInt(c.replace('#', ''), 16); if (Number.isFinite(n)) return n; }
  return 0x808080;
}
function colourWord(hex: number): string {
  const r = (hex >> 16) & 255, g = (hex >> 8) & 255, b = hex & 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx - mn < 22) return mx > 200 ? 'pale' : mx > 110 ? 'grey' : 'near-black';
  if (mx < 70) return 'dark';
  if (r === mx && g > 90 && b < 90) return 'amber';
  if (r === mx && b > 90 && g < 110) return 'magenta';
  if (r === mx) return 'red';
  if (g === mx && r > 90 && b < 90) return 'olive';
  if (g === mx) return 'green';
  if (b === mx && r > 90) return 'violet';
  return 'blue';
}
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class LocalLookBoard {
  private group = new THREE.Group();
  private boards: Board[] = [];
  private resolved = false;
  private panel: HTMLDivElement | null = null;
  private panelBody: HTMLDivElement | null = null;
  private openBoard: Board | null = null;
  private tick = 0;
  private lookSig = '';
  private day = 0;
  private lastHour = 12;

  constructor(private game: Game) {
    (game as any).localLookBoard = this;
    this.group.name = 'local-look-board';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.addBoard('club', 'CLUB MAREA', -148.2, 0, 1918, -1, 0);
    this.addBoard('arcade', 'PIXEL & PIXELS', 113.6, 0, -125.8, -1, 0);
    this.addBoard('dealership', 'CROWN HEIGHTS MOTORS', 12.4, 0, -43.6, -1, 0);
    this.addBoard('pier', 'PIER GANTRY', 290, 2, 633, -1, 0);
    for (const b of this.boards) { if (b.id !== 'pier') b.y = this.ground(b.x, b.z); this.refreshBoard(b, true); }
  }

  debug(): { active: boolean; visible: boolean; boards: number; rating: number } {
    let rating = 0;
    for (const b of this.boards) if (b.visible) rating = Math.max(rating, b.rating);
    return { active: this.openBoard !== null, visible: this.boards.some(b => b.visible), boards: this.boards.length, rating };
  }

  dispose(): void {
    this.closePanel();
    this.group.removeFromParent();
    for (const b of this.boards) {
      b.tex.dispose();
      b.group.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose?.(); });
    }
    this.boards = [];
    delete (this.game as any).localLookBoard;
  }

  // ------------------------------------------------------------------ build
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private addBoard(id: string, title: string, x: number, y: number, z: number, nx: number, nz: number): void {
    const group = new THREE.Group();
    group.name = `look-board:${id}`;
    group.position.set(x, y, z);
    group.rotation.y = Math.atan2(nx, nz);
    const W = 2.0, H = 1.3, D = 0.08;
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(W + 0.18, H + 0.14, D + 0.06), 0, 1.42, -0.02, 0x1d2a3a),
      part(new THREE.BoxGeometry(W, H, D), 0, 1.42, 0, 0xf2e8d5),
      part(new THREE.BoxGeometry(W + 0.34, 0.16, 0.22), 0, 2.16, 0, 0xff5fb2),
      part(new THREE.BoxGeometry(W + 0.16, 0.09, 0.14), 0, 0.7, 0.06, 0xc9a227),
      part(new THREE.BoxGeometry(0.12, 0.68, 0.12), -(W / 2 + 0.06), 0.34, 0, 0x4a3826),
      part(new THREE.BoxGeometry(0.12, 0.68, 0.12), W / 2 + 0.06, 0.34, 0, 0x4a3826),
    ];
    const merged = mergeGeometries(parts, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = `look-frame:${id}`; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      group.add(mesh);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 320;
    const ctx = canvas.getContext('2d')!;
    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.14, H - 0.14), mats.uniqueBasic({ map: tex, toneMapped: false }));
    face.position.set(0, 1.42, D / 2 + 0.005);
    face.name = `look-face:${id}`; face.castShadow = false; face.matrixAutoUpdate = false; face.updateMatrix();
    group.add(face);
    this.group.add(group);
    this.boards.push({ id, title, x, y, z, nx, nz, group, tex, ctx, sig: '', rating: 0, voters: [], visible: false, paidDay: -1 });
  }

  private resolveBoards(): void {
    if (this.resolved) return;
    this.resolved = true;
    try {
      const spots = interiorSpots();
      const place = (b: Board, pred: (s: ReturnType<typeof interiorSpots>[number]) => boolean) => {
        const s = spots.find(pred);
        if (!s) return;
        // 2.2 m outside the door, shifted 2.6 m sideways so it never sits on the chalkboard.
        const tx = -s.doorOut[1], tz = s.doorOut[0];
        b.x = s.door[0] + s.doorOut[0] * 2.2 + tx * 2.6;
        b.z = s.door[2] + s.doorOut[1] * 2.2 + tz * 2.6;
        b.y = s.door[1]; b.nx = s.doorOut[0]; b.nz = s.doorOut[1];
        b.group.position.set(b.x, b.y, b.z); b.group.rotation.y = Math.atan2(b.nx, b.nz);
        this.refreshBoard(b, true);
      };
      place(this.boards[0], s => s.name === 'Club Marea' || s.id === 'club');
      place(this.boards[1], s => s.id === 'arcade' || /Pixel/i.test(s.name));
    } catch { /* keep fallback positions */ }
  }

  // ------------------------------------------------------------------ look
  private readLook(): LookInfo {
    let raw: Record<string, unknown> | null = null;
    try {
      const saved = (this.game as any).profile?.get?.('player', 'look', null) as { look?: Record<string, unknown> } | null;
      if (saved?.look) raw = saved.look;
    } catch { /* fall through to model */ }
    if (!raw) {
      try { const m = (this.game.player as any).model?.look; if (m) raw = m as Record<string, unknown>; } catch { /* default below */ }
    }
    const r = raw ?? {};
    return {
      top: hexNum(r.top ?? 0x2f3b52), bottom: hexNum(r.bottom ?? 0x232b3a),
      hair: typeof r.hair === 'string' ? r.hair : '', hairColor: hexNum(r.hairColor ?? 0x2a2018),
      hat: typeof r.hat === 'string' ? r.hat : '', jacket: r.jacket != null,
      shoes: r.shoes != null, skin: hexNum(r.skin ?? 0xc98f6b),
    };
  }

  private scoreLook(look: LookInfo, seed: number): number {
    let s = 2;
    if (look.hair) s += 1;
    if (look.hat) s += 1;
    if (look.jacket) s += 1;
    if (look.shoes) s += 1;
    const contrast = Math.abs(((look.top >> 16) & 255) - ((look.bottom >> 16) & 255)) +
      Math.abs((((look.top >> 8) & 255) - ((look.bottom >> 8) & 255))) +
      Math.abs((look.top & 255) - (look.bottom & 255));
    if (contrast > 220) s += 1; else if (contrast < 70) s -= 1;
    if (colourWord(look.top) === colourWord(look.bottom)) s -= 1;
    s += ((hashStr(look.top.toString(16) + look.bottom.toString(16) + seed.toString()) % 3) - 1);
    return Math.max(1, Math.min(5, s));
  }

  private refreshBoard(b: Board, force: boolean): void {
    const look = this.readLook();
    const sig = `${look.top},${look.bottom},${look.hair},${look.hat},${look.jacket},${look.shoes}`;
    if (!force && sig === this.lookSig && b.sig === sig) return;
    this.lookSig = sig;
    b.sig = sig;
    b.rating = this.scoreLook(look, hashStr(b.id) % 97);
    const h = hashStr(sig + b.id);
    b.voters = Array.from({ length: 6 }, (_, i) => VOTER_NAMES[(h >> (i * 3)) % VOTER_NAMES.length]);
    this.drawFace(b, look);
  }

  private drawFace(b: Board, look: LookInfo): void {
    const ctx = b.ctx;
    ctx.fillStyle = '#f6ead2'; ctx.fillRect(0, 0, 512, 320);
    ctx.fillStyle = '#1d2a3a'; ctx.fillRect(0, 0, 512, 52);
    ctx.fillStyle = '#ff8ac2'; ctx.font = 'bold 26px Rajdhani, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(`LOOK BOARD - ${b.title}`, 20, 36);
    ctx.fillStyle = '#222'; ctx.font = 'bold 22px Rajdhani, sans-serif';
    ctx.fillText(`OUTFIT  ${colourWord(look.top)} top / ${colourWord(look.bottom)} bottom`, 20, 92);
    ctx.fillText(`HAIR  ${look.hair ? HAIR_WORDS[look.hair] ?? look.hair : 'none'}`, 20, 126);
    ctx.fillText(`EXTRA  ${look.hat ? HAT_WORDS[look.hat] ?? look.hat : 'no hat'}${look.jacket ? ' + jacket' : ''}`, 20, 160);
    ctx.fillStyle = '#c9a227'; ctx.font = 'bold 54px Rajdhani, sans-serif';
    ctx.fillText('★'.repeat(b.rating) + '☆'.repeat(5 - b.rating), 20, 232);
    ctx.fillStyle = '#555'; ctx.font = '20px Rajdhani, sans-serif';
    ctx.fillText(`rated by ${b.voters.slice(0, 3).join(', ')} + ${b.voters.length - 3} more`, 20, 272);
    if (b.rating >= 4) { ctx.fillStyle = '#2a7a3a'; ctx.font = 'bold 22px Rajdhani, sans-serif'; ctx.fillText('PAYS A TIP TODAY', 20, 302); }
    b.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ panel
  private buildPanel(): void {
    if (this.panel) return;
    const el = document.createElement('div');
    el.style.cssText = 'display:none;background:rgba(12,10,20,.94);border:1px solid #ff5fb2;border-radius:12px;padding:12px 14px;color:#fff;font-family:inherit;max-width:360px;margin:6px auto';
    const title = document.createElement('div');
    title.textContent = 'WHAT THE CITY THINKS';
    title.style.cssText = 'font-weight:700;letter-spacing:.1em;color:#ff8ac2;margin-bottom:8px';
    const body = document.createElement('div');
    body.style.cssText = 'font-size:14px;line-height:1.55';
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.style.cssText = 'margin-top:10px;padding:7px 14px;background:#333;color:#fff;border:0;border-radius:8px;cursor:pointer';
    close.onclick = () => this.closePanel();
    el.append(title, body, close);
    (this.game.hud?.region?.('bc') ?? document.body).appendChild(el);
    this.panel = el; this.panelBody = body;
  }

  private openPanel(b: Board): void {
    this.buildPanel();
    if (!this.panel || !this.panelBody) return;
    this.openBoard = b;
    const look = this.readLook();
    const tips = [
      `Outfit: the ${colourWord(look.top)} top over ${colourWord(look.bottom)} bottom ${colourWord(look.top) === colourWord(look.bottom) ? 'reads as one block - try a contrasting pair.' : 'hits a good contrast.'}`,
      `Hair: ${look.hair ? `your ${HAIR_WORDS[look.hair] ?? look.hair} in ${colourWord(look.hairColor)} is the detail everyone notices.` : 'no hair is a bold choice - a fresh cut would lift the rating.'}`,
      `Colour: ${look.hat ? `the ${HAT_WORDS[look.hat] ?? look.hat} ties the look together.` : 'no hat - add one and the whole outfit lands harder.'}`,
    ];
    this.panelBody.textContent = '';
    for (const t of tips) {
      const d = document.createElement('div');
      d.textContent = '- ' + t;
      this.panelBody.appendChild(d);
    }
    const pay = document.createElement('div');
    pay.style.cssText = 'margin-top:8px;font-weight:700;color:#ffd45a';
    pay.textContent = b.rating >= 4 ? `Rating ${b.rating}/5 - ${b.paidDay === this.day ? 'tip already paid today' : `tip of ${PAY.petty} dollars claimed`}` : `Rating ${b.rating}/5 - no tip under 4 stars`;
    this.panelBody.appendChild(pay);
    this.panel.style.display = 'block';
    if (b.rating >= 4 && b.paidDay !== this.day) {
      b.paidDay = this.day;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'look-board' });
      this.game.bus.emit('toast', { big: 'LOOK APPROVED', small: `${b.title} - ${b.rating} stars, +${PAY.petty} dollars` });
    }
  }

  private closePanel(): void {
    this.openBoard = null;
    if (this.panel) this.panel.style.display = 'none';
  }

  // ------------------------------------------------------------------ frame
  update(dt: number): void {
    if (dt <= 0 || (this.game as any).net?.online) return;
    const hour = this.game.gfx.timeOfDay;
    if (hour < this.lastHour) this.day++;
    this.lastHour = hour;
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
    const inter: any = (this.game as any).interact;
    if (inter && typeof inter.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
      for (const b of this.boards) {
        if (Math.hypot(p.x - b.x, p.z - b.z) < 3.4) {
          try { inter.offer({ id: 'look-board-' + b.id, x: b.x, y: b.y + 1.2, z: b.z, r: 3.4, priority: 5, label: `${b.title} - ask for look tips`, act: () => this.openPanel(b) }); } catch { /* optional */ }
        }
      }
    }
    this.tick -= dt;
    if (this.tick > 0) return;
    this.tick = 1;
    for (const b of this.boards) if (b.visible) this.refreshBoard(b, false);
  }
}
