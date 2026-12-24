'use client';

import { useEffect, useRef } from 'react';

const PARTICLE_COUNT = 50;
const SPRITE_SIZE = 72;
const FULL_TURN = Math.PI * 2;
const TILT = -0.18;
const COS_TILT = Math.cos(TILT);
const SIN_TILT = Math.sin(TILT);
const RING_SCALES = [0.85, 1, 1.15];

const PALETTES = {
  dark: ['#F97316', '#F59E0B', '#FB7185'],
  light: ['#EA580C', '#D97706', '#E11D48'],
};

const SHAPES: Array<(ctx: CanvasRenderingContext2D) => void> = [
  // 0: Pizza slice
  (c) => {
    c.beginPath();
    c.moveTo(0, -18);
    c.lineTo(15, 13);
    c.quadraticCurveTo(0, 19, -15, 13);
    c.closePath();
    c.fill();
  },
  // 1: Ramen bowl + chopsticks
  (c) => {
    c.beginPath();
    c.arc(0, 2, 14, 0, Math.PI, false);
    c.closePath();
    c.fill();
    c.fillRect(-15, -1, 30, 3);
    c.lineWidth = 2.4;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(-6, -3); c.lineTo(10, -16);
    c.moveTo(0, -3);  c.lineTo(15, -13);
    c.stroke();
  },
  // 2: Burger
  (c) => {
    c.beginPath();
    c.arc(0, -3, 14, Math.PI, 0, false);
    c.closePath();
    c.fill();
    c.beginPath();
    c.roundRect(-15, 0, 30, 4.5, 2.2);
    c.roundRect(-14, 7, 28, 6, 3);
    c.fill();
  },
  // 3: Chili pepper
  (c) => {
    c.beginPath();
    c.moveTo(-6, -12);
    c.quadraticCurveTo(14, -8, 12, 14);
    c.quadraticCurveTo(-2, 10, -10, -4);
    c.closePath();
    c.fill();
    c.lineWidth = 2.5;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(-8, -9);
    c.quadraticCurveTo(-13, -15, -6, -18);
    c.stroke();
  },
  // 4: Dumpling
  (c) => {
    c.beginPath();
    c.arc(0, 5, 14, Math.PI, 0, false);
    c.quadraticCurveTo(0, 12, -14, 5);
    c.closePath();
    c.fill();
  },
  // 5: Coffee cup
  (c) => {
    c.beginPath();
    c.roundRect(-11, -8, 19, 19, [2, 2, 7, 7]);
    c.fill();
    c.lineWidth = 3;
    c.beginPath();
    c.arc(8, 1, 5.5, -Math.PI / 2, Math.PI / 2, false);
    c.stroke();
    c.fillRect(-13, 13, 24, 2.8);
  },
  // 6: Taco
  (c) => {
    c.beginPath();
    c.arc(0, 7, 15, Math.PI, 0, false);
    c.closePath();
    c.fill();
  },
  // 7: Cupcake
  (c) => {
    c.beginPath();
    c.moveTo(-11, 2);
    c.lineTo(11, 2);
    c.lineTo(8, 15);
    c.lineTo(-8, 15);
    c.closePath();
    c.fill();
    c.beginPath();
    c.arc(-6, -2, 6, 0, Math.PI * 2);
    c.arc(6, -2, 6, 0, Math.PI * 2);
    c.arc(0, -8, 7, 0, Math.PI * 2);
    c.fill();
  },
  // 8: Croissant
  (c) => {
    c.beginPath();
    c.moveTo(-15, 6);
    c.quadraticCurveTo(-6, -14, 0, -11);
    c.quadraticCurveTo(6, -14, 15, 6);
    c.quadraticCurveTo(0, -1, -15, 6);
    c.closePath();
    c.fill();
  },
  // 9: Curry pot / handi
  (c) => {
    c.beginPath();
    c.arc(0, 4, 12.5, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.roundRect(-15, -7, 30, 4, 2);
    c.roundRect(-5, -12, 10, 4, 2);
    c.fill();
  },
];

function bakeSprites(dark: boolean) {
  const colors = dark ? PALETTES.dark : PALETTES.light;
  return SHAPES.map((shape) => colors.map((color) => {
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = SPRITE_SIZE;
    const ctx = sprite.getContext('2d');
    if (!ctx) return sprite;

    ctx.translate(SPRITE_SIZE / 2, SPRITE_SIZE / 2);
    ctx.fillStyle = ctx.strokeStyle = ctx.shadowColor = color;
    ctx.shadowBlur = dark ? 10 : 12;
    if (!dark) ctx.filter = 'blur(2.2px)';
    shape(ctx);
    return sprite;
  }));
}

function createParticles() {
  return Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
    angle: (i / PARTICLE_COUNT) * FULL_TURN + (Math.random() - 0.5) * 0.14,
    speed: (0.00055 + Math.random() * 0.00075) * (Math.random() < 0.15 ? -1 : 1),
    ringScale: 0.78 + Math.random() * 0.44,
    wobblePhase: Math.random() * FULL_TURN,
    wobbleAmp: 10 + Math.random() * 18,
    shape: i % SHAPES.length,
    color: i % PALETTES.dark.length,
    size: 24 + Math.random() * 20,
    rotation: Math.random() * FULL_TURN,
    rotationSpeed: (Math.random() - 0.5) * 0.008,
    alpha: 0.32 + Math.random() * 0.36,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    initialized: false,
  }));
}

