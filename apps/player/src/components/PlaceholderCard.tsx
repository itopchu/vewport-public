import { useEffect, useRef } from 'react';
import {
  buildPlaceholderCard,
  PLACEHOLDER_WAITING,
} from '../engine/placeholder-card';

/**
 * React wrapper over the shared placeholder card
 * ({@link buildPlaceholderCard}) so the boot screen — which runs BEFORE any
 * `PlayerConfig` exists and therefore before a `ContentRenderer` can be
 * built — paints the exact same designed state the engine paints later,
 * instead of a second, ad-hoc "something went wrong" visual.
 *
 * The card is imperative DOM (one implementation, shared with the engine), so
 * this component owns only its host node and the card's lifecycle.
 */
interface PlaceholderCardProps {
  /** Screen name to display; '' when the device has not paired yet. */
  screenName: string;
  /** Short plain-English state line. */
  subline?: string;
  /** Optional reassurance line ("Retrying automatically."). */
  detail?: string;
}

export function PlaceholderCard({
  screenName,
  subline = PLACEHOLDER_WAITING,
  detail,
}: PlaceholderCardProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const card = buildPlaceholderCard({ screenName, subline, detail });
    host.appendChild(card.el);
    return () => {
      card.dispose();
      if (card.el.parentNode === host) {
        host.removeChild(card.el);
      }
    };
  }, [screenName, subline, detail]);

  return <div ref={hostRef} />;
}
