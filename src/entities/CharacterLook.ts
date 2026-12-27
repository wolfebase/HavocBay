import * as THREE from 'three';
import type { Look } from './CharacterModel';
import { STREET } from './CharacterWear';

/**
 * CharacterLook - what makes people look like people, inside the ONE shared character material (no extra draw calls, textures or meshes):
 * real eyes that blink, fabric (denim, stripes, checks, prints, florals, pinstripes, camouflage), seams, zips, hems and folds, a different
 * shine for skin, cloth, leather and shoes, and slightly different builds. Everything is picked from the look's own colours, so the same look
 * always gives the same person. Off switch: ?heropeople=0
 */
export const HERO_PEOPLE = (() => { try { return new URLSearchParams(location.search).get('heropeople') !== '0'; } catch { return true; } })();

/** per person: styl = top, bottom, jacket pattern, seed; col2 = second colour + blink; build = girth, belly, arms, 1 for the woman's head; eye = colour; wear = hat kind, trouser hem, sleeve hem */
export interface PersonU { uStyl: { value: THREE.Vector4 }; uCol2: { value: THREE.Vector4 }; uBuild: { value: THREE.Vector4 }; uEyeC: { value: THREE.Vector4 }; uEyeP: { value: THREE.Vector4 }; uWear: { value: THREE.Vector4 }; uShoe: { value: THREE.Vector4 }; uFit: { value: THREE.Vector4 }; uMood: { value: THREE.Vector4 } }
export const personUniforms = (female: boolean): PersonU => ({
  uStyl: { value: new THREE.Vector4() }, uCol2: { value: new THREE.Vector4(1, 1, 1, 0) }, uBuild: { value: new THREE.Vector4() }, uEyeC: { value: new THREE.Vector4(0.12, 0.06, 0.03, 0) },
  uEyeP: { value: female ? new THREE.Vector4(0.0345, 1.656, 0.0753, 0.0066) : new THREE.Vector4(0.0338, 1.6986, 0.0806, 0.0062) }, // front of the eyeball in the bind pose
  uWear: { value: female ? new THREE.Vector4(0, 0.711, 0.24, 0) : new THREE.Vector4(0, 0.731, 0.29, 0) }, uShoe: { value: new THREE.Vector4() },
  uFit: { value: new THREE.Vector4(0, 1, 1, 0) }, // hair volume, skirt length, skirt width, shoulder width
  uMood: { value: new THREE.Vector4() }, // relaxed brows, smile, mouth height, brow thickness
});

/**
 * Pattern code. Written with plain floats only (no vectors, no returns), so tools can run the very same text as JavaScript for previews.
 * In: slot, px py pz (bind pose, metres, arms along x), topP botP jakP seed, c2r c2g c2b, blink, eye*, near (1 close .. 0 far).
 * bare (1 = skin shows in this zone), hat (1 knitted, 2 hard, 0 cloth cap), shoeR.. (shoe colour).
 * In/out: r g b (linear colour), rough, bump (metres of relief).
 */
