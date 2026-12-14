/** 虚拟瀑布流，按实际滚动容器和卡片尺寸渲染媒体集合，并按需读取下一页。 */
import {
  Children,
  forwardRef,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ComponentType, HTMLAttributes, ReactElement } from 'react';
import { createPositioner, useMasonry, useResizeObserver, useScrollToIndex } from 'masonic';
import { layout } from '@comfyshop/tokens';
import { defaultMasonryDensity, MasonryDensityContext } from './masonry-density';
import { useScrollMetrics } from './use-scroll-metrics';

export type MediaRendererProps<T> = { data: T; index: number; width: number };
interface FeedProps<T extends { id: string }> {
  items: T[];
  render: ComponentType<MediaRendererProps<T>>;
  resetKey: string;
  scrollRoot?: HTMLElement | null;
  /** 弹框与侧栏切换后，按条目标识恢复浏览位置，不沿用旧列宽的像素偏移。 */
  initialItemId?: string;
  hasNextPage?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  loadMore?: () => Promise<unknown>;
  label: string;
  /** 条目比列数少时减少列数，让仅有的几张卡片占满宽度，至少保留两列。 */
  fillSparse?: boolean;
  /** 原布局的容器宽度（CSS 长度）。按原布局的卡片尺寸估算当前列数。 */
  referenceWidth?: string;
  /** 固定列数，未指定时跟随容器宽度。 */
  columns?: number;
  /** 按条目顺序逐行填满的固定列数。 */
  rowColumns?: number;
  /** 首次测量前的卡片高度估计（CSS 像素）。 */
  itemHeightEstimate?: number;
}

function columnCount(width: number) {
  if (width < layout.smallBreakpoint) return layout.columnsSmall;
  if (width < layout.mediumBreakpoint) return layout.columnsMedium;
  if (width < layout.largeBreakpoint) return layout.columnsDesktop;
  if (width < layout.wideBreakpoint) return layout.columnsLarge;
  return layout.columnsWide;
}

// Masonic 的区间树按树内顺序返回可见卡片。在容器内按条目键排序，
// 使键盘与屏幕阅读器按一致顺序访问。
const OrderedContainer = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function OrderedContainer({ children, ...props }, ref) {
    const ordered = Children.toArray(children).sort((a, b) =>
      isValidElement(a) && isValidElement(b) ? String(a.key).localeCompare(String(b.key)) : 0,
    );
    return (
      <div {...props} ref={ref}>
        {ordered}
      </div>
    );
  },
);

const PresentationRow = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function PresentationRow(props, ref) {
    return <div {...props} ref={ref} role="presentation" />;
  },
);

/**
 * 工作流、作品和结果共用的瀑布流。每个 `items` 成员使用稳定 ID。
 * `resetKey` 代表当前集合，筛选变化时换键，追加页时保留测量缓存。
 * 弹框内传实际的 `scrollRoot`，页面列表省略它以使用窗口滚动。
 */
export function MediaMasonry<T extends { id: string }>({ resetKey, ...props }: FeedProps<T>) {
  const [before, remember] = useState(() => ({
    identity: resetKey,
    ids: props.items.map((item) => item.id),
    revision: 0,
  }));
  // 追加分页时复用测量结果。删除、替换或重排任意索引时，
  // 清除 Masonic 的位置缓存，后续分页也按同样规则处理。
  const changed =
    before.identity !== resetKey ||
    before.ids.length > props.items.length ||
    before.ids.some((id, index) => props.items[index]?.id !== id);
  if (changed || before.ids.length !== props.items.length)
    remember({
      identity: resetKey,
      ids: props.items.map((item) => item.id),
      revision: before.revision + (changed ? 1 : 0),
    });
  return <Feed key={resetKey + ':' + before.revision} {...props} />;
}

function Feed<T extends { id: string }>({
  items,
  render,
  scrollRoot = null,
  initialItemId,
  hasNextPage,
  loading,
  loadingLabel = '加载中',
  loadMore,
  label,
  fillSparse,
  referenceWidth,
  columns,
  rowColumns,
  itemHeightEstimate,
}: Omit<FeedProps<T>, 'resetKey'>) {
  const outer = useRef<HTMLDivElement>(null);
  const reference = useRef<HTMLSpanElement>(null);
  const metrics = useScrollMetrics(outer, scrollRoot, referenceWidth ? reference : undefined);
  const inFlight = useRef(false);
  const onRender = useCallback(
    (_start: number, end: number) => {
      if (!hasNextPage || loading || !loadMore || inFlight.current || end < items.length - 4)
        return;
      inFlight.current = true;
      void loadMore().then(
        () => {
          inFlight.current = false;
        },
        () => {
          inFlight.current = false;
        },
      );
    },
    [hasNextPage, items.length, loadMore, loading],
  );
  const initialIndex = initialItemId ? items.findIndex((item) => item.id === initialItemId) : -1;
  const grid = { items, render, onRender, itemHeightEstimate, ...metrics };
  return (
    <div ref={outer} className="media-feed" aria-label={label} aria-busy={loading}>
      {referenceWidth && (
        <span
          ref={reference}
          className="media-width-reference"
          style={{ width: referenceWidth }}
          aria-hidden="true"
        />
      )}
      {metrics.width > 0 &&
        items.length > 0 &&
        (rowColumns ? (
          <VirtualRows key={rowColumns} {...grid} columns={rowColumns} />
        ) : (
          <VirtualGrid
            {...grid}
            initialIndex={initialIndex}
            scrollRoot={scrollRoot}
            columns={columns}
            columnLimit={fillSparse && !hasNextPage ? Math.max(2, items.length) : undefined}
          />
        ))}
      {loading && (
        <div className="media-loading" role="status" aria-label={loadingLabel}>
          <span />
        </div>
      )}
    </div>
  );
}

