/**
 * OceanLook - the open sea on desktop: the colour and normal chunks that Ocean.ts puts into its shader in place of its own two.
 * Phones, lakes, the canal and fountains keep the chunks in Ocean.ts. Same inputs and outputs (ocD, ocSD, ocWall, ocDist, ocFoamV, ocWR,
 * ocNW, ocVD), plus ocSpk = how much of the sun's glitter a pixel shows.
 *  - depth colour in four steps: sand (the real seabed shows through), turquoise, blue, deep blue;
 *  - one soft foam edge that runs up and back, and a faint second line where the swell breaks; noise is only computed where there is foam;
 *  - sparkling path towards the sun; quieter ripples and softer lights at night.
 */
export const SEA_COLOR = /* glsl */ `
  {
    vec2 p = vOcW.xz;
    ocDist = length(vOcW - cameraPosition);
    vec3 dd = ocDepth3(p);
    float d = dd.x;
    ocD = d; ocSD = dd.y; ocWall = dd.z;
    vec3 c = mix(vec3(0.085, 0.4, 0.39), vec3(0.018, 0.2, 0.26), smoothstep(0.8, 3.6, d));
    c = mix(c, vec3(0.009, 0.085, 0.16), smoothstep(3.0, 9.0, d));
    c = mix(c, vec3(0.006, 0.04, 0.095), smoothstep(8.0, 22.0, d));
    float crest = clamp(vOcH / max(uSeaAmp * 0.6, 0.05), 0.0, 1.0);
    c += vec3(0.015, 0.09, 0.08) * crest * smoothstep(2.0, 10.0, d);
    c *= 1.0 - 0.45 * clamp(uSeaFoam, 0.0, 1.0);
    float slick = ocNoise(p * 0.0021 + 3.7) * 0.6 + ocNoise(p * 0.0063 - uTime * 0.004) * 0.4;
    ocFoamV = 0.0;
    if (ocSD < 12.0 || uSeaFoam > 0.01) {
      float farK = smoothstep(50.0, 220.0, ocDist); // far away the grain is smaller than a pixel: use its mean, no white specks
      float n1 = mix(ocNoise(p * 0.55 + uTime * vec2(0.13, 0.08)), 0.5, farK), n2 = ocNoise(p * 0.11 - uTime * vec2(0.03, 0.05));
      float lace = mix(ocNoise(p * 1.9 + uTime * 0.3), 0.5, farK);
      float sd = ocSD + (n1 - 0.5) * 0.7;
      float wash = 1.0 + 0.8 * sin(uTime * 0.55 + n2 * 6.0);               // 0.2..1.8 m out
      float edge = smoothstep(wash - 0.5, wash, sd) * (1.0 - smoothstep(wash, wash + 2.4, sd)); // crisp to the sand, fading out to sea
      float film = (1.0 - smoothstep(0.0, wash, sd)) * 0.22;              // thin wet film the wave leaves behind
      float brk = 5.5 + 1.5 * sin(uTime * 0.4 + n2 * 9.0);
      float second = (1.0 - smoothstep(0.0, 1.3, abs(sd - brk))) * 0.3 * smoothstep(0.35, 0.7, n2);
      float shore = max(max(edge * (0.45 + 0.5 * n1), film), second) * (1.0 - 0.7 * ocWall);
      float caps = smoothstep(0.6, 0.95, crest * 0.75 + (n1 * n2 - 0.2) * 0.9) * uSeaFoam * smoothstep(2.0, 8.0, d);
      ocFoamV = clamp(shore + caps, 0.0, 1.0) * (0.55 + 0.45 * lace) * (1.0 - smoothstep(600.0, 1500.0, ocDist) * 0.7);
    }
    c *= mix(1.0, 0.3, uOcDark);
    c = mix(c, vec3(0.85, 0.89, 0.92) * mix(1.0, 0.3, uOcDark), ocFoamV);
    ocWR = mix(0.05, 0.17, smoothstep(25.0, 1800.0, ocDist)) * (0.8 + 0.4 * slick) + 0.05 * uOcDark; // lights smear softly at night
    ocWR = mix(ocWR, 0.7, ocFoamV);
    diffuseColor.rgb = c;
  }
`;

/** [text in Ocean.ts's normal chunk, text for the open sea] */
const SWAPS: [string, string][] = [
  ['m.xy * 0.16 * fm + m2.xy * 0.08) * rough;', `m.xy * 0.11 * fm + m2.xy * 0.035) * rough * (1.0 - 0.35 * uOcDark);
    ocSpk = mix(1.0, 0.45 + 2.4 * smoothstep(0.12, 0.42, a.x * 0.7 + b.y * 0.6), fb * uOcDay);`],
];
export function seaNormal(chunk: string): string {
  for (const [a, b] of SWAPS) { if (!chunk.includes(a)) console.error('[OceanLook] normal chunk changed'); chunk = chunk.replace(a, b); }
  return chunk;
}
