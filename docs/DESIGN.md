# Twiggy — Design System (`DESIGN.md`)

**System Name:** Twiggy Editorial Food System  
**Aesthetic:** Warm Minimalism & Tactile Editorial (Dark-first with full Light Mode parity)  
**Tech Stack:** Next.js App Router, TypeScript, CSS Modules + `src/app/globals.css` CSS Custom Properties (no Tailwind CSS)

---

## 1. Overview & Anti-Slop Rules

Twiggy is a calm, human-centered AI food-ordering app that feels like an independent specialty food brand paired with quiet engineering precision—never a noisy delivery marketplace or an AI-generated SaaS template.

### Core Principles
- **Tonal contrast over drop shadows:** Hierarchy comes from warm surface stepping (`#131110` -> `#1C1917` -> `#24201E` in dark; `#F7F5F0` -> `#FFFFFF` -> `#EDE9E0` in light) and crisp `1px` hairline borders.
- **Typographic clarity over boxes:** Use `Plus Jakarta Sans` for calm editorial hierarchy and `IBM Plex Mono` (`tabular-nums`) for every `₹` price, ETA, rating, guardrail code, and receipt line.
- **Restraint by default:** Color is reserved strictly for one grounded brand accent (roasted vermilion) and real semantic guardrail states (permitted, warning, blocked).

### Strictly Forbidden (Anti-Slop Rules)
- **No** neon gradients, mesh backgrounds, or colored box-shadow glows.
- **No** glassmorphism (`backdrop-filter: blur(...)`) on navbars, cards, or modals.
- **No** floating pill badges above page headlines (`<h1>`).
- **No** decorative `hover:scale`, `transition-all`, bouncing, or pulsing animations. The **only** permitted live pulse indicator in the entire app is the active SSE delivery status dot on `/orders/[id]`.
- **No** marketing stat counters (e.g., `120 Restaurants · 3,000 Dishes`) or 3-column SaaS feature icon grids.
- **No** redundant subtitles or helper copy explaining what the layout already makes obvious.

---

## 2. Brand Mark & Logo Lockup

- **React Component:** `src/components/brand/TwiggyMark.tsx`
- **Browser Favicon:** `src/app/icon.svg`

### Mandatory Rule for Code Generation
Never inline, redraw, or invent an SVG logo when converting Figma frames or building pages. Always import `TwiggyMark` from `@/components/brand/TwiggyMark`.

### Canonical SVG Geometry
- `viewBox="0 0 24 24"`, `fill="currentColor"` (geometric bowl with one off-centre precision cut):
  ```svg
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="currentColor" role="img" aria-label="Twiggy">
    <rect x="2" y="4" width="13" height="3" rx=".75" />
    <rect x="18" y="4" width="4" height="3" rx=".75" />
    <path d="M2 10H15V19.54A10 10 0 0 1 2 10Z" />
    <path d="M18 10H22A10 10 0 0 1 18 18Z" />
  </svg>
  ```
- **Navbar Lockup:** `<TwiggyMark size={22} decorative style={{ color: "var(--primary)" }} />` paired with `Twiggy` in `Plus Jakarta Sans` (`font-weight: 600`, `font-size: 20px`, `line-height: 24px`, `letter-spacing: -0.02em`, `gap: 8px`).
- **Favicon (`src/app/icon.svg`):** Solid `#DC5B3E` rounded tile (`rx="6"`) with `#131110` mark so it remains crisp on both dark and light browser tabs.

---

## 3. Color Tokens (Dark Default + Light Mode)

Drop these exact CSS custom properties into `src/app/globals.css`. All components must reference these variables—never hardcode hex values inside CSS Modules.

