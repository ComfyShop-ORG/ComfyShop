import { ArchiveIcon } from '@radix-ui/react-icons';
import { useState } from 'react';
import type { Asset } from '@comfyshop/api-client';
import { Button } from '@comfyshop/ui';
import type { ButtonProps } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { PickerDialog } from '../../components/picker-dialog';
import { AssetLibraryCollection } from './asset-library-collection';

type AssetFilters = {
  contentTypes?: string[];
  kind?: Exclude<Asset['media']['kind'], 'text'>;
};

export function AssetLibraryPicker(
  props: AssetFilters & {
    field?: string;
    disabled?: boolean;
    label?: string;
    size?: ButtonProps['size'];
  } & (
      | { multiple?: false; onSelect: (asset: Asset) => void }
      | { multiple: true; limit: number; onSelect: (assets: Asset[]) => void }
    ),
) {
  const {
    field,
    contentTypes,
    kind,
    disabled,
    label = t('assetLibrary.choose'),
    size = 'small',
  } = props;
  return (
    <PickerDialog
      title={label}
      trigger={
        <Button
          size={size}
          aria-label={field ? t('assetLibrary.chooseFor', field) : label}
          disabled={disabled}
        >
          <ArchiveIcon />
          {label}
        </Button>
      }
    >
      {(scrollRoot, close) =>
        props.multiple ? (
          <AssetMultiSelection
            contentTypes={contentTypes}
            kind={kind}
            limit={props.limit}
            scrollRoot={scrollRoot}
            onConfirm={(assets) => {
              props.onSelect(assets);
              close();
            }}
          />
        ) : (
          <AssetLibraryCollection
            contentTypes={contentTypes}
            fixedKind={kind}
            scrollRoot={scrollRoot}
            picking
            onOpen={(asset) => {
              props.onSelect(asset);
              close();
            }}
          />
        )
      }
    </PickerDialog>
  );
}

function AssetMultiSelection({
  contentTypes,
  kind,
  limit,
  scrollRoot,
  onConfirm,
}: AssetFilters & {
  limit: number;
  scrollRoot: HTMLDivElement;
  onConfirm: (assets: Asset[]) => void;
}) {
  const [selected, setSelected] = useState(() => new Map<string, Asset>());
  return (
    <AssetLibraryCollection
      contentTypes={contentTypes}
      fixedKind={kind}
      scrollRoot={scrollRoot}
      selection={{ ids: new Set(selected.keys()), limit }}
      action={
        <Button
          variant="primary"
          disabled={!selected.size}
          onClick={() => onConfirm([...selected.values()])}
        >
          {t('assetLibrary.useSelection', selected.size)}
        </Button>
      }
      onOpen={(asset) =>
        setSelected((prior) => {
          const next = new Map(prior);
          if (next.has(asset.id)) next.delete(asset.id);
          else if (next.size < limit) next.set(asset.id, asset);
          return next;
        })
      }
    />
  );
}
