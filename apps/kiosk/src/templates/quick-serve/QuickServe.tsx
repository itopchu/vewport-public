import { useMemo, useState } from 'react';
import type { KioskAppContext, KioskEventAck, ScreenInputEvent } from '@vewport/shared-types';
import './quick-serve.css';
import { useCart } from '../../cart';
import { activeLocale, label } from '../../theme';
import { formatMinor } from '../../money';
import { CategoryTabs } from '../../components/CategoryTabs';
import { ProductCard } from '../../components/ProductCard';
import { QtyStepper } from '../../components/QtyStepper';
import { Bag, Check, ChevronLeft, Trash } from '../../components/icons';

interface QuickServeProps {
  context: KioskAppContext;
  /** Forward an event to the host; null ack in demo / on timeout. */
  send: (event: ScreenInputEvent) => Promise<KioskEventAck | null>;
  /** Keep the host idle timer alive on interaction. */
  ping: () => void;
  /** True when running standalone (no live host) — labels + fakes the order. */
  demo: boolean;
}

type View = 'menu' | 'review' | 'confirm';
interface Placed {
  queueNumber: number | null;
  orderId: string | null;
}

export function QuickServe({ context, send, ping, demo }: QuickServeProps): JSX.Element {
  const theme = context.theme;
  const catalog = context.catalog;
  const locale = activeLocale(theme);
  const cart = useCart();
  const [view, setView] = useState<View>('menu');
  const [section, setSection] = useState<string>('all');
  const [submitting, setSubmitting] = useState(false);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currency = catalog?.currency ?? 'EUR';

  const visibleItems = useMemo(() => {
    const items = catalog?.items ?? [];
    return section === 'all' ? items : items.filter((i) => i.sectionId === section);
  }, [catalog, section]);

  const inCart = (id: string): number =>
    cart.lines.find((l) => l.item.id === id)?.quantity ?? 0;

  if (!catalog) {
    return (
      <main className="k-app">
        <div className="k-empty">This kiosk has no menu yet.</div>
      </main>
    );
  }

  const placeOrder = async (): Promise<void> => {
    if (cart.count === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const ack = await send({
        action: 'order:submit',
        data: { catalogId: context.catalogId ?? catalog.id, items: cart.toOrderItems() },
      });
      if (ack && ack.accepted) {
        setPlaced({ queueNumber: ack.queueNumber ?? null, orderId: ack.orderId ?? null });
        cart.clear();
        setView('confirm');
      } else if (demo) {
        setPlaced({ queueNumber: null, orderId: null });
        cart.clear();
        setView('confirm');
      } else {
        setError(ack?.reason ?? 'Could not place the order. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const startOver = (): void => {
    cart.clear();
    setPlaced(null);
    setSection('all');
    setView('menu');
  };

  const finish = (): void => {
    void send({ action: 'session:end' });
    startOver();
  };

  return (
    <main className="k-app">
      <header className="k-header">
        {theme?.logoUrl ? (
          <img className="k-logo" src={theme.logoUrl} alt="" />
        ) : (
          <div>
            <h1 className="k-title">{context.screenName}</h1>
            {theme?.welcomeHeadline ? (
              <div className="k-subtitle">{theme.welcomeHeadline}</div>
            ) : null}
          </div>
        )}
        {demo ? <span className="k-demo-badge">Demo</span> : null}
      </header>

      {view === 'menu' && (
        <>
          <CategoryTabs sections={catalog.sections} active={section} onSelect={(s) => { ping(); setSection(s); }} />
          <div className="k-menu">
            <div className="k-grid">
              {visibleItems.map((item) => (
                <ProductCard
                  key={item.id}
                  item={item}
                  locale={locale}
                  inCart={inCart(item.id)}
                  soldOutLabel={label(theme, 'soldOut')}
                  addLabel={label(theme, 'orderCta')}
                  onAdd={(it) => { ping(); cart.add(it); }}
                />
              ))}
            </div>
          </div>
          {cart.count > 0 && (
            <div className="k-cartbar">
              <span className="k-iconbtn" aria-hidden="true"><Bag /></span>
              <div className="k-cartbar-info">
                <span className="k-cartbar-count">
                  {cart.count} {cart.count === 1 ? 'item' : 'items'}
                </span>
                <span className="k-cartbar-total">
                  {formatMinor(cart.subtotalMinor, currency, locale)}
                </span>
              </div>
              <button type="button" className="k-btn k-btn--grow" onClick={() => { ping(); setView('review'); }}>
                {label(theme, 'reviewCta')}
              </button>
            </div>
          )}
        </>
      )}

      {view === 'review' && (
        <div className="k-review">
          <div className="k-review-head">
            <button type="button" className="k-iconbtn" aria-label="Back" onClick={() => setView('menu')}>
              <ChevronLeft />
            </button>
            <h2 className="k-review-title">{label(theme, 'cartTitle')}</h2>
          </div>
          {cart.lines.length === 0 ? (
            <div className="k-empty">{label(theme, 'emptyCart')}</div>
          ) : (
            <div className="k-review-list">
              {cart.lines.map((l) => (
                <div key={l.item.id} className="k-line">
                  <span className="k-line-name">{l.item.name}</span>
                  <QtyStepper
                    quantity={l.quantity}
                    onChange={(n) => { ping(); cart.setQty(l.item.id, n); }}
                    label={l.item.name + ' quantity'}
                  />
                  <span className="k-line-price">
                    {formatMinor(l.item.priceMinor * l.quantity, currency, locale)}
                  </span>
                  <button type="button" className="k-iconbtn" aria-label={'Remove ' + l.item.name} onClick={() => cart.remove(l.item.id)}>
                    <Trash size={20} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="k-review-foot">
            {error ? <div role="alert" style={{ color: 'var(--k-danger)' }}>{error}</div> : null}
            <div className="k-total-row">
              <span className="k-total-label">{label(theme, 'total')}</span>
              <span className="k-total-val">{formatMinor(cart.subtotalMinor, currency, locale)}</span>
            </div>
            <button
              type="button"
              className="k-btn k-btn--block"
              disabled={cart.count === 0 || submitting}
              onClick={() => void placeOrder()}
            >
              {submitting ? '…' : label(theme, 'placeCta')}
            </button>
          </div>
        </div>
      )}

      {view === 'confirm' && (
        <div className="k-confirm">
          <span className="k-confirm-check" aria-hidden="true"><Check size={44} /></span>
          <h2 className="k-confirm-thanks">{label(theme, 'thanks')}</h2>
          {placed?.queueNumber != null ? (
            <>
              <div className="k-confirm-label">{label(theme, 'nowServing')}</div>
              <div className="k-number" data-testid="k-queue-number">{placed.queueNumber}</div>
            </>
          ) : (
            <div className="k-confirm-label">
              {demo ? 'Demo order — connect a screen for a live number.' : 'Your order is in.'}
            </div>
          )}
          <div className="k-confirm-actions">
            <button type="button" className="k-btn k-btn--ghost" onClick={finish}>
              {label(theme, 'done')}
            </button>
            <button type="button" className="k-btn" onClick={startOver}>
              {label(theme, 'newOrder')}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
