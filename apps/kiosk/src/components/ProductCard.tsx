import type { KioskCatalogItem } from '@vewport/shared-types';
import { formatMinor } from '../money';
import { Plus } from './icons';

interface ProductCardProps {
  item: KioskCatalogItem;
  locale: string;
  /** Quantity already in the cart (shows a badge), or 0. */
  inCart: number;
  soldOutLabel: string;
  addLabel: string;
  onAdd: (item: KioskCatalogItem) => void;
}

/**
 * A tappable menu item. The whole card is the touch target (adds one to the
 * cart); sold-out items are dimmed, struck, and non-interactive — mirroring the
 * menu widget's "86" styling.
 */
export function ProductCard({
  item,
  locale,
  inCart,
  soldOutLabel,
  addLabel,
  onAdd,
}: ProductCardProps): JSX.Element {
  const soldOut = item.soldOut;
  return (
    <button
      type="button"
      className={'k-card' + (soldOut ? ' k-card--soldout' : '')}
      disabled={soldOut}
      onClick={() => onAdd(item)}
    >
      {item.imageUrl ? (
        <span
          className="k-card-img"
          style={{ backgroundImage: 'url("' + item.imageUrl + '")' }}
          aria-hidden="true"
        />
      ) : (
        <span className="k-card-img k-card-img--empty" aria-hidden="true">
          {item.name.slice(0, 1)}
        </span>
      )}
      <span className="k-card-body">
        <span className="k-card-name">{item.name}</span>
        {item.description ? (
          <span className="k-card-desc">{item.description}</span>
        ) : null}
        <span className="k-card-foot">
          <span className="k-card-price">
            {formatMinor(item.priceMinor, item.currency, locale)}
          </span>
          {soldOut ? (
            <span className="k-card-soldout">{soldOutLabel}</span>
          ) : (
            <span className="k-card-add">
              {inCart > 0 ? <span className="k-card-badge">{inCart}</span> : null}
              <Plus size={18} />
              {addLabel}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
