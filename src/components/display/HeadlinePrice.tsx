import type { Headline } from '../../prices/headline';
import { headlineLabel, headlineParts } from '../../prices/priceText';

/** The price as drawn, its two parts each kept whole, so a narrow place breaks the line between them and not inside an amount. */
export function PriceParts({ price }: { price: Headline }) {
  const [first, second] = headlineParts(price);
  return (
    <>
      <span style={{ whiteSpace: 'nowrap' }}>{first}</span> <span style={{ whiteSpace: 'nowrap' }}>{second}</span>
    </>
  );
}

/** The card's price, drawn and spoken (as the Stores section does: the drawn one hidden from screen readers). */
export function HeadlinePrice({ price }: { price: Headline }) {
  return (
    <>
      <span aria-hidden="true">
        <PriceParts price={price} />
      </span>
      <span class="sr-only">{headlineLabel(price)}</span>
    </>
  );
}
