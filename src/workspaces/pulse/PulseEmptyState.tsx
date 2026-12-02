import type { ReactNode } from 'react';

export function PulseEmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <section className="product-empty-state">
      <div className="product-empty-state__trace" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
      <h2>{title}</h2>
      <p>{detail}</p>
      {action}
    </section>
  );
}
