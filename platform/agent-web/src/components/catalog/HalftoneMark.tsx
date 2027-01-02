"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getClientUiTheme, UI_THEME_EVENT } from "@/lib/ui-theme";

function subscribeUiTheme(onChange: () => void) {
  window.addEventListener(UI_THEME_EVENT, onChange);
  return () => window.removeEventListener(UI_THEME_EVENT, onChange);
}

const STEP = 7;

// Слитный знак «.md» в своих координатах: x от 0 до 288, y от 52 до 200.
const MARK_PATH =
  "M69 200V100M69 146a33 33 0 0 1 66 0V200M135 146a33 33 0 0 1 66 0V200M201 150a37 37 0 1 0 74 0a37 37 0 1 0 -74 0M275 52V200";

// Поведение точек при касании.
const RADIUS = 74; // зона действия указателя, px
const BURST_FORCE = 24; // сила взрыва по клику или тапу
const BURST_REACH = 460; // на этом расстоянии от клика взрыв слабеет до минимума, px
const BURST_HOLD = 380; // сколько точки летят свободно, прежде чем вернуться, мс
const MAX_SPEED = 42; // предел скорости, чтобы частые клики не уносили точки навсегда
const SPRING = 0.035; // как быстро точка тянется домой
const DAMPING = 0.86; // затухание скорости

