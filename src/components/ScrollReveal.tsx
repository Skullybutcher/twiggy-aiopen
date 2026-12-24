'use client';

import { useEffect, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import styles from './ScrollReveal.module.css';

export default function ScrollReveal({ children, className, delayMs = 0 }: {
  children: ReactNode;
  className?: string;
  delayMs?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!element || motion.matches || !('IntersectionObserver' in window)) return;
    const el = element;
    // Leave content already in view visible on reloads and restored scroll positions.
    if (el.getBoundingClientRect().top < window.innerHeight - 40) return;

    el.dataset.reveal = 'pending';
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < 0.12) return;
      reveal();
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });

    function reveal() {
      el.dataset.reveal = 'visible';
      observer.unobserve(el);
    }

    function handleMotionChange() {
      if (motion.matches) reveal();
    }

    observer.observe(el);
    motion.addEventListener('change', handleMotionChange);
    el.addEventListener('focusin', reveal);
    return () => {
      observer.disconnect();
      motion.removeEventListener('change', handleMotionChange);
      el.removeEventListener('focusin', reveal);
      delete el.dataset.reveal;
    };
  }, []);

  return (
    <div ref={ref} className={className ? `${styles.reveal} ${className}` : styles.reveal}
      style={{ '--reveal-delay': `${Math.max(0, delayMs)}ms` } as CSSProperties}>
      {children}
    </div>
  );
}