export default function FoodSilhouettesBackground({ contained = false }: { contained?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvasRef.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const canvas = element;
    const ctx = context;

    const root = document.documentElement;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const particles = createParticles();
    const ripples: Array<{ x: number; y: number; radius: number; alpha: number }> = [];
    let cursor: { x: number; y: number } | undefined;
    let pointer: typeof cursor;
    let frame: number | undefined;
    let lastTime: number | undefined;
    let orbitTime = 0;
    let dark = root.dataset.theme !== 'light';
    let sprites = bakeSprites(dark);
    let width = 0;
    let height = 0;
    let dpr = 1;

    function localPoint(clientX: number, clientY: number) {
      const bounds = canvas.getBoundingClientRect();
      const x = clientX - bounds.left;
      const y = clientY - bounds.top;
      if (x >= 0 && x <= bounds.width && y >= 0 && y <= bounds.height) return { x, y };
    }

    function alignPointer() {
      pointer = cursor && localPoint(cursor.x, cursor.y);
    }

    function draw(step = 0) {
      ctx.clearRect(0, 0, width, height);
      if (!width || !height) return;

      const cx = width / 2;
      const cy = height / 2;
      const rx = Math.min(width * 0.42, 540);
      const ry = Math.min(height * 0.36, 310);
      ctx.strokeStyle = dark ? 'rgba(249, 115, 22, 0.09)' : 'rgba(234, 88, 12, 0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const scale of RING_SCALES) {
        ctx.moveTo(cx + rx * scale * COS_TILT, cy + rx * scale * SIN_TILT);
        ctx.ellipse(cx, cy, rx * scale, ry * scale, TILT, 0, FULL_TURN);
      }
      ctx.stroke();

      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i];
        ripple.radius += 7 * step;
        ripple.alpha *= 0.94 ** step;
        if (ripple.alpha < 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = (dark ? PALETTES.dark : PALETTES.light)[0];
        ctx.globalAlpha = ripple.alpha * 0.18;
        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, ripple.radius, 0, FULL_TURN);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      orbitTime += step / 60;
      const drag = 0.88 ** step;
      for (const p of particles) {
        p.angle += p.speed * step;
        p.rotation += p.rotationSpeed * step;
        const wobble = Math.sin(orbitTime * 0.9 + p.wobblePhase) * p.wobbleAmp;
        const lx = Math.cos(p.angle) * (rx * p.ringScale + wobble);
        const ly = Math.sin(p.angle) * (ry * p.ringScale + wobble * 0.65);
        const homeX = cx + lx * COS_TILT - ly * SIN_TILT;
        const homeY = cy + lx * SIN_TILT + ly * COS_TILT;

        if (!p.initialized || motion.matches) {
          p.x = homeX;
          p.y = homeY;
          p.initialized = true;
        } else {
          p.vx += (homeX - p.x) * 0.045 * step;
          p.vy += (homeY - p.y) * 0.045 * step;

          if (pointer) {
            const dx = p.x - pointer.x;
            const dy = p.y - pointer.y;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared < 150 ** 2 && distanceSquared > 0.01) {
              const distance = Math.sqrt(distanceSquared);
              const force = (1 - distance / 150) * 2.2 * step / distance;
              p.vx += dx * force;
              p.vy += dy * force;
            }
          }

          for (const ripple of ripples) {
            const dx = p.x - ripple.x;
            const dy = p.y - ripple.y;
            const distance = Math.hypot(dx, dy);
            if (Math.abs(distance - ripple.radius) < 36 && distance > 1) {
              const force = 2.6 * ripple.alpha * step / distance;
              p.vx += dx * force;
              p.vy += dy * force;
            }
          }

          p.vx *= drag;
          p.vy *= drag;
          p.x += p.vx * step;
          p.y += p.vy * step;
        }

        ctx.save();
        ctx.globalAlpha = dark ? p.alpha : p.alpha * 0.72;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.drawImage(sprites[p.shape][p.color], -p.size / 2, -p.size / 2, p.size, p.size);
        ctx.restore();
      }
    }

    function resize() {
      const bounds = canvas.getBoundingClientRect();
      const nextWidth = contained ? bounds.width : window.innerWidth;
      const nextHeight = contained ? bounds.height : window.innerHeight;
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      alignPointer();
      if (nextWidth === width && nextHeight === height && nextDpr === dpr) return;

      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const p of particles) {
        p.initialized = false;
        p.vx = p.vy = 0;
      }
      if (!document.hidden) draw();
    }

    function tick(now: number) {
      frame = undefined;
      if (document.hidden || motion.matches) return;
      const step = lastTime === undefined ? 1 : Math.min((now - lastTime) * 0.06, 2);
      lastTime = now;
      draw(step);
      frame = requestAnimationFrame(tick);
    }

    function syncAnimation() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = lastTime = undefined;
      ripples.length = 0;
      if (document.hidden) {
        clearPointer();
      } else if (motion.matches) {
        draw();
      } else {
        frame = requestAnimationFrame(tick);
      }
    }

    function movePointer(event: PointerEvent) {
      cursor = { x: event.clientX, y: event.clientY };
      alignPointer();
    }

    function clearPointer() {
      cursor = pointer = undefined;
    }

    function click(event: MouseEvent) {
      if (motion.matches || document.hidden || event.detail === 0) return;
      const point = localPoint(event.clientX, event.clientY);
      if (point) ripples.push({ ...point, radius: 10, alpha: 1 });
    }

    const themeObserver = new MutationObserver(() => {
      const nextDark = root.dataset.theme !== 'light';
      if (nextDark === dark) return;
      dark = nextDark;
      sprites = bakeSprites(dark);
      if (!document.hidden && motion.matches) draw();
    });
    themeObserver.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });

    const resizeObserver = contained ? new ResizeObserver(resize) : undefined;
    if (canvas.parentElement) resizeObserver?.observe(canvas.parentElement);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', alignPointer, { passive: true, capture: true });
    window.addEventListener('pointermove', movePointer, { passive: true });
    document.addEventListener('pointerleave', clearPointer);
    window.addEventListener('blur', clearPointer);
    window.addEventListener('click', click, { passive: true });
    document.addEventListener('visibilitychange', syncAnimation);
    motion.addEventListener('change', syncAnimation);
    resize();
    if (!motion.matches) syncAnimation();

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      themeObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', alignPointer, true);
      window.removeEventListener('pointermove', movePointer);
      document.removeEventListener('pointerleave', clearPointer);
      window.removeEventListener('blur', clearPointer);
      window.removeEventListener('click', click);
      document.removeEventListener('visibilitychange', syncAnimation);
      motion.removeEventListener('change', syncAnimation);
    };
  }, [contained]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: contained ? 'absolute' : 'fixed',
        inset: 0,
        zIndex: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
      }}
    />
  );
}