export const PATTERN = /* glsl */ `
float ax = abs(px);
float isArm = step(0.235, ax) * step(1.2, py);
float isTop = step(0.5, slot) * step(slot, 1.5) + step(2.5, slot) * step(slot, 4.5);
float isBot = step(1.5, slot) * step(slot, 2.5) + step(4.5, slot) * step(slot, 6.5);
float isJak = step(9.5, slot) * step(slot, 10.5) + step(15.5, slot) * step(slot, 17.5);
float isSki = step(17.5, slot) * step(slot, 18.5);
float along = mix(py, ax, isArm);
float across = mix(px, py - 1.46, isArm);
float front = step(0.0, pz);
float cl = (isTop + isBot + isJak + isSki) * (1.0 - bare);
float pat = isTop * topP + isBot * botP + isJak * jakP + isSki * skiP;
if (cl > 0.5) {
  rough = 0.86;
  float weave = sin(px * 2600.0 + py * 900.0) * sin(py * 2600.0 + pz * 1700.0);
  float fold = sin(along * 38.0 + sin(across * 21.0 + seed * 40.0) * 2.1 + seed * 9.0) * sin(across * 17.0 + along * 9.0 + seed * 17.0);
  float bend = max(max(exp(-pow((ax - 0.43) * 14.0, 2.0)) * isArm, exp(-pow((py - 0.5) * 9.0, 2.0)) * isBot), max(exp(-pow((py - 1.04) * 11.0, 2.0)) * (1.0 - isBot) * (1.0 - isArm), exp(-pow((py - 0.14) * 13.0, 2.0)) * isBot));
  bump += (fold * 0.0016 + sin(along * 95.0 + across * 30.0 + seed * 5.0) * 0.0007) * (0.35 + 1.3 * bend) + weave * 0.00012 * near;
  float shade = 1.0 + fold * 0.07 * (0.4 + bend) + weave * 0.05 * near;
  if (pat > 0.5 && pat < 1.5) {
    float s1 = smoothstep(0.42, 0.5, abs(fract(along * 17.0 + seed) - 0.5) * 1.35);
    r = mix(r, c2r, s1); g = mix(g, c2g, s1); b = mix(b, c2b, s1);
  } else if (pat > 1.5 && pat < 2.5) {
    float k1 = smoothstep(-0.12, 0.12, sin(along * 88.0)); float k2 = smoothstep(-0.12, 0.12, sin(across * 88.0));
    float k3 = smoothstep(0.93, 0.97, sin(along * 44.0 + 0.8)) + smoothstep(0.93, 0.97, sin(across * 44.0 + 0.8));
    float km = 0.42 * k1 + 0.42 * k2;
    r = mix(r, c2r, km) + 0.25 * k3; g = mix(g, c2g, km) + 0.25 * k3; b = mix(b, c2b, km) + 0.25 * k3;
  } else if (pat > 2.5 && pat < 3.5) {
    float s3 = smoothstep(1.245, 1.25, py) * (1.0 - smoothstep(1.33, 1.335, py)) * (1.0 - isArm);
    float s4 = smoothstep(1.235, 1.238, py) * (1.0 - smoothstep(1.342, 1.345, py)) * (1.0 - isArm) - s3;
    r = mix(mix(r, c2r, s3), 0.8, s4 * 0.8); g = mix(mix(g, c2g, s3), 0.8, s4 * 0.8); b = mix(mix(b, c2b, s3), 0.8, s4 * 0.8);
  } else if (pat > 3.5 && pat < 4.5) {
    float s5 = smoothstep(0.0, 0.008, ax - 0.16 + (py - 1.4) * 0.55) * step(1.2, py);
    r = mix(r, c2r, s5); g = mix(g, c2g, s5); b = mix(b, c2b, s5);
  } else if (pat > 4.5 && pat < 5.5) {
    float gx = across * 13.0 + 0.5 * floor(along * 13.0); float gy = along * 13.0;
    float h1 = fract(sin(floor(gx) * 127.1 + floor(gy) * 311.7 + front * 17.0) * 437.5);
    float fx = fract(gx) - 0.5 + (h1 - 0.5) * 0.3; float fy = fract(gy) - 0.5 + (0.5 - h1) * 0.2;
    float fr = sqrt(fx * fx + fy * fy); float fa = atan(fy, fx);
    float pet = 1.0 - smoothstep(0.0, 0.05, fr - 0.27 - 0.11 * sin(fa * 5.0 + h1 * 6.0));
    float eye2 = 1.0 - smoothstep(0.07, 0.1, fr);
    float leaf = (1.0 - pet) * smoothstep(0.55, 0.75, sin(gx * 5.1 + h1 * 3.0) * sin(gy * 4.3));
    r = mix(mix(mix(r, 0.05, leaf), c2r, pet), 0.85, eye2 * pet); g = mix(mix(mix(g, 0.22, leaf), c2g, pet), 0.6, eye2 * pet); b = mix(mix(mix(b, 0.12, leaf), c2b, pet), 0.1, eye2 * pet);
  } else if (pat > 5.5 && pat < 6.5) {
    float ex = px; float ey = py - 1.335; float er = sqrt(ex * ex + ey * ey);
    float disc = (1.0 - smoothstep(0.05, 0.052, er)) * front * (1.0 - isArm);
    float bars = step(0.35, fract(ey * 95.0)) + step(0.0, ey + 0.004);
    float wave = step(ey, 0.012 * sin(ex * 110.0) - 0.03);
    float ink = disc * min(1.0, bars) * (1.0 - wave);
    float txt = front * (1.0 - isArm) * step(abs(py - 1.262), 0.0085) * step(ax, 0.062) * step(0.32, fract(px * 88.0 + 0.2)) * step(0.2, fract(sin(floor(px * 88.0 + 0.2) * 12.9 + seed * 7.0) * 43.7) + step(0.0, py - 1.262));
    ink = min(1.0, ink + txt);
    r = mix(r, c2r, ink); g = mix(g, c2g, ink); b = mix(b, c2b, ink);
  } else if (pat > 6.5 && pat < 7.5) {
    float dip = smoothstep(-0.004, 0.004, (along - mix(1.2, 0.42, isArm)) * mix(1.0, -1.0, isArm));
    r = mix(c2r, r, dip); g = mix(c2g, g, dip); b = mix(c2b, b, dip);
  } else if (pat > 7.5 && pat < 8.5) {
    float pin = smoothstep(0.86, 0.95, abs(fract(mix(across, pz, step(0.12, ax) * (1.0 - isArm)) * 48.0) - 0.5) * 2.0);
    r = r + 0.10 * pin; g = g + 0.10 * pin; b = b + 0.11 * pin; rough = 0.72;
  } else if (pat > 8.5 && pat < 9.5) {
    float lx = ax - 0.1; float tw = sin((px + pz) * 1900.0 + py * 1900.0);
    float fade = exp(-(lx * lx) * 420.0) * front * smoothstep(0.2, 0.45, py) * (1.0 - smoothstep(0.72, 0.9, py));
    float wear = 0.9 + 0.12 * sin(py * 60.0 + sin(px * 80.0) * 2.0) * bend + fade * 0.75 + tw * 0.07 * near;
    r = r * wear + 0.02 * fade; g = g * wear + 0.025 * fade; b = b * wear + 0.035 * fade;
    float hemS = smoothstep(0.0016, 0.0008, abs(py - 0.135)) * isBot; r = mix(r, 0.42, hemS * 0.6 * near); g = mix(g, 0.22, hemS * 0.6 * near); b = mix(b, 0.07, hemS * 0.6 * near);
  } else if (pat > 9.5 && pat < 10.5) {
    float ss = isArm > 0.5 ? smoothstep(0.012, 0.01, abs(abs(py - 1.462) - 0.012) - 0.0) * step(0.0, 1.0) * step(1.455, py) : smoothstep(0.017, 0.015, abs(pz + 0.035)) * step(0.13, ax);
    float gap = isArm > 0.5 ? 1.0 : step(0.004, abs(pz + 0.035));
    r = mix(r, c2r, ss * gap); g = mix(g, c2g, ss * gap); b = mix(b, c2b, ss * gap); rough = 0.6;
  } else if (pat > 10.5) {
    float n1 = sin(px * 31.0 + sin(py * 23.0) * 1.7) * sin(py * 27.0 + sin(pz * 29.0 + px * 11.0) * 1.9); float n2 = sin(py * 41.0 + px * 19.0 + 2.0) * sin(pz * 37.0 - px * 23.0 + 1.0);
    float m1 = smoothstep(0.18, 0.24, n1); float m2 = smoothstep(0.3, 0.36, n2);
    r = mix(mix(r, r * 0.4, m1), r * 1.7 + 0.03, m2); g = mix(mix(g, g * 0.45, m1), g * 1.6 + 0.03, m2); b = mix(mix(b, b * 0.4, m1), b * 1.5 + 0.02, m2);
  }
  if (isJak > 0.5 && isArm < 0.5 && opn > 0.5) { // worn open: a suit's V with lapels, or an open front down to the hem
    float vw = opn < 1.5 ? max(0.0, (py - 1.2) * 0.3) : 0.03 + max(0.0, py - 1.16) * 0.16 + 0.012 * sin(py * 9.0 + seed * 20.0); vw = min(vw, 0.085) * step(py, 1.6);
    float inn = (1.0 - smoothstep(vw - 0.002, vw + 0.001, ax)) * front; float lap = (1.0 - smoothstep(vw + 0.024, vw + 0.027, ax)) * front * step(1.19, py) * (1.0 - inn); float edge = (1.0 - smoothstep(0.001, 0.004, abs(ax - vw - 0.002))) * front;
    float nk = opn < 1.5 ? 0.0 : smoothstep(1.468, 1.472, py - ax * 0.7) * inn; float btn = smoothstep(0.0024, 0.0016, ax) * inn * (1.0 - nk);
    r = mix(r * (1.0 + 0.22 * lap) * (1.0 - 0.5 * edge), shR * (1.0 - 0.2 * btn) * (0.72 + 0.28 * smoothstep(0.0, 0.03, vw - ax)), inn); g = mix(g * (1.0 + 0.22 * lap) * (1.0 - 0.5 * edge), shG * (1.0 - 0.2 * btn) * (0.72 + 0.28 * smoothstep(0.0, 0.03, vw - ax)), inn); b = mix(b * (1.0 + 0.22 * lap) * (1.0 - 0.5 * edge), shB * (1.0 - 0.2 * btn) * (0.72 + 0.28 * smoothstep(0.0, 0.03, vw - ax)), inn);
    r = mix(r, skR * 0.45, nk); g = mix(g, skG * 0.26, nk); b = mix(b, skB * 0.19, nk); bump = bump * (1.0 - inn) - inn * 0.004; if (inn > 0.5) rough = 0.86;
  }
  float seam = max(smoothstep(0.0022, 0.0008, abs(ax - 0.212)) * step(1.38, py) * (isTop + isJak), smoothstep(0.0025, 0.001, abs(pz + 0.035)) * isBot * step(0.12, ax) * step(py, 0.93));
  if (isJak > 0.5 && isArm < 0.5) {
    float zipL = smoothstep(0.0045, 0.003, ax) * front * step(opn, 0.5);
    float pock = smoothstep(0.0024, 0.0012, abs(py - 1.06 - (ax - 0.11) * 0.7)) * step(0.075, ax) * step(ax, 0.145) * front;
    seam = max(seam, pock); shade = shade * (1.0 - 0.55 * zipL); rough = mix(jakP > 11.5 ? 0.42 : 0.78, 0.35, zipL);
    if (zipL > 0.5) { float tooth = step(0.5, fract(py * 260.0)); r = mix(r, 0.30, tooth * near); g = mix(g, 0.30, tooth * near); b = mix(b, 0.31, tooth * near); }
  }
  if (isJak > 0.5 && jakP > 11.5) rough = 0.42;
  shade = shade * (1.0 - 0.45 * seam * near); bump -= seam * 0.0012 * near;
  r = r * shade; g = g * shade; b = b * shade;
  if (isTop > 0.5 && isArm < 0.5 && uMood.z > 1.0) { // a round neckline with a ribbed edge, skin above it (as dark as the skin texture is at the neck)
    float nl = uMood.z - 0.128 - (pz + 0.05) * 0.3 - 0.018 * step(0.6, fract(seed * 7.3)) * front + max(0.0, sqrt(px * px + (pz + 0.05) * (pz + 0.05)) - 0.1) * 2.5;
    float nek = smoothstep(nl - 0.0012, nl + 0.0012, py); float ribn = smoothstep(nl - 0.0135, nl - 0.0125, py) * (1.0 - nek); shade = 1.0 - 0.22 * ribn;
    float bk = 1.0 - smoothstep(-0.07, -0.01, pz); r = mix(r * shade, skR * (0.45 + 0.08 * bk), nek); g = mix(g * shade, skG * (0.26 + 0.08 * bk), nek); b = mix(b * shade, skB * (0.19 + 0.05 * bk), nek); bump = bump * (1.0 - nek) + ribn * 0.0014; rough = mix(rough, 0.55, nek);
  }
} else if (bare > 0.5) {
  rough = 0.5; r = r * 1.45; g = g * 1.45; b = b * 1.5;
} else if (slot > 6.5 && slot < 7.5 || slot > 13.5 && slot < 14.5) {
  float lit = step(1.2, shoeR + shoeG + shoeB); float sol = 1.0 - smoothstep(0.026, 0.029, py); float lace = step(0.5, fract(pz * 62.0)) * step(abs(ax - 0.112), 0.02) * step(0.055, py) * step(0.0, pz) * step(pz, 0.085);
  float solc = mix(0.02, 0.8, lit); float lac = mix(0.55, 0.12, lit);
  r = mix(mix(shoeR, lac, lace * near), solc, sol); g = mix(mix(shoeG, lac, lace * near), solc, sol); b = mix(mix(shoeB, lac, lace * near), solc, sol);
  rough = mix(0.42, 0.85, sol); bump += lace * 0.0008 * near;
} else if (slot > 10.5 && slot < 11.5) {
  float rib = abs(sin(atan(px, pz) * 34.0)); float cuff = 1.0 - smoothstep(hatY, hatY + 0.002, py);
  if (hat > 0.5 && hat < 1.5) { r = r * (0.62 + 0.4 * rib) * (1.0 + 0.25 * cuff); g = g * (0.62 + 0.4 * rib) * (1.0 + 0.25 * cuff); b = b * (0.62 + 0.4 * rib) * (1.0 + 0.25 * cuff); rough = 0.95; bump += rib * 0.0012 + cuff * 0.002; }
  else if (hat > 1.5) { rough = 0.28; }
  else { rough = 0.85; float pan = smoothstep(0.985, 0.995, abs(cos(atan(px, pz) * 3.0))) * step(pz, 0.12); r = r * (1.0 - 0.35 * pan * near); g = g * (1.0 - 0.35 * pan * near); b = b * (1.0 - 0.35 * pan * near); }
} else if (slot > 7.5 && slot < 8.5) {
  rough = 0.5; float brow = step(0.04, pz) * step(ax, 0.066) * step(abs(py - eyeY - 0.012), 0.024);
  r = mix(r, r * 0.35 + 0.012, brow); g = mix(g, g * 0.28 + 0.008, brow); b = mix(b, b * 0.24 + 0.006, brow);
} else if (slot > 8.5 && slot < 9.5) {
  float dx = ax - eyeX; float dy = py - eyeY; float d = sqrt(dx * dx + dy * dy) / eyeR;
  float an = atan(dy, dx);
  float iris = 1.0 - smoothstep(0.92, 1.04, d); float pup = 1.0 - smoothstep(0.38, 0.46, d); float rim = smoothstep(0.7, 1.0, d);
  float ray = 0.8 + 0.3 * sin(an * 23.0 + sin(an * 7.0) * 3.0);
  float gl1 = 1.0 - smoothstep(0.14, 0.2, sqrt(pow(dx / eyeR + 0.3 * sign(px) - 0.05, 2.0) + pow(dy / eyeR - 0.38, 2.0)));
  float wht = 0.62 - 0.22 * smoothstep(1.2, 2.6, d) - 0.25 * smoothstep(0.35, 1.3, dy / eyeR);
  float ir = eyeCr * ray * (1.0 - 0.7 * rim); float ig = eyeCg * ray * (1.0 - 0.7 * rim); float ib = eyeCb * ray * (1.0 - 0.7 * rim);
  r = mix(mix(wht, ir * 1.7, iris), 0.004, pup) + gl1 * 0.8; g = mix(mix(wht * 0.95, ig * 1.7, iris), 0.004, pup) + gl1 * 0.8; b = mix(mix(wht * 0.92, ib * 1.7, iris), 0.005, pup) + gl1 * 0.85;
  rough = 0.18;
  float lid = step(1.0 - 2.0 * blink, dy / eyeR * 0.6);
  r = mix(r, skR * 0.62, lid); g = mix(g, skG * 0.55, lid); b = mix(b, skB * 0.5, lid); rough = mix(rough, 0.6, lid);
} else if (slot > 18.5 && slot < 19.5) {
  rough = 0.55; float fl = smoothstep(0.003, 0.001, abs(py - 0.915)) * step(0.2, ax) + smoothstep(0.003, 0.001, abs(py - 1.262)) * step(pz, -0.2); float gr = 1.0 + 0.1 * sin(px * 260.0 + py * 190.0) * sin(py * 310.0 + pz * 270.0) * near;
  r = r * gr * (1.0 - 0.5 * fl); g = g * gr * (1.0 - 0.5 * fl); b = b * gr * (1.0 - 0.5 * fl);
} else if (slot > 19.5) {
  rough = 0.2; float ln = step(0.45, fract(py * 0.0 + px * 95.0)) * step(0.3, fract(pz * 31.0)); r = 0.18 + 0.3 * ln; g = 0.3 + 0.32 * ln; b = 0.45 + 0.3 * ln;
} else if (slot > 11.5 && slot < 12.5) {
  rough = 0.12;
} else if (slot > 12.5 && slot < 13.5) {
  rough = 0.4; float bk = step(ax, 0.021) * step(0.05, pz) * step(r + g + b, 0.05); float bh = step(ax, 0.014) * step(abs(py - 0.982), 0.009) * step(0.05, pz);
  r = mix(r, 0.5, bk * (1.0 - bh)); g = mix(g, 0.46, bk * (1.0 - bh)); b = mix(b, 0.38, bk * (1.0 - bh));
}
`;

