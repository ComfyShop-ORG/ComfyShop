import { ArchiveIcon } from '@radix-ui/react-icons';
import type { Asset } from '@comfyshop/api-client';
import { Button } from '@comfyshop/ui';
import type { ButtonProps } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { PickerDialog } from '../../components/picker-dialog';
import { AssetLibraryCollection } from './asset-library-collection';

export function AssetLibraryPicker({
  field,
  contentTypes,
  kind,
  disabled,
  responsiveLabel = false,
  onSelect,
  label = t('assetLibrary.choose'),
  size = 'small',
}: {
  field?: string;
  contentTypes?: string[];
  kind?: Asset['media']['kind'];
  disabled?: boolean;
  responsiveLabel?: boolean;
  onSelect: (asset: Asset) => void;
  label?: string;
  size?: ButtonProps['size'];
}) {
  return (
    <PickerDialog
      title={label}
      trigger={
        <Button
          size={size}
          className={responsiveLabel ? 'ui-toolbar-action' : undefined}
          aria-label={field ? t('assetLibrary.chooseFor', field) : label}
          disabled={disabled}
        >
          <ArchiveIcon />
          <span className={responsiveLabel ? 'ui-toolbar-label' : undefined}>{label}</span>
        </Button>
      }
    >
      {(scrollRoot, close) => (
        <AssetLibraryCollection
          contentTypes={contentTypes}
          fixedKind={kind}
          scrollRoot={scrollRoot}
          picking
          onOpen={(asset) => {
            onSelect(asset);
            close();
          }}
        />
      )}
    </PickerDialog>
  );
}