```css
/* Dark Mode (Default) */
:root,
:root[data-theme="dark"] {
  color-scheme: dark;

  /* Surfaces */
  --bg: #131110;
  --surface-lowest: #0F0D0C;
  --surface-low: #171412;
  --surface: #1C1917;
  --surface-high: #24201E;

  /* Ink & Borders */
  --ink: #F5F2EB;
  --ink-muted: #A39B91;
  --border: #2D2824;
  --border-strong: #7A7269;

  /* Brand Accent (Roasted Vermilion) */
  --primary: #DC5B3E;
  --on-primary: #131110;
  --primary-soft: #3B1A13;
  --on-primary-soft: #FFDAD3;

  /* Semantic: Permitted / Open */
  --success: #4ADE80;
  --on-success: #131110;
  --success-soft: rgba(74, 222, 128, 0.12);
  --on-success-soft: #4ADE80;

  /* Semantic: Advisory Warning / High-Value Gate */
  --warning: #FBBF24;
  --on-warning: #131110;
  --warning-soft: rgba(251, 191, 36, 0.12);
  --on-warning-soft: #FBBF24;

  /* Semantic: Guardrail Blocked / Destructive */
  --error: #F87171;
  --on-error: #131110;
  --error-soft: rgba(248, 113, 113, 0.12);
  --on-error-soft: #F87171;
}

/* Light Mode */
:root[data-theme="light"] {
  color-scheme: light;

  /* Surfaces */
  --bg: #F7F5F0;
  --surface-lowest: #FFFFFF;
  --surface-low: #F2EFE8;
  --surface: #FFFFFF;
  --surface-high: #EDE9E0;

  /* Ink & Borders */
  --ink: #181615;
  --ink-muted: #6E6861;
  --border: #E6E1D8;
  --border-strong: #8C857D;

  /* Brand Accent (Roasted Vermilion) */
  --primary: #C84B31;
  --on-primary: #FFFFFF;
  --primary-soft: #F9EAE6;
  --on-primary-soft: #7A2614;

  /* Semantic: Permitted / Open */
  --success: #2E6F40;
  --on-success: #FFFFFF;
  --success-soft: #EBF4ED;
  --on-success-soft: #1E4D2B;

  /* Semantic: Advisory Warning / High-Value Gate */
  --warning: #9A6315;
  --on-warning: #FFFFFF;
  --warning-soft: #FBF3E4;
  --on-warning-soft: #6B4208;

  /* Semantic: Guardrail Blocked / Destructive */
  --error: #B3362B;
  --on-error: #FFFFFF;
  --error-soft: #FBECEB;
  --on-error-soft: #7A2018;
}
```

### Zero-FOUC Theme Initialization
- Persist user preference in `localStorage` under key `twiggy-theme` (`"dark"` | `"light"`), defaulting to `"dark"`.
- Add `suppressHydrationWarning` to `<html lang="en">` in `src/app/layout.tsx`.
- Inject a blocking inline `<script>` inside `<head>` before paint:
  ```js
  try {
    var t = localStorage.getItem('twiggy-theme');
    document.documentElement.dataset.theme = (t === 'light' || t === 'dark') ? t : 'dark';
  } catch (e) {}
  ```

---

## 4. Typography

Load both fonts via `next/font/google` in `src/app/layout.tsx` and attach `--font-sans` and `--font-mono` to `<html>`.

- **UI & Headings:** `Plus Jakarta Sans` (weights `400`, `500`, `600`)
- **Numbers, Prices, ETAs, Guardrail Codes, Tool Traces:** `IBM Plex Mono` (weights `400`, `500`) with `font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1;`

| Token | Font Family | Size / Line-Height | Weight | Tracking | Usage |
| --- | --- | --- | --- | --- | --- |
| `display-lg` | Plus Jakarta Sans | `48px / 56px` (`32px / 38px` mobile) | `600` | `-0.025em` | Homepage hero `<h1>` |
| `headline-md` | Plus Jakarta Sans | `22px / 28px` | `600` | `-0.015em` | Page titles, section headings |
| `title-lg` | Plus Jakarta Sans | `18px / 24px` | `600` | `-0.01em` | Card headers, restaurant names |
| `title-md` | Plus Jakarta Sans | `15px / 22px` | `600` | `-0.005em` | Dish titles, panel headers |
| `body-lg` | Plus Jakarta Sans | `16px / 24px` | `400` | `0` | Hero lead sentence, chat messages |
| `body-md` | Plus Jakarta Sans | `14px / 20px` | `400` | `0` | Default UI body text, inputs |
| `body-sm` | Plus Jakarta Sans | `13px / 18px` | `400` | `0` | Secondary descriptions, metadata |
| `label-lg` | Plus Jakarta Sans | `14px / 20px` | `500` | `0` | Primary buttons, nav links |
| `label-md` | Plus Jakarta Sans | `13px / 18px` | `500` | `0` | Chips, form labels, tabs |
| `label-sm` | Plus Jakarta Sans | `12px / 16px` | `500` | `0` | Compact tags, table headers |
| `mono-lg` | IBM Plex Mono | `18px / 24px` | `500` | `tabular-nums` | Receipt grand totals, ETA countdown |
| `mono-md` | IBM Plex Mono | `14px / 20px` | `500` | `tabular-nums` | Dish `₹` prices, budget readouts |
| `mono-sm` | IBM Plex Mono | `12px / 16px` | `400` | `tabular-nums` | Reason codes, tool durations, timestamps |

