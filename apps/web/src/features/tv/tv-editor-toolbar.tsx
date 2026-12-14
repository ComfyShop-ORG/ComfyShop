import type { RefObject } from 'react';
import {
  AlignBottomIcon,
  AlignCenterHorizontallyIcon,
  AlignCenterVerticallyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  AlignTopIcon,
  ResetIcon,
  MixerHorizontalIcon,
  ChatBubbleIcon,
  ChevronDownIcon,
  Cross2Icon,
  CursorArrowIcon,
  FrameIcon,
  ArchiveIcon,
  DashboardIcon,
  HandIcon,
  LayersIcon,
  ListBulletIcon,
  PlusIcon,
  SpaceBetweenHorizontallyIcon,
  SpaceBetweenVerticallyIcon,
  TrashIcon,
} from '@radix-ui/react-icons';
import { Button, DropdownMenu, IconButton } from '@comfyshop/ui';
import type { Tv, TvNode } from '@comfyshop/api-client';
import type { XYPosition } from '@xyflow/react';
import { PromptLibraryButton } from '../prompts/prompt-library';
import { TvBatchActions } from './tv-batch-actions';
import { t } from '../../app/i18n';
import type { TvAlignment } from './tv-layout';
import { TvDocumentHeader } from './tv-document-header';
import type { TvSidePanel } from './tv-context';
import type { useTvDocument } from './use-tv-document';

export function TvEditorToolbar({
  tv,
  document,
  selecting,
  canArrange,
  arranging,
  onDismissSequence,
  addButton,
  arrangeButton,
  locatorButton,
  resourceButton,
  toolsButton,
  panel,
  onPanel,
  onAdd,
  assistant,
  assistantTrigger,
  onPrompt,
  onArrange,
  onTool,
}: {
  tv: Tv;
  document: ReturnType<typeof useTvDocument>;
  selecting: boolean;
  canArrange: boolean;
  arranging: boolean;
  onDismissSequence?: () => void;
  addButton: RefObject<HTMLButtonElement | null>;
  arrangeButton: RefObject<HTMLButtonElement | null>;
  locatorButton: RefObject<HTMLButtonElement | null>;
  resourceButton: RefObject<HTMLButtonElement | null>;
  toolsButton: RefObject<HTMLButtonElement | null>;
  panel?: Extract<TvSidePanel, string>;
  onPanel: (mode?: Extract<TvSidePanel, string>) => void;
  onAdd: () => void;
  assistantTrigger: RefObject<HTMLButtonElement | null>;
  assistant?: { open: boolean; toggle: () => void };
  onPrompt?: (text: string, name: string, drop?: XYPosition) => void;
  onArrange: () => void;
  onTool: (tool: 'pan' | 'select') => void;
}) {
  const { editable } = document;
  const history = editable && (
    <div className="tv-tool-group">
      <IconButton label={t('tv.undo')} onClick={document.undo} disabled={!document.canUndo}>
        <ResetIcon />
      </IconButton>
      <IconButton label={t('tv.redo')} onClick={document.redo} disabled={!document.canRedo}>
        <ResetIcon className="tv-redo-icon" />
      </IconButton>
    </div>
  );

  return (
    <TvDocumentHeader
      tv={tv}
      document={document}
      inert={arranging}
      timelineActions={
        onDismissSequence && (
          <>
            {history}
            <IconButton label={t('tv.sequence.closeTimeline')} onClick={onDismissSequence}>
              <Cross2Icon />
            </IconButton>
          </>
        )
      }
      assistant={
        editable &&
        assistant && (
          <IconButton
            ref={assistantTrigger}
            label={t('tv.assistant')}
            aria-expanded={assistant.open}
            aria-controls={assistant.open ? 'tv-canvas-assistant' : undefined}
            onClick={assistant.toggle}
          >
            <ChatBubbleIcon />
          </IconButton>
        )
      }
    >
      <div className="tv-panel-tools ui-glass ui-floating">
        <IconButton
          ref={locatorButton}
          label={t('tv.nodeLocator')}
          aria-expanded={panel === 'locator'}
          onClick={() => onPanel(panel === 'locator' ? undefined : 'locator')}
        >
          <ListBulletIcon aria-hidden="true" />
        </IconButton>
        <IconButton
          ref={resourceButton}
          label={t('tv.resources')}
          aria-expanded={panel === 'resources'}
          onClick={() => onPanel(panel === 'resources' ? undefined : 'resources')}
        >
          <ArchiveIcon />
        </IconButton>
        {editable && (
          <IconButton
            ref={toolsButton}
            label={t('tv.tools')}
            aria-expanded={panel === 'tools'}
            onClick={() => onPanel(panel === 'tools' ? undefined : 'tools')}
          >
            <DashboardIcon />
          </IconButton>
        )}
        {editable && (
          <PromptLibraryButton
            canvas
            disabled={!onPrompt}
            onApply={(text, _placement, name, drop) => onPrompt?.(text, name, drop)}
          />
        )}
      </div>
      {editable && (
        <div className="tv-editor-tools ui-glass ui-floating">
          <IconButton
            responsiveLabel
            label={t('tv.addNode')}
            ref={addButton}
            size="small"
            variant={document.document?.graph.nodes.length === 0 ? 'primary' : 'secondary'}
            onClick={onAdd}
          >
            <PlusIcon aria-hidden="true" />
          </IconButton>
          <IconButton
            ref={arrangeButton}
            size="small"
            variant="ghost"
            responsiveLabel
            label={t('tv.arrangeNodes')}
            disabled={!canArrange}
            aria-expanded={arranging}
            onClick={onArrange}
          >
            <MixerHorizontalIcon className="ui-compact-icon" aria-hidden="true" />
          </IconButton>
          <div className="tv-tool-group" role="group" aria-label={t('tv.canvasMode')}>
            <IconButton label={t('tv.pan')} aria-pressed={!selecting} onClick={() => onTool('pan')}>
              <HandIcon />
            </IconButton>
            <IconButton
              label={t('tv.select')}
              aria-pressed={selecting}
              onClick={() => onTool('select')}
            >
              <CursorArrowIcon />
            </IconButton>
          </div>
          {history}
        </div>
      )}
    </TvDocumentHeader>
  );
}

