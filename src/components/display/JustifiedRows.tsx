import { useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Figure } from '@figurecollecting/fc-shared';
import type { VirtualItem } from '@tanstack/virtual-core';
import { packJustified } from './packJustified';
import { ROW_HEIGHT } from './density';
import type { Density } from './density';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useVirtualizer } from '../../hooks/useVirtualizer';
import { useScrollParent } from '../../hooks/useScrollParent';
import { Style } from '../../styles/Style';
import { SyncBadge } from '../sync/SyncBadge';
import { QueuedBadge } from '../sync/QueuedBadge';
import type { LocalMeta } from '../../local/figures';
import { useBrokenImages } from '../../hooks/useBrokenImages';
import { priceOf } from '../../prices/headline';
import { headlineLabel, headlineText } from '../../prices/priceText';
import { PriceParts } from './HeadlinePrice';
import { useUnfitPrices } from './priceFit';

const ROW_GAP_PX = 2;

interface JustifiedRowsProps {
  figures: Figure[];
  density: Density;
  onSelect?: (figure: Figure, index: number) => void;
  /** Bottom-gradient nameplate caption over each item. Defaults off. */
  labels?: boolean;
  /** Watermark pinned to the bottom-right of the whole rows container. */
  watermark?: ComponentChildren;
  /** Select mode: whether a figure is selected (each tile then reports aria-pressed). */
  isSelected?: (figure: Figure) => boolean;
}

/** The local-store state of an item (src/local/figures.ts); fixture figures have none. */
const localOf = (figure: Figure): Pick<LocalMeta, 'kind' | 'sync' | 'asOf' | 'queued'> | undefined =>
  (figure as Figure & { local?: LocalMeta }).local;

/**
 * Display B — justified rows: fixed row height, native-aspect widths,
 * edge-to-edge, always uncropped.
 */
