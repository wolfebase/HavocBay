import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { onTheHouse, pay, takeUpTo } from '../core/Wallet';
import { inBuilding } from '../ai/Cover';

export const PAY = { petty: 40, job: 120, gig: 300, score: 900, big: 2500, heist: 5000 } as const;

interface LedgerEntry { total: number; count: number }

const ATM_COUNT = 14;
const PITCH = 82;
const OFFSET = 12.6;
const OFFER_RANGE = 40;
const PICKUP_RANGE = 1.5;
const BAG_LIFE = 120;

// Representative points that districtAt() maps to each of the 6 districts.
const DISTRICT_CENTRES: readonly (readonly [number, number])[] = [
  [0, 0], [82, 164], [164, 164], [-287, -41], [287, -287], [205, 369],
];

function nearestRoadFacing(x: number, z: number): number {
  const dx = x - Math.round(x / PITCH) * PITCH;
  const dz = z - Math.round(z / PITCH) * PITCH;
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? -Math.PI / 2 : Math.PI / 2;
  return dz > 0 ? Math.PI : 0;
}

export class Bank implements System {
  private game: Game;
  private group = new THREE.Group();
  private bodyMesh: THREE.InstancedMesh | null = null;
  private screenMesh: THREE.InstancedMesh | null = null;
  private screenMat: THREE.MeshBasicMaterial | null = null;
  private bag: THREE.Mesh | null = null;
  private bagActive = false;
  private bagAmount = 0;
  private bagAge = 0;
  private bagBob = 0;
  private atms: { x: number; y: number; z: number; yaw: number }[] = [];
  private acts: Array<() => void> = [];
  private ledgerMap = new Map<string, LedgerEntry>();
  private hourly = new Float64Array(24);
  private labelTimer = 0;
  private cachedLabel = '';
  private panel: HTMLDivElement | null = null;
  private panelLines: HTMLDivElement[] = [];
  private open = false;
  private lastNightBand = -1;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3(1, 1, 1);

  constructor(game: Game) {
    this.game = game;
    (game as any).bank = this;
    this.pickAtmSpots();
    this.buildMeshes();
    this.buildPanel();
    this.game.bus.on('playerDied', () => this.onDeath());
    this.game.bus.on('cash', (e) => this.recordCash(e.amount, e.reason));
    window.addEventListener('keydown', (e) => this.onPanelKey(e), true);
  }

