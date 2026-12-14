import type { ApiClient, Asset } from '@comfyshop/api-client';
import { fileSizeLabel } from '../../data/download';
import { t } from '../../app/i18n';
import { createRequestId } from '../../data/request-id';

export type ImageInput = { file: File; id: string };

// 最终回填时按目标输入的格式与大小限制转换，临时图片不写入资产库。
export async function uploadInputImage(
  api: ApiClient,
  { file, id }: ImageInput,
  signal: AbortSignal,
  accepted?: string[],
  maxBytes?: number | null,
): Promise<Asset> {
  function checkSize(size: number) {
    if (maxBytes != null && size > maxBytes)
      throw new Error(t('inputField.assetSizeLimit', fileSizeLabel(maxBytes)));
  }
  if (accepted?.includes(file.type)) checkSize(file.size);
  const asset = await api.uploadAsset(file, id, signal, { saveOnSubmit: false });
  if (!accepted || accepted.includes(asset.contentType)) return asset;
  const type = accepted.find((mime) => mime.startsWith('image/'));
  if (!type) throw new Error(t('imageEdit.format', accepted.join(', ')));
  const encoded = await api.encodedInputImage(asset.id, type, signal);
  checkSize(encoded.size);
  const filename = asset.filename.replace(/\.[^.]+$/, '') + '.' + type.slice(6);
  return api.uploadAsset(new File([encoded], filename, { type }), createRequestId(), signal, {
    saveOnSubmit: false,
  });
}
