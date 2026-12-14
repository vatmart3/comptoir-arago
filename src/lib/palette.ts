/**
 * Couleurs d'un logo, calculées dans le navigateur (canvas) : pour proposer
 * la palette du club quand on ajoute son logo.
 */
export interface Palette { primary: string; secondary: string; accent: string; swatches: string[] }

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

function hsl(r: number, g: number, b: number) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}
function lum(c: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

export async function paletteFromImage(file: Blob): Promise<Palette | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url;
    });
    const N = 72;
    const canvas = document.createElement('canvas');
    canvas.width = N; canvas.height = N;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, N, N);
    const { data } = ctx.getImageData(0, 0, N, N);

    // regroupement par cases de couleur (4 bits par canal)
    const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200) continue;                       // transparence
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const x = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      x.n++; x.r += r; x.g += g; x.b += b;
      bins.set(key, x);
    }
    const colors = [...bins.values()].map((x) => {
      const [r, g, b] = [x.r / x.n, x.g / x.n, x.b / x.n];
      return { n: x.n, hex: hex(r, g, b), ...hsl(r, g, b) };
    }).sort((a, b) => b.n - a.n);
    if (!colors.length) return null;

    // couleurs franches (ni blanc, ni noir, ni gris), en évitant les quasi-doublons de teinte
    const vivid: typeof colors = [];
    for (const c of colors) {
      if (c.s < 0.25 || c.l < 0.12 || c.l > 0.9) continue;
      if (vivid.some((v) => Math.min(Math.abs(v.h - c.h), 360 - Math.abs(v.h - c.h)) < 25)) continue;
      vivid.push(c);
      if (vivid.length === 4) break;
    }
    const primary = vivid[0]?.hex ?? colors[0].hex;
    const accent = vivid[1]?.hex ?? (contrast(primary, '#FFC824') > 1.6 ? '#FFC824' : '#FFFFFF');
    const secondary = contrast(primary, '#FFFFFF') >= contrast(primary, '#0C1B33') ? '#FFFFFF' : '#0C1B33';
    return { primary, secondary, accent, swatches: vivid.map((v) => v.hex) };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
