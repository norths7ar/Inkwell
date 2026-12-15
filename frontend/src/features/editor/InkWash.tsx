import { useLayoutEffect, useRef } from "react";
const sheets = new Map<boolean, HTMLCanvasElement>();
export function InkWash({ portrait }: { portrait: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    let source = sheets.get(portrait);
    if (!source) {
      source = document.createElement("canvas");
      (portrait ? plum : paint)(source);
      sheets.set(portrait, source);
    }
    ctx.clearRect(0, 0, 1400, 500);
    ctx.drawImage(source, 0, 0);
  }, [portrait]);
  return <canvas ref={ref} width={1400} height={500} className="ink-wash" aria-hidden="true" />;
}
// Ink washes built up from irregular ridges and dry brush speckles.
function paint(canvas: HTMLCanvasElement) {
  let seed = 413;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const c = canvas.getContext("2d")!;
  canvas.width = 1400;
  canvas.height = 500;
  c.clearRect(0, 0, 1400, 500);
  c.fillStyle = "#c26c4caa";
  c.beginPath();
  c.arc(831, 197, 44, 0, 7);
  c.fill();
  for (let i = 0; i < 6; i++) {
    let noise = 0;
    for (let x = 0; x < 1400; x++) {
      noise = noise * 0.985 + (rand() - 0.5) * 5;
      const y =
        380 -
        x * 0.17 +
        40 * i +
        Math.sin(x / 87 + i * 3) * 50 +
        Math.sin(x / 27 + i) * 13 +
        noise +
        Math.sin(x / 11) * 4 -
        (i === 2 ? 95 * Math.exp(-(((x - 1130) / 95) ** 2)) : 0);
      const wash = c.createLinearGradient(0, y, 0, y + 160);
      wash.addColorStop(0, "rgba(43,75,86," + (0.14 + i * 0.065 + rand() * 0.05) + ")");
      wash.addColorStop(1, "rgba(90,113,116,0)");
      c.fillStyle = wash;
      c.fillRect(x, y, 1, 175);
      c.fillStyle = "rgba(42,67,78,.2)";
      for (let k = 0; k < 9; k++) c.fillRect(x, y + rand() ** 3 * 92 - 4, rand() * 4, rand() * 4);
      if (i >= 3 && rand() < 0.038) {
        const h = rand() * 42 + 9;
        c.fillStyle = "#29455666";
        c.fillRect(x, y - h, 1, h);
        for (let j = 0; j < 36; j++)
          c.fillRect(x + (rand() - 0.5) * j * 0.38, y - h + (j * h) / 34, rand() * 5, 3);
      }
    }
  }
  c.strokeStyle = "#344653";
  c.lineWidth = 2.6;
  for (const [x, y, s] of [
    [485, 205, 1],
    [555, 165, 0.74],
    [600, 189, 0.52],
    [646, 146, 0.43],
    [458, 237, 0.48],
  ] as const) {
    c.beginPath();
    c.moveTo(x - 17 * s, y - 7 * s);
    c.quadraticCurveTo(x - 6 * s, y - 8 * s, x, y);
    c.quadraticCurveTo(x + 4 * s, y - 10 * s, x + 16 * s, y - 13 * s);
    c.stroke();
  }
}

function plum(el: HTMLCanvasElement) {
  paint(el);
  const c = el.getContext("2d")!;
  c.fillStyle = "rgba(255,254,249,.72)";
  c.fillRect(0, 0, 1400, 500);
  let seed = 12;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  function flower(x: number, y: number, r: number) {
    for (let j = 0; j < 5; j++) {
      c.fillStyle = random() < 0.4 ? "#bd453599" : "#a62d2388";
      c.beginPath();
      c.arc(x + Math.cos(j * 1.257) * r * 0.58, y + Math.sin(j * 1.257) * r * 0.58, r * 0.53, 0, 7);
      c.fill();
    }
    c.fillStyle = "#ffdb96";
    c.fillRect(x - 2, y - 2, 5, 5);
  }
  function branch(x: number, y: number, a: number, len: number, w: number, depth: number) {
    for (let i = 0; i < 6; i++) {
      const dir = a + (random() - 0.5) * 0.65;
      const X = x + (Math.cos(dir) * len) / 6,
        Y = y + (Math.sin(dir) * len) / 6;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(X, Y);
      c.strokeStyle = random() < 0.3 ? "#344047ae" : "#24313adc";
      c.lineCap = "round";
      c.lineWidth = w * (1 - i * 0.135);
      c.stroke();
      if (depth && i % 2 === 0)
        branch(
          X,
          Y,
          a + (random() * 0.68 + 0.4) * (i === 2 ? 1 : -1),
          len * (0.42 + random() * 0.15),
          w * 0.39,
          depth - 1,
        );
      if (depth === 0 && random() > 0.63) flower(x + random() * 18 - 9, y - 10, 5 + random() * 13);
      x = X;
      y = Y;
    }
  }
  branch(1430, 225, 3.3, 648, 29, 3);
  branch(1390, 200, 2.8, 360, 12, 2);
}