---

## 5. Layout, Spacing, Shapes & Motion

### Layout & Breakpoints
- **Desktop Container:** `max-width: 1120px`, centered, `padding-inline: 48px` (`16px`–`20px` on mobile).
- **Breakpoints:**
  - Mobile: `< 640px`
  - Tablet: `640px – 1023px`
  - Desktop: `>= 1024px`

### Spacing Scale (`8px` Base Rhythm)
```css
:root {
  --space-1: 4px;   /* Tight metadata gaps */
  --space-2: 8px;   /* Icon-to-text, chip gaps */
  --space-4: 16px;  /* Card internal padding (compact), form rows */
  --space-6: 24px;  /* Card padding (standard), grid gaps */
  --space-8: 32px;  /* Split-column gaps */
  --space-12: 48px; /* Section spacing, desktop page-x */
  --space-16: 64px; /* Hero vertical rhythm */
}
```

### Border Radii
```css
:root {
  --radius-sm: 6px;     /* Compact guardrail tags, small toggles */
  --radius: 8px;        /* Buttons, inputs, standard chips */
  --radius-md: 12px;    /* Cards, receipt panels, prompt bar */
  --radius-lg: 16px;    /* Drawers, modals */
  --radius-full: 9999px;/* Prompt pills, allergen chips, status dots */
}
```

### Motion
```css
:root {
  --ease-state: 150ms ease-out;
  --ease-enter: 200ms cubic-bezier(0.2, 0, 0, 1);
}
```
- Apply `--ease-state` only to `color`, `background-color`, and `border-color` (never `transition: all`).
- Respect `@media (prefers-reduced-motion: reduce)`.

---

## 6. Component Primitives

1. **Top Navigation Bar (`AppShell`):**
   - Solid `var(--bg)` surface (no `backdrop-filter`), `height: 64px`, `1px solid var(--border)` bottom hairline.
   - Left: `TwiggyMark` (`22px`, `var(--primary)`) + `Twiggy` wordmark.
   - Center: `Chat`, `Restaurants`, `Orders`, `Profile`, `Tokens`. Active route uses `var(--ink)` + a crisp `2px` `var(--primary)` bottom underline (no active underline on `/`).
   - Right: Quiet city/safety status indicator, Light/Dark theme toggle button, and account/sign-in link.

2. **Buttons:**
   - **Primary:** `background: var(--primary)`, `color: var(--on-primary)`, `border-radius: var(--radius)`, `padding: 10px 18px`, `font-weight: 500`.
   - **Secondary / Hairline:** `background: transparent`, `color: var(--ink)`, `border: 1px solid var(--border)`, hover shifts border to `var(--border-strong)`.
   - **Destructive:** `background: var(--error-soft)`, `color: var(--on-error-soft)`, `border: 1px solid var(--error)`.
   - **Focus state:** `outline: 2px solid var(--primary); outline-offset: 2px;` on `:focus-visible`.

3. **Cards & Receipts:**
   - Standard card: `background: var(--surface)`, `border: 1px solid var(--border)`, `border-radius: var(--radius-md)`, `box-shadow: none`.
   - **Safety Receipt:** Uses `1px dashed var(--border)` horizontal dividers between restaurant header, itemized `IBM Plex Mono` line items, subtotal/total, safety verification row, and Confirm/Cancel actions.

4. **Guardrail & Status Badges (`mono-sm`):**
   - `ALLOWED` / `OPEN`: `background: var(--success-soft)`, `color: var(--on-success-soft)`, `border-radius: var(--radius-sm)`.
   - `WARNING` / `> ₹2,000 GATE`: `background: var(--warning-soft)`, `color: var(--on-warning-soft)`.
   - `DIET_CONFLICT` / `ALLERGEN_CONFLICT` / `BUDGET_EXCEEDED` / `UNVERIFIED_DISH`: `background: var(--error-soft)`, `color: var(--on-error-soft)`.

