import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { mats } from '../render/Mats';

type JobKind = 'vigilante' | 'paramedic' | 'firefighter';
type Pt = { x: number; z: number };

const KIND_BY_VEHICLE: Record<string, JobKind> = { police: 'vigilante', ambulance: 'paramedic', firetruck: 'firefighter' };
const TITLES: Record<JobKind, string> = { vigilante: 'VIGILANTE SHIFT', paramedic: 'PARAMEDIC RUN', firefighter: 'FIRE CREW' };
const COLOURS: Record<JobKind, number> = { vigilante: 0xff4040, paramedic: 0xff4d8d, firefighter: 0xff8c2e };
const KIND_HEX: Record<JobKind, string> = { vigilante: '#ff4040', paramedic: '#ff4d8d', firefighter: '#ff8c2e' };
const SUSPECT_HEX = ['#ff4040', '#ff8c1a'];
const SUSPECT_COLOUR = [0xff4040, 0xff8c1a];
const TARGET_KINDS = ['sports', 'muscle', 'sedan-sports', 'race', 'suv-luxury', 'hatchback-sports'];
const SUSPECT_NAMES = [
  'Vex Holloway', 'Scarlet Marlowe', 'Dutch Vane', 'Petra Quinn', 'Milo Brandt',
  'Ruby Kestrel', 'Hugo Dray', 'Noor Calder', 'Felix Wren', 'Tess Marlowe',
  'Silas Crowe', 'Ivy Larkspur', 'Jack Rook', 'Mara Vane', 'Otto Kestrel', 'Lena Brandt',
];
const HOSPITAL: Pt = { x: -City.PITCH + City.ROAD / 2 + 3, z: City.PITCH + City.ROAD / 2 + 3 };
const ARRIVE_M = 11;
const DWELL_R = 14;
const DWELL_S = 8;

export class SideJobs implements System {
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private ringEl: SVGSVGElement;
  private ringPath: SVGPathElement;
  private ringW = 0;
  private ringH = 0;
  private beam: THREE.Group;
  private beamMat: THREE.MeshBasicMaterial;
  private ringMat: THREE.MeshBasicMaterial;
  private beam2: THREE.Group;
  private beam2Mat: THREE.MeshBasicMaterial;
  private ring2Mat: THREE.MeshBasicMaterial;
  private active = false;
  private idleKind: JobKind | null = null;
  private kind: JobKind = 'vigilante';
  private vehicle: Vehicle | null = null;
  private levels: Record<JobKind, number> = { vigilante: 1, paramedic: 1, firefighter: 1 };
  private timeLeft = 0;
  private timeTotal = 1;
  private points: Pt[] = []; // paramedic stops then hospital; firefighter fire spots
  private pointIdx = 0;
  private targets: Vehicle[] = []; // vigilante
  private suspectNames: string[] = []; // parallel to targets
  private suspectColours: string[] = []; // parallel to targets: first red, second orange
  private dwell = 0; // firefighter progress on current spot
  private fxT = 0;
  private ringFade = 0; // seconds left of the 0.3 s fade-in on shift start
  private idleFlash = 0; // seconds left of the full-opacity flash on idle kind switch (L711)
  private readonly _fireV = new THREE.Vector3();

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.id = 'side-job';
    this.root.innerHTML = `<svg id="side-job-ring" xmlns="http://www.w3.org/2000/svg"><path id="side-job-ring-path" fill="none" stroke-linecap="round" stroke-width="2" pathLength="100" stroke-dasharray="100 100"/></svg><div id="side-job-title"></div><div id="side-job-body"></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #side-job { position:absolute; left:50%; top:262px; transform:translateX(-50%); min-width:300px; text-align:center;
        background:rgba(8,10,14,.72); border:1px solid rgba(255,255,255,.55); border-radius:10px; padding:8px 16px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 4px 24px rgba(0,0,0,.55); }
      #side-job.on { opacity:1; }
      #side-job.idle { top:auto; bottom:122px; min-width:0; padding:3px 14px 4px; border-radius:16px; }
      #side-job.idle #side-job-title { font-size:15px; letter-spacing:3px; display:inline; margin-right:8px; }
      #side-job.idle #side-job-body { font-size:14px; display:inline; }
      #side-job-title { font-family:'Bebas Neue'; font-size:22px; letter-spacing:5px; color:#fff; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #side-job-body { font-family:'Bebas Neue'; font-size:18px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.35; }
      #side-job-body .low { color:#ff6b6b; animation:sj-blink .5s steps(2) infinite; }
      #side-job-ring { position:absolute; left:-4px; top:-4px; pointer-events:none; opacity:0; }
      @keyframes sj-blink { 50% { opacity:.45; } }`;
    document.head.appendChild(style);
    this.titleEl = this.root.querySelector('#side-job-title')!;
    this.bodyEl = this.root.querySelector('#side-job-body')!;
    this.ringEl = this.root.querySelector('#side-job-ring')!;
    this.ringPath = this.root.querySelector('#side-job-ring-path')!;

