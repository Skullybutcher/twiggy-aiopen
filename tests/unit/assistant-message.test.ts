import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import AssistantMessage from '@/components/chat/AssistantMessage';

vi.mock('@/components/chat/chat.module.css', () => ({ default: {} }));

describe('assistant message formatting', () => {
  it('renders Markdown headings, lists, emphasis and code', () => {
    const content = '### Options\n\n- **Veg Biryani**\n- *Paneer Wrap*\n\nUse `preview_order`.';
    const html = renderToStaticMarkup(createElement(AssistantMessage, { content }));

    expect(html).toContain('<h3>Options</h3>');
    expect(html).toContain('<li><strong>Veg Biryani</strong></li>');
    expect(html).toContain('<li><em>Paneer Wrap</em></li>');
    expect(html).toContain('<code>preview_order</code>');
  });

  it('ignores raw HTML and image embeds and rejects unsafe link destinations', () => {
    const content = '<script>alert(1)</script>\n\n![image](https://example.test/image)\n\n[bad](javascript:alert%281%29) [menu](/restaurants)';
    const html = renderToStaticMarkup(createElement(AssistantMessage, { content }));

    expect(html).not.toMatch(/<script|<img|javascript:/);
    expect(html).toContain('<a href="/restaurants">menu</a>');
  });

  it('keeps the tracking link on a server-confirmed placement', () => {
    const orderId = '12345678-1234-1234-1234-123456789abc';
    const html = renderToStaticMarkup(createElement(AssistantMessage, { content: `Order ${orderId}: PLACED`, orderId }));

    expect(html).toContain(`href="/orders/${orderId}"`);
    expect(html).toContain(': PLACED');
  });
});
