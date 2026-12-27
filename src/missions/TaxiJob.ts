import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';

type Stage = 'pickup' | 'dropoff';
type Pt = { x: number; z: number };

const PICKUP_S = 75;
const ARRIVE_M = 9; // pickup
const DROP_M = 11; // dropoff
const PICKUP_COLOUR = 0xffc62e;
const DROP_COLOUR = 0x3ddc66;
const VIP_COLOUR = 0xffd700;
const VIP_PANIC_PHONE_COLOUR = 0xff4d33; // L533: gold-red phone glow while a VIP pickup is panicked
const COMPLAINT_LINES = ['Easy! I have papers in my lap!', 'Whoa — mind the brakes, driver!', 'That bump jarred my teeth!', 'Slow down! I said EASY!', 'Steady, driver — I am not luggage!'];
const BRAKE_LINES = ['Hard on the brakes! I nearly fell!', 'Whoa! Ease off the brake, please!', 'That stop made me spill my coffee!'];
const APOLOGY_OK_LINES = ['Okay, okay — thank you for listening.', 'Fair enough. Smooth now, please?', 'Appreciate it, driver. Keep it gentle.', 'Alright — no hard feelings.'];
const DETOUR_LINES = ['Could you swing by my friend first? Extra paid.', 'Detour, please — I will pay extra!', 'One quick stop more, driver? I will tip!'];
const RUDE_LINES = ['Fine! Rude driving, rude fare!', 'I have had enough of this ride!', 'You will get half, driver. Half!'];
const SMOOTH_LINES = ['Smooth sailing — thank you!', 'Lovely, calm driving. I like it.'];
const CHAIN_LINES = ['Great ride! One more stop, driver? I will pay extra!', 'You drive beautifully — one more stop, please?', 'Lovely! Could you take me one more place? +50% for you!'];
const CHAIN_ACCEPT_LINES = ['Perfect — off we go again!', 'Wonderful! Second stop, here we come!', 'Brilliant. See you there, driver!'];
const VIP_CHANCE = 0.15;
const BARK_LINES = [
  'Taxi! Mind the fare — hurry, please!',
  'Perfect timing! Take me there fast.',
  'Thanks for stopping — off we go!',
  'Quick, driver! I am already late.',
  'Great, a taxi! Let\'s go!',
  'Hop in — no time to waste!',
];
const NEAR_BARK_LINES = [
  'There you are! Pull up right here!',
  'Yes! That\'s the taxi — over here!',
  'I see you! Kerb side, please!',
  'Finally! Stop by the ring, driver!',
];
const PAID_BARK_LINES = [
  'Perfect! Thanks, driver — keep the change!',
  'Made it! You were quick, thank you!',
  'Great ride! Fare well earned!',
  'Right on time! See you again soon!',
];
const VIP_PAID_BARK_LINES = [
  'VIP treatment indeed! Thank you, driver!',
  'First class all the way — worth every penny!',
];
const VIP_BARK_LINES = [
  'Ah — the VIP taxi. Do make it swift, darling!',
  'VIP fare, driver. Gold service, please!',
  'Perfect. Champagne taste, urgent schedule!',
  'You have been hand-picked. Drive beautifully!',
];
const VIP_NEAR_BARK_LINES = [
  'VIP here! Kerb side, gold ring — hurry!',
  'That is my car! VIP, over here!',
  'I do not wait twice. Pull up now!',
];
const PANIC_BARK_LINES = [
  'Drive! Drive! Do not stop for anyone!',
  'Hurry! Cops everywhere — go, go, go!',
  'Please, faster! I cannot be seen here!',
  'Drive! They are coming — just drive!',
];
const PANIC_NEAR_BARK_LINES = [
  'Drive! Drive! Right here — now!',
  'Hurry! Pull up before they see us!',
  'Go! Go! Kerb side, please — quickly!',
];
const VIP_PANIC_BARK_LINES = [
  'VIP and wanted! Gold service — GO, now!',
  'Darling, drive! They saw the gold — run!',
  'Urgent VIP! Cops at my heel — no waiting!',
  'Gold fare, hot pursuit! Floor it, please!',
];
const VIP_PANIC_NEAR_BARK_LINES = [
  'VIP! Gold ring — right here, NOW!',
  'That is my gold car! Move, before they see!',
  'Hurry, darling! Kerb side, VIP emergency!',
];
const CALM_BARK_LINES = [
  'Phew — heat is off. Calm now, driver.',
  'Oh good, the cops are gone. Relaxed again!',
  'Phew, that was close. The coast is clear!',
  'Calm down? We are calm now — thank you!',
];
const VIP_CALM_BARK_LINES = [
  'The heat is off, darling — gold service resumes, calmly!',
  'Coast is clear. Now, at your leisure, driver — please.',
  'Phew! VIP composure restored. Swift, but no panic!',
  'They have lost us. Champagne service, calmly now!',
];

/** Taxi fares: in a `taxi`, press G for a passenger pickup beam, then a drop-off beam.
 *  Fare = distance + speed bonus + no-crash tip, multiplied by the consecutive-fare chain. */