  private pickAtmSpots(): void {
    const fixed = { x: 12.6, y: 0.18, z: 30, yaw: -Math.PI / 2 };
    this.atms.push(fixed);
    type Cand = { x: number; z: number; score: number };
    const cands: Cand[] = [];
    for (let i = -5; i <= 5; i++) {
      for (let j = -5; j <= 5; j++) {
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const x = i * PITCH + sx * OFFSET;
            const z = j * PITCH + sz * OFFSET;
            if (Math.abs(x) > 492 || Math.abs(z) > 492) continue;
            let best = Infinity;
            for (const [cx, cz] of DISTRICT_CENTRES) {
              const d = (x - cx) * (x - cx) + (z - cz) * (z - cz);
              if (d < best) best = d;
            }
            cands.push({ x, z, score: best });
          }
        }
      }
    }
    cands.sort((a, b) => a.score - b.score);
    for (const c of cands) {
      if (this.atms.length >= ATM_COUNT) break;
      if (inBuilding(this.game, c.x, c.z)) continue;
      let tooClose = false;
      for (const a of this.atms) {
        if (Math.abs(a.x - c.x) < 3 && Math.abs(a.z - c.z) < 3) { tooClose = true; break; }
      }
      if (tooClose) continue;
      this.atms.push({ x: c.x, y: 0.18, z: c.z, yaw: nearestRoadFacing(c.x, c.z) });
    }
    for (let i = 0; i < this.atms.length; i++) {
      const idx = i;
      this.acts.push(() => this.openPanel(idx));
    }
  }

  private buildMeshes(): void {
    const bodyParts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.7, 1.7, 0.5);
    body.translate(0, 0.85, 0);
    bodyParts.push(body);
    const hood = new THREE.BoxGeometry(0.78, 0.22, 0.58);
    hood.translate(0, 1.8, 0);
    bodyParts.push(hood);
    const mergedBody = mergeGeometries(bodyParts.map((p) => p.toNonIndexed()), false);
    if (mergedBody) {
      const mat = new THREE.MeshStandardMaterial({ color: 0x274b52, roughness: 0.45, metalness: 0.55 });
      this.bodyMesh = new THREE.InstancedMesh(mergedBody, mat, this.atms.length);
      this.bodyMesh.castShadow = false;
      this.bodyMesh.receiveShadow = false;
      this.bodyMesh.matrixAutoUpdate = false;
      this.bodyMesh.name = 'bank-atms';
      for (let i = 0; i < this.atms.length; i++) {
        const a = this.atms[i];
        this.tmpE.set(0, a.yaw, 0);
        this.tmpQ.setFromEuler(this.tmpE);
        this.tmpV.set(a.x, a.y, a.z);
        this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
        this.bodyMesh.setMatrixAt(i, this.tmpM);
      }
      this.bodyMesh.instanceMatrix.needsUpdate = true;
      this.group.add(this.bodyMesh);
    }
    const screenGeo = new THREE.PlaneGeometry(0.46, 0.62);
    this.screenMat = new THREE.MeshBasicMaterial({ color: 0x2fbfa8, toneMapped: false });
    this.screenMesh = new THREE.InstancedMesh(screenGeo, this.screenMat, this.atms.length);
    this.screenMesh.castShadow = false;
    this.screenMesh.receiveShadow = false;
    this.screenMesh.matrixAutoUpdate = false;
    this.screenMesh.name = 'bank-screens';
    for (let i = 0; i < this.atms.length; i++) {
      const a = this.atms[i];
      const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
      this.tmpE.set(0, a.yaw, 0);
      this.tmpQ.setFromEuler(this.tmpE);
      this.tmpV.set(a.x + fx * 0.27, a.y + 1.12, a.z + fz * 0.27);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      this.screenMesh.setMatrixAt(i, this.tmpM);
    }
    this.screenMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.screenMesh);

    const bagParts: THREE.BufferGeometry[] = [];
    const sack = new THREE.BoxGeometry(0.34, 0.42, 0.34);
    sack.translate(0, 0.21, 0);
    bagParts.push(sack);
    const tie = new THREE.BoxGeometry(0.2, 0.12, 0.2);
    tie.translate(0, 0.48, 0);
    bagParts.push(tie);
    const mergedBag = mergeGeometries(bagParts.map((p) => p.toNonIndexed()), false);
    if (mergedBag) {
      const bagMat = new THREE.MeshStandardMaterial({
        color: 0xd9a72e, roughness: 0.35, metalness: 0.3,
        emissive: new THREE.Color(0xd9a72e), emissiveIntensity: 0.9,
      });
      this.bag = new THREE.Mesh(mergedBag, bagMat);
      this.bag.castShadow = false;
      this.bag.visible = false;
      this.bag.name = 'bank-cash-bag';
      this.group.add(this.bag);
    }
    this.group.name = 'bank';
    this.game.gfx.scene.add(this.group);
  }

  private buildPanel(): void {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;left:50%;top:16%;transform:translateX(-50%);z-index:60;display:none;' +
      'padding:16px 20px;border-radius:12px;background:rgba(6,22,26,.92);border:1px solid rgba(47,191,168,.7);' +
      'font-family:Rajdhani,system-ui,sans-serif;color:#e8fffb;text-align:center;pointer-events:auto;';
    const title = document.createElement('div');
    title.textContent = 'BANK OF THE BAY';
    title.style.cssText = 'font-size:22px;font-weight:700;letter-spacing:.12em;color:#39e6ff;';
    root.appendChild(title);
    for (let i = 0; i < 6; i++) {
      const line = document.createElement('div');
      line.style.cssText = 'font-size:18px;margin-top:4px;';
      // rows 2..5 are buttons too (phones have no keyboard): deposit / withdraw 500 / withdraw 2000 / close
      if (i >= 2) {
        line.style.cssText += 'cursor:pointer;padding:6px 10px;border-radius:8px;border:1px solid rgba(47,191,168,.45);background:rgba(47,191,168,.12);';
        const act = (e: Event) => { e.preventDefault(); e.stopPropagation(); this.panelAction(i); };
        line.addEventListener('touchend', act); line.addEventListener('click', act);
      }
      this.panelLines.push(line);
      root.appendChild(line);
    }
    document.body.appendChild(root);
    this.panel = root;
  }

  private getBank(): number {
    try {
      const p = (this.game as any).profile;
      if (p && typeof p.get === 'function') return Math.max(0, Math.floor(p.get('econ', 'bank', 0)));
    } catch { /* keep going without profile */ }
    return 0;
  }

  private setBank(v: number): void {
    try {
      const p = (this.game as any).profile;
      if (p && typeof p.set === 'function') p.set('econ', 'bank', Math.max(0, Math.floor(v)));
    } catch { /* profile unavailable */ }
  }

  /** [N14] Server wallet snapshots write the bank balance directly. */
  setBankValue(v: number): void { this.setBank(v); }

  /** Online: the server judges the move and replies with a wallet snapshot. */
  private onlineBank(op: 'deposit' | 'withdraw', amt: number): boolean {
    const w = (this.game as any).netWallet;
    return !!(w && typeof w.requestBank === 'function' && w.requestBank(op, amt));
  }

  private refreshLabel(): void {
    this.cachedLabel = 'ATM  -  $' + Math.floor(this.game.player.cash) + ' on hand  -  $' + this.getBank() + ' in bank';
  }

  private openPanel(_atm: number): void {
    if (!this.panel) return;
    this.open = true;
    this.refreshPanel();
    this.panel.style.display = 'block';
  }

  private closePanel(): void {
    this.open = false;
    if (this.panel) this.panel.style.display = 'none';
  }

  private refreshPanel(): void {
    if (!this.panelLines.length) return;
    this.panelLines[0].textContent = 'Cash on hand: $' + Math.floor(this.game.player.cash);
    this.panelLines[1].textContent = 'In bank: $' + this.getBank();
    this.panelLines[2].textContent = '[1] Deposit all cash';
    this.panelLines[3].textContent = '[2] Withdraw 500';
    this.panelLines[4].textContent = '[3] Withdraw 2000';
    this.panelLines[5].textContent = '[Esc] Close';
  }

  /** Row taps (touch / mouse): same actions as the 1 / 2 / 3 / Esc keys. */
  private panelAction(row: number): void {
    if (!this.open) return;
    if (row === 5) { this.closePanel(); return; }
    if (row === 2) this.depositAll();
    else if (row === 3) this.withdraw(500);
    else if (row === 4) this.withdraw(2000);
    this.refreshPanel();
  }

  private onPanelKey(e: KeyboardEvent): void {
    if (!this.open) return;
    if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3' || e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') this.closePanel();
      else if (e.code === 'Digit1') this.depositAll();
      else if (e.code === 'Digit2') this.withdraw(500);
      else this.withdraw(2000);
      this.refreshPanel();
    }
  }

  private depositAll(): void {
    const amt = Math.floor(this.game.player.cash);
    if (amt <= 0) { this.game.hud.toast('ATM', 'No cash on hand'); return; }
    if (this.onlineBank('deposit', amt)) { this.game.hud.toast('DEPOSITING', '$' + amt + ' — waiting on the bank'); return; }
    this.setBank(this.getBank() + amt);
    this.game.bus.emit('cash', { amount: -amt, reason: 'atm deposit' });
    this.game.hud.toast('DEPOSITED', '$' + amt + ' moved to the bank');
  }

  private withdraw(amt: number): void {
    const bank = this.getBank();
    if (bank < amt) { this.game.hud.toast('ATM', 'Insufficient bank balance'); return; }
    if (this.onlineBank('withdraw', amt)) { this.game.hud.toast('WITHDRAWING', '$' + amt + ' — waiting on the bank'); return; }
    this.setBank(bank - amt);
    this.game.bus.emit('cash', { amount: amt, reason: 'atm withdraw' });
    this.game.hud.toast('WITHDRAWN', '$' + amt + ' from the bank');
  }

  private onDeath(): void {
    if (onTheHouse(this.game)) return;
    const amt = Math.floor(this.game.player.cash * 0.15);
    if (amt <= 0 || !this.bag) return;
    takeUpTo(this.game, amt, 'dropped cash');
    const p = this.game.player.position;
    let y = 0.18;
    try { y = this.game.city.heightAt(p.x, p.z); } catch { /* slab fallback */ }
    this.bag.position.set(p.x, y, p.z);
    this.bag.userData.baseY = y;
    this.bag.visible = true;
    this.bagAmount = amt;
    this.bagAge = 0;
    this.bagActive = true;
    this.game.hud.toast('DROPPED $' + amt, 'Bank your cash at any ATM');
  }

  private recordCash(amount: number, reason: string): void {
    const key = reason || 'unknown';
    const entry = this.ledgerMap.get(key);
    if (entry) { entry.total += amount; entry.count++; }
    else this.ledgerMap.set(key, { total: amount, count: 1 });
    const hour = Math.floor(this.game.gfx.timeOfDay) % 24;
    if (hour >= 0 && hour < 24) this.hourly[hour] += amount;
  }

  ledger(n = 15): Array<{ reason: string; total: number; count: number }> {
    const out = Array.from(this.ledgerMap.entries())
      .map(([reason, e]) => ({ reason, total: e.total, count: e.count }))
      .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
    return out.slice(0, Math.max(1, n));
  }

  earnedThisHour(): number {
    const hour = Math.floor(this.game.gfx.timeOfDay) % 24;
    return hour >= 0 && hour < 24 ? this.hourly[hour] : 0;
  }

  update(dt: number): void {
    const nightBand = Math.round(this.game.gfx.night * 4);
    if (nightBand !== this.lastNightBand) {
      this.lastNightBand = nightBand;
      if (this.screenMat) {
        const t = this.game.gfx.night;
        this.screenMat.color.setRGB(0.18 + 0.22 * t, 0.75 + 0.25 * t, 0.66 + 0.34 * t);
      }
    }
    this.labelTimer -= dt;
    if (this.labelTimer <= 0) {
      this.labelTimer = 0.25;
      this.refreshLabel();
    }
    if (this.open) {
      // walked away / got in a car / died: close the panel (phones have no Esc key)
      const pp = this.game.player.position;
      const near = this.atms.some((a) => (pp.x - a.x) ** 2 + (pp.z - a.z) ** 2 <= 36); // 6 m
      if (!near || this.game.player.vehicle || this.game.dead) this.closePanel();
    }
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function') {
      const pp = this.game.player.position;
      for (let i = 0; i < this.atms.length; i++) {
        const a = this.atms[i];
        const dx = pp.x - a.x, dz = pp.z - a.z;
        if (dx * dx + dz * dz <= OFFER_RANGE * OFFER_RANGE) {
          interact.offer({ id: 'atm' + i, x: a.x, y: a.y, z: a.z, r: 1.6, label: this.cachedLabel, act: this.acts[i] });
        }
      }
    }
    if (this.bagActive && this.bag) {
      this.bagAge += dt;
      this.bagBob += dt * 2.2;
      this.bag.position.y = (typeof this.bag.userData.baseY === 'number' ? this.bag.userData.baseY : 0.18) + Math.sin(this.bagBob) * 0.08;
      const pp = this.game.player.position;
      const dx = pp.x - this.bag.position.x, dz = pp.z - this.bag.position.z;
      if (dx * dx + dz * dz <= PICKUP_RANGE * PICKUP_RANGE) {
        pay(this.game, this.bagAmount, 'recovered-cash');
        this.game.hud.toast('CASH RECOVERED', '$' + this.bagAmount);
        this.bagActive = false;
        this.bag.visible = false;
        this.bagAmount = 0;
      } else if (this.bagAge >= BAG_LIFE) {
        this.bagActive = false;
        this.bag.visible = false;
        this.bagAmount = 0;
      }
    }
  }

  debug(): Record<string, unknown> {
    let topReason: string | null = null;
    let best = -1;
    for (const [reason, e] of this.ledgerMap) {
      if (Math.abs(e.total) > best) { best = Math.abs(e.total); topReason = reason; }
    }
    return {
      active: true,
      visible: this.group.visible && this.atms.length > 0,
      atms: this.atms.length,
      bank: this.getBank(),
      cash: Math.floor(this.game.player.cash),
      topReason,
    };
  }
}
