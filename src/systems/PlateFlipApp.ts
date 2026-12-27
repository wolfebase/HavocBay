/**
 * S1072 Plate Flip App - new plate, no garage queue.
 * Phone-wide Pulse OS app (key 'plateflip', no static anchor): four plate
 * colours, 50 dollars a flip, 45 s cooldown. Tapping a colour recolours
 * the single unique plate mesh on the player's current car, stamps a fresh
 * original HB plate on vehicle.userData.plate and clears every ANPR flag
 * convention on that car (userData.anprFlagged / anprFlag / flagged /
 * plateFlagged). A flip made while wanted.level >= 1 also pays PAY.petty
 * as a clean-getaway bonus. On foot, dead, or in a cop car the tap is
 * refused with a toast and nothing is charged. Perf: one plate mesh, one
 * 1 Hz poll, DOM only while the phone app is open.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const PRICE = 50;
const COOLDOWN_S = 45;
const STORE_KEY = 'havocbay-plateflip';
const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

interface PlateColour { name: string; hex: number; css: string }
const COLOURS: readonly PlateColour[] = [
  { name: 'Crimson', hex: 0xd81f3a, css: '#ff4455' },
  { name: 'Cobalt', hex: 0x2470d8, css: '#4d9fff' },
  { name: 'Solar', hex: 0xffc81a, css: '#ffd23f' },
  { name: 'Jade', hex: 0x22c55e, css: '#3dff8a' },
];

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface WantedLike { level: number }

export class PlateFlipApp implements System {
  private disposed = false;
  private acc = 0;
  private appOpen = false;
  private wasOpen = false;
  private flips = 0;
  private lastFlipAt = -1e9;
  private currentColour = '';
  private currentPlate = '';
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private plateGeo: THREE.BoxGeometry | null = null;
  private plateMat: THREE.MeshStandardMaterial | null = null;
  private plateMesh: THREE.Mesh | null = null;
  private plateVehicle: any = null;

  constructor(private game: Game) {
    (game as any).plateFlipApp = this;
    this.load();
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'plateflip', name: 'PLATE FLIP', glyph: 'P', bg: 'linear-gradient(135deg,#ff4455,#7b2ff7)',
          rows: () => this.rows(),
        });
      } catch { /* phone app is optional */ }
    }
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
      this.flips = Number(s.flips) || 0;
      this.currentColour = typeof s.colour === 'string' ? s.colour : '';
      this.currentPlate = typeof s.plate === 'string' ? s.plate : '';
    } catch { /* first run */ }
  }

  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ flips: this.flips, colour: this.currentColour, plate: this.currentPlate })); } catch { /* private mode */ }
  }

  private wanted(): WantedLike | undefined {
    const w = (this.game as any).wanted as WantedLike | undefined;
    return w && typeof w.level === 'number' ? w : undefined;
  }

  private vehicle(): any {
    try { const v = (this.game as any).player?.vehicle; return v && !v.destroyed ? v : null; } catch { return null; }
  }

  private cooldownLeft(): number {
    return Math.max(0, Math.ceil(COOLDOWN_S - (this.game.time - this.lastFlipAt)));
  }

  private newPlate(): string {
    const L = PLATE_LETTERS;
    return 'HB·' + Math.floor(100 + Math.random() * 900) + '·'
      + L[Math.floor(Math.random() * L.length)] + L[Math.floor(Math.random() * L.length)]
      + L[Math.floor(Math.random() * L.length)];
  }

  private isCopCar(v: any): boolean {
    if (!v) return false;
    if (v.kind === 'police' || v.kind === 'interceptor') return true;
    const spec = v.spec ?? {};
    return spec.lightbar === true && (v.kind === 'police' || /police|interceptor/i.test(String(spec.name ?? '')));
  }

  private ensurePlate(v: any): void {
    if (!this.plateMesh) {
      this.plateGeo = new THREE.BoxGeometry(0.52, 0.13, 0.02);
      this.plateMat = mats.unique({ color: 0xe8e8e8, emissive: 0xffffff, emissiveIntensity: 0.25, roughness: 0.35, metalness: 0.1 });
      this.plateMesh = new THREE.Mesh(this.plateGeo, this.plateMat);
      this.plateMesh.name = 'plate-flip-app-plate';
      this.plateMesh.castShadow = false;
      this.plateMesh.receiveShadow = false;
    }
    if (this.plateVehicle !== v) {
      this.plateMesh.removeFromParent();
      this.plateVehicle = v;
      v.mesh.add(this.plateMesh);
      this.placePlate(v);
    }
    if (this.plateMat) {
      const saved = typeof v.userData?.plateFlipColour === 'number' ? v.userData.plateFlipColour : null;
      if (saved !== null) { this.plateMat.color.setHex(saved); this.plateMat.emissive.setHex(saved); }
    }
  }

  private placePlate(v: any): void {
    if (!this.plateMesh) return;
    const spec = v.spec ?? {};
    const hz = Number(spec.hz) || 2.3;
    const cz = Number(spec.cz) || 0;
    const hy = Number(spec.hy) || 0.6;
    const cy = Number(spec.cy) || 0.6;
    this.plateMesh.position.set(0, cy + hy * 0.35, cz - hz - 0.045);
    this.plateMesh.rotation.set(0, Math.PI, 0);
    this.plateMesh.visible = typeof v.userData?.plateFlipColour === 'number'; // only a plate that was bought: the car model has its own, and a blank white one floated on the rear window
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Plate Flip closed', dim: true }];
    const v = this.vehicle();
    const w = this.wanted();
    const left = this.cooldownLeft();
    const head: PhoneRow = v
      ? { t: this.isCopCar(v) ? 'COP CAR - PLATES LOCKED' : 'PLATE FLIP', s: this.currentPlate ? `Current: ${this.currentPlate}` : 'Tap a colour - fresh plate, ANPR cleared', c: this.isCopCar(v) ? '#ff4b3a' : '#ffd23f' }
      : { t: 'PLATE FLIP', s: 'Get in a car first - on foot the kiosk stays dark', c: '#ff4b3a', dim: true };
    const out: PhoneRow[] = [head];
    if (w && w.level >= 1) out.push({ t: `WANTED ${w.level} STAR${w.level === 1 ? '' : 'S'}`, s: `Flip now: +${PAY.petty} dollars clean-getaway bonus`, c: '#ff4b3a' });
    for (const col of COLOURS) {
      const current = this.currentColour === col.name && !!v && v.userData?.plateFlipColour === col.hex;
      out.push({
        t: current ? `${col.name} - FITTED` : col.name,
        s: left > 0 ? `Cooldown ${left}s` : `${PRICE} dollars - ANPR cleared`,
        c: col.css,
        dim: left > 0 || !v || this.isCopCar(v),
        act: () => this.flip(col),
      });
    }
    out.push({ t: 'Flips so far', s: `${this.flips} plate${this.flips === 1 ? '' : 's'} flipped this bay`, dim: true });
    return out;
  }

  private flip(col: PlateColour): void {
    if (this.disposed || this.game.dead) { this.game.hud.toast('PLATE FLIP', 'Not while you are down'); return; }
    const v = this.vehicle();
    if (!v) { this.game.hud.toast('PLATE FLIP', 'On foot - get in a car first'); return; }
    if (this.isCopCar(v)) { this.game.hud.toast('PLATE FLIP', 'Cop cars keep their plates'); return; }
    const left = this.cooldownLeft();
    if (left > 0) { this.game.hud.toast('PLATE FLIP', `Cooldown - ${left} seconds left`); return; }
    const cash = Number((this.game as any).player?.cash) || 0;
    if (cash < PRICE) { this.game.hud.toast('NOT ENOUGH CASH', `${PRICE} dollars needed`); return; }

    this.ensurePlate(v);
    this.game.bus.emit('cash', { amount: -PRICE, reason: 'plate flip' });
    const plate = this.newPlate();
    const w = this.wanted();
    const wantedFlip = !!w && w.level >= 1;
    if (wantedFlip) this.game.bus.emit('cash', { amount: PAY.petty, reason: 'plate flip clean getaway' });

    v.userData.plate = plate;
    v.userData.plateFlipColour = col.hex;
    v.userData.plateFlipAt = this.game.time;
    v.userData.anprFlagged = false;
    v.userData.anprFlag = false;
    v.userData.flagged = false;
    v.userData.plateFlagged = false;
    v.userData.anprClearedAt = this.game.time;
    if (this.plateMat) { this.plateMat.color.setHex(col.hex); this.plateMat.emissive.setHex(col.hex); }
    this.placePlate(v);
    this.lastFlipAt = this.game.time;
    this.currentColour = col.name;
    this.currentPlate = plate;
    this.flips++;
    this.save();
    this.game.hud.toast(wantedFlip ? 'PLATE FLIPPED' : 'PLATE FLIPPED',
      `${col.name} ${plate} - ANPR cleared${wantedFlip ? ` - +${PAY.petty} dollars` : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position }); } catch { /* audio optional */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    const phone = (gamePhone(this.game) as any);
    const open = !!phone?.open && phone?.app === 'plateflip';
    this.wasOpen = this.appOpen;
    this.appOpen = open;
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    const v = this.vehicle();
    if (v) {
      if (this.plateVehicle !== v) this.ensurePlate(v);
      else if (this.plateMesh) this.placePlate(v);
    } else if (this.plateMesh) {
      this.plateMesh.visible = false;
      this.plateVehicle = null;
    }
    if (!open) { this.setHud(''); return; }
    const left = this.cooldownLeft();
    const w = this.wanted();
    this.setHud(v
      ? (left > 0 ? `PLATE FLIP - cooldown ${left}s` : `PLATE FLIP - ${PRICE} dollars${w && w.level >= 1 ? ` - wanted ${w.level}, bonus +${PAY.petty}` : ''}`)
      : 'PLATE FLIP - get in a car first');
  }

  debug() {
    return {
      active: !!this.vehicle() && this.cooldownLeft() === 0,
      visible: this.appOpen,
      flips: this.flips,
      cooldownLeft: this.cooldownLeft(),
      colour: this.currentColour,
      plate: this.currentPlate,
      wantedLevel: this.wanted()?.level ?? 0,
      inCar: !!this.vehicle(),
    };
  }

  busy(): boolean { return this.appOpen || this.wasOpen; }

  dispose(): void {
    this.disposed = true;
    this.appOpen = false;
    if (this.plateMesh) this.plateMesh.removeFromParent();
    this.plateGeo?.dispose();
    this.plateMat?.dispose();
    this.plateGeo = null; this.plateMat = null; this.plateMesh = null; this.plateVehicle = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).plateFlipApp;
  }
}

function gamePhone(game: Game): any { return (game as any).phone; }
