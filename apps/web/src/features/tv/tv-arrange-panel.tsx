import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ChevronDownIcon, ChevronUpIcon, Cross2Icon } from '@radix-ui/react-icons';
import { Button, Collapsible, IconButton, RadioGroup, Select, Switch } from '@comfyshop/ui';
import { getBezierPath, Position } from '@xyflow/react';
import { t } from '../../app/i18n';
import { tvLayoutModes, tvLayoutSpacing } from './tv-layout';
import type { TvArrangeOptions, TvLayoutMode } from './tv-layout';

type Diagram = {
  nodes: [number, number, number?, number?][];
  edges?: [number, number][];
};
const spacings = Object.keys(tvLayoutSpacing) as TvArrangeOptions['spacing'][];
export type TvArrangeView = 'original' | 'preview';

const diagrams: Record<TvLayoutMode, Diagram> = {
  horizontal: {
    nodes: [
      [12, 50],
      [37, 50],
      [62, 50],
      [88, 50],
      [37, 19],
      [62, 81],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [0, 4],
      [4, 2],
      [1, 5],
      [5, 3],
    ],
  },
  branches: {
    nodes: [
      [12, 50],
      [50, 19],
      [50, 50],
      [50, 81],
      [88, 50],
    ],
    edges: [
      [0, 1],
      [0, 2],
      [0, 3],
      [1, 4],
      [2, 4],
      [3, 4],
    ],
  },
  rows: {
    nodes: [
      [12, 20],
      [45, 20],
      [78, 20],
      [12, 50],
      [45, 50],
      [12, 81],
      [32, 81],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [3, 4],
    ],
  },
  comparison: {
    nodes: [
      [12, 50],
      [35, 23],
      [60, 23],
      [88, 23],
      [35, 77],
      [88, 77],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [0, 4],
      [4, 5],
    ],
  },
  vertical: {
    nodes: [
      [38, 16],
      [22, 50],
      [67, 50],
      [42, 84],
    ],
    edges: [
      [0, 1],
      [0, 2],
      [1, 3],
      [2, 3],
    ],
  },
  grid: {
    nodes: [
      [21, 29, 23, 28],
      [21, 64, 23, 24],
      [50, 40, 18, 52],
      [50, 79, 18, 15],
      [78, 26, 23, 23],
      [78, 64, 23, 38],
    ],
  },
};