const VERT_HEAD = '\nvarying float vSlot;\nuniform vec4 uBuild;\nuniform vec4 uFit;\nuniform vec4 uWear;\nuniform vec4 uMood;';
/** a fuller or slimmer body, in the bind pose before the skeleton moves it (arms along x, legs at x = +-0.1) */
const VERT_BUILD = `
{
  float hairF = step(0.5, aLayer) * step(aLayer, 1.5) + step(2.5, aLayer) * step(aLayer, 4.5); float hairM = step(1.5, aLayer) * step(aLayer, 2.5) + step(4.5, aLayer) * step(aLayer, 6.5);
  transformed.y += uBuild.w > 0.5 ? -0.0426 * hairM : 0.0426 * hairF; // each hair style was fitted to one of the two heads
  if (aLayer > 0.5 && aLayer < 5.5) { // hair with volume: grows away from the skull, not over the face
    vec3 hc = vec3(0.0, uBuild.w > 0.5 ? 1.655 : 1.7, -0.025); vec3 hd = transformed - hc; float open = smoothstep(-0.06, 0.05, hd.y) * (1.0 - 0.55 * smoothstep(0.05, 0.11, hd.z) * (1.0 - smoothstep(0.05, 0.1, hd.y)));
    float curl = 1.0 + uFit.x * 0.22 * sin(hd.x * 210.0) * sin(hd.y * 190.0) * sin(hd.z * 200.0) * hairM; transformed += hd * uFit.x * open * curl; transformed.z -= 0.03 * uFit.x * open; }
  if (aLayer > 26.5 && aLayer < 27.5) { float dn = 1.0 - transformed.y; float t = dn * 2.0; transformed.y = 1.0 - dn * uFit.y; float tuck = 1.0 - 0.1 * uWear.w * (1.0 - smoothstep(0.1, 0.36, t)); transformed.x *= tuck; transformed.z = -0.03 + (transformed.z + 0.03) * tuck; transformed.x *= 1.0 + (uFit.z - 1.0) * t; transformed.z += (transformed.z + 0.03) * (uFit.z - 1.0) * t; }
  if (aLayer > 26.5 && aLayer < 29.5) { transformed.x *= 1.0 + uBuild.x * 0.55; }
  if (aLayer < 0.5 && transformed.y > uMood.z - 0.03 && transformed.z > 0.03) { // the face: brows and the corners of the mouth
    float fx = abs(transformed.x);
    if (aSlot > 7.5 && aSlot < 8.5) { float mid = uMood.z + (uBuild.w > 0.5 ? 0.0895 : 0.0925); float bw = smoothstep(0.0815, 0.0865, transformed.y - uMood.z); transformed.y += bw * ((transformed.y - mid) * (uMood.w - 1.0) + uMood.x * mix(0.0040, -0.0014, smoothstep(0.01, 0.055, fx))); }
    else if (aSlot < 0.5) { float cy = (transformed.y - uMood.z) / 0.012; float cx = (fx - 0.025) / 0.012; float c = exp(-cx * cx - cy * cy); float ck = exp(-pow((fx - 0.036) / 0.014, 2.0) - pow((transformed.y - uMood.z - 0.02) / 0.016, 2.0));
      transformed.y += uMood.y * (0.0052 * c + 0.0022 * ck); transformed.x += sign(transformed.x) * uMood.y * 0.0026 * c; transformed.z += uMood.y * (0.0022 * ck - 0.0012 * c); }
  }
  vec3 q = transformed; float ax = abs(q.x);
  transformed.x += sign(q.x) * uFit.w * smoothstep(0.1, 0.2, ax) * smoothstep(1.2, 1.36, q.y) * (1.0 - smoothstep(1.52, 1.56, q.y));
  float tor = smoothstep(0.84, 1.0, q.y) * (1.0 - smoothstep(1.3, 1.47, q.y)) * (1.0 - smoothstep(0.24, 0.34, ax));
  float leg = 1.0 - smoothstep(0.84, 0.98, q.y); float fall = smoothstep(0.08, 0.35, q.y);
  transformed.x += q.x * uBuild.x * tor * 0.85; transformed.z += (q.z + 0.02) * uBuild.x * tor + uBuild.y * tor * smoothstep(0.0, 0.1, q.z) * exp(-pow((q.y - 1.1) * 6.5, 2.0));
  float cx = sign(q.x) * 0.105; transformed.x += (q.x - cx) * uBuild.x * 0.75 * leg * fall; transformed.z += (q.z + 0.03) * uBuild.x * 0.75 * leg * fall;
  float arm = smoothstep(0.24, 0.32, ax) * (1.0 - smoothstep(0.56, 0.68, ax)) * step(1.2, q.y);
  transformed.y += (q.y - 1.46) * uBuild.z * arm; transformed.z += (q.z + 0.07) * uBuild.z * arm;
}`;

