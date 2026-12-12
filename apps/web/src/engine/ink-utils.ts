import { getStroke } from 'perfect-freehand';

export type NormalizedPoint = [number, number, number]; // x (0..1), y (0..1), pressure

export function getSvgPathFromStroke(points: number[][], closed = true): string {
  const len = points.length;
  if (len < 4) return '';

  const startMx = (points[0][0] + points[1][0]) / 2;
  const startMy = (points[0][1] + points[1][1]) / 2;
  let result = `M${points[0][0].toFixed(2)},${points[0][1].toFixed(2)} Q${points[0][0].toFixed(
    2
  )},${points[0][1].toFixed(2)} ${startMx.toFixed(2)},${startMy.toFixed(2)}`;

  for (let i = 1; i < len; i++) {
    const a = points[i];
    const b = points[(i + 1) % len];
    if (!closed && i === len - 1) {
      result += ` L${a[0].toFixed(2)},${a[1].toFixed(2)}`;
    } else {
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      result += ` Q${a[0].toFixed(2)},${a[1].toFixed(2)} ${mx.toFixed(2)},${my.toFixed(2)}`;
    }
  }
  if (closed) result += ' Z';
  return result;
}

export function renderNormalizedStrokeToCanvas(
  ctx: CanvasRenderingContext2D,
  points: NormalizedPoint[],
  width: number,
  height: number,
  color: string,
  size: number,
  isHighlighter = false
) {
  if (points.length === 0) return;
  const pixelPoints = points.map(([nx, ny, p]) => [nx * width, ny * height, p]);
  const outline = getStroke(pixelPoints, {
    size: isHighlighter ? size * 3 : size,
    thinning: isHighlighter ? 0 : 0.45,
    smoothing: 0.5,
    streamline: 0.5,
  });
  const pathStr = getSvgPathFromStroke(outline);
  if (!pathStr) return;

  ctx.save();
  ctx.globalAlpha = isHighlighter ? 0.32 : 1;
  ctx.fillStyle = color;
  ctx.fill(new Path2D(pathStr));
  ctx.restore();
}
