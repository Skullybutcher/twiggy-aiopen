'use client';

import Link from 'next/link';
import ScrollReveal from '@/components/ScrollReveal';
import { useState } from 'react';
import { checkDishGuardrails } from '@/domain/guardrails';
import type { Diet } from '@/domain/guardrails';
import styles from './home.module.css';

const scenarios = [
  { id: 'spicy', title: <>Spicy veg under <span className="tabular-nums">₹300</span>, no peanuts</>, dish: 'Paneer Tikka Bowl', restaurant: 'Spice Garden', price: 240, eta: 26, cap: 300, diet: 'veg', dietLabel: 'Veg', allergens: ['peanut'], ingredients: ['dairy'] },
  { id: 'jain', title: <>Jain dinner in <span className="tabular-nums">30 min</span></>, dish: 'Jain Dal Khichdi', restaurant: 'Spice Garden', price: 210, eta: 25, cap: 300, diet: 'jain', dietLabel: 'Jain', allergens: [], ingredients: [] },
  { id: 'team', title: <>Team feast over <span className="tabular-nums">₹2,000</span></>, dish: 'Veg Biryani Party Box (serves 8)', restaurant: 'Bawarchi Courtyard', price: 2240, eta: 38, cap: 2500, diet: 'veg', dietLabel: 'Veg', allergens: ['peanut'], ingredients: [] },
] satisfies { id: string; title: React.ReactNode; dish: string; restaurant: string; price: number; eta: number; cap: number; diet: Diet; dietLabel: string; allergens: string[]; ingredients: string[] }[];

const formatRupees = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
type Step = 'preview' | 'acknowledge' | 'placed' | 'cancelled';

export default function OrderWalkthrough() {
  const [scenario, setScenario] = useState(scenarios[2]);
  const [step, setStep] = useState<Step>('preview');
  const sample = {
    user: { diet: scenario.diet, allergens: scenario.allergens, defaultBudget: scenario.cap },
    constraints: { maxEtaMinutes: scenario.id === 'jain' ? 30 : undefined },
    cart: { restaurantId: null, currentTotal: 0 },
    dish: {
      id: scenario.id, restaurantId: scenario.restaurant, price: scenario.price,
      vegType: 'veg' as const, jainFriendly: scenario.diet === 'jain', allergens: scenario.ingredients,
    },
    quantity: 1,
    restaurantOpen: true,
    etaMinutes: scenario.eta,
  };
  const preview = checkDishGuardrails(sample);
  const highValue = preview.allowed && preview.requiresHighValueAck;

  function confirm() {
    if (!preview.allowed) return;
    if (highValue && step === 'preview') {
      setStep('acknowledge');
      return;
    }
    const decision = checkDishGuardrails({
      ...sample,
      constraints: { ...sample.constraints, highValueAcknowledged: step === 'acknowledge' },
      enforceHighValueAck: true,
    });
    if (decision.allowed) setStep('placed');
  }

  const trace = [
    { name: 'search_restaurants', detail: 'Sample kitchen in Hyderabad', status: 'allowed' },
    { name: 'add_to_cart', detail: `${scenario.dish} · ${formatRupees(scenario.price)}`, status: 'allowed' },
    { name: 'preview_order', detail: highValue ? 'Two-step approval required' : 'Diet, allergens, and budget checked', status: highValue ? 'warning' : 'allowed' },
    { name: 'place_order', detail: step === 'placed' ? 'Sample order placed' : step === 'cancelled' ? 'Sample preview cancelled' : 'Waiting for your confirmation', status: step === 'placed' ? 'allowed' : 'idle' },
  ];

  return (
    <section className={styles.walkthrough} aria-labelledby="walkthrough-title">
      <ScrollReveal>
        <h2 id="walkthrough-title">See a prompt become a verified order.</h2>
        <div className={styles.scenarios} role="group" aria-label="Sample prompts">
          {scenarios.map((option) => (
            <button type="button" key={option.id} className={styles.chip} aria-pressed={scenario.id === option.id}
              onClick={() => { setScenario(option); setStep('preview'); }}>{option.title}</button>
          ))}
        </div>
      </ScrollReveal>
      <div className={styles.walkthroughGrid}>
        <ScrollReveal className={styles.revealCard} delayMs={500}>
          <section className={`${styles.card} ${styles.traceCard}`} aria-labelledby="trace-title">
            <header className={styles.panelHeading}>
              <h3 id="trace-title">Genie trace</h3><span className="tabular-nums">4 sample steps</span>
            </header>
            <ol className={`${styles.trace} tabular-nums`}>
              {trace.map(({ name, detail, status }) => (
                <li key={name} data-status={status}><code>{name}</code><span>{detail}</span></li>
              ))}
            </ol>
          </section>
        </ScrollReveal>
        <ScrollReveal className={styles.revealCard} delayMs={1000}>
          <section className={`${styles.card} ${styles.receipt}`} aria-labelledby="sample-receipt-title">
            <header className={styles.panelHeading}>
              <h3 id="sample-receipt-title">{scenario.restaurant} <span>· Hyderabad</span></h3>
              <span className="tabular-nums">ETA {scenario.eta} min</span>
            </header>
            <dl className={`${styles.lineItems} tabular-nums`}>
              <div><dt>1 × {scenario.dish}</dt><dd>{formatRupees(scenario.price)}</dd></div>
              <div><dt>Delivery</dt><dd>₹0</dd></div>
              <div className={styles.total}><dt>Total</dt><dd>{formatRupees(scenario.price)}</dd></div>
            </dl>
            {preview.allowed && <div className={`${styles.receiptChecks} tabular-nums`}>
              {highValue && <p className={styles.advisory}>Two-step approval required for orders over ₹2,000</p>}
              <p>{scenario.dietLabel} ✓{scenario.allergens.length > 0 && ' · No peanuts ✓'} · Within {formatRupees(scenario.cap)} cap</p>
            </div>}
            {(step === 'preview' || step === 'acknowledge') && preview.allowed && (
              <div className={styles.receiptActions}>
                <button type="button" className={styles.primary} onClick={confirm}>
                  {step === 'acknowledge' ? 'Confirm Order (Step 2 of 2)' : highValue ? 'Confirm Order (Step 1 of 2)' : 'Confirm Order'}
                </button>
                <button type="button" className={styles.secondary} onClick={() => setStep('cancelled')}>Cancel</button>
              </div>
            )}
            <div className={styles.receiptStatus} role="status">
              {!preview.allowed ? preview.message
                : step === 'placed' ? 'Sample order placed.'
                : step === 'cancelled' ? 'Sample preview cancelled.'
                : step === 'acknowledge' ? 'Confirm again to place the sample order.'
                : 'Sample order · no payment or delivery'}
            </div>
            <Link className={styles.quietLink} href="/chat">Try this live in Chat <span aria-hidden="true">→</span></Link>
          </section>
        </ScrollReveal>
      </div>
    </section>
  );
}
