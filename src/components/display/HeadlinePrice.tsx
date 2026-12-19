import { Fragment } from 'preact';
import type { Headline } from '../../prices/headline';
import { headlineLabel, headlineWords } from '../../prices/priceText';

/** The price as drawn, each word kept whole, so a narrow place breaks the line between words and never inside an amount. */
export function PriceParts({ price }: { price: Headline }) {
  return (
    <>
      {headlineWords(price).map((word, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span style={{ whiteSpace: 'nowrap' }}>{word}</span>
        </Fragment>
      ))}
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