const alignmentOptions = [
  { mode: 'left', Icon: AlignLeftIcon },
  { mode: 'horizontalCenter', Icon: AlignCenterHorizontallyIcon },
  { mode: 'right', Icon: AlignRightIcon },
  { mode: 'top', Icon: AlignTopIcon },
  { mode: 'verticalCenter', Icon: AlignCenterVerticallyIcon },
  { mode: 'bottom', Icon: AlignBottomIcon },
  { mode: 'horizontalSpacing', Icon: SpaceBetweenHorizontallyIcon, spacing: true },
  { mode: 'verticalSpacing', Icon: SpaceBetweenVerticallyIcon, spacing: true },
] as const;

export function TvSelectionActions({
  members,
  onGroup,
  onUngroup,
  alignmentCount,
  onAlign,
  onDelete,
}: {
  members: TvNode[];
  onGroup?: () => void;
  onUngroup?: () => void;
  alignmentCount: number;
  onAlign: (mode: TvAlignment) => void;
  onDelete: () => void;
}) {
  return (
    <section
      className="tv-node-actions ui-floating nodrag nopan"
      aria-label={t('tv.selectionActions')}
    >
      {onGroup && (
        <Button size="small" aria-label={t('tv.groupSelection')} onClick={onGroup}>
          <FrameIcon />
          {t('tv.group')}
        </Button>
      )}
      {onUngroup && (
        <Button size="small" aria-label={t('tv.ungroupSelection')} onClick={onUngroup}>
          <LayersIcon />
          {t('tv.ungroup')}
        </Button>
      )}
      {alignmentCount >= 2 && (
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger asChild>
            <Button size="small">
              {t('tv.align')}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="ui-menu tv-alignment-menu"
              align="start"
              sideOffset={4}
              collisionPadding={8}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {alignmentOptions.map((option) => (
                <DropdownMenu.Item
                  key={option.mode}
                  className="ui-menu-item"
                  disabled={'spacing' in option && alignmentCount < 3}
                  onSelect={() => onAlign(option.mode)}
                >
                  <option.Icon aria-hidden="true" />
                  {t(`tv.align.${option.mode}`)}
                </DropdownMenu.Item>
              ))}
              {alignmentCount === 2 && (
                <DropdownMenu.Label className="tv-alignment-hint">
                  {t('tv.align.spacingHint')}
                </DropdownMenu.Label>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      <TvBatchActions nodes={members} />
      <IconButton label={t('tv.deleteNode')} onClick={onDelete}>
        <TrashIcon />
      </IconButton>
    </section>
  );
}
