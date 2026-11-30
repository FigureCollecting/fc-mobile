import { createPortal } from 'preact/compat';
import type { Figure } from '@figurecollecting/fc-shared';
import { Style } from '../../styles/Style';
import { useBackToClose } from '../../hooks/useBackToClose';
import { BARCODES_MAX, StorePricesError, useStorePrices, type StorePrices, type StorePricesFailure } from '../../hooks/useStorePrices';
import type { LocalFigure } from '../../local/figures';
import type { GroupView, HeadView, Money, OfferView, StoreView } from '../../prices/compareView';
import { availabilityText, conditionText, formatDay, formatMoney, moneyLabel, offerTypeText, shippingText, storeName, taxText, verdictWords } from '../../prices/priceText';

/**
 * PRC-1 (STORES-TAB v1): the figure card's Stores section. One block per store, in the order the spine sends them, with
 * every offer: its native price (no conversion yet: PRC-2), tax and shipping as labels, a deposit as "deposit X, full price
 * unknown" when the full price is not known, condition (the spine's effective one) and offer type, availability, the
 * spine's verdict when it is not orderable, "may be another edition" when the spine flags it, and the day it was last
 * seen; a stale offer says so, and the store shows its last known orderable price with that price's own date. MFC is the maker's list
 * price, not a store. Editions stand as their own blocks; heads the figure's barcode names that are not yet linked to it
 * stand in a collapsed "Same barcode, not yet linked" group. Nothing here picks across stores, editions or heads.
 *
 * No "open at the store" link yet: Compare does not serve an offer's listing URL today (PRC-0 adds it).
 * Portaled above the Info viewer's own layers, as the Photos sheet is.
 */
interface StoresSheetProps {
  figure: Figure;
  open: boolean;
  onClose: () => void;
}

export function StoresSheet({ figure, open, onClose }: StoresSheetProps) {
  if (!open) return null;
  return createPortal(<Sheet figure={figure} onClose={onClose} />, document.body);
}

function Sheet({ figure, onClose }: { figure: Figure; onClose: () => void }) {
  const local = (figure as Partial<LocalFigure>).local;
  const headId = local?.headId;
  const prices = useStorePrices(headId, local?.gtin14s ?? []);
  useBackToClose(onClose);
  return (
    <>
      <div class="stores-sheet__backdrop" onClick={onClose} />
      <section class="stores-sheet" role="dialog" aria-label="Stores">
        <header class="stores-sheet__head">
          <h2 class="stores-sheet__title">Stores</h2>
          <button type="button" class="stores-sheet__close" aria-label="Close stores" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M18 6L6 18" />
              <path d="M6 6l12 12" />
            </svg>
          </button>
        </header>
        <div class="stores-sheet__body">
          {headId === undefined ? (
            <p class="stores-sheet__note">No store listings for this figure yet.</p>
          ) : prices.offline ? (
            <p class="stores-sheet__note">Connect to see store prices.</p>
          ) : prices.data !== undefined ? (
            <Prices data={prices.data} />
          ) : prices.error ? (
            <Failure reason={prices.error instanceof StorePricesError ? prices.error.reason : 'failed'} retry={() => void prices.refetch()} />
          ) : prices.fetchStatus === 'fetching' ? (
            <p class="stores-sheet__note" role="status">
              Loading store prices
            </p>
          ) : (
            <p class="stores-sheet__note">Sign in to see store prices.</p>
          )}
        </div>
      </section>
      <Style css={CSS} />
    </>
  );
}

const FAILURE: Record<StorePricesFailure, string> = {
  unreachable: 'Connect to see store prices.',
  timeout: 'Store prices took too long to answer.',
  unreadable: 'Store prices could not be read.',
  failed: 'Store prices could not be loaded.',
};