    this.beamMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.2, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.ringMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.6, 36, 20, 1, true), this.beamMat);
    beam.position.y = 18;
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.6, 32), this.ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.15;
    this.beam = new THREE.Group();
    this.beam.add(beam, ring);
    this.beam.visible = false;
    this.beam.renderOrder = 3;
    this.game.gfx.scene.add(this.beam);
    this.beam2Mat = mats.uniqueBasic({ color: SUSPECT_COLOUR[1], transparent: true, opacity: 0.2, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.ring2Mat = mats.uniqueBasic({ color: SUSPECT_COLOUR[1], transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const beam2Mesh = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.6, 36, 20, 1, true), this.beam2Mat);
    beam2Mesh.position.y = 18;
    const ring2 = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.6, 32), this.ring2Mat);
    ring2.rotation.x = -Math.PI / 2;
    ring2.position.y = 0.15;
    this.beam2 = new THREE.Group();
    this.beam2.add(beam2Mesh, ring2);
    this.beam2.visible = false;
    this.beam2.renderOrder = 3;
    this.game.gfx.scene.add(this.beam2);

    try {
      const saved = JSON.parse(localStorage.getItem('havocbay-sidejobs') ?? '{}') as Partial<Record<JobKind, number>>;
      for (const k of Object.keys(this.levels) as JobKind[]) if (Number.isFinite(saved[k]) && (saved[k] as number) >= 1) this.levels[k] = Math.min(10, Math.floor(saved[k] as number));
    } catch { /* fresh levels */ }

    this.game.bus.on('vehicleDestroyed', (e) => {
      if (!this.active || this.kind !== 'vigilante') return;
      const i = this.targets.indexOf(e.vehicle);
      if (i >= 0) this.dropTarget(i);
    });
    this.game.bus.on('playerEnterVehicle', (e) => {
      if (this.active && this.kind === 'vigilante' && this.targets.includes(e.vehicle)) {
        const name = this.nameFor(e.vehicle);
        this.fail(name ? `${name} got away in the car` : 'suspect got away in the car');
      }
    });
    this.game.bus.on('playerDied', () => this.fail(''));
    this.game.bus.on('vehicleDestroyed', (e) => { if (this.active && e.vehicle === this.vehicle) this.fail('your vehicle was wrecked'); });
  }

  private saveLevels() {
    try { localStorage.setItem('havocbay-sidejobs', JSON.stringify(this.levels)); } catch { /* private mode */ }
  }

  private nameFor(v: Vehicle): string | undefined {
    const i = this.targets.indexOf(v);
    return i >= 0 ? this.suspectNames[i] : undefined;
  }

  // Splice all three parallel arrays together so a surviving suspect keeps
  // its own colour (e.g. orange stays orange when the red one is wrecked
  // first) instead of being recoloured by its new index. Keep the exposed
  // sideJobs snapshot in sync so it names the survivor in its own colour.
  private dropTarget(i: number) {
    this.targets.splice(i, 1);
    this.suspectNames.splice(i, 1);
    this.suspectColours.splice(i, 1);
    const sj = (this.game as any).sideJobs;
    if (sj && sj.kind === 'vigilante') {
      sj.suspects = [...this.suspectNames];
      sj.suspectColours = [...this.suspectColours];
    }
    if (this.targets.length < 2) this.beam2.visible = false;
  }

  private pickSuspectName(): string {
    for (let i = 0; i < SUSPECT_NAMES.length; i++) {
      const name = SUSPECT_NAMES[Math.floor(Math.random() * SUSPECT_NAMES.length)];
      if (!this.suspectNames.includes(name)) return name;
    }
    return SUSPECT_NAMES[Math.floor(Math.random() * SUSPECT_NAMES.length)];
  }

  private roadPoint(from: Pt, minD: number, maxD: number): Pt | null {
    const lanes = [2.2, 6.4, -2.2, -6.4];
    for (let i = 0; i < 24; i++) {
      const k = Math.floor(Math.random() * (2 * City.HALF + 1)) - City.HALF;
      const along = (Math.random() * 2 - 1) * City.EXTENT;
      const lane = lanes[Math.floor(Math.random() * lanes.length)];
      const p: Pt = Math.random() < 0.5 ? { x: along, z: k * City.PITCH + lane } : { x: k * City.PITCH + lane, z: along };
      const d = Math.hypot(p.x - from.x, p.z - from.z);
      if (d >= minD && d <= maxD) return p;
    }
    return null;
  }

  private reward(): number {
    const lv = this.levels[this.kind];
    if (this.kind === 'vigilante') return Math.round(400 * this.targetCount() * (1 + 0.3 * (lv - 1)));
    if (this.kind === 'paramedic') return Math.round((250 + 40 * (this.points.length - 1)) * (1 + 0.25 * (lv - 1)));
    return Math.round(350 * this.points.length * (1 + 0.3 * (lv - 1)));
  }

  private targetCount(): number { return this.levels.vigilante >= 3 ? 2 : 1; }

  private start() {
    this.root.classList.remove('idle');
    const g = this.game;
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed || g.dead) return;
    const kind = KIND_BY_VEHICLE[pv.kind];
    if (!kind) return;
    const lv = this.levels[kind];
    const from: Pt = { x: pv.position.x, z: pv.position.z };
    this.kind = kind; this.vehicle = pv; this.points = []; this.targets = []; this.suspectNames = []; this.suspectColours = []; this.pointIdx = 0; this.dwell = 0; this.fxT = 0;
    this.beam.visible = false; this.beam2.visible = false;
    if (kind === 'vigilante') {
      const trafficSys = (g as any).trafficSys;
      if (!trafficSys?.spawnOnRoad) { g.hud?.toast('NO SHIFT', 'no suspects on the roads'); return; }
      for (let i = 0; i < this.targetCount(); i++) {
        const r = trafficSys.spawnOnRoad(TARGET_KINDS[Math.floor(Math.random() * TARGET_KINDS.length)], 90, 200, 0.7) as { v: Vehicle; d: { panic(s: number): void; obeySignals: boolean; civilian: boolean; cruise: number } } | null;
        if (!r) continue;
        r.d.panic(300); r.d.obeySignals = false; r.d.civilian = false; r.d.cruise = 24;
        this.targets.push(r.v);
        this.suspectNames.push(this.pickSuspectName());
        this.suspectColours.push(SUSPECT_HEX[Math.min(this.targets.length - 1, SUSPECT_HEX.length - 1)]);
      }
      if (!this.targets.length) { g.hud?.toast('NO SHIFT', 'no suspects on the roads'); return; }
      this.timeTotal = Math.max(45, 90 - 15 * (lv - 1));
    } else if (kind === 'paramedic') {
      const stops = 2 + Math.min(3, lv); // 3 at LV1, escalating to 5
      let cur = from;
      for (let i = 0; i < stops; i++) {
        const p = this.roadPoint(cur, 70, 300);
        if (!p) break;
        this.points.push(p); cur = p;
      }
      if (this.points.length < 2) { g.hud?.toast('NO SHIFT', 'no patients nearby'); return; }
      this.points.push({ ...HOSPITAL });
      this.timeTotal = Math.max(60, 120 + 30 * this.points.length - 10 * (lv - 1));
      this.placeBeam(this.points[0], COLOURS.paramedic);
    } else {
      const fires = lv >= 3 ? 2 : 1;
      let cur = from;
      for (let i = 0; i < fires; i++) {
        const p = this.roadPoint(cur, 60, 260);
        if (!p) break;
        this.points.push(p); cur = p;
      }
      if (!this.points.length) { g.hud?.toast('NO SHIFT', 'no fires reported'); return; }
      this.timeTotal = Math.max(40, 90 - 10 * (lv - 1));
      this.placeBeam(this.points[0], COLOURS.firefighter);
    }
    this.active = true;
    this.ringFade = 0.3;
    this.timeLeft = this.timeTotal;
    const suspects = kind === 'vigilante' ? [...this.suspectNames] : [];
    (g as any).sideJobs = { kind, level: lv, reward: this.reward(), ...(suspects.length ? { suspects, suspectColours: [...this.suspectColours] } : {}) };
    const startText = `${TITLES[kind]} LV${lv} · $${this.reward()}${suspects.length ? ` · ${suspects.join(', ')}` : ''}`;
    g.bus.emit('mission', { kind: 'start', id: `sidejob-${kind}`, text: startText });
    g.hud?.toast(TITLES[kind], `${startText} · ${Math.ceil(this.timeLeft)}s`, 3);
  }

  private placeBeam(p: Pt, colour: number) {
    this.beam.visible = true;
    this.beam.position.set(p.x, 0, p.z);
    this.beamMat.color.set(colour);
    this.ringMat.color.set(colour);
  }

  private placeBeam2(p: Pt, colour: number) {
    this.beam2.visible = true;
    this.beam2.position.set(p.x, 0, p.z);
    this.beam2Mat.color.set(colour);
    this.ring2Mat.color.set(colour);
  }

  private suspectColour(i: number): string { return this.suspectColours[i] ?? SUSPECT_HEX[Math.min(i, SUSPECT_HEX.length - 1)]; }
  private suspectColourNum(i: number): number { return SUSPECT_COLOUR[SUSPECT_HEX.indexOf(this.suspectColour(i))] ?? SUSPECT_COLOUR[Math.min(i, SUSPECT_COLOUR.length - 1)]; }

  private fail(reason: string) {
    if (!this.active) return;
    this.ringFade = 0;
    this.active = false; this.vehicle = null; this.targets = []; this.suspectNames = []; this.suspectColours = []; this.points = []; this.beam.visible = false; this.beam2.visible = false;
    (this.game as any).sideJobs = undefined;
    if (reason) {
      this.game.bus.emit('mission', { kind: 'fail', id: `sidejob-${this.kind}`, text: reason });
      this.game.hud?.toast('SHIFT FAILED', reason, 2.5);
    }
    this.renderIdle();
  }

  private complete() {
    const g = this.game;
    const amount = this.reward();
    const lv = this.levels[this.kind];
    const vehPos = this.vehicle ? this._fireV.set(this.vehicle.position.x, 2, this.vehicle.position.z) : null;
    this.levels[this.kind] = Math.min(10, lv + 1);
    this.saveLevels();
    const suspects = [...this.suspectNames];
    this.active = false; this.vehicle = null; this.targets = []; this.suspectNames = []; this.suspectColours = []; this.points = []; this.beam.visible = false; this.beam2.visible = false;
    (g as any).sideJobs = undefined;
    g.bus.emit('mission', { kind: 'pass', id: `sidejob-${this.kind}`, text: suspects.length ? `${suspects.join(', ')} · $${amount}` : `$${amount}` });
    g.bus.emit('cash', { amount, reason: `side job: ${this.kind} LV${lv}` });
    this.ringFade = 0;
    const isMax = lv >= 10;
    g.shake = Math.max(g.shake, isMax ? 0.05 : 0.015);
    g.hud?.toast(`${TITLES[this.kind]} DONE +$${amount}`, isMax ? 'MAX LEVEL — LEGEND!' : `level up — next shift LV${lv + 1}`, 3.5);
    if (vehPos) {
      if (isMax) {
        (g as any).floaters?.spawn(`MAX LEVEL — LEGEND! · $${amount}`, vehPos, '#ffd700', 1.7);
        (g as any).fx?.emit?.('sparks', vehPos, { count: 28, intensity: 1.2, color: 0xffd700 });
      } else {
        const nextLv = this.levels[this.kind];
        (g as any).floaters?.spawn(`LEVEL UP! NEXT LV${nextLv} · $${this.rewardFor(this.kind)}`, vehPos, KIND_HEX[this.kind], 1.35);
        (g as any).fx?.emit?.('sparks', vehPos, { count: 14, intensity: 0.9, color: COLOURS[this.kind] });
      }
    }
    this.renderIdle();
  }

  private setRing(frac: number, colour: string, ringOpacity = 1) {
    const w = this.root.offsetWidth, h = this.root.offsetHeight;
    if (!w || !h) return;
    if (w !== this.ringW || h !== this.ringH) {
      this.ringW = w; this.ringH = h;
      this.ringEl.setAttribute('viewBox', `0 0 ${w + 8} ${h + 8}`);
      this.ringEl.style.width = `${w + 8}px`;
      this.ringEl.style.height = `${h + 8}px`;
      const r = 8;
      this.ringPath.setAttribute('d', `M ${4 + r},4 H ${4 + w - r} Q ${4 + w},4 ${4 + w},${4 + r} V ${4 + h - r} Q ${4 + w},${4 + h} ${4 + w - r},${4 + h} H ${4 + r} Q 4,${4 + h} 4,${4 + h - r} V ${4 + r} Q 4,4 ${4 + r},4 Z`);
    }
    this.ringEl.style.opacity = String(ringOpacity);
    this.ringPath.setAttribute('stroke', colour);
    this.ringPath.setAttribute('stroke-dasharray', `${(Math.min(1, Math.max(0, frac)) * 100).toFixed(1)} 100`);
  }

  private renderIdle() {
    this.ringFade = 0;
    const pv = this.game.player.vehicle;
    const kind = pv ? KIND_BY_VEHICLE[pv.kind] : undefined;
    const show = !!kind && !pv!.destroyed && !this.game.dead && !this.game.autopilot.active;
    const prevKind = this.idleKind;
    this.root.classList.toggle('on', show);
    this.root.classList.add('idle');
    this.idleKind = show ? kind! : null;
    if (!show) { this.idleFlash = 0; this.ringEl.style.opacity = '0'; return; }
    if (prevKind && prevKind !== kind) this.idleFlash = 0.6;
    this.titleEl.textContent = TITLES[kind!];
    const lv = this.levels[kind!];
    this.bodyEl.innerHTML = lv >= 10
      ? `J — start shift · <span style="color:#ffd700">LV${lv} ★</span> · $${this.rewardFor(kind!)}`
      : `J — start shift · LV${lv} · $${this.rewardFor(kind!)}`;
    this.setRing(1, KIND_HEX[kind!], this.idleFlash > 0 ? 1 : 0.35);
  }

  private rewardFor(kind: JobKind): number {
    const lv = this.levels[kind];
    if (kind === 'vigilante') return Math.round(400 * (lv >= 3 ? 2 : 1) * (1 + 0.3 * (lv - 1)));
    if (kind === 'paramedic') return Math.round((250 + 40 * (2 + Math.min(3, lv))) * (1 + 0.25 * (lv - 1)));
    return Math.round(350 * (lv >= 3 ? 2 : 1) * (1 + 0.3 * (lv - 1)));
  }

  update(dt: number) {
    const g = this.game;
    if (g.input.pressed('KeyJ')) {
      if (this.active) this.fail('shift called off');
      else this.start();
    }
    if (!this.active) {
      const pv = g.player.vehicle;
      const show = !!pv && !!KIND_BY_VEHICLE[pv.kind] && !pv.destroyed && !g.dead && !g.autopilot.active;
      if (this.root.classList.contains('on') !== show || (show && this.idleKind !== KIND_BY_VEHICLE[pv!.kind])) this.renderIdle();
      if (show) {
        let rm = false;
        try { const v = localStorage.getItem('havocbay-reduce-motion'); rm = !!v && v !== '0' && v !== 'false'; } catch { /* storage unavailable */ }
        let opacity = rm ? 0.35 : 0.35 + 0.1 * Math.sin(g.time * Math.PI * 4);
        if (this.idleFlash > 0) {
          this.idleFlash = Math.max(0, this.idleFlash - dt);
          opacity = opacity + (1 - opacity) * (this.idleFlash / 0.6);
        }
        this.setRing(1, KIND_HEX[KIND_BY_VEHICLE[pv!.kind]], opacity);
      }
      return;
    }
    const pv = g.player.vehicle;
    if (!pv || pv !== this.vehicle || pv.destroyed || g.dead) { this.fail('left the vehicle'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('ran out of time'); return; }

    let line = '';
    let blip: Pt | null = null;
    let blipColour = '#ffffff';
    let dwellActive = false;
    if (this.kind === 'vigilante') {
      // Destroyed targets are already spliced by the vehicleDestroyed handler; a still-listed
      // target missing from game.vehicles was despawned by Traffic (escaped).
      if (this.targets.some((v) => !g.vehicles.includes(v))) { const n = this.suspectNames[0]; this.fail(n ? `${n} escaped` : 'suspect escaped'); return; }
      if (!this.targets.length) { this.complete(); return; }
      const parts: string[] = [];
      let nearestIdx = 0;
      let nearestD = Infinity;
      this.targets.forEach((t, i) => {
        const d = Math.hypot(t.position.x - pv.position.x, t.position.z - pv.position.z);
        if (d < nearestD) { nearestD = d; nearestIdx = i; }
        const colour = this.suspectColour(i);
        if (d < 400) g.frameBlips.push({ x: t.position.x, z: t.position.z, color: colour });
        const name = (this.suspectNames[i] ?? `SUSPECT ${i + 1}`).toUpperCase();
        parts.push(`<span style="color:${colour}">${name} · ${Math.round(d)} m</span>`);
      });
      this.placeBeam({ x: this.targets[0].position.x, z: this.targets[0].position.z }, this.suspectColourNum(0));
      if (this.targets.length > 1) this.placeBeam2({ x: this.targets[1].position.x, z: this.targets[1].position.z }, this.suspectColourNum(1));
      else this.beam2.visible = false;
      if (this.targets.length > 1) {
        const nearestName = (this.suspectNames[nearestIdx] ?? `SUSPECT ${nearestIdx + 1}`).toUpperCase();
        line = `<span style="color:${this.suspectColour(nearestIdx)}">NEAREST: ${nearestName}</span> · WRECK ${parts.join(' · ')}`;
      } else {
        line = `WRECK ${parts.join(' · ')}`;
      }
    } else if (this.kind === 'paramedic') {
      const target = this.points[this.pointIdx];
      const isHospital = this.pointIdx === this.points.length - 1;
      const d = Math.hypot(target.x - pv.position.x, target.z - pv.position.z);
      blip = target; blipColour = isHospital ? '#3ddc66' : '#ff4d8d';
      line = isHospital ? `HOSPITAL · ${Math.round(d)} m` : `PATIENT ${this.pointIdx + 1}/${this.points.length - 1} · ${Math.round(d)} m`;
      if (d < ARRIVE_M) {
        if (isHospital) { this.complete(); return; }
        this.pointIdx++;
        this.placeBeam(this.points[this.pointIdx], this.pointIdx === this.points.length - 1 ? 0x3ddc66 : COLOURS.paramedic);
        g.bus.emit('mission', { kind: 'checkpoint', id: 'sidejob-paramedic', text: `Patient ${this.pointIdx} on board` });
        g.hud?.toast('PATIENT ON BOARD', this.pointIdx === this.points.length - 1 ? 'get them to the hospital' : `${this.points.length - 1 - this.pointIdx} to go`, 2);
      }
    } else {
      const target = this.points[this.pointIdx];
      const d = Math.hypot(target.x - pv.position.x, target.z - pv.position.z);
      blip = target; blipColour = '#ff8c2e';
      this.fxT -= dt;
      if (this.fxT <= 0) {
        this.fxT = 0.15;
        (g as any).fx?.emit?.('fire', this._fireV.set(target.x, 1, target.z), { intensity: 0.7 });
      }
      dwellActive = d < DWELL_R && Math.abs(pv.speed) < 2.5;
      if (dwellActive) {
        this.dwell += dt;
        if (this.dwell >= DWELL_S) {
          this.pointIdx++; this.dwell = 0;
          if (this.pointIdx >= this.points.length) { this.complete(); return; }
          this.placeBeam(this.points[this.pointIdx], COLOURS.firefighter);
          g.bus.emit('mission', { kind: 'checkpoint', id: 'sidejob-firefighter', text: 'Fire out' });
          g.hud?.toast('FIRE OUT', `${this.points.length - this.pointIdx} to go`, 2);
        }
      } else this.dwell = Math.max(0, this.dwell - dt * 2);
      const fires = this.points.length > 1 ? ` · fire ${this.pointIdx + 1}/${this.points.length}` : '';
      line = dwellActive
        ? `<span style="color:#ffb020">DWELL ${this.dwell.toFixed(1)}/${DWELL_S}s</span> · PARK AT FIRE · ${Math.round(d)} m${fires}`
        : `PARK AT FIRE · ${Math.round(d)} m · ${this.dwell.toFixed(1)}/${DWELL_S}s${fires}`;
    }
    if (blip && Math.hypot(blip.x - pv.position.x, blip.z - pv.position.z) < 400) g.frameBlips.push({ x: blip.x, z: blip.z, color: blipColour });
    const pulse = 0.55 + Math.sin(g.time * 5) * 0.25;
    this.beamMat.opacity = 0.14 + pulse * 0.12;
    this.ringMat.opacity = 0.7 + pulse * 0.3;
    const s = 1 + Math.sin(g.time * 4) * 0.07;
    this.beam.scale.set(s, 1, s);
    if (this.beam2.visible) {
      this.beam2Mat.opacity = 0.14 + pulse * 0.12;
      this.ring2Mat.opacity = 0.7 + pulse * 0.3;
      this.beam2.scale.set(s, 1, s);
    }
    this.root.classList.add('on');
    this.titleEl.textContent = `${TITLES[this.kind]} · LV${this.levels[this.kind]} · $${this.reward()}`;
    const secs = Math.ceil(this.timeLeft);
    this.bodyEl.innerHTML = `${line} · <span${secs <= 10 ? ' class="low"' : ''}>${secs}s</span> · $${this.reward()}`;
    const lowBlink = secs <= 10 ? 0.45 + 0.55 * (Math.floor(g.time * (secs <= 3 ? 4 : 2)) % 2) : 1;
    let fade = 1;
    if (this.ringFade > 0) {
      this.ringFade = Math.max(0, this.ringFade - dt);
      fade = 1 - this.ringFade / 0.3;
    }
    if (dwellActive) {
      this.setRing(this.dwell / DWELL_S, '#ffb020', lowBlink * fade);
    } else {
      this.setRing(this.timeLeft / this.timeTotal, secs <= 10 ? '#ff5a5a' : KIND_HEX[this.kind], lowBlink * fade);
    }
  }
}
