/**
 * Readable shop fascia signs + bus-shelter posters: one canvas atlas (2048 x 1536). Rows 0-11 = 48 sign cells of
 * 512 x 96 (4 per row) grouped by shop type, matching the facade shader's window interiors (FacadeShop h1 ranges):
 * rows 0-2 clothing (h1 < 0.3), 3-5 food / cafe (< 0.55), 6-8 retail (< 0.8), 9-11 offices / services.
 * Row block at y 1152: 8 posters of 256 x 384 (bus shelters). All names / brands are original HAVOC BAY IP.
 */
import * as THREE from 'three';
import { canvasTex } from './Materials';

export const SHOP_NAMES: [string, string][][] = [
  [['Marlow & Finch', 'TAILORS'], ['Velvet Lane', 'BOUTIQUE'], ['Harbor Denim Co.', 'JEANS \u00b7 WORKWEAR'], ['Saltwater', 'OUTFITTERS'], ['Linen & Lace', 'BRIDAL'], ['Cobalt', 'FASHION HOUSE'],
    ['Sandpiper Shoes', 'FOOTWEAR'], ['Juniper Vintage', 'PRE-LOVED'], ['North Pier', 'APPAREL'], ['The Gilded Hanger', 'MENSWEAR'], ['Dockside', 'WORKWEAR'], ['Mira Hats', 'MILLINERY']],
  [['Koi Noodle Bar', 'RAMEN \u00b7 UDON'], ['Bayside Bakery', 'FRESH DAILY'], ["Mama Rosa's", 'PIZZERIA'], ['Tidewater Coffee', 'ROASTERS'], ['Ember Grill', 'STEAK \u00b7 BBQ'], ['Little Saigon', 'PHO'],
    ['Golden Dumpling', 'DIM SUM'], ['Seagrass Sushi', 'OMAKASE'], ['Crumb & Kettle', 'TEA ROOM'], ['Taco Faro', 'TAQUERIA'], ['Brick Lane Bagels', 'DELI'], ['Sunset Gelato', 'ARTISAN ICE CREAM']],
  [['Volt Electronics', 'PHONES \u00b7 TV \u00b7 AUDIO'], ['Bayside Books', 'NEW & USED'], ['Corner Mart', 'GROCERY'], ['Pixel Pawn', 'BUY \u00b7 SELL \u00b7 LOAN'], ['Bloom', 'FLORIST'], ['Anchor Hardware', 'TOOLS \u00b7 PAINT'],
    ['Neon Records', 'VINYL'], ['Gull Pharmacy', 'OPEN LATE'], ['Tackle & Bait', 'FISHING'], ['Lucky Liquor', 'WINE \u00b7 SPIRITS'], ['Spin Cycle', 'BIKES'], ['Toy Harbor', 'GAMES \u00b7 TOYS']],
  [['Crown Heights', 'REALTY'], ['Bay Mutual', 'INSURANCE'], ['Harbor Dental', 'FAMILY CARE'], ['Quill & Moss', 'ATTORNEYS AT LAW'], ['Palm Travel', 'HOLIDAYS'], ['Swift Print', 'COPY \u00b7 SIGNS'],
    ['Clearview', 'OPTICIANS'], ['Ledger Tax Co.', 'ACCOUNTANTS'], ['Tidal Fitness', 'GYM \u00b7 24H'], ['Mercer & Hale', 'ARCHITECTS'], ['Coastline', 'CREDIT UNION'], ['Studio Nine', 'HAIR SALON']],
];
// per type: [background, text, accent] palettes and fonts
const PAL: [string, string, string][][] = [
  [['#1a1a1a', '#f2ece0', '#c8a860'], ['#f4efe6', '#1f2a44', '#8a2a2a'], ['#2a3f5a', '#ffffff', '#e8c070'], ['#5a2a2a', '#f8e8d0', '#d8b048']],
  [['#c8262c', '#ffffff', '#ffd84a'], ['#f6e7c8', '#5a2a14', '#c8262c'], ['#1f4a3a', '#f4f0e0', '#e8a23a'], ['#2a1a12', '#f2c890', '#e8603a']],
  [['#0d3a5a', '#ffffff', '#4ad8ff'], ['#f2f2ee', '#1a1a1a', '#e8603a'], ['#1a7a3a', '#ffffff', '#f2e04a'], ['#e8a23a', '#1a1a1a', '#ffffff']],
  [['#ffffff', '#1f3a5a', '#7a9ab8'], ['#2a2c30', '#e8e4dc', '#9ab0c0'], ['#e8eef2', '#2a4a6a', '#4a8ab0'], ['#1f2a44', '#ffffff', '#d8b048']],
];
const FONTS = ['italic 600 {S}px Georgia, "Times New Roman", serif', 'bold {S}px "Trebuchet MS", "Arial Rounded MT Bold", Arial, sans-serif',
  '900 {S}px "Arial Black", Impact, Arial, sans-serif', '600 {S}px Verdana, Tahoma, Arial, sans-serif'];