/** adds the above to the merged character program (called from CharacterModel's onBeforeCompile, after its own replacements) */
export function personShader(sh: { uniforms: Record<string, any>; vertexShader: string; fragmentShader: string }, u: PersonU, pal: THREE.Vector4[]) {
  Object.assign(sh.uniforms, u); sh.uniforms.uSkin = { value: pal[0] }; sh.uniforms.uShirt = { value: pal[1] };
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>' + VERT_HEAD).replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlot = aSlot;' + VERT_BUILD);
  sh.fragmentShader = sh.fragmentShader
    .replace('sc.rgb, 0.72)', 'sc.rgb, 0.62)')
    .replace('#include <common>', '#include <common>\nvarying float vSlot;\nuniform vec4 uStyl;\nuniform vec4 uCol2;\nuniform vec4 uEyeC;\nuniform vec4 uEyeP;\nuniform vec4 uSkin;\nuniform vec4 uShirt;\nuniform vec4 uWear;\nuniform vec4 uShoe;\nuniform vec4 uMood;\nfloat hbRough = 0.62;\nfloat hbGlow = 0.0;\nfloat hbBump = 0.0;')
    .replace('#include <color_fragment>', `#include <color_fragment>
{
  float slot = floor(vSlot + 0.5); float px = vObj.x; float py = vObj.y; float pz = vObj.z; float topP = uStyl.x; float botP = uStyl.y; float jakP = uStyl.z; float skiP = uShoe.w; float opn = uEyeC.a; float shR = uShirt.r; float shG = uShirt.g; float shB = uShirt.b; float seed = uStyl.w;
  float c2r = uCol2.r; float c2g = uCol2.g; float c2b = uCol2.b; float blink = uCol2.a; float bare = vPal.a > 0.5 && slot < 7.5 ? 1.0 : 0.0; float hat = uWear.x; float hatY = uEyeP.y + 0.042; float shoeR = uShoe.r; float shoeG = uShoe.g; float shoeB = uShoe.b;
  if (bare > 0.5 && ((slot > 5.5 && slot < 6.5 && py > uWear.y) || (slot > 3.5 && slot < 4.5 && abs(px) < uWear.z))) discard; // skin never pokes through a hem
  float eyeX = uEyeP.x; float eyeY = uEyeP.y; float eyeR = uEyeP.w; float eyeCr = uEyeC.r; float eyeCg = uEyeC.g; float eyeCb = uEyeC.b;
  float skR = uSkin.r; float skG = uSkin.g; float skB = uSkin.b;
  float near = 1.0 - smoothstep(0.0012, 0.0035, fwidth(vObj.x) + fwidth(vObj.y) + fwidth(vObj.z));
  float r = diffuseColor.r; float g = diffuseColor.g; float b = diffuseColor.b; float rough = 0.62; float bump = 0.0;
  ${PATTERN}
  diffuseColor.rgb = vec3(r, g, b); hbRough = rough; hbBump = bump; hbGlow = step(19.5, slot);
}`)
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * hbGlow * 0.9;')
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hbRough;')
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{ vec3 sX = dFdx(-vViewPosition), sY = dFdy(-vViewPosition); vec3 R1 = cross(sY, normal), R2 = cross(normal, sX); float det = dot(sX, R1);
  vec3 gr = sign(det) * (dFdx(hbBump) * R1 + dFdy(hbBump) * R2); vec3 nn = abs(det) * normal - gr; if (dot(nn, nn) > 1e-20) normal = normalize(mix(normal, normalize(nn), 0.85)); }`);
}

const _c = new THREE.Color(), _d = new THREE.Color();
const hash = (n: number) => { let h = (n | 0) ^ 0x9e3779b9; h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const EYES = [0x3b1f10, 0x4a2a14, 0x2a160b, 0x3c5a70, 0x5a7d92, 0x4f6a3a, 0x6b5a2a, 0x3b1f10];
const SECOND = [0xf2efe6, 0x14161b, 0x9c2230, 0x1d3a6b, 0xe6b83a, 0x2c6b52, 0xd8743a, 0xe9e9ea];
export const PAT = { plain: 0, stripes: 1, check: 2, band: 3, raglan: 4, floral: 5, print: 6, dip: 7, pin: 8, denim: 9, track: 10, camo: 11, leather: 12 } as const;

/** Choose fabric, second colour, eyes and build from the look itself (stable: the same look gives the same person). `plain` = named characters and uniforms keep plain cloth. */
export function dressPerson(u: PersonU, look: Look, female: boolean) {
  const n = (c: THREE.ColorRepresentation | null | undefined) => (c == null ? 7 : _c.set(c).getHex());
  const h0 = n(look.top) * 31 + n(look.bottom) * 17 + n(look.hairColor) * 7 + n(look.skin) * 3 + n(look.shoes) + n(look.jacket) * 13 + (look.hair?.length ?? 0);
  const R = (k: number) => hash(h0 + k * 7919), s = u.uStyl.value, top = n(look.top), bot = n(look.bottom), jak = look.jacket == null ? -1 : n(look.jacket);
  const police = top === 0x2a3f66 && look.hat === 'cap', suit = jak >= 0 && jak === bot, work = look.sleeves === 'short' && look.hatColor === 0xe8c32a, set = jak >= 0 && look.shirt && (!look.street || !!look.tie || suit);
  s.set(0, 0, 0, R(1));
  if (!police && !work && !set && !suit) {
    const q = R(2); // tees and shirts
    s.x = look.dress ? (q < 0.45 ? PAT.floral : q < 0.6 ? PAT.stripes : q < 0.72 ? PAT.dip : 0) : look.legs === 'shorts' && look.shoes == null ? (q < 0.55 ? PAT.floral : q < 0.75 ? PAT.stripes : 0)
      : look.sleeves === 'long' ? (q < 0.34 ? PAT.check : q < 0.5 ? PAT.stripes : q < 0.62 ? PAT.raglan : 0) : q < 0.26 ? PAT.print : q < 0.42 ? PAT.stripes : q < 0.54 ? PAT.band : q < 0.66 ? PAT.raglan : q < 0.72 ? PAT.dip : 0;
  }
  _c.set(look.bottom); _c.getHSL(hsl); // blue trousers are jeans
  if (look.dress) s.y = s.x;
  else if (!suit && !police) s.y = hsl.h > 0.54 && hsl.h < 0.68 && hsl.s > 0.12 && hsl.l < 0.4 ? PAT.denim : bot === 0x3d4733 && R(10) < 0.5 ? PAT.camo : look.legs === 'long' && bot === 0x1f4aa0 ? PAT.track : R(3) < 0.12 && look.legs === 'long' && !work ? PAT.track : 0;
  if (suit) { const pin = R(4) < 0.35 && jak !== 0x1f4aa0; if (pin) s.y = s.z = PAT.pin; if (jak === 0x1f4aa0) s.z = PAT.track; }
  else if (jak === 0x121214 || jak === 0x0e0e10 || jak === 0x6b4a2b) s.z = PAT.leather;
  else if (jak >= 0 && !set) { const q = R(5); s.z = q < 0.16 ? PAT.leather : q < 0.26 ? PAT.check : q < 0.34 && (jak === 0x7f8c4a || jak === 0x3a3a40 || jak === 0xc9c0b0) ? PAT.camo : q < 0.44 ? PAT.track : 0; }
  // a second colour that stands out from the main one
  const main = _d.set(jak >= 0 ? look.jacket! : look.top), lum = main.r * 0.3 + main.g * 0.6 + main.b * 0.1; let c2 = _c.set(SECOND[Math.floor(R(6) * SECOND.length)]);
  if (Math.abs(c2.r * 0.3 + c2.g * 0.6 + c2.b * 0.1 - lum) < 0.12) c2 = _c.set(lum > 0.25 ? 0x14161b : 0xf2efe6);
  u.uCol2.value.set(c2.r, c2.g, c2.b, 0);
  const e = _c.set(_d.set(look.skin).r < 0.45 ? EYES[Math.floor(R(7) * 3)] : EYES[Math.floor(R(7) * EYES.length)]); u.uEyeC.value.set(e.r, e.g, e.b, 0); if (STREET && jak >= 0 && look.shirt) u.uEyeC.value.w = suit || look.tie || !look.street ? 1 : 2;
  u.uWear.value.z = look.sleeves === 'none' ? 0 : female ? 0.24 : 0.29; u.uWear.value.x = look.hat === 'beanie' ? 1 : look.hat === 'hardhat' ? 2 : 0; _c.set(look.shoes ?? 0); u.uShoe.value.set(_c.r, _c.g, _c.b, 0);
  u.uWear.value.w = look.jacket != null && !look.coat ? 1 : 0; // a skirt goes under the jacket
  if (STREET) mood(u, look, female, R, police);
  if (look.street) { streetFit(u, look, female, R, s); return; }
  const g = R(8), girth = police || female ? -0.03 + g * g * 0.2 : -0.04 + g * g * g * 0.34; u.uBuild.value.set(girth, Math.max(0, girth - 0.08) * 0.4, girth * 0.7 + (R(9) - 0.4) * 0.12, female ? 1 : 0);
}
/** most people look relaxed, some smile; crews, masked people and most of the police keep the hard look of the source model */
function mood(u: PersonU, look: Look, female: boolean, R: (k: number) => number, police: boolean) {
  const q = R(15), grim = look.grim || !!look.face || (police && q < 0.6);
  u.uMood.value.set(grim ? 0 : 0.75 + R(16) * 0.45, grim ? 0 : q < 0.3 ? 0.75 + R(17) * 0.35 : 0.2 + R(17) * 0.3, female ? 1.5835 : 1.6235, grim ? 1 : 0.72 + R(18) * 0.25);
}
/** street people: three builds (slim, average, heavy) with their own shoulders, hair volume and the cut of the skirt */
function streetFit(u: PersonU, look: Look, female: boolean, R: (k: number) => number, s: THREE.Vector4) {
  const q = R(8), v = R(11), g = q < 0.36 ? -0.075 + v * 0.045 : q < 0.84 ? 0.0 + v * 0.07 : (female ? 0.1 : 0.13) + v * v * 0.2, broad = female ? (R(12) - 0.6) * 0.018 : (R(12) - 0.4) * 0.034;
  u.uBuild.value.set(g, Math.max(0, g - 0.07) * (female ? 0.28 : 0.5), g * 0.75 + (R(9) - 0.4) * 0.14, female ? 1 : 0);
  const buzz = look.hair === 'Hair_Buzzed' || look.hair === 'Hair_BuzzedFemale', vol = look.volume ?? 0.3, curly = buzz && !look.hat && _d.set(look.skin).r < 0.45 && vol > 0.45;
  u.uFit.value.set(look.hat && !buzz ? 0.02 : curly ? 0.16 + (vol - 0.45) * 0.55 : buzz ? vol * 0.05 : 0.03 + vol * 0.13, (look.coat ? 0.47 : look.skirt ?? 0.42) * 2, look.tight ? 0.8 : look.coat ? 0.96 : 0.92 + R(13) * 0.28, broad);
  if (look.coat || look.jacket == null && s.z) s.z = 0;
  u.uShoe.value.w = look.coat || look.tight ? (s.z === PAT.pin ? PAT.pin : 0) : look.dress ? s.x : look.bottom === 0x24324a ? PAT.denim : R(14) < 0.2 ? PAT.check : R(14) < 0.34 ? PAT.floral : 0;
}
const hsl = { h: 0, s: 0, l: 0 };

/**
 * Better proportions, written once into the shared body geometry (bind pose: arms along x): a waist, and shoulders that do not stand up as pads when the
 * arms hang down.
 */
export function shapeBody(g: THREE.BufferGeometry, female: boolean, bones: string[], bareArm = false) {
  const p = g.attributes.position as THREE.BufferAttribute;
  const S = THREE.MathUtils.smoothstep, waist = female ? 0.15 : 0.13, si = g.attributes.skinIndex as THREE.BufferAttribute, sw = g.attributes.skinWeight as THREE.BufferAttribute;
  const chest = bones.indexOf('spine_03'), arm = [bones.indexOf('upperarm_l'), bones.indexOf('upperarm_r')], clav = [bones.indexOf('clavicle_l'), bones.indexOf('clavicle_r')];
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), z = p.getZ(i); const y = p.getY(i), ax = Math.abs(x);
    if (y > 0.86 && y < 1.6) {
      const body = 1 - S(ax, 0.2, 0.27) * S(y, 1.22, 1.32), w = waist * Math.exp(-(((y - 1.09) / 0.13) ** 2)) + 0.06 * S(y, 1.1, 1.25) * (1 - S(y, 1.4, 1.48));
      x *= 1 - w * body; z = -0.02 + (z + 0.02) * (1 - w * 0.6 * body);
      if (bareArm && ax < 0.25) { const k = 0.62 + 0.38 * S(ax, 0.17, 0.25); p.setXYZ(i, x, 1.425 + (y - 1.425) * k - 0.02 * (1 - k) / 0.38, -0.035 + (z + 0.035) * k); x = p.getX(i); z = p.getZ(i); } // the open end of a bare arm tucks in under the vest
      // cloth on the chest side of the shoulder joint must stay with the chest: on the arm bone it swings up as a pad when the arm hangs down
      if (y > 1.2 && ax < JOINT + 0.07) { let cut = 0, to = -1; const keep = S(ax, JOINT - 0.045, JOINT + 0.07);
        for (let k = 0; k < 4; k++) { const b = si.getComponent(i, k); if (arm.includes(b)) { const v = sw.getComponent(i, k); cut += v * (1 - keep); sw.setComponent(i, k, v * keep); } }
        if (cut > 0) { const home = y > 1.36 ? clav[x > 0 ? 0 : 1] : chest; for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === home) to = k; if (to < 0) { to = 0; for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) < sw.getComponent(i, to)) to = k; cut += sw.getComponent(i, to); si.setComponent(i, to, home); sw.setComponent(i, to, 0); } sw.setComponent(i, to, sw.getComponent(i, to) + cut); }
      }
      // flatter upper arm: the source model has a ball there
      const arm2 = y > 1.25 ? S(ax, 0.12, 0.24) * (1 - S(ax, 0.33, 0.46)) : 0, yy = p.getY(i);
      p.setXYZ(i, x, 1.425 + (yy - 1.425) * (1 - 0.12 * arm2), -0.035 + (z + 0.035) * (1 - 0.13 * arm2));
    }
  }
}

const JOINT = 0.17;
const SIDE = [['l', -1], ['r', 1]] as const;
/** The library's idle stands in a wide fighter's stance: bring the feet under the hips, as people wait at a kerb. Works on the key frames, once per model. */
export function relaxIdle(clip: THREE.AnimationClip, scene: THREE.Object3D, female: boolean) {
  const track = (b: string, prop: string) => clip.tracks.find((t) => t.name === `${b}.${prop}`), bone = (b: string) => scene.getObjectByName(b)!, saved = new Map<THREE.Object3D, [THREE.Quaternion, THREE.Vector3]>();
  scene.traverse((o) => saved.set(o, [o.quaternion.clone(), o.position.clone()]));
  const pose = () => { for (const t of clip.tracks) { const [b, prop] = t.name.split('.'), o = scene.getObjectByName(b); if (!o) continue; if (prop === 'quaternion') o.quaternion.fromArray(t.values as any, 0); else o.position.fromArray(t.values as any, 0); } scene.updateMatrixWorld(true); };
  const q = new THREE.Quaternion(), w = new THREE.Quaternion(), k = new THREE.Quaternion(), at = (b: string) => bone(b).getWorldPosition(new THREE.Vector3());
  /** turn every key of a bone by a rotation given in the model's frame */
  const turn = (b: string, r: THREE.Quaternion) => { const t = track(b, 'quaternion'); if (!t) return; bone(b).parent!.getWorldQuaternion(w); q.copy(w).invert().multiply(r).multiply(w); const v = t.values; for (let i = 0; i < v.length; i += 4) { k.fromArray(v as any, i).premultiply(q); k.toArray(v as any, i); } };
  pose(); const low = Math.min(at('ball_l').y, at('ball_r').y);
  for (const [s, sx] of SIDE) {
    pose(); const hip = at('thigh_' + s), foot = at('foot_' + s), want = new THREE.Vector3(-sx * (female ? 0.085 : 0.115), foot.y, hip.z + (sx < 0 ? 0.075 : -0.045)), r = new THREE.Quaternion().setFromUnitVectors(foot.sub(hip).normalize(), want.sub(hip).normalize());
    turn('thigh_' + s, r); pose(); turn('foot_' + s, r.clone().invert());
  }
  pose(); const up = low - Math.min(at('ball_l').y, at('ball_r').y), t = track('pelvis', 'position');
  if (t) { const o = new THREE.Vector3(0, up, 0), p0 = bone('pelvis').parent!; o.add(p0.getWorldPosition(new THREE.Vector3())); p0.worldToLocal(o); for (let i = 0; i < t.values.length; i += 3) { t.values[i] += o.x; t.values[i + 1] += o.y; t.values[i + 2] += o.z; } }
  for (const [o, [qq, pp]] of saved) { o.quaternion.copy(qq); o.position.copy(pp); } scene.updateMatrixWorld(true);
}

/** The lower trouser leg in the source model is a single wall turned inside out and baked dark (grey shins): turn normals and faces outwards, lift the baked shade. */
export function turnOutwards(g: THREE.BufferGeometry) {
  const p = g.attributes.position, n = g.attributes.normal, ao = g.attributes.aAO, ix = g.index!, bins = new Map<number, [number, number, number]>(), key = (i: number) => Math.round(p.getY(i) / 0.06) * 2 + (p.getX(i) > 0 ? 1 : 0);
  for (let i = 0; i < p.count; i++) { const k = key(i), b = bins.get(k) ?? [0, 0, 0]; b[0] += p.getX(i); b[1] += p.getZ(i); b[2]++; bins.set(k, b); }
  const turned = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) { const b = bins.get(key(i))!; if ((p.getX(i) - b[0] / b[2]) * n.getX(i) + (p.getZ(i) - b[1] / b[2]) * n.getZ(i) < 0) { turned[i] = 1; n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i)); } ao.setX(i, Math.max(ao.getX(i), 0.88)); }
  for (let t = 0; t < ix.count; t += 3) if (turned[ix.getX(t)] + turned[ix.getX(t + 1)] + turned[ix.getX(t + 2)] > 1) { const k = ix.getX(t + 1); ix.setX(t + 1, ix.getX(t + 2)); ix.setX(t + 2, k); }
}

/** The jacket ends in rags between the legs: gather everything below the hip into one straight hem. */
export function straightHem(g: THREE.BufferGeometry, hem = 0.93) {
  const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) < hem) p.setY(i, hem + (p.getY(i) - hem) * 0.06);
}

/**
 * The clothes were cut out of one body along its triangles, so every collar, sleeve and hem ended in a zigzag that looked torn. Find the open edges of the
 * cloth pieces (corners welded by position over ALL pieces, so neighbours stay closed) and even them out along the edge.
 */
export function smoothRims(all: THREE.BufferGeometry[], cloth: THREE.BufferGeometry[], rounds = 14) {
  const ids = new Map<string, number>(), at: number[] = [], welds = new Map<THREE.BufferGeometry, Int32Array>();
  for (const g of all) {
    const p = g.attributes.position, w = new Int32Array(p.count);
    for (let i = 0; i < p.count; i++) { const k = `${Math.round(p.getX(i) * 4000)},${Math.round(p.getY(i) * 4000)},${Math.round(p.getZ(i) * 4000)}`; let q = ids.get(k); if (q === undefined) { q = ids.size; ids.set(k, q); at.push(p.getX(i), p.getY(i), p.getZ(i)); } w[i] = q; }
    welds.set(g, w);
  }
  const n = ids.size, near = new Map<number, Set<number>>(), link = (a: number, b: number) => { const l = near.get(a); if (l) l.add(b); else near.set(a, new Set([b])); };
  for (const g of cloth) {
    const ix = g.index!, w = welds.get(g)!, edges = new Map<number, number>();
    for (let t = 0; t < ix.count; t += 3) for (let k = 0; k < 3; k++) { const a = w[ix.getX(t + k)], b = w[ix.getX(t + ((k + 1) % 3))]; if (a === b) continue; const e = a < b ? a * n + b : b * n + a; edges.set(e, (edges.get(e) ?? 0) + 1); }
    for (const [e, c] of edges) if (c === 1) { const a = Math.floor(e / n), b = e % n; link(a, b); link(b, a); }
  }
  const rim = [...near].filter(([, l]) => l.size === 2).map(([a, l]) => [a, ...l]), next = new Float32Array(rim.length);
  const axis = rim.map(([a]) => (Math.abs(at[a * 3]) > 0.14 && at[a * 3 + 1] > 1.2 ? 0 : 1)); // along the limb only (arms lie along x in the bind pose): moving inwards would tie the leg off
  for (let r = 0; r < rounds; r++) {
    rim.forEach((l, i) => { const k = axis[i]; let m = 0; for (let j = 1; j < l.length; j++) m += at[l[j] * 3 + k]; next[i] = at[l[0] * 3 + k] * 0.5 + (m / (l.length - 1)) * 0.5; });
    rim.forEach(([a], i) => { at[a * 3 + axis[i]] = next[i]; });
  }
  for (const g of all) { const p = g.attributes.position, w = welds.get(g)!; for (let i = 0; i < p.count; i++) if (near.has(w[i])) p.setXYZ(i, at[w[i] * 3], at[w[i] * 3 + 1], at[w[i] * 3 + 2]); }
}

/** Trousers hung like bells round the thighs: draw them in towards the leg axis, most at the outside of the hip and at the shin. */
export function slimLegs(g: THREE.BufferGeometry, female: boolean) {
  const p = g.attributes.position, S = THREE.MathUtils.smoothstep, cx = female ? 0.1 : 0.108;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), s = Math.sign(x) || 1; if (y > 1.0) continue;
    const k = 1 - 0.16 * (1 - S(y, 0.86, 0.98)) - 0.05 * (1 - S(y, 0.3, 0.6)), c = s * cx * S(Math.abs(x), 0, 0.05);
    p.setXYZ(i, c + (x - c) * k, y, -0.02 + (z + 0.02) * (1 - (1 - k) * 0.7));
  }
}

/** Skin and cloth that meet: the collar stands clear of the neck, the bare leg runs up inside the shorts. */
export function tuckSkin(g: THREE.BufferGeometry, part: 'collar' | 'leg', female: boolean) {
  const p = g.attributes.position, S = THREE.MathUtils.smoothstep, cx = female ? 0.1 : 0.108, neck = female ? 1.53 : 1.565;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), ax = Math.abs(x), s = Math.sign(x) || 1;
    if (part === 'collar') { if (ax > 0.13) continue; const r = Math.hypot(x, z + 0.052) || 1, k = 1 + (0.012 * (1 - S(ax, 0.07, 0.13)) * S(y, neck - 0.13, neck - 0.07)) / r; p.setXYZ(i, x * k, y, -0.052 + (z + 0.052) * k); }
    else { const k = 1 - 0.27 * S(y, 0.48, 0.69); p.setXYZ(i, s * cx + (x - s * cx) * k, y > 0.68 ? Math.min(y + 0.05, neck / 2 - 0.02) : y, -0.025 + (z + 0.025) * k); }
  }
}

/** The shirt's collar stood up like a turtleneck: fold it down to a plain round neck. */
export function crewNeck(g: THREE.BufferGeometry, female: boolean) {
  const p = g.attributes.position, y0 = female ? 1.484 : 1.522; for (let i = 0; i < p.count; i++) { const y = p.getY(i), x = p.getX(i), z = p.getZ(i) + 0.052, r = Math.hypot(x, z); if (y <= y0 || r > 0.17) continue; const f = 1 - THREE.MathUtils.smoothstep(r, 0.09, 0.17), t = f * THREE.MathUtils.smoothstep(y, y0, y0 + 0.04), k = 1 - t * (1 - Math.min(1, (female ? 0.057 : 0.075) / r)); p.setXYZ(i, x * k, y0 + (y - y0) * (1 - 0.65 * f) + (female ? 0.006 : 0.014) * t * THREE.MathUtils.smoothstep(-z / r, -0.2, 0.9), z * k - 0.052); } // higher at the back, as a real one
}

/** A closed jacket's collar reached the chin: fold it to about half in front, higher at the back, so the neck shows. */
export function lowCollar(g: THREE.BufferGeometry, female: boolean) {
  const p = g.attributes.position, S = THREE.MathUtils.smoothstep, y0 = female ? 1.47 : 1.508;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y > y0) p.setY(i, y - (y - y0) * (0.12 + 0.44 * S(p.getZ(i), -0.015, 0.05)) * (1 - S(Math.hypot(p.getX(i), p.getZ(i) + 0.052), 0.115, 0.15))); }
}

/** Trousers are two shells that meet above the knee: give both the same shade and the same joint weights there, and tuck the lower one under, so no line shows and no gap opens. */
export function evenLegs(g: THREE.BufferGeometry, bones: string[], lower: boolean) {
  const p = g.attributes.position, n = g.attributes.normal, ao = g.attributes.aAO, si = g.attributes.skinIndex as THREE.BufferAttribute, sw = g.attributes.skinWeight as THREE.BufferAttribute, S = THREE.MathUtils.smoothstep;
  const id = (b: string) => bones.indexOf(b), T = [id('thigh_l'), id('thigh_r')], C = [id('calf_l'), id('calf_r')], F = [id('foot_l'), id('foot_r')];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), s = x > 0 ? 0 : 1, cx = (x > 0 ? 1 : -1) * 0.105; if (y > 0.86) continue;
    ao.setX(i, THREE.MathUtils.lerp(0.93, ao.getX(i), S(y, 0.76, 0.86)));
    if (y < 0.72) { const r = Math.hypot(x - cx, z + 0.02) || 1; n.setXYZ(i, (x - cx) / r, 0.05, (z + 0.02) / r); }
    if (y < 0.66) { const k = S(y, 0.4, 0.6), f = 0.35 * (1 - S(y, 0.09, 0.2)); si.setXYZW(i, T[s], C[s], F[s], 0); sw.setXYZW(i, k, (1 - k) * (1 - f), (1 - k) * f, 0); }
  }
  if (lower && g.index) { // the ring at the top of the lower shell (it has its own vertices) goes up inside the upper one
    const ix = g.index, used = new Set<number>(); for (let t = 0; t < ix.count; t += 3) { const a = [ix.getX(t), ix.getX(t + 1), ix.getX(t + 2)]; if (a.some((q) => p.getY(q) < 0.52) && a.some((q) => p.getY(q) > 0.535)) a.forEach((q) => { if (p.getY(q) > 0.535) used.add(q); }); }
    for (const i of used) { const x = p.getX(i), cx = (x > 0 ? 1 : -1) * 0.105; p.setXYZ(i, cx + (x - cx) * 0.965, p.getY(i) + 0.035, -0.02 + (p.getZ(i) + 0.02) * 0.965); }
  }
}

/** The end of the neck flared out into a collar of its own: keep it a column down to the shirt. */
export function slimNeck(g: THREE.BufferGeometry, female: boolean) {
  const p = g.attributes.position, y1 = female ? 1.52 : 1.565, R = female ? 0.056 : 0.066; for (let i = 0; i < p.count; i++) { const y = p.getY(i), x = p.getX(i), z = p.getZ(i) + 0.05, r = Math.hypot(x, z); if (y < y1 + 0.03 && y > 1.4 && Math.abs(x) > R * 0.96 && r < 0.14) p.setX(i, Math.sign(x) * R * 0.96); if (y > y1 || y < 1.4 || r > 0.14 || r <= R) continue; const k = R / r; p.setXYZ(i, x * k, y, z * k - 0.05); }
}

const LEGS = /^(root|pelvis|thigh|calf|foot|ball)/;
/** Crouched legs under the upper body of the pistol stance: the lowest spine bone takes up the crouch's forward lean, so the gun stays level. */
export function armedCrouch(name: string, legs: THREE.AnimationClip, aim: THREE.AnimationClip): THREE.AnimationClip {
  const at = (c: THREE.AnimationClip, bone: string, f: number, out: THREE.Quaternion) => {
    const t = c.tracks.find((q) => q.name === bone + '.quaternion'); if (!t) return out.identity();
    const n = t.times.length, x = f * c.duration; let i = 0; while (i < n - 2 && t.times[i + 1] <= x) i++;
    if (n < 2) return out.fromArray(t.values as unknown as number[], 0);
    const a = Math.min(1, Math.max(0, (x - t.times[i]) / Math.max(1e-6, t.times[i + 1] - t.times[i])));
    return out.fromArray(t.values as unknown as number[], i * 4).slerp(_qb.fromArray(t.values as unknown as number[], (i + 1) * 4), a);
  };
  // The difference between the crouched hips and the standing chest is shared by hips, lower and middle back: all of it in one joint pushes the belly out.
  const N = 16, times = new Float32Array(N + 1), Q = () => new THREE.Quaternion(), hip = Q(), chest = Q(), a = Q(), b = Q(), r = Q(), inv = Q(), out: Record<string, Float32Array> = {};
  for (const k of ['pelvis', 'spine_01', 'spine_02', 'thigh_l', 'thigh_r']) out[k] = new Float32Array((N + 1) * 4);
  const put = (k: string, i: number, q: THREE.Quaternion) => { const o = out[k]; if (i && q.x * o[i * 4 - 4] + q.y * o[i * 4 - 3] + q.z * o[i * 4 - 2] + q.w * o[i * 4 - 1] < 0) q.set(-q.x, -q.y, -q.z, -q.w); q.toArray(o, i * 4); };
  for (let i = 0; i <= N; i++) {
    const f = i / N; times[i] = f * legs.duration;
    at(legs, 'root', f, r); inv.copy(r).invert();
    chest.copy(inv).multiply(at(aim, 'root', f, b)).multiply(at(aim, 'pelvis', f, a)); hip.copy(at(legs, 'pelvis', f, a)).slerp(chest, 0.55); put('pelvis', i, hip);
    chest.multiply(at(aim, 'spine_01', f, b));                                  // the standing chest, seen from the root
    inv.copy(hip).invert();
    for (const t of ['thigh_l', 'thigh_r']) { b.copy(inv).multiply(at(legs, 'pelvis', f, a)).multiply(at(legs, t, f, r)); put(t, i, b); } // legs stay where they were
    a.copy(inv).multiply(chest).slerp(at(aim, 'spine_01', f, b), 0.45); put('spine_01', i, a);
    b.copy(hip).multiply(a).invert().multiply(chest).multiply(at(aim, 'spine_02', f, r)); put('spine_02', i, b);
  }
  const upper = aim.tracks.filter((t) => !LEGS.test(t.name) && !/^spine_0[12]\.quat/.test(t.name)).map((t) => { const k = t.clone(); k.scale(legs.duration / aim.duration); return k; });
  return new THREE.AnimationClip(name, legs.duration, [...legs.tracks.filter((t) => LEGS.test(t.name) && !out[t.name.replace('.quaternion', '')]).map((t) => t.clone()),
    ...Object.keys(out).map((k) => new THREE.QuaternionKeyframeTrack(k + '.quaternion', times as unknown as number[], out[k] as unknown as number[])), ...upper]);
}
const _qb = new THREE.Quaternion();