type VirtualGridProps<T extends { id: string }> = ReturnType<typeof useScrollMetrics> & {
  items: T[];
  initialIndex?: number;
  scrollRoot?: HTMLElement | null;
  render: ComponentType<MediaRendererProps<T>>;
  onRender: (start: number, end: number) => void;
  columns?: number;
  itemHeightEstimate?: number;
  columnLimit?: number;
  itemAs?: typeof PresentationRow;
};

type MediaRow<T> = { id: string; items: T[] };

/** 复用单列虚拟列表测量整行，避免单张卡片的测量结果改变列顺序。 */
function VirtualRows<T extends { id: string }>({
  items,
  render: Card,
  onRender,
  columns,
  ...metrics
}: Omit<VirtualGridProps<T>, 'columns' | 'columnLimit' | 'itemAs'> & { columns: number }) {
  // 滚动只改变可见范围。条目或列数改变时才重新分行。
  const rows = useMemo(() => {
    const result: MediaRow<T>[] = [];
    for (let start = 0; start < items.length; start += columns) {
      result.push({ id: items[start].id, items: items.slice(start, start + columns) });
    }
    return result;
  }, [items, columns]);
  const renderRow = useCallback(
    ({ data, index, width }: MediaRendererProps<MediaRow<T>>) => {
      const cardWidth = Math.max(0, (width - (columns - 1) * layout.gap) / columns);
      return (
        <div
          className="media-feed-row"
          style={{
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            columnGap: layout.gap,
          }}
        >
          {data.items.map((item, offset) => (
            <div key={item.id} role="listitem">
              <Card data={item} index={index * columns + offset} width={cardWidth} />
            </div>
          ))}
        </div>
      );
    },
    [Card, columns],
  );
  return (
    <VirtualGrid
      {...metrics}
      items={rows}
      render={renderRow}
      columns={1}
      itemAs={PresentationRow}
      onRender={(start, end) =>
        onRender(start * columns, Math.min(items.length, (end + 1) * columns) - 1)
      }
    />
  );
}

function VirtualGrid<T extends { id: string }>({
  items,
  initialIndex = -1,
  scrollRoot,
  render,
  onRender,
  columns,
  itemHeightEstimate = 280,
  columnLimit,
  width,
  referenceWidth,
  height,
  scrollTop,
  isScrolling,
  itemAs,
}: VirtualGridProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const density = useContext(MasonryDensityContext);
  const profile =
    columns === undefined && density !== defaultMasonryDensity
      ? layout.masonryDensity[density]
      : undefined;
  const gap = profile?.gap ?? layout.gap;
  const baseWidth = referenceWidth > 0 ? Math.min(width, referenceWidth) : width;
  let automaticColumns = columnCount(baseWidth);
  if (profile) {
    const availableColumns = Math.floor((baseWidth + gap) / (profile.minCardWidth + gap));
    const extraColumns = Math.min(Number(density) - 1, availableColumns - automaticColumns);
    automaticColumns += Math.max(0, extraColumns);
  }
  const baseColumns = Math.min(automaticColumns, columnLimit ?? Infinity);
  const gridColumns = columns ?? Math.round(((width + gap) * baseColumns) / (baseWidth + gap));
  const columnWidth = Math.floor((width - gap * (gridColumns - 1)) / gridColumns);
  // 卡高只在当前列宽下有效。换列时重新测量，同一布局追加分页时保留已有位置。
  const positioner = useMemo(
    () => createPositioner(gridColumns, columnWidth, gap),
    [gridColumns, columnWidth, gap],
  );
  const resizeObserver = useResizeObserver(positioner);
  const scrollToIndex = useScrollToIndex(positioner, {
    element: initialIndex > 0 ? scrollRoot : null,
    height,
  });
  useEffect(() => {
    if (scrollRoot && initialIndex > 0) scrollToIndex(initialIndex);
  }, [scrollRoot, initialIndex, scrollToIndex]);
  // Masonic 4 的返回类型使用 React 19 之前的全局 JSX 命名空间。
  return useMasonry({
    items,
    positioner,
    resizeObserver,
    containerRef,
    height,
    scrollTop,
    isScrolling,
    render,
    itemKey: (item, index) => `${String(index).padStart(12, '0')}/${item.id}`,
    as: OrderedContainer,
    itemAs,
    onRender,
    role: 'list',
    tabIndex: -1,
    overscanBy: 2,
    itemHeightEstimate,
  }) as ReactElement;
}