export function JustifiedRows({ figures, density, onSelect, labels, watermark, isSelected }: JustifiedRowsProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(hostRef, 360);
  const rows = packJustified(figures, width, ROW_HEIGHT[density]);
  // An image that fails to load is drawn as the placeholder plate (ADDR-1), never a blank tile.
  const images = useBrokenImages();
  const shownUrl = (f: Figure): string | undefined => (images.broken(f.imageUrl) ? undefined : f.imageUrl);
  // HL-APP A8: the prices that did not fit their tile as laid out; measured again on any change of what sizes the tiles
  const unfitPrices = useUnfitPrices(hostRef, `${width}|${density}|${labels === true}`);

  // Virtualize by ROW against the app's own page scroll container — not a
  // nested scrollbox — so collections of 1000+ figures stay smooth. Falls
  // back to rendering every row when no `.app-content` ancestor is found
  // (e.g. the component mounted in isolation in tests). Row heights are
  // already known exactly from packJustified, so estimateSize is exact,
  // not an estimate.
  const scrollParent = useScrollParent(hostRef);
  const fallbackRowHeight = ROW_HEIGHT[density];
  const rowVirtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count: rows.length,
    getScrollElement: () => scrollParent,
    estimateSize: (index) => rows[index]?.height ?? fallbackRowHeight,
    gap: ROW_GAP_PX,
    overscan: 3,
  });
  const virtualRows: VirtualItem[] = scrollParent
    ? rowVirtualizer.getVirtualItems()
    : (() => {
        let offset = 0;
        return rows.map((row, index) => {
          const item = { key: index, index, start: offset, end: offset + row.height, size: row.height, lane: 0 };
          offset += row.height + ROW_GAP_PX;
          return item;
        });
      })();
  const totalHeightPx = scrollParent
    ? rowVirtualizer.getTotalSize()
    : rows.reduce((sum, r) => sum + r.height, 0) + Math.max(0, rows.length - 1) * ROW_GAP_PX;
  const watermarkHeightPx = Math.min(Math.round(totalHeightPx * 0.21), 120);

  return (
    <div class="jrows" ref={hostRef} style={{ height: `${totalHeightPx}px` }}>
      {/* HL-APP: the tile price's font, never seen; its size tells priceFit the text size changed */}
      <span class="jrows__font-probe" aria-hidden="true">
        $0
      </span>
      {virtualRows.map((vRow) => {
        const row = rows[vRow.index];
        if (!row) return null;
        return (
          <div
            key={vRow.key}
            class="jrows__row"
            style={{ height: `${row.height}px`, transform: `translateY(${vRow.start}px)` }}
          >
            {row.items.map((item) => {
              const local = localOf(item.figure);
              // HL-APP: the lowest price, over the name: both stand on the tile's bottom edge, so a price that comes or goes moves neither
              const price = priceOf(item.figure);
              // drawn only where the whole of it fits the tile (priceFit.ts); spoken either way
              const priceKey = price === undefined ? undefined : `${item.figure._id}|${Math.round(item.w)}|${headlineText(price)}`;
              const unfit = priceKey !== undefined && unfitPrices.has(priceKey);
              const priceLine = price !== undefined && !unfit && (
                <span class="jrows__price">
                  <PriceParts price={price} />
                </span>
              );
              const quantity = item.figure.quantity ?? 1;
              const badgeId = local === undefined ? undefined : `sync-${item.figure._id}-${local.kind}`;
              // IMPORT-FILL U6a: a placeholder has no card, so no image: its plate says it is queued for lookup
              const queuedId = local?.queued === true && !shownUrl(item.figure) ? `queued-${item.figure._id}-${local.kind}` : undefined;
              return (
                <button
                  key={item.figure._id}
                  class={`jrows__item ${isSelected?.(item.figure) ? 'jrows__item--selected' : ''}`}
                  style={{ width: `${item.w}px` }}
                  type="button"
                  data-index={item.index}
                  data-sync={local?.sync}
                  data-quantity={local === undefined ? undefined : quantity}
                  data-price-fit={unfit ? 'no' : undefined}
                  data-price-key={priceLine ? priceKey : undefined}
                  aria-describedby={queuedId === undefined ? badgeId : `${badgeId} ${queuedId}`}
                  aria-pressed={isSelected === undefined ? undefined : isSelected(item.figure)}
                  onClick={onSelect ? () => onSelect(item.figure, item.index) : undefined}
                >
                  {shownUrl(item.figure) ? (
                    <img class="jrows__img" src={shownUrl(item.figure)} alt="" loading="lazy" crossOrigin="anonymous" onError={() => images.failed(item.figure.imageUrl!)} />
                  ) : (
                    // A placeholder plate (MG-2): no image anywhere, so the figure's name.
                    <span class="jrows__plate" aria-hidden="true">
                      {queuedId !== undefined && <QueuedBadge id={queuedId} />}
                      {priceLine}
                      <span class="jrows__plate-name">{item.figure.name}</span>
                      {item.figure.manufacturer && <span class="jrows__plate-mfr">{item.figure.manufacturer}</span>}
                    </span>
                  )}
                  {(labels || priceLine) && shownUrl(item.figure) && (
                    <span class="jrows__caption" aria-hidden="true">
                      {priceLine}
                      {labels && <span class="jrows__caption-name">{item.figure.name}</span>}
                      {labels && item.figure.manufacturer && (
                        <span class="jrows__caption-mfr">{item.figure.manufacturer}</span>
                      )}
                    </span>
                  )}
                  {(quantity > 1 || local !== undefined) && (
                    // The count and the badge share the top edge: the count at the right, the badge
                    // beside it where it fits whole, else on the line below, so each word stays whole.
                    <span class="jrows__corner" aria-hidden="true">
                      {quantity > 1 && <span class="jrows__count">×{quantity}</span>}
                      {local !== undefined && (
                        <span class="jrows__sync">
                          <SyncBadge sync={local.sync} asOf={local.asOf} id={badgeId!} />
                        </span>
                      )}
                    </span>
                  )}
                  <span class="sr-only">{price === undefined ? item.figure.name : `${item.figure.name}, ${headlineLabel(price)}`}</span>
                </button>
              );
            })}
          </div>
        );
      })}

      {watermark && (
        <div class="jrows__watermark" style={{ height: `${watermarkHeightPx}px` }}>
          {watermark}
        </div>
      )}

      <Style css={`
        /* Height is set explicitly (inline style) to the packed/virtualized
           content size — rows below are virtualized-list items, positioned
           by transform, not stacked in normal flow. */
        .jrows {
          position: relative;
          width: 100%;
        }

        .jrows__watermark {
          position: absolute;
          right: 10px;
          bottom: 10px;
          z-index: 1;
        }

        /* Virtualized list item: absolutely positioned, placed via translateY. */
        .jrows__row {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          display: flex;
          gap: 2px;
          overflow: hidden;
        }

        .jrows__item {
          position: relative;
          flex-shrink: 0;
          height: 100%;
          padding: 0;
          background: var(--surface-secondary);
          -webkit-user-select: none;
          user-select: none;
          -webkit-touch-callout: none;
        }

        .jrows__item:active {
          opacity: 0.85;
        }

        .jrows__img {
          width: 100%;
          height: 100%;
          /* NEVER crop: the whole figure, native aspect */
          object-fit: contain;
        }

        .jrows__plate {
          position: absolute;
          inset: 0;
          display: flex;
          flex-direction: column;
          justify-content: flex-end;
          gap: 2px;
          padding: 6px;
          text-align: left;
          background: linear-gradient(180deg, var(--surface-tertiary), var(--surface-secondary));
          overflow: hidden;
        }

        .jrows__plate .queued-badge {
          align-self: flex-start;
        }

        /* the price never gives up its room: a long name in large text loses a line first */
        .jrows__price {
          flex: none;
          max-width: 100%;
          font-size: var(--font-2xs);
          font-weight: 600;
          line-height: 1.25;
          text-align: left;
          color: var(--text-primary);
        }

        /* over any picture, a white one too, the price keeps its own dark backing: about 9:1 at the worst (S4) */
        .jrows__caption .jrows__price {
          align-self: flex-start;
          padding: 0 3px;
          border-radius: 3px;
          background: rgba(0, 0, 0, 0.72);
          color: #fff;
        }

        /* the tile price's font (.jrows__price), never seen */
        .jrows__font-probe {
          position: absolute;
          top: 0;
          left: 0;
          visibility: hidden;
          pointer-events: none;
          font-size: var(--font-2xs);
          font-weight: 600;
          line-height: 1.25;
        }

        .jrows__plate-name {
          font-size: var(--font-xs);
          font-weight: 600;
          color: var(--text-primary);
          display: -webkit-box;
          -webkit-line-clamp: 3;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }

        /* the maker keeps its line: in a plate taller than its tile only the name gives up lines (to the price) */
        .jrows__plate-mfr {
          flex: none;
          font-size: var(--font-2xs);
          color: var(--text-tertiary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .jrows__corner {
          position: absolute;
          top: 4px;
          left: 4px;
          right: 4px;
          z-index: 2;
          display: flex;
          flex-direction: row-reverse;
          flex-wrap: wrap;
          align-items: flex-start;
          gap: 2px;
        }

        .jrows__count {
          flex: none;
          padding: 0 5px;
          border-radius: 999px;
          background: var(--brand-500);
          color: #fff;
          font-size: var(--font-xs);
          font-weight: 700;
          line-height: 16px;
        }

        .jrows__sync {
          margin-right: auto;
          text-align: left;
        }

        .jrows__item--selected {
          outline: 3px solid var(--brand-500);
          outline-offset: -3px;
        }

        /* ── Nameplate: bottom-gradient caption over the image ────────────── */
        .jrows__caption {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          z-index: 1;
          display: flex;
          flex-direction: column;
          padding: 10px 6px 4px;
          background: linear-gradient(180deg, transparent, rgba(0, 0, 0, 0.78) 70%);
          pointer-events: none;
        }

        .jrows__caption-name,
        .jrows__caption-mfr {
          max-width: 100%;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        /* Ross: explicit floor exemption for this decorative miniature
           caption only (--font-plate / --font-plate-sub, see tokens.css) —
           7px / 6px, so most real names render
           fully instead of ellipsizing. */
        .jrows__caption-name {
          font-size: var(--font-plate);
          font-weight: 600;
          color: #fff;
        }

        .jrows__caption-mfr {
          font-size: var(--font-plate-sub);
          color: rgba(255, 255, 255, 0.7);
        }
      `} />
    </div>
  );
}
