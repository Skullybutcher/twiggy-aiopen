'use client';

import { useEffect, useRef } from 'react';

const SPRITE_SIZE = 72;
const FULL_TURN = Math.PI * 2;
const WRAP_MARGIN = 40;
const REPULSION_RADIUS = 150;

const PALETTES = {
  dark: ['#F97316', '#F59E0B', '#FB7185'],
  light: ['#EA580C', '#D97706', '#E11D48'],
};

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

// 18 vector silhouettes centered in [-20, 20] coordinate box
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
    roundedRectPath(c, -15, 0, 30, 4.5, 2.2);
    c.fill();
    roundedRectPath(c, -14, 7, 28, 6, 3);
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
  // 5: Coffee cup + saucer
  (c) => {
    roundedRectPath(c, -11, -8, 19, 19, 5);
    c.fill();
    c.lineWidth = 3;
    c.beginPath();
    c.arc(8, 1, 5.5, -Math.PI / 2, Math.PI / 2, false);
    c.stroke();
    roundedRectPath(c, -13, 13, 24, 2.8, 1.4);
    c.fill();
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
    roundedRectPath(c, -15, -7, 30, 4, 2);
    c.fill();
    roundedRectPath(c, -5, -12, 10, 4, 2);
    c.fill();
  },
  // 10: Samosa (rounded triangle + pastry crimp)
  (c) => {
    c.beginPath();
    c.moveTo(0, -15);
    c.quadraticCurveTo(16, 4, 14, 12);
    c.quadraticCurveTo(0, 16, -14, 12);
    c.quadraticCurveTo(-16, 4, 0, -15);
    c.closePath();
    c.fill();
    c.save();
    c.globalCompositeOperation = 'destination-out';
    c.lineWidth = 2.2;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(-6, 2);
    c.quadraticCurveTo(1, 6, 8, 2);
    c.stroke();
    c.restore();
  },
  // 11: Serving cloche (dome + top knob + platter base)
  (c) => {
    c.beginPath();
    c.arc(0, -13, 3.2, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.arc(0, 6, 14.5, Math.PI, 0, false);
    c.closePath();
    c.fill();
    roundedRectPath(c, -18, 8.5, 36, 3.6, 1.8);
    c.fill();
  },
  // 12: Dosa roll (tapered crispy cone/cylinder)
  (c) => {
    c.save();
    c.rotate(-0.38);
    c.beginPath();
    c.moveTo(-18, -3);
    c.lineTo(17, -7);
    c.quadraticCurveTo(19, 0, 17, 7);
    c.lineTo(-18, 3);
    c.quadraticCurveTo(-20, 0, -18, -3);
    c.closePath();
    c.fill();
    c.restore();
  },
  // 13: Tandoori naan (teardrop flatbread + subtle cutouts)
  (c) => {
    c.beginPath();
    c.moveTo(0, -17);
    c.bezierCurveTo(12, -6, 15, 9, 7, 15);
    c.quadraticCurveTo(0, 18, -7, 15);
    c.bezierCurveTo(-15, 9, -12, -6, 0, -17);
    c.closePath();
    c.fill();
    c.save();
    c.globalCompositeOperation = 'destination-out';
    c.beginPath();
    c.arc(-3, -1, 1.8, 0, Math.PI * 2);
    c.arc(4, 4, 2.0, 0, Math.PI * 2);
    c.arc(-2, 8, 1.6, 0, Math.PI * 2);
    c.fill();
    c.restore();
  },
  // 14: Ice cream cone (waffle triangle + scoop)
  (c) => {
    c.beginPath();
    c.arc(0, -6, 9.5, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(-8.5, 0);
    c.lineTo(8.5, 0);
    c.lineTo(0, 17);
    c.closePath();
    c.fill();
  },
  // 15: Donut (outer circle + destination-out center hole)
  (c) => {
    c.beginPath();
    c.arc(0, 0, 15, 0, Math.PI * 2);
    c.fill();
    c.save();
    c.globalCompositeOperation = 'destination-out';
    c.beginPath();
    c.arc(0, 0, 5.5, 0, Math.PI * 2);
    c.fill();
    c.restore();
  },
  // 16: Boba / iced drink (cup + dome lid + straw)
  (c) => {
    c.beginPath();
    c.moveTo(-10, -2);
    c.lineTo(10, -2);
    c.lineTo(7.5, 16);
    c.lineTo(-7.5, 16);
    c.closePath();
    c.fill();
    c.beginPath();
    c.arc(0, -3.5, 10, Math.PI, 0, false);
    c.closePath();
    c.fill();
    c.lineWidth = 2.8;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(2, -10);
    c.lineTo(7, -18);
    c.stroke();
  },
  // 17: Star anise (8-pointed culinary spice star)
  (c) => {
    const spikes = 8;
    const outerR = 16;
    const innerR = 6.2;
    c.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = (i * Math.PI) / spikes - Math.PI / 2;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.closePath();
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

function particleCount(width: number) {
  if (width >= 1024) return 75;
  return width >= 640 ? 48 : 28;
}

function createParticles(count: number, width: number, height: number) {
  const rows = Math.max(1, Math.min(count, Math.round(Math.sqrt(count * height / width))));
  // Distribute the remainder across rows so even the last row spans the canvas.
  return Array.from({ length: rows }, (_, row) => {
    const start = Math.floor(row * count / rows);
    const columns = Math.floor((row + 1) * count / rows) - start;
    return Array.from({ length: columns }, (_, column) => {
      const index = start + column;
      const x = (column + 0.15 + Math.random() * 0.7) * width / columns;
      const y = (row + 0.15 + Math.random() * 0.7) * height / rows;
      return {
        baseX: x, baseY: y, x, y, vx: 0, vy: 0,
        shape: index % SHAPES.length,
        color: index % PALETTES.dark.length,
        size: 24 + Math.random() * 18,
        rotation: Math.random() * FULL_TURN,
        rotationSpeed: (Math.random() - 0.5) * 0.007,
        alpha: 0.36 + Math.random() * 0.36,
        driftX: (Math.random() - 0.5) * 0.16,
        driftY: 0.18 + Math.random() * 0.24,
        phase: Math.random() * FULL_TURN,
        swaySpeed: 0.45 + Math.random() * 0.4,
        sway: 8 + Math.random() * 10,
      };
    });
  }).flat();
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
    const isDark = () => root.dataset.theme ? root.dataset.theme === 'dark' : !root.classList.contains('light');
    let dark = isDark();
    let sprites = bakeSprites(dark);
    let width = 0;
    let height = 0;
    let dpr = 1;
    let particles: ReturnType<typeof createParticles> = [];
    const ripples: Array<{ x: number; y: number; radius: number; alpha: number }> = [];
    let cursor: { x: number; y: number } | undefined;
    let pointer: typeof cursor;
    let frame: number | undefined;
    let lastTime: number | undefined;
    let driftTime = 0;
    let inView = true;

    function localPoint(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) return { x, y };
    }

    function alignPointer() {
      pointer = cursor && localPoint(cursor.x, cursor.y);
    }

    function draw(step = 0) {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      driftTime += step / 60;
      const drag = 0.90 ** step;
      const centerX = width / 2;
      const centerY = height / 2;
      const safeRx = width * 0.36;
      const safeRy = height * 0.34;
      const themeAlpha = dark ? 1 : 0.72;

      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i];
        ripple.radius += 7.5 * step;
        ripple.alpha *= 0.94 ** step;
        if (ripple.alpha < 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = (dark ? PALETTES.dark : PALETTES.light)[0];
        ctx.globalAlpha = ripple.alpha * 0.12;
        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, ripple.radius, 0, FULL_TURN);
        ctx.stroke();
      }

      for (const p of particles) {
        if (step > 0) {
          p.baseX += p.driftX * step;
          p.baseY -= p.driftY * step;
          p.rotation += p.rotationSpeed * step;
          let wrapped = false;
          if (p.baseX < -WRAP_MARGIN) {
            p.baseX += width + 2 * WRAP_MARGIN;
            wrapped = true;
          } else if (p.baseX > width + WRAP_MARGIN) {
            p.baseX -= width + 2 * WRAP_MARGIN;
            wrapped = true;
          }
          if (p.baseY < -WRAP_MARGIN) {
            p.baseY += height + 2 * WRAP_MARGIN;
            wrapped = true;
          }
          const sway = driftTime * p.swaySpeed + p.phase;
          const targetX = p.baseX + Math.sin(sway) * p.sway;
          const targetY = p.baseY + Math.cos(sway) * p.sway * 0.3;

          if (wrapped) {
            p.x = targetX;
            p.y = targetY;
            p.vx = p.vy = 0;
          } else {
            p.vx += (targetX - p.x) * 0.055 * step;
            p.vy += (targetY - p.y) * 0.055 * step;

            if (pointer) {
              const dx = p.x - pointer.x;
              const dy = p.y - pointer.y;
              const squared = dx * dx + dy * dy;
              if (squared < REPULSION_RADIUS ** 2 && squared > 0.01) {
                const distance = Math.sqrt(squared);
                const force = (1 - distance / REPULSION_RADIUS) * 2.2 * step / distance;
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
        }

        const distance = Math.hypot((p.x - centerX) / safeRx, (p.y - centerY) / safeRy);
        const ramp = Math.min(1, Math.max(0, (distance - 0.35) / 0.65));
        const safeAlpha = 0.12 + 0.88 * ramp * ramp * (3 - 2 * ramp);
        ctx.save();
        ctx.globalAlpha = p.alpha * themeAlpha * safeAlpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.drawImage(sprites[p.shape][p.color], -p.size / 2, -p.size / 2, p.size, p.size);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    function resize() {
      const bounds = canvas.getBoundingClientRect();
      const nextWidth = contained ? bounds.width : window.innerWidth;
      const nextHeight = contained ? bounds.height : window.innerHeight;
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      alignPointer();
      if (nextWidth === width && nextHeight === height && nextDpr === dpr) return;

      if (!nextWidth || !nextHeight) {
        particles = [];
      } else if (particles.length !== particleCount(nextWidth) || !width || !height) {
        particles = createParticles(particleCount(nextWidth), nextWidth, nextHeight);
      } else {
        const scaleX = nextWidth / width;
        const scaleY = nextHeight / height;
        for (const p of particles) {
          p.baseX *= scaleX;
          p.baseY *= scaleY;
          p.x *= scaleX;
          p.y *= scaleY;
        }
      }
      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!document.hidden) draw();
    }

    function tick(now: number) {
      frame = undefined;
      if (document.hidden || !inView || motion.matches) return;
      const step = lastTime === undefined ? 1 : Math.min((now - lastTime) * 0.06, 2);
      lastTime = now;
      draw(step);
      frame = requestAnimationFrame(tick);
    }

    function syncAnimation() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = lastTime = undefined;
      ripples.length = 0;
      if (document.hidden || !inView) {
        clearPointer();
      } else if (motion.matches) {
        draw();
      } else {
        frame = requestAnimationFrame(tick);
      }
    }

    function movePointer(event: PointerEvent) {
      if (motion.matches || !inView || event.pointerType === 'touch') return;
      cursor = { x: event.clientX, y: event.clientY };
      alignPointer();
    }

    function clearPointer() {
      cursor = pointer = undefined;
    }

    function click(event: MouseEvent) {
      if (motion.matches || document.hidden || !inView || event.detail === 0) return;
      const point = localPoint(event.clientX, event.clientY);
      if (point) ripples.push({ ...point, radius: 10, alpha: 1 });
    }

    const themeObserver = new MutationObserver(() => {
      const nextDark = isDark();
      if (nextDark === dark) return;
      dark = nextDark;
      sprites = bakeSprites(dark);
      if (!document.hidden && motion.matches) draw();
    });
    themeObserver.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });

    const resizeObserver = contained ? new ResizeObserver(resize) : undefined;
    const viewObserver = contained && 'IntersectionObserver' in window
      ? new IntersectionObserver(([entry]) => {
        if (inView === entry.isIntersecting) return;
        inView = entry.isIntersecting;
        syncAnimation();
      })
      : undefined;
    if (canvas.parentElement) resizeObserver?.observe(canvas.parentElement);
    viewObserver?.observe(canvas);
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
      viewObserver?.disconnect();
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