function LayoutDiagram({ mode }: { mode: TvLayoutMode }) {
  const { nodes, edges } = diagrams[mode];
  const lines =
    edges?.map(([from, to]) => {
      const [x, y] = nodes[from];
      const [endX, endY] = nodes[to];
      return getBezierPath({
        sourceX: x + 5,
        sourceY: y,
        sourcePosition: Position.Right,
        targetX: endX - 5,
        targetY: endY,
        targetPosition: Position.Left,
        curvature: 0.1,
      })[0];
    }) ?? [];
  return (
    <svg
      className="tv-arrange-diagram"
      aria-hidden="true"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
    >
      {lines.map((path) => (
        <path
          key={path}
          className="tv-arrange-diagram-wire"
          d={path}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {nodes.map(([x, y, width = 10, height = 20]) => (
        <rect
          key={`${x}-${y}`}
          className="tv-arrange-diagram-node"
          x={x - width / 2}
          y={y - height / 2}
          width={width}
          height={height}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

export function TvArrangePanel({
  options,
  view,
  total,
  selectionCount,
  canRearrangeGroupMembers,
  mobile,
  panelRef,
  canApply,
  error,
  onOptionsChange,
  onViewChange,
  onCancel,
  onApply,
}: {
  options: TvArrangeOptions;
  view: TvArrangeView;
  total: number;
  selectionCount: number;
  canRearrangeGroupMembers: boolean;
  mobile: boolean;
  panelRef: RefObject<HTMLElement | null>;
  canApply: boolean;
  error?: string;
  onOptionsChange: (options: TvArrangeOptions) => void;
  onViewChange: (view: TvArrangeView) => void;
  onCancel: () => void;
  onApply: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const showSettings = !mobile || expanded;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const count = options.scope === 'selection' ? selectionCount : total;
  const scopeLabel = t('tv.arrangeScope');
  const scope = t(
    options.scope === 'selection' ? 'tv.arrangeScopeSelection' : 'tv.arrangeScopeAll',
  );

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Collapsible.Root asChild open={showSettings} onOpenChange={setExpanded}>
      <aside
        ref={panelRef}
        className="tv-arrange-panel ui-floating"
        aria-labelledby={`${id}-heading`}
      >
        <header className="tv-arrange-header">
          <div className="tv-arrange-title">
            <h2 id={`${id}-heading`} ref={heading} tabIndex={-1}>
              {t('tv.arrangeNodes')}
            </h2>
            {mobile && (
              <Collapsible.Trigger asChild>
                <Button variant="ghost" size="small">
                  {expanded ? <ChevronDownIcon aria-hidden /> : <ChevronUpIcon aria-hidden />}
                  {t(expanded ? 'tv.arrangeCollapse' : 'tv.arrangeExpand')}
                </Button>
              </Collapsible.Trigger>
            )}
            <IconButton label={t('common.close')} onClick={onCancel}>
              <Cross2Icon aria-hidden />
            </IconButton>
          </div>
          <div className="tv-arrange-scope">
            {showSettings ? (
              <label htmlFor={`${id}-scope`}>{scopeLabel}</label>
            ) : (
              <span>{scopeLabel}</span>
            )}
            {showSettings ? (
              <Select
                id={`${id}-scope`}
                label={scopeLabel}
                size="small"
                value={options.scope}
                options={[
                  { value: 'all', label: t('tv.arrangeScopeAll') },
                  {
                    value: 'selection',
                    label: t('tv.arrangeScopeSelection'),
                    disabled: !selectionCount,
                  },
                ]}
                onValueChange={(scope) => {
                  if (scope === 'all' || scope === 'selection')
                    onOptionsChange({ ...options, scope });
                }}
              />
            ) : (
              <span>{scope}</span>
            )}
            <output className="tv-node-count">{t('tv.groupCount', count)}</output>
          </div>
          <RadioGroup
            className="tv-arrange-segments"
            label={t('tv.arrangeComparison')}
            orientation="horizontal"
            value={view}
            options={[
              { value: 'original', label: t('tv.arrangeOriginal') },
              { value: 'preview', label: t('tv.arrangePreview') },
            ]}
            onValueChange={(value) => {
              if (value === 'original' || value === 'preview') onViewChange(value);
            }}
          />
        </header>

        <Collapsible.Content className="tv-arrange-body">
          {options.scope === 'all' && canRearrangeGroupMembers && (
            <label className="tv-canvas-setting">
              <span>{t('tv.arrangeGroupMembers')}</span>
              <Switch
                checked={options.rearrangeGroupMembers ?? false}
                onCheckedChange={(rearrangeGroupMembers) =>
                  onOptionsChange({ ...options, rearrangeGroupMembers })
                }
              />
            </label>
          )}
          <RadioGroup
            className="tv-arrange-options"
            label={t('tv.arrangeMode')}
            value={options.mode}
            options={tvLayoutModes.map((mode) => ({
              value: mode,
              label: t(`tv.layout.${mode}`),
              description: t(`tv.layoutDescription.${mode}`),
              preview: <LayoutDiagram mode={mode} />,
            }))}
            onValueChange={(value) => {
              const mode = tvLayoutModes.find((mode) => mode === value);
              if (mode) onOptionsChange({ ...options, mode });
            }}
          />
          <div className="tv-arrange-settings">
            <span>{t('tv.arrangeSpacing')}</span>
            <RadioGroup
              className="tv-arrange-spacing tv-arrange-segments"
              label={t('tv.arrangeSpacing')}
              orientation="horizontal"
              value={options.spacing}
              options={spacings.map((value) => ({ value, label: t(`tv.spacing.${value}`) }))}
              onValueChange={(value) => {
                const spacing = spacings.find((spacing) => spacing === value);
                if (spacing) onOptionsChange({ ...options, spacing });
              }}
            />
            {options.mode === 'grid' && (
              <label className="tv-arrange-columns" htmlFor={`${id}-columns`}>
                {t('tv.arrangeColumns')}
                <Select
                  id={`${id}-columns`}
                  label={t('tv.arrangeColumns')}
                  size="small"
                  value={options.columns?.toString() ?? 'auto'}
                  options={[
                    { value: 'auto', label: t('tv.arrangeColumnsAuto') },
                    ...Array.from({ length: 12 }, (_, index) => ({
                      value: String(index + 1),
                      label: t('tv.arrangeColumnCount', index + 1),
                    })),
                  ]}
                  onValueChange={(value) =>
                    onOptionsChange({
                      ...options,
                      columns: value === 'auto' ? undefined : Number(value),
                    })
                  }
                />
              </label>
            )}
          </div>
        </Collapsible.Content>

        <footer className="tv-arrange-footer">
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div>
            <Button size="small" onClick={onCancel}>
              {t('deleteButton.cancel')}
            </Button>
            <Button size="small" variant="primary" disabled={!canApply} onClick={onApply}>
              {t('tv.applyArrange')}
            </Button>
          </div>
        </footer>
      </aside>
    </Collapsible.Root>
  );
}