/** Псевдослучайное число 0..1 от координат: рисунок одинаков при каждой загрузке. */
function noise(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

/** Знак «.md» maydi, набранный точками, как акцентная графика на входе в каталог. */
export default function HalftoneMark() {
  const ref = useRef<HTMLCanvasElement>(null);

  // Размер холста меняется на брейкпоинтах и при повороте: тогда точки строятся заново.
  const [size, setSize] = useState("");
  const theme = useSyncExternalStore(subscribeUiTheme, getClientUiTheme, () => "light");
  // появление проигрывается один раз, при перестроении точки сразу на месте
  const shown = useRef(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const column = canvas.parentElement ?? canvas;
    // знак стоит по колонке, поэтому следим и за холстом, и за ней
    const observer = new ResizeObserver(() =>
      setSize(`${canvas.clientWidth}x${canvas.clientHeight}:${column.clientWidth}x${column.clientHeight}`),
    );
    observer.observe(canvas);
    observer.observe(column);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    const shape = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!size || !canvas || !ctx || !shape) return;

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;

    // Холст растянут на всю ширину экрана, чтобы разлёт не обрезался посреди него.
    // Сам знак (500×257 при scale = 1) стоит у правого края колонки первого экрана.
    const column = (canvas.parentElement ?? canvas).getBoundingClientRect();
    const box = canvas.getBoundingClientRect();
    // те же брейкпоинты, что в catalog.css: по ширине окна, а не колонки
    const phone = window.matchMedia("(max-width: 599px)").matches;
    const narrow = window.matchMedia("(max-width: 1099px)").matches;
    const scale = phone ? 0.72 : 1;
    const inset = phone ? 15 : narrow ? 10 : 0;
    const k = (500 / 288) * scale;
    const markRight = column.right - box.left - inset;
    const centerX = markRight - 250 * scale;
    const centerY = column.top - box.top + column.height / 2;
    const offsetX = markRight - 288 * k;
    const offsetY = centerY - (148 * k) / 2 - 52 * k;

    shape.canvas.width = width;
    shape.canvas.height = height;
    shape.save();
    shape.translate(offsetX, offsetY);
    shape.scale(k, k);
    shape.fillStyle = "#fff";
    shape.strokeStyle = "#fff";
    shape.lineWidth = 26;
    shape.lineJoin = "round";
    shape.beginPath();
    shape.arc(17, 183, 17, 0, Math.PI * 2);
    shape.fill();
    shape.stroke(new Path2D(MARK_PATH));
    shape.restore();

    const alpha = shape.getImageData(0, 0, width, height).data;
    const dotZoneRight = offsetX + 40 * k;

    type Dot = {
      x: number; y: number; r: number; color: string; delay: number;
      dx: number; dy: number; vx: number; vy: number;
    };
    const dots: Dot[] = [];
    const add = (x: number, y: number, r: number, color: string, delay: number) =>
      dots.push({ x, y, r, color, delay, dx: 0, dy: 0, vx: 0, vy: 0 });
    const fadeBottom = offsetY + 200 * k + 30;
    const isLight = theme === "light";
    const accentDot = isLight ? "#d96b27" : "#ffb886";
    const grayDotA = isLight ? "#6b6b70" : "#8d8c8b";
    const grayDotB = isLight ? "#8f8f94" : "#767575";

    for (let y = STEP; y < height; y += STEP) {
      for (let x = STEP; x < width; x += STEP) {
        const n = noise(x, y);
        const light = Math.min(1, Math.max(0, (x - centerX) / (640 * scale) + 0.5));
        const fade = Math.min(1, (fadeBottom - y) / 90);
        if (alpha[(y * width + x) * 4 + 3] > 128) {
          const isLeadDot = x <= dotZoneRight;
          add(
            x, y,
            (1.3 + n * 0.9 + light * 0.8) * (0.4 + 0.6 * fade),
            isLeadDot
              ? (noise(y, x) < 0.72 ? accentDot : grayDotA)
              : (noise(y, x) < 0.2 + light * 0.4 ? accentDot : n > 0.5 ? grayDotA : grayDotB),
            light * 0.55 + n * 0.2,
          );
        }
      }
    }

    const draw = (time: number) => {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const d of dots) {
        const t = Math.min(1, Math.max(0, (time - d.delay) / 0.45));
        if (t === 0) continue;
        ctx.fillStyle = d.color;
        ctx.beginPath();
        ctx.arc(d.x + d.dx, d.y + d.dy, d.r * (1 - (1 - t) ** 3), 0, Math.PI * 2);
        ctx.fill();
      }
    };

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw(2);
      return;
    }

    let frame = 0;
    let start = 0;
    let pointer: { x: number; y: number } | null = null;

    /** Толкает точки от центра (cx, cy): чем ближе, тем сильнее. */
    const push = (cx: number, cy: number, radius: number, force: number) => {
      for (const d of dots) {
        const ox = d.x + d.dx - cx;
        const oy = d.y + d.dy - cy;
        const dist = Math.hypot(ox, oy);
        if (dist >= radius) continue;
        const angle = dist > 0.5 ? Math.atan2(oy, ox) : noise(d.y, d.x) * Math.PI * 2;
        const power = (1 - dist / radius) * force * (0.55 + noise(d.x, d.y) * 0.9);
        d.vx += Math.cos(angle) * power;
        d.vy += Math.sin(angle) * power;
      }
    };

    let holdUntil = 0;

    /** Взрыв: разлетается весь знак, сильнее всего рядом с местом клика. */
    const explode = (cx: number, cy: number) => {
      for (const d of dots) {
        const ox = d.x + d.dx - cx;
        const oy = d.y + d.dy - cy;
        const dist = Math.hypot(ox, oy);
        const angle = Math.atan2(oy, ox) + (noise(d.y, d.x) - 0.5) * 1.3;
        const power =
          BURST_FORCE * (0.35 + 0.65 * Math.max(0, 1 - dist / BURST_REACH)) * (0.45 + noise(d.x, d.y) * 1.1);
        d.vx += Math.cos(angle) * power;
        d.vy += Math.sin(angle) * power;
        const speed = Math.hypot(d.vx, d.vy);
        if (speed > MAX_SPEED) {
          d.vx *= MAX_SPEED / speed;
          d.vy *= MAX_SPEED / speed;
        }
      }
      holdUntil = performance.now() + BURST_HOLD;
    };

    const tick = (now: number) => {
      start ||= shown.current ? now - 2000 : now;
      if (now - start >= 1300) shown.current = true;
      const time = (now - start) / 1000;
      if (pointer) push(pointer.x, pointer.y, RADIUS, 2.4);
      let moving = false;
      for (const d of dots) {
        // сразу после взрыва пружина почти отпущена: точки успевают разлететься
        const spring = now < holdUntil ? 0.002 : SPRING;
        const damping = now < holdUntil ? 0.92 : DAMPING;
        d.vx = (d.vx - d.dx * spring) * damping;
        d.vy = (d.vy - d.dy * spring) * damping;
        d.dx += d.vx;
        d.dy += d.vy;
        if (Math.abs(d.dx) + Math.abs(d.dy) + Math.abs(d.vx) + Math.abs(d.vy) > 0.05) moving = true;
        else d.dx = d.dy = d.vx = d.vy = 0;
      }
      draw(time);
      canvas.toggleAttribute("data-active", moving);
      // Кадры идут только пока есть что двигать.
      frame = moving || pointer || time < 1.3 ? requestAnimationFrame(tick) : 0;
    };
    const wake = () => {
      frame ||= requestAnimationFrame(tick);
    };

    // Холст лежит под текстом, поэтому указатель слушаем на всём первом экране.
    const zone = canvas.closest<HTMLElement>(".mcat-hero") ?? canvas;
    const locate = (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const burst = (event: PointerEvent) => {
      // нажатие на кнопку или ссылку знак не взрывает
      if ((event.target as Element).closest("a, button")) return;
      const at = locate(event);
      explode(at.x, at.y);
      wake();
    };
    // Палец, который прокручивает страницу, точки не трогает: для касания
    // взрыв только по тапу (нажали и отпустили на месте).
    let touchStart: { x: number; y: number } | null = null;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointer = locate(event);
      wake();
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") touchStart = { x: event.clientX, y: event.clientY };
      else burst(event);
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !touchStart) return;
      const moved = Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y);
      touchStart = null;
      if (moved < 10) burst(event);
    };
    const release = () => {
      pointer = null;
      touchStart = null;
    };
    const onLeave = () => {
      pointer = null;
    };
    zone.addEventListener("pointermove", onMove);
    zone.addEventListener("pointerdown", onDown);
    zone.addEventListener("pointerup", onUp);
    zone.addEventListener("pointerleave", onLeave);
    zone.addEventListener("pointercancel", release);

    wake();
    return () => {
      cancelAnimationFrame(frame);
      zone.removeEventListener("pointermove", onMove);
      zone.removeEventListener("pointerdown", onDown);
      zone.removeEventListener("pointerup", onUp);
      zone.removeEventListener("pointerleave", onLeave);
      zone.removeEventListener("pointercancel", release);
    };
  }, [size, theme]);

  return <canvas ref={ref} className="mcat-halftone" aria-hidden="true" />;
}
