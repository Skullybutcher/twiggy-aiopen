# Twiggy — Design System (`DESIGN.md`)

**System Name:** Twiggy Editorial Food System  
**Aesthetic:** Warm Minimalism & Tactile Editorial (Dark-first with full Light Mode parity)  
**Stack:** Next.js App Router, TypeScript, CSS Modules + `globals.css` CSS Custom Properties (no Tailwind)

---

## 1. Core Principles & Anti-Slop Rules

Twiggy feels like an independent specialty food brand paired with quiet engineering precision—never a noisy delivery marketplace or an AI-generated SaaS template.

**Strictly Forbidden:**
- No neon gradients, mesh backgrounds, or colored box-shadow glows.
- No glassmorphism (`backdrop-filter: blur(...)`) on navbars, cards, or modals.
- No floating pill badges above page headlines (`<h1>`).
- No decorative `hover:scale`, `transition-all`, bouncing, or pulsing animations (the **only** allowed live pulse indicator is the active SSE delivery status dot on `/orders/[id]`).
- No marketing stat counters or 3-column SaaS feature icon grids.
- No redundant subtitles or helper text explaining what the layout already makes obvious.

---

## 2. Brand Mark & Logo Lockup Rule

**Component:** `src/components/brand/TwiggyMark.tsx`  
**Favicon:** `src/app/icon.svg`

- **Rule for Code Generation:** Never inline, redraw, or invent an SVG logo. Always import `TwiggyMark` from `@/components/brand/TwiggyMark`.
- **Canonical Geometry (`viewBox="0 0 24 24"`, `fill="currentColor"`):**
  - `<rect x="2" y="4" width="13" height="3" rx=".75" />`
  - `<rect x="18" y="4" width="4" height="3" rx=".75" />`
  - `<path d="M2 10H15V19.54A10 10 0 0 1 2 10Z" />`
  - `<path d="M18 10H22A10 10 0 0 1 18 18Z" />`
- **Navbar Lockup:** `<TwiggyMark size={22} decorative style={{ color: "var(--primary)" }} />` paired with `Twiggy` in `Plus Jakarta Sans` (`font-weight: 600`, `font-size: 20px`, `letter-spacing: -0.02em`, `gap: 8px`).

---

## 3. Color Tokens (Dark Default + Light Mode)

Hierarchy relies strictly on tonal surface contrast and `1px` hairline borders—zero drop shadows.

```css
/* Dark Mode (Default) */
:root,
:root[data-theme="dark"] {
  color-scheme: dark;

  --bg: #131110;
  --surface-lowest: #0F0D0C;
  --surface-low: #171412;
  --surface: #1C1917;
  --surface-high: #24201E;

  --ink: #F5F2EB;
  --ink-muted: #A39B91;
  --border: #2D2824;
  --border-strong: #7A7269;

  --primary: #DC5B3E;
  --on-primary: #131110;
  --primary-soft: #3B1A13;
  --on-primary-soft: #FFDAD3;

  --success: #4ADE80;
  --on-success: #131110;
  --success-soft: rgba(74, 222, 128, 0.12);

  --warning: #FBBF24;
  --on-warning: #131110;
  --warning-soft: rgba(251, 191, 36, 0.12);

  --error: #F87171;
  --on-error: #131110;
  --error-soft: rgba(248, 113, 113, 0.12);
}

/* Light Mode */
:root[data-theme="light"] {
  color-scheme: light;

  --bg: #F7F5F0;
  --surface-lowest: #FFFFFF;
  --surface-low: #F2EFE8;
  --surface: #FFFFFF;
  --surface-high: #EDE9E0;

  --ink: #181615;
  --ink-muted: #6E6861;
  --border: #E6E1D8;
  --border-strong: #8C857D;

  --primary: #C84B31;
  --on-primary: #FFFFFF;
  --primary-soft: #F9EAE6;
  --on-primary-soft: #7A2614;

  --success: #2E6F40;
  --on-success: #FFFFFF;
  --success-soft: #EBF4ED;
  --on-success-soft: #1E4D2B;

  --warning: #9A6315;
  --on-warning: #FFFFFF;
  --warning-soft: #FBF3E4;
  --on-warning-soft: #6B4208;

  --error: #B3362B;
  --on-error: #FFFFFF;
  --error-soft: #FBECEB;
  --on-error-soft: #7A2018;
}