export class TaxiJob implements System {
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private beam: THREE.Group;
  private beamMat: THREE.MeshBasicMaterial;
  private ringMat: THREE.MeshBasicMaterial;
  private vipRing: THREE.Mesh;
  private vipRingMat: THREE.MeshBasicMaterial;
  private active = false;
  private stage: Stage = 'pickup';
  private vehicle: Vehicle | null = null;
  private pickup: Pt = { x: 0, z: 0 };
  private dest: Pt = { x: 0, z: 0 };
  private tripDist = 0;
  private parTime = 1;
  private timeLeft = 0;
  private legTime = 0;
  private rough = 0;
  private chain = 0;
  private vip = false;
  private surge = false;
  private vipStreak = 0; // consecutive VIP fares in the current chain (L233)
  private vipChainBonus = false; // permanent +10% taxi fare bonus, session only (L233)
  private passenger: CharacterModel | null = null;
  private passengerLookApplied = false;
  private passengerWasVip = false;
  private passengerFemale = false;
  private passengerSpot: Pt | null = null; // kerb-side spot for the current pickup
  private passengerYaw = 0;
  private paceA: Pt = { x: 0, z: 0 };
  private paceB: Pt = { x: 0, z: 0 };
  private paceToB = false;
  private pacePhone = false;
  private paceT = 0;
  private nearBarked = false;
  private wasPanicked = false;
  private panicTimeApplied = false; // L237: pickup wait shortened once per fare when panic starts
  private panicFlashT = 0; // L531: seconds left flashing the pickup countdown red after the 20% cut
  private dropoffPending = false;
  private dropoffShowT = 0;
  private dropoffDir: Pt = { x: 0, z: 1 }; // away from the road centre, set on dropoff show
  private boarding = false;
  private boardFade = -1; // >=0: seconds spent shrinking into the door, -1 = still walking
  private vipDropoffRingT = 0; // L518: seconds left showing the faint gold ring at the dropoff kerb
  private vipDropoffSpot: Pt | null = null;
  private vipConfettiT = 0; // L521: seconds left of the one-shot dropoff ring pulse after complete()
  private vipConfettiSpot: Pt | null = null;
  private heat4FlashT = 0; // L236: seconds left flashing the HEAT +100% label after rising to 4+ stars
  private heat4PrevLevel = 0; // L236: wanted level seen last frame, for the 4/5-star rising edges
  private heat4ToastCd = 0; // L236: seconds before another 4-star toast may fire
  private heat5FlashT = 0; // L527: seconds left flashing the MAX HEAT label white-hot after rising to 5 stars
  private heat5ToastCd = 0; // L527: seconds before another 5-star toast may fire
  private heat4Bark = false; // L529: a 4+/5-star rising-edge panic bark is live, anchored to the taxi while the passenger is aboard
  private riding = false;
  private prevSpeed = 0;
  private complaintCd = 0;
  private complaintT = 0;
  private complaintKind: 'brake' | 'bump' | null = null;
  private answered = 0;
  private ignored = 0;
  private rude = false;
  private mood = 70; // 0..100 passenger mood meter; smooth driving raises it, hard brakes / impacts sour it
  private chainPending = false; // happy passenger offered a second stop at the dropoff
  private chainT = 0;
  private chainLeg = false; // second stop taken: final payout is +50%
  private chainPayMult = 1;
  private chainDialogueAsked = false;
  private detourT = 0;
  private detourOffered = false;
  private detourTaken = false;
  private detourBonus = 0;
  private phone: THREE.Mesh | null = null;
  private phoneMat: THREE.MeshBasicMaterial | null = null;
  private barkEl: HTMLDivElement;
  private barkT = 0;
  private readonly _v = new THREE.Vector3();
  private readonly _pv = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).taxiJobSys = this;
    this.root = document.createElement('div');
    this.root.id = 'taxi-job';
    this.root.innerHTML = `<div id="taxi-title">TAXI</div><div id="taxi-body"></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #taxi-job { position:absolute; left:50%; top:76px; transform:translateX(-50%); min-width:280px; text-align:center;
        background:rgba(8,10,14,.72); border:1px solid rgba(255,198,46,.65); border-radius:10px; padding:8px 16px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 4px 24px rgba(0,0,0,.55); }
      #taxi-job.on { opacity:1; }
      #taxi-title { font-family:'Bebas Neue'; font-size:22px; letter-spacing:5px; color:#ffc62e; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #taxi-body { font-family:'Bebas Neue'; font-size:18px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.35; }
      #taxi-title .boarding { color:#d9c08a; font-size:16px; letter-spacing:3px; opacity:.75; }
      #taxi-body .low { color:#ff6b6b; animation:taxi-blink .5s steps(2) infinite; }
      #taxi-body .heat4 { color:#ff5252; animation:taxi-heat4 .45s steps(2) infinite; }
      #taxi-body .heat5 { color:#fff; text-shadow:0 0 10px #ff5252, 0 0 18px #ffd700, 0 2px 6px rgba(0,0,0,.9); animation:taxi-heat5 .3s steps(2) infinite; }
      @keyframes taxi-heat5 { 50% { opacity:.4; } }
      #taxi-body .panic { color:#ff8a80; }
      #taxi-body .panicFlash { color:#ff2d2d; animation:taxi-panicFlash .25s steps(2) infinite; }
      @keyframes taxi-panicFlash { 50% { opacity:.35; } }
      #taxi-body .vipstreak { color:#ffd700; }
      #taxi-body .vipPanic { color:#ffd700; text-shadow:0 0 10px rgba(255,215,0,.9), 0 2px 6px rgba(0,0,0,.9); }
      @keyframes taxi-blink { 50% { opacity:.45; } }
      @keyframes taxi-heat4 { 50% { opacity:.35; } }`;
    document.head.appendChild(style);
    this.titleEl = this.root.querySelector('#taxi-title')!;
    this.bodyEl = this.root.querySelector('#taxi-body')!;
    this.barkEl = document.createElement('div');
    this.barkEl.id = 'taxi-bark';
    this.barkEl.style.cssText = `position:absolute; left:0; top:0; max-width:240px; padding:6px 10px; background:rgba(255,255,255,.94);
      border:2px solid #ffc62e; border-radius:12px; font-family:'Bebas Neue'; font-size:17px; letter-spacing:1px; color:#151515;
      pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 4px 16px rgba(0,0,0,.5); z-index:30;`;
    this.barkEl.innerHTML = '<span></span>';
    if (ui) ui.appendChild(this.barkEl);

    // Reusable glowing beam + ground ring, recoloured per stage.
    this.beamMat = mats.uniqueBasic({ color: PICKUP_COLOUR, transparent: true, opacity: 0.22, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.ringMat = mats.uniqueBasic({ color: PICKUP_COLOUR, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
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
    // Second thin gold ring on the kerb spot itself, for VIP pickups only (L232).
    this.vipRingMat = mats.uniqueBasic({ color: VIP_COLOUR, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.vipRing = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.18, 32), this.vipRingMat);
    this.vipRing.rotation.x = -Math.PI / 2;
    this.vipRing.position.y = 0.2;
    this.vipRing.visible = false;
    this.vipRing.renderOrder = 4;
    this.game.gfx.scene.add(this.vipRing);

    this.game.bus.on('impact', (e) => {
      if (!this.active || this.stage !== 'dropoff' || e.vehicle !== this.vehicle || this.game.dead) return;
      if (e.force / Math.max(1, e.vehicle.spec.mass) > 180) { this.rough++; this.mood = Math.max(0, this.mood - 22); this.triggerComplaint('bump'); }
    });
    this.game.bus.on('playerDied', () => this.cancel(false));
    this.game.bus.on('vehicleDestroyed', (e) => { if (e.vehicle === this.vehicle) this.cancel(false); });
  }

  /** Kerb-side spot beside the pickup lane, facing the road. */
  private kerbSpot(p: Pt): Pt {
    const rz = Math.round(p.z / City.PITCH) * City.PITCH;
    const rx = Math.round(p.x / City.PITCH) * City.PITCH;
    const dz = p.z - rz, dx = p.x - rx;
    if (Math.abs(dz) <= Math.abs(dx)) return { x: p.x, z: rz + Math.sign(dz || 1) * 4.2 };
    return { x: rx + Math.sign(dx || 1) * 4.2, z: p.z };
  }

  private ensurePassenger() {
    if (this.passenger) return;
    this.passengerFemale = Math.random() < 0.5;
    const def = this.passengerFemale ? MODELS.woman : MODELS.man;
    CharacterModel.create(def).then((m) => {
      this.passenger = m;
      this.passengerLookApplied = false;
      this.game.gfx.scene.add(m.object);
      this.ensurePhone();
      if (this.active && this.stage === 'dropoff' && this.riding && this.vehicle) this.showRiding();
      else if (this.active && (this.stage === 'pickup' || this.dropoffPending) && this.passengerSpot) this.showPassenger();
      else m.object.visible = false;
    }).catch((e) => { this.game.errors.push('taxi passenger: ' + e); });
  }

  /** Phone glow: gold-red for a panicked VIP (L533), gold for VIP, cyan otherwise. */
  private phoneColour(): number {
    if (this.vip && this.panicked()) return VIP_PANIC_PHONE_COLOUR;
    return this.vip ? VIP_COLOUR : 0x9fdcff;
  }

  /** Small glowing phone held in front of the passenger's chest while they check it (L229). */
  private ensurePhone() {
    if (this.phone || !this.passenger) return;
    this.phoneMat = mats.uniqueBasic({ color: this.phoneColour(), transparent: true, opacity: 0.95, depthWrite: false });
    this.phone = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.18, 0.015), this.phoneMat);
    this.phone.position.set(0.22, 1.32, 0.3);
    this.phone.rotation.set(-0.35, -0.15, 0);
    this.phone.renderOrder = 2;
    this.phone.visible = false;
    this.passenger.object.add(this.phone);
  }

  private setPhone(on: boolean) {
    if (!this.phone) return;
    this.phone.visible = on && !!this.passenger?.object.visible;
    if (on && this.phoneMat) {
      this.phoneMat.color.set(this.phoneColour());
      this.phoneMat.opacity = 0.85 + Math.sin(this.game.time * 2.4) * 0.15;
    }
  }

  /** Business base with gold jacket, gold shoes and shades, so a VIP reads before pickup. */
  private vipLook(female: boolean) {
    const look = randomLook('business', female);
    look.jacket = 0xd9a51f;
    look.shoes = 0xd9b24a;
    look.bottom = 0x14141a;
    look.hat = null;
    look.shades = true;
    if (!female) look.top = 0xe8d27a;
    return look;
  }

  private showPassenger() {
    const m = this.passenger; if (!m || !this.passengerSpot) return;
    this.ensurePhone(); this.setPhone(false);
    this.boarding = false; this.boardFade = -1; this.riding = false;
    m.object.scale.setScalar(1);
    const spot = this.passengerSpot;
    // face the road centre from the kerb spot
    const rz = Math.round(spot.z / City.PITCH) * City.PITCH;
    const rx = Math.round(spot.x / City.PITCH) * City.PITCH;
    const onZRoad = Math.abs(spot.z - rz) <= Math.abs(spot.x - rx);
    if (onZRoad) this.passengerYaw = Math.atan2(0, Math.sign(rz - spot.z || 1));
    else this.passengerYaw = Math.atan2(rx - spot.x, 0);
    if (this.dropoffPending) this.dropoffDir = onZRoad ? { x: 0, z: Math.sign(spot.z - rz || 1) } : { x: Math.sign(spot.x - rx || 1), z: 0 };
    m.object.position.set(spot.x, Math.abs(spot.z - rz) > City.ROAD / 2 || Math.abs(spot.x - rx) > City.ROAD / 2 ? 0.18 : 0, spot.z);
    m.object.rotation.order = 'YXZ';
    m.object.rotation.set(0, this.passengerYaw, 0);
    m.object.visible = true;
    if (m.def.zoned && (!this.passengerLookApplied || this.vip !== this.passengerWasVip)) {
      m.applyLook(this.vip ? this.vipLook(this.passengerFemale) : randomLook('casual', this.passengerFemale));
      this.passengerLookApplied = true; this.passengerWasVip = this.vip;
    }
    m.play('idle', 0.1);
    // Short kerb loop: pace +/-3 m along the road, pausing to check a phone.
    const tx = onZRoad ? 1 : 0, tz = onZRoad ? 0 : 1;
    this.paceA = { x: spot.x - tx * 3, z: spot.z - tz * 3 };
    this.paceB = { x: spot.x + tx * 3, z: spot.z + tz * 3 };
    this.paceToB = Math.random() < 0.5;
    this.pacePhone = false;
    this.paceT = 1 + Math.random() * 2;
    this.nearBarked = false;
    this.wasPanicked = this.panicked();
  }

  /** Re-show the same passenger at the dropoff kerb; completion waits out dropoffShowT. */
  private showDropoffPassenger() {
    this.dropoffPending = true;
    this.dropoffShowT = 2.0;
    this.passengerSpot = this.kerbSpot(this.dest);
    if (this.passenger) this.showPassenger();
    else this.ensurePassenger();
    this.heat4Bark = false;
    const lines = this.vip ? VIP_PAID_BARK_LINES : PAID_BARK_LINES;
    this.bark(lines[Math.floor(Math.random() * lines.length)]);
    if (this.vip) {
      this.barkEl.style.borderColor = '#ffd700';
      this.barkEl.style.boxShadow = '0 0 18px rgba(255,215,0,.85), 0 4px 16px rgba(0,0,0,.5)';
    }
  }

  private hidePassenger() {
    this.heat4Bark = false; this.riding = false;
    this.setPhone(false);
    if (this.passenger) { this.passenger.object.visible = false; this.passenger.object.scale.setScalar(1); }
    this.boarding = false; this.boardFade = -1;
    this.dropoffPending = false;
    this.barkT = 0;
    this.barkEl.style.opacity = '0';
  }

  private bark(text: string, panic = false, vipPanic = false) {
    this.barkEl.querySelector('span')!.textContent = text;
    if (vipPanic) {
      this.barkEl.style.borderColor = '#ffd700';
      this.barkEl.style.boxShadow = '0 0 18px rgba(255,215,0,.95), 0 0 10px rgba(255,82,82,.7), 0 4px 16px rgba(0,0,0,.5)';
    } else if (panic) {
      this.barkEl.style.borderColor = '#ff5252';
      this.barkEl.style.boxShadow = '0 0 18px rgba(255,82,82,.85), 0 4px 16px rgba(0,0,0,.5)';
    } else {
      this.barkEl.style.borderColor = this.vip ? '#ffd700' : '#ffc62e';
      this.barkEl.style.boxShadow = this.vip ? '0 0 18px rgba(255,215,0,.85), 0 4px 16px rgba(0,0,0,.5)' : '0 4px 16px rgba(0,0,0,.5)';
    }
    this.barkT = 3.5;
  }

  /** Panic lines for the current fare: VIP fares get their own urgent gold set (L238). */
  private panicLines(near: boolean): string[] {
    if (this.vip) return near ? VIP_PANIC_NEAR_BARK_LINES : VIP_PANIC_BARK_LINES;
    return near ? PANIC_NEAR_BARK_LINES : PANIC_BARK_LINES;
  }

  /** L529: passenger (aboard, or at the kerb on a dropoff show) panics red on a 4+/5-star rising edge. */
  private dropoffPanicBark() {
    const lines = this.panicLines(false);
    this.bark(lines[Math.floor(Math.random() * lines.length)], true, this.vip);
    this.heat4Bark = true;
  }

  private showRiding() {
    const m = this.passenger, v = this.vehicle; if (!m || !v) return;
    this.ensurePhone(); this.setPhone(false);
    m.object.scale.setScalar(1); m.object.visible = true;
    m.play('sit', 0.1); m.locomote(0);
    if (m.def.zoned && (!this.passengerLookApplied || this.vip !== this.passengerWasVip)) {
      m.applyLook(this.vip ? this.vipLook(this.passengerFemale) : randomLook('casual', this.passengerFemale));
      this.passengerLookApplied = true; this.passengerWasVip = this.vip;
    }
  }
  private resetTalk() {
    this.riding = false; this.prevSpeed = 0; this.complaintCd = 0; this.complaintT = 0; this.complaintKind = null;
    this.answered = 0; this.ignored = 0; this.rude = false; this.mood = 70;
    this.chainPending = false; this.chainT = 0; this.chainLeg = false; this.chainPayMult = 1; this.chainDialogueAsked = false;
    this.detourT = 0; this.detourOffered = false; this.detourTaken = false; this.detourBonus = 0;
  }
  private triggerComplaint(kind: 'brake' | 'bump') {
    if (this.stage !== 'dropoff' || this.dropoffPending || this.complaintT > 0 || this.complaintCd > 0) return;
    this.mood = Math.max(0, this.mood - (kind === 'brake' ? 10 : 4));
    this.complaintKind = kind; this.complaintT = 8;
    const lines = kind === 'brake' ? BRAKE_LINES : COMPLAINT_LINES;
    this.bark(lines[Math.floor(Math.random() * lines.length)]);
    if (this.vehicle) (this.game as any).floaters?.spawn?.('PASSENGER COMPLAINING', this._pv.set(this.vehicle.position.x, 2.4, this.vehicle.position.z), '#ff8a80', 1.1);
  }
  private answerComplaint() {
    if (this.complaintT <= 0) return;
    this.complaintT = 0; this.complaintKind = null; this.complaintCd = 5; this.answered++; this.mood = Math.min(100, this.mood + 8);
    this.bark(APOLOGY_OK_LINES[Math.floor(Math.random() * APOLOGY_OK_LINES.length)]);
    this.game.hud?.toast('PASSENGER PLEASED', 'complaint handled - tip kept', 2);
    if (this.vehicle) (this.game as any).floaters?.spawn?.('TIP SAFE', this._pv.set(this.vehicle.position.x, 2.2, this.vehicle.position.z), '#ffd700', 1.1);
  }
  private acceptDetour() {
    if (this.detourTaken || !this.detourOffered) return;
    const np = this.roadPoint(this.dest, 70, 180); if (!np) return;
    this.detourTaken = true; this.detourOffered = false; this.detourBonus = PAY.petty; this.mood = Math.min(100, this.mood + 6);
    const d = Math.hypot(np.x - this.dest.x, np.z - this.dest.z);
    this.tripDist += d; this.parTime += d / 13; this.timeLeft += 20;
    this.dest = np; this.placeBeam(np, this.vip ? VIP_COLOUR : DROP_COLOUR);
    this.bark(DETOUR_LINES[Math.floor(Math.random() * DETOUR_LINES.length)]);
    this.game.hud?.toast('DETOUR ACCEPTED', `extra stop - +${PAY.petty} dollars on top of the fare`, 2.5);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'taxi', text: 'Detour accepted' });
  }

  /** Happy passenger (mood >= 60) at the dropoff asks for one more stop instead of ending the fare. */
  private offerChain() {
    if (this.chainPending || this.chainLeg || this.mood < 60) return;
    this.chainPending = true; this.chainT = 14; this.chainDialogueAsked = false;
    this.bark(CHAIN_LINES[Math.floor(Math.random() * CHAIN_LINES.length)]);
    this.game.hud?.toast('PASSENGER WANTS ONE MORE STOP', `mood ${Math.round(this.mood)} - second stop pays +50%`, 3);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'taxi', text: 'Passenger wants a second stop' });
    void this.askChainDialogue();
  }
  private async askChainDialogue() {
    if (this.chainDialogueAsked) return;
    this.chainDialogueAsked = true;
    const d = (this.game as any).dialogue;
    if (!d?.play) return;
    const pick = await d.play([
      { who: 'player', text: `That was lovely, thanks. Shall I take you one more place?`, choice: [{ label: 'One more stop - +50%', value: 'chain' }, { label: 'End the fare here', value: 'end' }] },
    ]);
    if (!this.active || !this.chainPending) return;
    if (pick === 'chain') this.acceptChain(); else this.complete();
  }
  private acceptChain() {
    if (!this.chainPending) return;
    const np = this.roadPoint(this.dest, 80, 280);
    if (!np) { this.chainPending = false; this.complete(); return; }
    this.chainPending = false; this.chainLeg = true; this.chainPayMult = 1.5;
    const d = Math.hypot(np.x - this.dest.x, np.z - this.dest.z);
    this.tripDist += d; this.parTime += d / 13; this.legTime = 0;
    this.timeLeft = Math.min(180, Math.max(55, 45 + d / 10));
    this.dest = np;
    this.placeBeam(np, this.vip ? VIP_COLOUR : DROP_COLOUR);
    this.bark(CHAIN_ACCEPT_LINES[Math.floor(Math.random() * CHAIN_ACCEPT_LINES.length)]);
    this.game.hud?.toast('SECOND STOP', 'same passenger - final fare pays +50%', 3);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'taxi', text: 'Second stop accepted' });
  }

  /** Door-side point on the taxi (local +X side, 1.5 m out, slightly forward). */
  private doorPoint(v: Vehicle): Pt {
    const f = v.forward(this._v);
    return { x: v.position.x + f.z * 1.5 + f.x * 0.2, z: v.position.z - f.x * 1.5 + f.z * 0.2 };
  }

  private beginBoarding() {
    this.boarding = true; this.boardFade = -1; this.pacePhone = false; this.setPhone(false);
  }

  /** Drove >22 m off mid-boarding: passenger calls after the taxi and resumes pacing (L511). */
  private abortBoarding() {
    const panicked = this.panicked();
    this.bark('Wait — coming back!', panicked, panicked && this.vip);
    // Back to the kerb pacing loop (restores scale/yaw/pace targets), not stranded at the door.
    if (this.passenger && this.passengerSpot) this.showPassenger();
    else { this.boarding = false; this.boardFade = -1; this.pacePhone = false; }
  }

  /** Boarding done (or no passenger model): switch to the dropoff leg. */
  private onBoarded() {
    const g = this.game;
    this.boarding = false; this.boardFade = -1;
    // L518: VIP dropoff is anticipated — leave a faint gold ring on the dropoff kerb for 3 s.
    if (this.vip) { this.vipDropoffSpot = this.kerbSpot(this.dest); this.vipDropoffRingT = 3; this.vipRing.visible = true; }
    else { this.vipDropoffSpot = null; this.vipDropoffRingT = 0; this.vipRing.visible = false; }
    this.resetTalk(); this.riding = true;
    if (this.passenger?.object) this.showRiding();
    this.stage = 'dropoff';
    this.legTime = 0;
    this.heat4FlashT = 0; this.heat5FlashT = 0; this.heat4PrevLevel = g.wanted.level;
    const dropTime = Math.min(180, Math.max(55, 45 + this.tripDist / 10));
    this.timeLeft = this.vip ? Math.max(25, dropTime * 0.5) : dropTime;
    this.detourT = 14 + Math.random() * 8; this.detourOffered = false;
    this.placeBeam(this.dest, this.vip ? VIP_COLOUR : DROP_COLOUR);
    (g as any).taxiJob = { stage: this.stage, chain: this.chain, pickup: this.pickup, dest: this.dest, vip: this.vip, surge: this.surge };
    g.bus.emit('mission', { kind: 'checkpoint', id: 'taxi', text: 'Passenger on board' });
    g.hud?.toast('PASSENGER ON BOARD', `${this.game.city.districtAt(this.dest.x, this.dest.z).name} · ${Math.round(this.tripDist)} m${this.vip ? ` · VIP · ${Math.ceil(this.timeLeft)}s` : ''}`, 3);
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

  /** L520: live L233 session bonus, read by Stats for the KeyP taxi rows. */
  vipChainActive(): boolean { return this.vipChainBonus; }

  private mult(): number { return Math.min(3, 1 + 0.25 * this.chain); }

  /** Chain multiplier plus locked-in night surge (+25%) and VIP (3x) rates, plus the L233 VIP-chain bonus. */
  private fareMult(): number { return this.mult() * (this.vip ? 3 : 1) * (this.surge ? 1.25 : 1) * (this.vipChainBonus ? 1.1 : 1); }

  private specialTags(): string {
    return `${this.vip ? ' · VIP x3' : ''}${this.surge ? ' · NIGHT SURGE' : ''}${this.vipChainBonus ? ' · VIP CHAIN +10%' : ''}`;
  }

  private start() {
    const g = this.game;
    const pv = g.player.vehicle;
    if (!pv || pv.kind !== 'taxi' || pv.destroyed || g.dead) return;
    const pp = this.roadPoint({ x: pv.position.x, z: pv.position.z }, 80, 380);
    if (!pp) { g.hud?.toast('NO FARES', 'no passengers nearby'); return; }
    const dp = this.roadPoint(pp, 130, 420);
    if (!dp) { g.hud?.toast('NO FARES', 'no drop-offs nearby'); return; }
    this.active = true; this.stage = 'pickup'; this.vehicle = pv;
    this.vipDropoffSpot = null; this.vipDropoffRingT = 0; this.vipRing.visible = false;
    this.vipConfettiSpot = null; this.vipConfettiT = 0;
    this.dropoffPending = false; this.dropoffShowT = 0; this.boarding = false; this.boardFade = -1;
    this.resetTalk();
    this.heat4FlashT = 0; this.heat5FlashT = 0; this.heat4PrevLevel = g.wanted.level; this.panicTimeApplied = false; this.panicFlashT = 0; this.heat4Bark = false;
    this.pickup = pp; this.dest = dp;
    this.tripDist = Math.hypot(dp.x - pp.x, dp.z - pp.z);
    this.parTime = Math.max(10, this.tripDist / 13);
    this.timeLeft = PICKUP_S; this.legTime = 0; this.rough = 0;
    // Rates lock at fare start so the HUD estimate matches the payout.
    this.vip = Math.random() < VIP_CHANCE;
    this.surge = g.gfx.night > 0.5;
    this.placeBeam(pp, this.vip ? VIP_COLOUR : PICKUP_COLOUR);
    this.passengerSpot = this.kerbSpot(pp);
    this.ensurePassenger();
    this.showPassenger();
    this.wasPanicked = this.panicked();
    if (this.wasPanicked) this.applyPanicTimePressure();
    if (this.wasPanicked) {
      const lines = this.panicLines(false);
      this.bark(lines[Math.floor(Math.random() * lines.length)], true, this.vip);
    } else {
      const lines = this.vip ? VIP_BARK_LINES : BARK_LINES;
      this.bark(lines[Math.floor(Math.random() * lines.length)]);
    }
    (g as any).taxiJob = { stage: this.stage, chain: this.chain, pickup: pp, dest: dp, vip: this.vip, surge: this.surge };
    g.bus.emit('mission', { kind: 'start', id: 'taxi', text: this.vip ? 'VIP fare: pick up the passenger' : 'Pick up the passenger' });
    const title = this.vip ? 'VIP FARE ACCEPTED' : this.surge ? 'NIGHT SURGE FARE' : 'FARE ACCEPTED';
    const sub = this.vip ? 'gold fare · 3x pay · halved drop-off timer' : 'pick up the passenger';
    g.hud?.toast(title, `${sub}${this.specialTags()} · chain x${this.mult().toFixed(2).replace(/\.?0+$/, '')}`, 3);
  }

  private placeBeam(p: Pt, colour: number) {
    this.beam.visible = true;
    this.beam.position.set(p.x, 0, p.z);
    this.beamMat.color.set(colour);
    this.ringMat.color.set(colour);
  }

  /** Pulse the thin gold kerb ring while a VIP pickup waits (L232/L517); after boarding,
   *  keep a faint ring on the dropoff kerb for 3 s, fading in the last second (L518);
   *  after a VIP fare completes, one expanding pulse at the dropoff spot (L521). */
  private syncVipRing(time: number) {
    if (this.active && this.vip && this.stage === 'pickup' && this.passengerSpot) {
      this.vipRing.visible = true;
      this.vipRing.position.set(this.passengerSpot.x, 0.2, this.passengerSpot.z);
      // L517: shrink toward the passenger spot as the taxi closes under 30 m (1 -> 0.55 at arrival).
      let shrink = 1;
      if (this.vehicle) {
        const dist = Math.hypot(this.passengerSpot.x - this.vehicle.position.x, this.passengerSpot.z - this.vehicle.position.z);
        shrink = 1 - 0.45 * Math.min(1, Math.max(0, (30 - dist) / (30 - ARRIVE_M)));
      }
      const k = shrink * (1 + Math.sin(time * 5) * 0.14);
      this.vipRing.scale.set(k, k, k);
      this.vipRingMat.opacity = 0.55 + 0.4 * (0.5 + 0.5 * Math.sin(time * 5));
      return;
    }
    if (this.active && this.vipDropoffRingT > 0 && this.vipDropoffSpot) {
      this.vipRing.visible = true;
      this.vipRing.position.set(this.vipDropoffSpot.x, 0.2, this.vipDropoffSpot.z);
      const k = 1 + Math.sin(time * 4) * 0.07;
      this.vipRing.scale.set(k, k, k);
      this.vipRingMat.opacity = 0.45 * Math.min(1, this.vipDropoffRingT);
      return;
    }
    if (this.vipConfettiT > 0 && this.vipConfettiSpot) {
      // L521: one expanding, fading pulse at the dropoff spot, anchoring the L234 gold sparks.
      const phase = 1 - Math.min(1, this.vipConfettiT / 0.6);
      this.vipRing.visible = true;
      this.vipRing.position.set(this.vipConfettiSpot.x, 0.2, this.vipConfettiSpot.z);
      const k = 1.2 + phase * 0.9;
      this.vipRing.scale.set(k, k, k);
      this.vipRingMat.opacity = 0.95 * (1 - phase);
      return;
    }
    this.vipRing.visible = false;
  }

  private fail(reason: string) {
    this.heat4FlashT = 0; this.heat5FlashT = 0; this.vipDropoffSpot = null; this.vipDropoffRingT = 0;
    this.active = false; this.vehicle = null; this.beam.visible = false; this.vipRing.visible = false; this.hidePassenger(); this.resetTalk();
    this.chain = 0; this.vipStreak = 0; this.vip = false; this.surge = false;
    (this.game as any).taxiJob = undefined;
    this.game.bus.emit('mission', { kind: 'fail', id: 'taxi', text: reason });
    this.game.hud?.toast('FARE FAILED', reason, 2.5);
    this.renderIdle();
  }

  private cancel(announce: boolean) {
    if (!this.active) return;
    this.heat4FlashT = 0; this.heat5FlashT = 0; this.vipDropoffSpot = null; this.vipDropoffRingT = 0;
    this.active = false; this.vehicle = null; this.beam.visible = false; this.vipRing.visible = false; this.hidePassenger(); this.resetTalk();
    this.chain = 0; this.vipStreak = 0; this.vip = false; this.surge = false;
    (this.game as any).taxiJob = undefined;
    if (announce) this.game.hud?.toast('FARE CANCELLED', 'chain reset', 2);
    this.renderIdle();
  }

  private heatHot(): boolean { return this.game.wanted.level >= 2; }
  /** Panic only while waiting for pickup; VIP panic still reads as panic. */
  private panicked(): boolean { return this.stage === 'pickup' && this.heatHot(); }
  /** L237: first panic of a pickup leg cuts the remaining wait by 20%, once per fare. */
  private applyPanicTimePressure() {
    if (this.panicTimeApplied) return;
    this.panicTimeApplied = true;
    this.timeLeft = Math.max(5, this.timeLeft * 0.8);
    this.panicFlashT = 1;
  }
  private heatMult(): number { return this.game.wanted.level >= 4 ? 2 : this.heatHot() ? 1.5 : 1; }
  private heatLabel(): string {
    if (this.game.wanted.level >= 4) return 'HEAT +100% — COP HELICOPTER SAW YOU, heat stays';
    return this.heatHot() ? 'HEAT +50% — COP SAW YOU, heat stays' : '';
  }

  private complete() {
    const g = this.game;
    const hot = this.heatHot();
    const base = Math.round(12 + this.tripDist * 0.5);
    const speedBonus = this.legTime < this.parTime ? Math.round(base * Math.min(0.5, ((this.parTime - this.legTime) / this.parTime) * 0.5)) : 0;
    const smooth = this.rough === 0 && this.mood >= 60 && !this.rude;
    let tip = smooth ? PAY.job * 2 : this.rough === 0 || this.answered > 0 ? Math.round(base * 0.3) : 0;
    if (this.ignored > 0 && !this.rude) tip = Math.round(tip * 0.5);
    if (this.rude) tip = 0;
    let total = Math.round((base + speedBonus + tip) * this.fareMult() * this.heatMult() * this.chainPayMult);
    if (this.rude) total = Math.round(total * 0.5);
    total += this.detourBonus;
    const tags = this.specialTags();
    const wasVip = this.vip;
    const wasChain = this.chainLeg;
    const wasSmooth = smooth && tip > 0;
    const bestFare = (g as any).stats?.recordTaxiFare?.(total, wasVip) as { isRecord?: boolean; prev?: number } | undefined;
    const paidTip = Math.round(tip * this.fareMult() * this.heatMult() * this.chainPayMult);
    if (paidTip > 0) {
      const pp = this.passenger?.object.visible ? this.passenger.object.position : this.passengerSpot ?? this.dest;
      (g as any).floaters?.spawn?.(`+$${paidTip} TIP`, this._pv.set(pp.x, 1.8, pp.z), '#ffd700', 1.25);
      if (wasVip) (g as any).fx?.emit?.('sparks', this._v.set(pp.x, 1.8, pp.z), { count: 10, intensity: 0.8, color: VIP_COLOUR });
    } else if (this.rough > 0) {
      const pp = this.passenger?.object.visible ? this.passenger.object.position : this.passengerSpot ?? this.dest;
      (g as any).floaters?.spawn?.('NO TIP — ROUGH RIDE', this._pv.set(pp.x, 1.8, pp.z), '#9aa0a6', 1.0);
    }
    if (wasVip) {
      const pp = this.passenger?.object.visible ? this.passenger.object.position : this.passengerSpot ?? this.dest;
      (g as any).fx?.emit?.('sparks', this._v.set(pp.x, 1.3, pp.z), { count: 18, intensity: 1.1, color: VIP_COLOUR });
      // L521: keep the ring pulsing once at the dropoff spot after the fare ends below.
      this.vipConfettiSpot = { x: pp.x, z: pp.z };
      this.vipConfettiT = 0.6;
    } else {
      // L522: non-VIP dropoffs get a small single-colour green sparkle (dropoff
      // beam colour), so every completion lands with a payoff, not just VIP gold.
      const pp = this.passenger?.object.visible ? this.passenger.object.position : this.passengerSpot ?? this.dest;
      (g as any).fx?.emit?.('sparks', this._v.set(pp.x, 1.3, pp.z), { count: 10, intensity: 0.8, color: DROP_COLOUR });
    }
    this.chain++;
    this.heat4FlashT = 0; this.heat5FlashT = 0; this.vipDropoffSpot = null; this.vipDropoffRingT = 0;
    this.active = false; this.vehicle = null; this.beam.visible = false; this.vipRing.visible = false; this.hidePassenger(); this.resetTalk();
    this.vip = false; this.surge = false;
    (g as any).taxiJob = undefined;
    g.bus.emit('mission', { kind: 'pass', id: 'taxi', text: `Fare paid $${total}` });
    g.bus.emit('cash', { amount: total, reason: 'taxi fare' });
    g.shake = Math.max(g.shake, 0.015);
    (g as any).fx?.emit?.('exhaust', this._v.set(this.dest.x, 1, this.dest.z), { intensity: 0.6 });
    const parts = [`base $${base}`, speedBonus ? `speed +$${speedBonus}` : '', wasSmooth ? `smooth double tip +$${tip} (2x PAY.job)` : tip ? `tip +$${tip}` : this.rude ? 'rude passenger: half fare, no tip' : this.rough ? 'rough ride: no tip' : '', wasChain ? 'second stop +50%' : '', this.detourBonus ? `detour +$${this.detourBonus}` : '', this.answered ? `passenger pleased x${this.answered}` : '', tags ? tags.trim() : '', hot ? this.heatLabel() : ''].filter(Boolean).join(' · ');
    // L233: two VIP fares in a row earns a permanent +10% session bonus (applies from the next fare).
    this.vipStreak = wasVip ? this.vipStreak + 1 : 0;
    const vipChain = wasVip && this.vipStreak === 2;
    const bonusEarned = vipChain && !this.vipChainBonus;
    if (vipChain) this.vipChainBonus = true;
    const chainText = this.mult().toFixed(2).replace(/\.?0+$/, '');
    if (bestFare?.isRecord && bestFare.prev) {
      // L524: a 25%+ jump over the previous all-time best gets its own toast at
      // the dropoff (merged here so it does not overwrite the FARE PAID line).
      g.hud?.toast(`BEST FARE +$${total}`, `NEW ALL-TIME BEST · $${bestFare.prev.toLocaleString()} → $${total.toLocaleString()} · ${parts}${vipChain ? ` · VIP CHAIN! · 2 VIP fares in a row${bonusEarned ? ' · +10% taxi fares for the rest of the session' : ' · VIP bonus already active'}` : ''} · next chain x${chainText}`, 3.5);
    } else if (vipChain) {
      g.hud?.toast(`VIP CHAIN! FARE PAID +$${total}`, `${parts} · 2 VIP fares in a row${bonusEarned ? ' · +10% taxi fares for the rest of the session' : ' · VIP bonus already active'} · next chain x${chainText}`, 3.5);
    } else {
      g.hud?.toast(`FARE PAID +$${total}`, `${parts} · next chain x${chainText}`, 3.5);
    }
    this.renderIdle();
  }

  private renderIdle() {
    const pv = this.game.player.vehicle;
    const show = !!pv && pv.kind === 'taxi' && !pv.destroyed && !this.game.dead;
    this.root.classList.toggle('on', show);
    if (!show) return;
    this.titleEl.textContent = 'TAXI';
    this.bodyEl.textContent = (this.chain > 0 ? `G — take a fare · chain x${this.mult().toFixed(2).replace(/\.?0+$/, '')}` : 'G — take a fare') + (this.vipChainBonus ? ' · VIP CHAIN +10%' : '');
  }

  update(dt: number) {
    const g = this.game;
    if (g.input.pressed('KeyG')) {
      if (this.active) this.cancel(true);
      else this.start();
    }
    if (!this.active) {
      if (this.vipConfettiT > 0) { this.vipConfettiT -= dt; this.syncVipRing(g.time); }
      else this.vipRing.visible = false;
      // Keep the idle hint in sync (entering/leaving a taxi).
      const pv = g.player.vehicle;
      const show = !!pv && pv.kind === 'taxi' && !pv.destroyed && !g.dead;
      if (this.root.classList.contains('on') !== show) this.renderIdle();
      return;
    }
    const pv = g.player.vehicle;
    if (!pv || pv !== this.vehicle || pv.destroyed || g.dead) { this.cancel(false); return; }
    if (this.heat4FlashT > 0) this.heat4FlashT -= dt;
    if (this.heat5FlashT > 0) this.heat5FlashT -= dt;
    if (this.heat4ToastCd > 0) this.heat4ToastCd -= dt;
    if (this.heat5ToastCd > 0) this.heat5ToastCd -= dt;
    if (this.panicFlashT > 0) this.panicFlashT -= dt;
    if (this.vipDropoffRingT > 0) this.vipDropoffRingT -= dt;
    if (this.stage === 'dropoff') {
      if (this.heat4PrevLevel < 5 && g.wanted.level >= 5) {
        // L527: 5 stars supersedes the 4-star flash (even on a 3->5 jump).
        this.heat5FlashT = 3;
        this.dropoffPanicBark();
        if (this.heat5ToastCd <= 0) {
          this.heat5ToastCd = 20;
          g.hud?.toast('MAX HEAT — FARE x2', '5 stars · fare doubles · heat stays · get to the drop-off', 3);
        }
      } else if (this.heat4PrevLevel < 4 && g.wanted.level >= 4) {
        this.heat4FlashT = 3;
        this.dropoffPanicBark();
        if (this.heat4ToastCd <= 0) {
          this.heat4ToastCd = 20;
          g.hud?.toast('4 STARS — HEAT +100%!', 'fare doubles · heat stays · get to the drop-off', 3);
        }
      } else if (this.heat4PrevLevel >= 4 && g.wanted.level < 4) {
        // L528: heat fell below 4 — drop the flashing label back to the plain
        // +50% form (or no heat line under 2★) and say so in-world.
        this.heat4FlashT = 0; this.heat5FlashT = 0;
        (g as any).floaters?.spawn?.(g.wanted.level >= 2 ? 'HEAT EASING · +50%' : 'HEAT EASING', this._pv.set(pv.position.x, 2.2, pv.position.z), '#8dff9a', 1.1);
      }
    }
    this.heat4PrevLevel = g.wanted.level;
    if (this.stage === 'dropoff' && !this.dropoffPending) {
      if (this.complaintCd > 0) this.complaintCd -= dt;
      if (this.complaintT > 0) {
        this.complaintT -= dt;
        (g as any).interact?.offer({ id: 'taxi-complaint', x: pv.position.x, y: 1.2, z: pv.position.z, r: 12, priority: 9, vehicleOk: true, label: 'Apologise - keep the tip', act: () => this.answerComplaint() });
        if (this.complaintT <= 0) {
          this.complaintKind = null; this.ignored++;
          if (this.ignored >= 2 && !this.rude) { this.rude = true; this.bark(RUDE_LINES[Math.floor(Math.random() * RUDE_LINES.length)]); g.hud?.toast('PASSENGER RUDE', 'two complaints ignored - half fare, no tip', 3); }
          else this.bark('Hmph. I did not hear an apology.');
        }
      }
      if (!this.detourTaken && !this.detourOffered) { this.detourT -= dt; if (this.detourT <= 0) this.detourOffered = true; }
      else if (this.detourOffered && !this.detourTaken) {
        (g as any).interact?.offer({ id: 'taxi-detour', x: pv.position.x, y: 1.2, z: pv.position.z, r: 12, priority: 4, vehicleOk: true, label: `Take detour - +${PAY.petty} dollars`, act: () => this.acceptDetour() });
        this.detourT -= dt; if (this.detourT <= -12) this.detourOffered = false;
      }
      const sp = Math.abs(pv.speed);
      const decel = this.prevSpeed > 6 && sp > 2 ? (this.prevSpeed - sp) / Math.max(dt, 0.001) : 0;
      if (pv.braking && decel > 8) { this.mood = Math.max(0, this.mood - 14); this.triggerComplaint('brake'); }
      // Mood meter: steady, grippy cruising earns it; sliding / speeding drains it.
      if (!this.chainPending) {
        if (sp > 4 && sp < 20 && pv.slip < 0.3 && !pv.braking) this.mood = Math.min(100, this.mood + dt * 1.5);
        else if (pv.slip > 0.55) this.mood = Math.max(0, this.mood - dt * 8);
        else if (sp > 26) this.mood = Math.max(0, this.mood - dt * 0.8);
      }
      this.prevSpeed = sp;
      if (this.chainPending) {
        const dlgPlaying = !!(g as any).dialogue?.playing;
        if (!dlgPlaying) {
          (g as any).interact?.offer({ id: 'taxi-chain', x: pv.position.x, y: 1.2, z: pv.position.z, r: 14, priority: 9, vehicleOk: true, label: 'One more stop - +50% fare', act: () => this.acceptChain() });
          this.chainT -= dt;
          if (this.chainT <= 0) { this.chainPending = false; this.complete(); return; }
        }
      }
      if (this.riding && this.passenger?.object.visible) {
        const f = pv.forward(this._v); const rx = f.z, rz = -f.x;
        this.passenger.object.position.set(pv.position.x + rx * 0.55 + f.x * 0.3, 0.35, pv.position.z + rz * 0.55 + f.z * 0.3);
        this.passenger.object.rotation.set(0, Math.atan2(f.x, f.z), 0);
        this.passenger.locomote(0); this.passenger.update(dt);
      }
    }
    this.legTime += dt;
    if (!this.chainPending) this.timeLeft -= dt;
    if (this.timeLeft <= 0 && !this.dropoffPending && !this.chainPending) {
      this.fail(this.stage === 'pickup' ? 'passenger gave up waiting' : 'passenger is late for an appointment');
      return;
    }
    const target = this.stage === 'pickup' ? this.pickup : this.dest;
    const d = Math.hypot(target.x - pv.position.x, target.z - pv.position.z);
    if (d < 260) g.frameBlips.push({ x: target.x, z: target.z, color: this.vip ? '#ffd700' : this.stage === 'pickup' ? '#ffc62e' : '#3ddc66' });
    if (this.stage === 'pickup') {
      const panicked = this.panicked();
      let calmJustNow = false;
      if (panicked && !this.wasPanicked) {
        this.applyPanicTimePressure();
        const lines = this.panicLines(false);
        this.bark(lines[Math.floor(Math.random() * lines.length)], true, this.vip);
      } else if (!panicked && this.wasPanicked) {
        // L239/L534: heat fell below 2 stars — VIP fares get their own gold
        // calm set (bark() already tints VIP bubbles gold); others stay generic.
        calmJustNow = true;
        const lines = this.vip ? VIP_CALM_BARK_LINES : CALM_BARK_LINES;
        this.bark(lines[Math.floor(Math.random() * lines.length)]);
        // L535: re-roll the phone-check pause now, not at the next pace switch.
        if (this.passenger?.object.visible && !this.boarding) {
          this.pacePhone = Math.random() < 0.7;
          this.paceT = this.pacePhone ? 1.5 + Math.random() * 2 : 2.5 + Math.random() * 2.5;
        }
      }
      this.wasPanicked = panicked;
      if (d > 45) this.nearBarked = false;
      else if (d < 30 && !this.nearBarked && !calmJustNow) { this.nearBarked = true; const lines = panicked ? this.panicLines(true) : this.vip ? VIP_NEAR_BARK_LINES : NEAR_BARK_LINES; this.bark(lines[Math.floor(Math.random() * lines.length)], panicked, panicked && this.vip); }
    }
    if (this.stage === 'pickup' && d < ARRIVE_M && !this.boarding) {
      if (this.passenger?.object.visible) this.beginBoarding(); else this.onBoarded();
    } else if (this.stage === 'dropoff' && d < DROP_M && !this.dropoffPending && !this.chainPending) {
      if (this.mood >= 60 && !this.chainLeg) this.offerChain();
      else this.showDropoffPassenger();
    }
    if (this.boarding && this.stage === 'pickup') {
      this.setPhone(false);
      const m = this.passenger;
      if (!m || !m.object.visible) { this.onBoarded(); }
      else if (d > 22) this.abortBoarding(); // drove off: resume pacing
      else if (this.boardFade >= 0) {
        this.boardFade += dt;
        const k = Math.max(0.01, 1 - this.boardFade / 0.18);
        m.object.scale.setScalar(k);
        m.locomote(0); m.update(dt);
        if (this.boardFade >= 0.18) this.onBoarded();
      } else {
        const door = this.doorPoint(pv);
        const dx = door.x - m.object.position.x, dz = door.z - m.object.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.45) { this.boardFade = 0; m.locomote(0); }
        else {
          m.object.position.x += (dx / dist) * Math.min(2.8 * dt, dist);
          m.object.position.z += (dz / dist) * Math.min(2.8 * dt, dist);
          m.object.rotation.y = Math.atan2(dx, dz);
          m.object.rotation.z = 0;
          m.locomote(2.8);
        }
        m.update(dt);
      }
    }
    if (this.stage === 'pickup' && !this.boarding && this.passenger?.object.visible) {
      const m = this.passenger;
      this.paceT -= dt;
      if (this.pacePhone) {
        if (this.paceT <= 0) { this.pacePhone = false; this.paceT = 2.5 + Math.random() * 2.5; }
        this.setPhone(this.pacePhone);
        m.locomote(0);
        m.object.rotation.y = this.passengerYaw + Math.sin(g.time * 0.6) * 0.35;
        m.object.rotation.z = Math.sin(g.time * 1.3) * 0.03;
      } else {
        this.setPhone(false);
        const tgt = this.paceToB ? this.paceB : this.paceA;
        const dx = tgt.x - m.object.position.x, dz = tgt.z - m.object.position.z;
        const dist = Math.hypot(dx, dz);
        const speed = this.panicked() ? 2.1 : 1.1;
        if (dist < 0.25 || this.paceT <= 0) {
          this.paceToB = !this.paceToB;
          this.pacePhone = !this.panicked() && Math.random() < 0.7;
          this.paceT = this.panicked() ? 0.6 + Math.random() * 0.7 : 1.5 + Math.random() * 2;
          m.locomote(0);
        } else {
          m.object.position.x += (dx / dist) * Math.min(speed * dt, dist);
          m.object.position.z += (dz / dist) * Math.min(speed * dt, dist);
          m.object.rotation.y = Math.atan2(dx, dz);
          m.object.rotation.z = 0;
          m.locomote(speed);
        }
      }
      m.update(dt);
    }
    if (this.dropoffPending) {
      this.setPhone(false);
      this.dropoffShowT -= dt;
      if (this.passenger?.object.visible) {
        const m = this.passenger;
        const speed = 1.8;
        m.object.position.x += this.dropoffDir.x * speed * dt;
        m.object.position.z += this.dropoffDir.z * speed * dt;
        m.object.rotation.y = Math.atan2(this.dropoffDir.x, this.dropoffDir.z);
        m.object.rotation.z = 0;
        // L513: shrink out over the last 0.3 s so complete()'s hide is not a hard pop.
        m.object.scale.setScalar(this.dropoffShowT <= 0.3 ? Math.max(0.01, this.dropoffShowT / 0.3) : 1);
        m.locomote(speed);
        m.update(dt);
      }
      if (this.dropoffShowT <= 0) { this.complete(); return; }
    }
    if (this.barkT > 0) {
      this.barkT -= dt;
      if (this.barkT <= 0) { this.heat4Bark = false; this.barkEl.style.opacity = '0'; }
      else if ((this.stage !== 'pickup' && !this.dropoffPending && !this.heat4Bark && !this.riding) || !this.passengerSpot) this.barkEl.style.opacity = '0';
      else {
        // L529: aboard the taxi the bubble rides the vehicle; otherwise the passenger/kerb spot.
        const anchor = this.stage === 'dropoff' && !this.dropoffPending && (this.heat4Bark || this.riding) ? pv.position : this.passenger?.object.position;
        this._pv.set(anchor?.x ?? this.passengerSpot.x, 2.1, anchor?.z ?? this.passengerSpot.z).project(g.gfx.camera);
        if (this._pv.z > 1) this.barkEl.style.opacity = '0';
        else {
          this.barkEl.style.opacity = '1';
          this.barkEl.style.transform = `translate(${(this._pv.x * 0.5 + 0.5) * window.innerWidth}px,${(-this._pv.y * 0.5 + 0.5) * window.innerHeight}px) translate(-50%,-100%)`;
        }
      }
    }
    // Beam pulse + HUD.
    this.syncVipRing(g.time);
    const pulse = 0.55 + Math.sin(g.time * 5) * 0.25;
    this.beamMat.opacity = 0.14 + pulse * 0.12;
    this.ringMat.opacity = 0.7 + pulse * 0.3;
    const s = 1 + Math.sin(g.time * 4) * 0.07;
    this.beam.scale.set(s, 1, s);
    this.root.classList.add('on');
    this.titleEl.innerHTML = this.stage === 'pickup' ? (this.boarding ? 'PICK UP PASSENGER <span class="boarding">· BOARDING…</span>' : 'PICK UP PASSENGER') : 'DROP OFF PASSENGER';
    const secs = Math.ceil(this.timeLeft);
    const timeHtml = this.stage === 'pickup' && this.panicFlashT > 0 ? `<span class="panicFlash">${secs}s</span>` : secs <= 10 ? `<span class="low">${secs}s</span>` : `${secs}s`;
    const hot = this.stage === 'dropoff' && this.heatHot();
    const heatHtml = hot ? (this.heat5FlashT > 0 && g.wanted.level >= 5 ? ` · <span class="heat5">MAX HEAT — FARE x2!</span>` : this.heat4FlashT > 0 && g.wanted.level >= 4 ? ` · <span class="heat4">HEAT +100% — 4 STARS!</span>` : ` · HEAT +${Math.round((this.heatMult() - 1) * 100)}%`) : '';
    const panicHtml = this.stage === 'pickup' && this.panicked() ? (this.vip ? ' · <span class="vipPanic">VIP PANIC −20% TIME · 3x PAY</span>' : ' · <span class="panic">PANIC −20% TIME</span>') : '';
    // L519: chase the L233 crown before the second dropoff — prospective count (vipStreak is only banked on complete).
    const vipStreakHtml = this.vip && !this.vipChainBonus ? ` · <span class="vipstreak">VIP STREAK ${Math.min(this.vipStreak + 1, 2)}/2</span>` : '';
    const moodHtml = this.stage === 'dropoff' ? ` · <span class="${this.mood >= 60 ? 'vipstreak' : this.mood >= 35 ? 'low' : 'heat4'}">MOOD ${Math.round(this.mood)}${this.mood >= 60 ? ' HAPPY' : this.mood >= 35 ? '' : ' GRUMPY'}</span>${this.chainPending ? ' · ONE MORE STOP? +50%' : ''}${this.chainLeg ? ' · SECOND STOP +50%' : ''}` : '';
    this.bodyEl.innerHTML = `${g.city.districtAt(target.x, target.z).name} · ${Math.round(d)} m · ${timeHtml} · est $${Math.round((12 + this.tripDist * 0.5) * this.fareMult() * (hot ? this.heatMult() : 1) * this.chainPayMult)}${this.specialTags()}${vipStreakHtml}${heatHtml}${panicHtml}${moodHtml} · chain x${this.mult().toFixed(2).replace(/\.?0+$/, '')}${this.stage === 'dropoff' && this.rough ? ` · ${this.rough} rough hit${this.rough > 1 ? 's' : ''}` : ''}${this.stage === 'dropoff' && this.complaintT > 0 ? ` · COMPLAINING - apologise!` : ''}${this.stage === 'dropoff' && this.detourOffered ? ` · detour +$${PAY.petty} available` : ''}${this.stage === 'dropoff' && this.rude ? ` · RUDE - half fare` : ''}${this.stage === 'dropoff' && this.answered ? ` · pleased x${this.answered}` : ''}`;
  }
}