function Failure({ reason, retry }: { reason: StorePricesFailure; retry: () => void }) {
  return (
    <div class="stores-sheet__failure">
      <p class="stores-sheet__note">{FAILURE[reason]}</p>
      {reason !== 'unreadable' && (
        <button type="button" class="stores-sheet__retry" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

function Prices({ data }: { data: StorePrices }) {
  const ownStores = data.own.flatMap((h) => h.stores);
  const editions = data.own.flatMap((h) => h.editions);
  const notAsked = Math.max(0, data.barcodes.total - BARCODES_MAX);
  return (
    <>
      <div class="stores-sheet__group" role="group" aria-label="This figure">
        {ownStores.length === 0 && editions.length === 0 ? <p class="stores-sheet__note">No store listings for this figure yet.</p> : <Stores stores={ownStores} redacted={data.redacted} />}
      </div>
      {editions.map((e) => (
        <Edition key={e.id} edition={e} redacted={data.redacted} />
      ))}
      {data.skipped > 0 && <p class="stores-sheet__note">Some store entries could not be read.</p>}
      {data.barcodes.failed && <p class="stores-sheet__note">Couldn't check this figure's barcode for listings not yet linked.</p>}
      {notAsked > 0 && <p class="stores-sheet__note">{`+${notAsked} more barcode${notAsked === 1 ? '' : 's'} not checked for listings not yet linked.`}</p>}
      {data.sameBarcode.length > 0 && <SameBarcode heads={data.sameBarcode} redacted={data.redacted} />}
    </>
  );
}

function Edition({ edition, redacted }: { edition: GroupView; redacted: boolean }) {
  const base = edition.label ?? (edition.kind === 'parent' ? 'Main listing' : edition.kind === 'other' ? 'Another listing' : 'Another edition');
  const label = edition.of !== undefined ? `${base}, edition of ${edition.of}` : base;
  return (
    <div class="stores-sheet__group stores-sheet__edition" role="group" aria-label={edition.kind === 'parent' || edition.kind === 'other' ? label : `Edition: ${label}`}>
      <h3 class="stores-sheet__group-title">{label}</h3>
      {edition.stores.length === 0 ? <p class="stores-sheet__note">No store listings for this edition yet.</p> : <Stores stores={edition.stores} redacted={redacted} />}
    </div>
  );
}

/** STORES1 b: shown, labelled, collapsed; each head its own blocks, nothing compared across them or with this figure. */
function SameBarcode({ heads, redacted }: { heads: HeadView[]; redacted: boolean }) {
  return (
    <div class="stores-sheet__group stores-sheet__same" role="group" aria-label="Same barcode, not yet linked">
      <details>
        <summary class="stores-sheet__group-title">{`Same barcode, not yet linked (${heads.length})`}</summary>
        <p class="stores-sheet__note">Listed under this figure's barcode but not joined to this figure yet: each may be another release or another item, and its prices are not compared with this figure's.</p>
        {heads.map((h, i) => (
          <div key={h.id} class="stores-sheet__other" role="group" aria-label={`Not yet linked listing ${i + 1}`}>
            {h.stores.length === 0 && h.editions.length === 0 ? <p class="stores-sheet__note">No store listings.</p> : <Stores stores={h.stores} redacted={redacted} />}
            {h.editions.map((e) => (
              <Edition key={e.id} edition={e} redacted={redacted} />
            ))}
          </div>
        ))}
      </details>
    </div>
  );
}

/** The stores in the order served, MFC's list price after them (it is not a store). */
function Stores({ stores, redacted }: { stores: StoreView[]; redacted: boolean }) {
  const ordered = [...stores.filter((s) => s.source !== 'mfc'), ...stores.filter((s) => s.source === 'mfc')];
  return (
    <>
      {ordered.map((s, i) => (
        <StoreBlock key={`${s.source}-${i}`} store={s} redacted={redacted} />
      ))}
    </>
  );
}

function StoreBlock({ store, redacted }: { store: StoreView; redacted: boolean }) {
  const mfc = store.source === 'mfc';
  const name = storeName(store.source);
  return (
    <section class="stores-sheet__store" aria-label={mfc ? `${name} list price` : name} data-source={store.source}>
      <h3 class="stores-sheet__store-name">{name}</h3>
      {mfc && <p class="stores-sheet__note">The maker's list price as MFC records it, not a store.</p>}
      {store.offers.length === 0 ? (
        <p class="stores-sheet__note">No offers listed.</p>
      ) : (
        <ul class="stores-sheet__offers">
          {store.offers.map((o, i) => (
            <OfferRow key={i} offer={o} redacted={redacted} mfc={mfc} />
          ))}
        </ul>
      )}
      {store.lastKnown.map((l) => {
        const day = formatDay(l.asOf);
        return (
          <p key={l.condition} class="stores-sheet__last-known">
            {`Last known orderable (${conditionText(l.condition)}): ${formatMoney(l)}${day === undefined ? '' : ` on ${day}`}`}
          </p>
        );
      })}
    </section>
  );
}

/** The price as drawn (hidden from screen readers) beside the words they read: a span takes no aria-label. */
function Spoken({ class: cls, money, before = '', after = '', old }: { class: string; money: Money; before?: string; after?: string; old: boolean }) {
  return (
    <span class={cls}>
      <span aria-hidden="true">{`${before}${formatMoney(money)}${after}`}</span>
      <span class="sr-only">{`${before}${moneyLabel(money)}${after}${old ? ', an old price' : ''}`}</span>
    </span>
  );
}

function MainPrice({ offer, stale }: { offer: OfferView; stale: boolean }) {
  if (offer.price !== undefined) return <Spoken class="stores-sheet__price" money={offer.price} old={stale} />;
  if (offer.deposit !== undefined) {
    const tail = offer.deposit.fullKnown ? '' : ', full price unknown';
    return <Spoken class="stores-sheet__price stores-sheet__price--deposit" money={offer.deposit} before="Deposit " after={tail} old={stale} />;
  }
  if (offer.reference !== undefined) return <span class="stores-sheet__price stores-sheet__price--list">{`${referenceWord(offer.reference.kind)} ${formatMoney(offer.reference)}`}</span>;
  return <span class="stores-sheet__note">No price listed</span>;
}

const referenceWord = (kind: string | undefined) => (kind === 'reference' ? 'Reference price' : 'List price');

function OfferRow({ offer, redacted, mfc }: { offer: OfferView; redacted: boolean; mfc: boolean }) {
  const stale = offer.verdict?.freshness === 'stale';
  // price_claim.as_of is the time of each observation: the day the price (or, with none, the deposit) was last seen
  const day = formatDay(offer.price?.asOf ?? offer.deposit?.asOf);
  // the spine's verdict in words (one table: priceText VERDICT_WORDS); MFC is not a store
  const words = mfc || offer.verdict === undefined ? undefined : verdictWords(offer.verdict.verdict, offer.verdict.qualifier);
  const blocked = words?.hideAvailability === true;
  // the stale line already says an old offer is unconfirmed
  const verdict = words === undefined || (stale && words.quietWhenStale) ? undefined : words.text;
  const labels = [
    offer.editionAmbiguous ? 'May be another edition' : undefined,
    ...(mfc
      ? []
      : [
          conditionText(offer.condition),
          offerTypeText(offer.offerType),
          offer.price === undefined ? undefined : taxText(offer.price.taxInclusion),
          offer.price === undefined ? undefined : shippingText(offer.price.shippingInclusion),
          // a store's "preorder" is not drawn beside the spine's "can't order now" or "order window ended"
          offer.availability === undefined || blocked ? undefined : availabilityText(offer.availability.state),
        ]),
  ].filter((l): l is string => l !== undefined);
  return (
    <li class="stores-sheet__offer" data-stale={String(stale)} data-verdict={offer.verdict?.verdict} data-blocked={blocked ? 'true' : undefined} data-edition-ambiguous={offer.editionAmbiguous ? 'true' : undefined}>
      <div class="stores-sheet__amounts">
        <MainPrice offer={offer} stale={stale} />
        {offer.price !== undefined && offer.deposit !== undefined && <span class="stores-sheet__aside">{`Deposit ${formatMoney(offer.deposit)}`}</span>}
        {offer.price !== undefined && offer.reference !== undefined && <span class="stores-sheet__aside">{`${referenceWord(offer.reference.kind)} ${formatMoney(offer.reference)}`}</span>}
      </div>
      {labels.length > 0 && (
        <p class="stores-sheet__labels">
          {labels.map((l) => (
            <span key={l} class="stores-sheet__label">
              {l}
            </span>
          ))}
        </p>
      )}
      {verdict !== undefined && <p class="stores-sheet__verdict">{verdict}</p>}
      {stale ? <p class="stores-sheet__when stores-sheet__when--stale">{day === undefined ? 'Not seen recently: may have changed' : `Not seen recently: may have changed since ${day}`}</p> : day !== undefined && <p class="stores-sheet__when">{`Seen ${day}`}</p>}
      {!mfc && redacted && <p class="stores-sheet__when">Stock count: not available to you</p>}
      {!mfc && !redacted && offer.stock !== undefined && <p class="stores-sheet__when">{`${offer.stock} in stock`}</p>}
    </li>
  );
}

const CSS = `
  .stores-sheet__backdrop {
    position: fixed;
    inset: 0;
    z-index: 100010;
    background: var(--overlay);
  }

  .stores-sheet {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 100011;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-height: min(85dvh, 760px);
    max-width: 720px;
    margin: 0 auto;
    padding: var(--space-2) var(--space-page) calc(var(--space-3) + var(--safe-area-bottom));
    background: var(--surface-secondary);
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    box-shadow: var(--shadow-lg);
    box-sizing: border-box;
  }

  .stores-sheet__head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .stores-sheet__title {
    margin: 0;
    font-size: var(--font-lg);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
  }

  .stores-sheet__close {
    margin-left: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-full);
    color: var(--text-secondary);
  }

  .stores-sheet__body {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior-y: contain;
  }

  .stores-sheet__group {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .stores-sheet__group-title {
    margin: 0;
    font-size: var(--font-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
  }

  .stores-sheet__same summary {
    cursor: pointer;
    padding: var(--space-1) 0;
  }

  .stores-sheet__same details[open] > * + * {
    margin-top: var(--space-2);
  }

  .stores-sheet__store {
    padding: var(--space-2);
    border-radius: var(--radius-md);
    background: var(--surface-tertiary);
  }

  .stores-sheet__store[data-source='mfc'] {
    background: transparent;
    border: 1px dashed var(--border-default);
  }

  .stores-sheet__store-name {
    margin: 0 0 var(--space-1);
    font-size: var(--font-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
  }

  .stores-sheet__offers {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .stores-sheet__offer + .stores-sheet__offer {
    padding-top: var(--space-2);
    border-top: 1px solid var(--border-subtle);
  }

  .stores-sheet__amounts {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-2);
  }

  .stores-sheet__price {
    font-size: var(--font-lg);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
  }

  .stores-sheet__price--deposit,
  .stores-sheet__price--list {
    font-size: var(--font-sm);
  }

  .stores-sheet__offer[data-stale='true'] .stores-sheet__price,
  .stores-sheet__offer[data-blocked='true'] .stores-sheet__price {
    color: var(--text-secondary);
  }

  .stores-sheet__verdict {
    margin: var(--space-1) 0 0;
    font-size: var(--font-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--accent-warning);
  }

  .stores-sheet__aside,
  .stores-sheet__when,
  .stores-sheet__last-known,
  .stores-sheet__note {
    margin: 0;
    font-size: var(--font-xs);
    color: var(--text-secondary);
  }

  .stores-sheet__when--stale {
    color: var(--accent-warning);
  }

  .stores-sheet__labels {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin: var(--space-1) 0 0;
  }

  .stores-sheet__label {
    padding: 1px var(--space-1);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    font-size: var(--font-xs);
    color: var(--text-secondary);
  }

  .stores-sheet__last-known {
    margin-top: var(--space-1);
  }

  .stores-sheet__retry {
    margin-top: var(--space-1);
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-full);
    background: var(--surface-tertiary);
    color: var(--text-primary);
  }
`;
