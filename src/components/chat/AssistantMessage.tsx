import Link from 'next/link';
import Markdown from 'react-markdown';
import styles from './chat.module.css';

export default function AssistantMessage({ content, orderId }: { content: string; orderId?: string }) {
  const orderLabel = `Order ${orderId}`;
  if (orderId && content.startsWith(`${orderLabel}: `)) {
    return <p className={styles.messageText}>
      <Link href={`/orders/${orderId}`}>{orderLabel}</Link>{content.slice(orderLabel.length)}
    </p>;
  }

  return <div className={styles.markdown}>
    <Markdown skipHtml disallowedElements={['img']}>{content}</Markdown>
  </div>;
}