5. **Chips & Segmented Controls:**
   - Segmented switch (e.g., `Veg | Jain | Eggetarian | Non-Veg`): `background: var(--surface-low)`, `border: 1px solid var(--border)`, `border-radius: var(--radius)`, active segment filled with `var(--primary)` and `var(--on-primary)`.
   - Filter/Allergen pills: `border-radius: var(--radius-full)`, `border: 1px solid var(--border)`, active state uses `var(--primary-soft)` background with `var(--primary)` border.

---

## 7. Screen-by-Screen Functional Checklist

Every redesigned screen must preserve 100% of its backend contracts and interactive states:

| Route | Core Layout & Required States |
| --- | --- |
| `/` | Asymmetric 2-column hero (left: H1, lead, prompt bar, browse link; right: interactive **Live Guardrail Sandbox** running `src/domain/guardrails.ts` client-side). Below the fold: click-triggered **"See a prompt become a verified order"** split workspace (Genie Trace + Safety Receipt with > ₹2,000 two-step confirmation). Quiet footer with city list and `/tokens` MCP link. |
| `/chat` | Split desktop workspace (conversation stream left, sticky `LiveCartPanel` right; collapsible drawer on mobile). Must preserve: collapsible `ToolTraceList` (`ok`/`blocked`/`error` + `reasonCode` + ms), `PreviewApprovalCard` (safety receipt, amber warnings, Confirm / Cancel, distinct `> ₹2,000` second-confirm state), active constraint chips, budget progress bar, "Things to try" chips, provider/fallback badge, and `requestId` deduplication. |
| `/restaurants` | Sticky filter bar (search + one-click diet/price/ETA/spice chips + cuisine select), 2–3 column editorial restaurant grid with Open/Closed indicator + usual hours, matching-dish preview pills, and profile-exclusion notice. Never render `descriptionRaw`. |
| `/restaurants/[id]` | Restaurant header strip, dish rows with `+ / -` quantity steppers, inline `CART_CONFLICT` replace-cart banner, collapsible **"Hidden by your safety profile"** drawer (`blockedDishes` + reason codes), and sticky cart summary bar. |
| `/orders` & `/orders/[id]` | `/orders`: clean chronological order list with status badges and totals. `/orders/[id]`: live SSE pulse dot (only while active), 5-stage progress stepper (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED` or `CANCELLED`), `tabular-nums` remaining ETA, timestamped event timeline, and conditional Cancel button (`PLACED`/`ACCEPTED` only). |
| `/profile` | Segmented diet selector (`veg`, `jain`, `eggetarian`, `nonveg`), toggleable 7-allergen pills + custom/alias input, city selector (6 cities), budget cap input, and save feedback. |
| `/tokens` | One-time raw MCP token reveal banner with copy button + clipboard fallback, tabbed MCP client config snippets (Cursor / Claude Desktop / MCP Inspector), active token list with revoke, and monospace `audit_log` table. |
| `/login` & `/signup` | Centered `420px` editorial auth card on `var(--bg)` with `TwiggyMark`, clean form fields, inline validation errors, and cross-link. |

---

## 8. Voice, Tone & Data Formatting

- **Tone:** Calm, assured, matter-of-fact, and appetizing. Never promotional or hype-driven.
- **Capitalisation:** Sentence case for headings, buttons, and status lines; title case for restaurant and dish names.
- **Currency:** Integer Indian Rupees everywhere (`₹240`, never `₹240.00`, never paise), rendered in `IBM Plex Mono` with `tabular-nums`.
- **Action Labels:** Direct verb-object phrasing (`Ask Genie`, `Confirm Order`, `Review & Confirm`, `Cancel`).

---

## 9. Presentation-Only Conversion Boundary (Mandatory)

When converting Figma frames into React/Next.js code on `feat/frontend-redesign`:

1. **Allowed paths only:** `src/app/layout.tsx`, `src/app/globals.css`, `src/app/icon.svg`, `src/app/**/page.tsx`, and `src/components/**`.
2. **Never modify:** `src/domain/`, `src/services/`, `src/mcp/`, `src/agent/`, `src/db/`, `src/lib/`, or `src/app/api/`.
3. **Preserve all client behavior:** Keep all existing React state, `fetch`/SSE subscriptions, `requestId` deduplication, approval-gate confirm/cancel flows (including `> ₹2,000` two-step confirmation), `CART_CONFLICT` prompts, clipboard fallbacks, and `descriptionRaw` omission intact. Replace only JSX structure and CSS Modules.