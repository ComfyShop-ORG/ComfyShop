import type { Asset, InputValue } from '@comfyshop/api-client';
import type { InputPatch } from '../workflows/form-values';
import type { ParameterRow } from '../workflows/parameter-layout';

export function maskInput(value: InputValue | undefined, sharedAssets: ReadonlyMap<string, Asset>) {
  const assetId = value && typeof value === 'object' ? value.assetId : null;
  return { assetId, sharedAsset: assetId ? sharedAssets.get(assetId) : undefined };
}

export function maskEditorFor(
  source: ParameterRow,
  visibleRows: ReadonlyMap<string, ParameterRow>,
  values: Record<string, InputValue>,
  sharedAssets: ReadonlyMap<string, Asset>,
  changeInputs: (patch: InputPatch) => void,
) {
  const binding = source.presentation?.mask;
  if (!binding || (binding.channelFieldId && values[binding.channelFieldId] !== 'red')) return;
  const mask = visibleRows.get(binding.fieldId);
  if (mask?.kind !== 'image' || !mask.acceptedContentTypes.includes('image/png')) return;
  return {
    nativeAlpha: !binding.channelFieldId,
    ...maskInput(values[mask.id], sharedAssets),
    apply: (asset: Asset | null) =>
      changeInputs({ [mask.id]: asset ? { assetId: asset.id } : null }),
    replaceImage: (image: InputValue) => changeInputs({ [source.id]: image, [mask.id]: null }),
  };
}

export type MaskEditor = NonNullable<ReturnType<typeof maskEditorFor>>;