const POSTERS: [string, string, string, string, string][] = [ // headline, sub, bg top, bg bottom, text
  ['FIZZ BAY', 'TASTE THE TIDE', '#1aa89a', '#0a4a5a', '#ffffff'], ['VOLT RUSH', 'ZERO SLEEP. ALL GO.', '#141414', '#3a3a10', '#e8ff2a'],
  ['KRAKEN KOLA', 'UNLEASH THE DEEP', '#c8262c', '#3a0a0a', '#ffffff'], ['BAY MUTUAL', 'WE COVER THE CHAOS', '#e8eef2', '#7a9ab8', '#1f3a5a'],
  ['KOI NOODLE BAR', 'SLURP RESPONSIBLY', '#f2c230', '#c8262c', '#1a1a1a'], ['SUNSET GELATO', '24 FLAVOURS OF SUMMER', '#ff9ac8', '#ffd08a', '#5a2a4a'],
  ['CLUB MAREA', 'FRIDAYS \u00b7 ISLA FORTUNA', '#3a0a5a', '#0a0a1a', '#36d8ff'], ['HOTEL FORTUNA', 'YOUR ISLAND ESCAPE', '#7ac0e8', '#f2e0b0', '#1f3a5a'],
];

function fit(g: CanvasRenderingContext2D, font: string, t: string, max: number, px: number) {
  let s = px; g.font = font.replace('{S}', String(s));
  while (g.measureText(t).width > max && s > 12) { s -= 2; g.font = font.replace('{S}', String(s)); }
}

let _tex: THREE.CanvasTexture | null = null;
export function shopNameAtlas(): THREE.CanvasTexture {
  if (_tex) return _tex;
  _tex = canvasTex(2048, 1536, (g) => {
    g.textAlign = 'center'; g.textBaseline = 'middle';
    SHOP_NAMES.forEach((list, cat) => list.forEach(([name, sub], i) => {
      const idx = cat * 12 + i, x = (idx % 4) * 512, y = Math.floor(idx / 4) * 96;
      const [bg, fg, ac] = PAL[cat][i % 4];
      g.fillStyle = bg; g.fillRect(x, y, 512, 96);
      g.fillStyle = ac; g.fillRect(x + 40, y + 84, 432, 3);
      g.fillStyle = fg; fit(g, FONTS[cat], name, 440, 50); g.fillText(name, x + 256, y + 38);
      g.fillStyle = ac; fit(g, '600 {S}px Arial, sans-serif', sub, 400, 17); g.fillText(sub, x + 256, y + 72);
    }));
    POSTERS.forEach(([h, sub, c0, c1, tc], i) => {
      const x = i * 256, y = 1152;
      const gr = g.createLinearGradient(x, y, x, y + 384); gr.addColorStop(0, c0); gr.addColorStop(1, c1);
      g.fillStyle = gr; g.fillRect(x, y, 256, 384);
      g.globalAlpha = 0.25; g.fillStyle = tc; g.beginPath(); g.arc(x + 128, y + 170, 86, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
      g.fillStyle = tc; g.beginPath(); g.arc(x + 128, y + 170, 46, 0, Math.PI * 2); g.fill();
      g.fillStyle = c1; g.fillRect(x + 108, y + 140, 40, 60);
      g.fillStyle = tc; fit(g, '900 {S}px "Arial Black", Impact, Arial, sans-serif', h, 230, 40); g.fillText(h, x + 128, y + 60);
      fit(g, 'bold {S}px Arial, sans-serif', sub, 230, 20); g.fillText(sub, x + 128, y + 300);
      g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(x + 12, y + 340, 232, 2);
      g.font = '14px Arial'; g.fillText('HAVOC BAY', x + 128, y + 362);
    });
  });
  return _tex;
}
