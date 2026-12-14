import { useQueries } from '@tanstack/react-query';
import type { Asset, InputValue, WorkflowFormData } from '@comfyshop/api-client';
import { useWorkspace } from '../../app/use-workspace';
import { t } from '../../app/i18n';
import { assetQuery } from '../assets/asset-queries';
import { isAssetInput } from './parameter-layout';
import { promptLength, promptOptions, resolvePromptText } from './prompt-references';
import type { PromptMaterial, PromptReferences } from './prompt-references';

export function useWorkflowPromptMaterials(
  form: WorkflowFormData | undefined,
  values: Record<string, InputValue>,
  active: ReadonlyMap<string, unknown>,
  sharedAssets: ReadonlyMap<string, Asset>,
  reveal: (fieldId: string) => void,
): PromptMaterial[] {
  const { api, state, workspaceScope } = useWorkspace();
  const inputs = (form?.fields ?? []).flatMap((field) => {
    const value = values[field.id];
    if (!isAssetInput(field.kind) || !active.has(field.id) || !value || typeof value !== 'object')
      return [];
    const label =
      form?.parameterLayout.find((row) => row.fieldId === field.id)?.displayName || field.label;
    return [{ fieldId: field.id, label, assetId: value.assetId }];
  });
  const ids = [...new Set(inputs.map((input) => input.assetId))];
  const assets = useQueries({
    queries: ids.map((id) => ({
      ...assetQuery(api, state.userId, id, workspaceScope),
      enabled: !sharedAssets.has(id),
    })),
  });
  const byId = new Map(ids.map((id, index) => [id, sharedAssets.get(id) ?? assets[index].data]));
  return inputs.map((input) => {
    const asset = byId.get(input.assetId);
    return {
      ...input,
      sourceId: input.assetId + '/' + input.fieldId,
      name: asset?.filename ?? input.label,
      media: asset?.media,
      revealField: () => reveal(input.fieldId),
    };
  });
}

export function runPromptIssues(
  form: WorkflowFormData | undefined,
  values: Record<string, InputValue>,
  drafts: PromptReferences,
  materials: readonly PromptMaterial[],
  inactive: ReadonlySet<string>,
) {
  const issues = new Map<string, { kind: 'text'; message: string }>();
  const references: PromptReferences = {};
  for (const field of form?.fields ?? []) {
    const value = values[field.id];
    if (field.kind !== 'string' || typeof value !== 'string' || inactive.has(field.id)) continue;
    const draft = drafts[field.id];
    const result = resolvePromptText(
      value,
      draft,
      draft ? promptOptions(form, field.id, materials, values) : [],
    );
    const missing = [...result.found].find(([, option]) => !option);
    const count = promptLength(result.text);
    const limit = field.maxLength ?? 65536;
    if (missing)
      issues.set(field.id, { kind: 'text', message: t('promptEditor.rebind', missing[0]) });
    else if (count > limit)
      issues.set(field.id, { kind: 'text', message: t('promptEditor.tooLong', count, limit) });
    if (result.found.size)
      references[field.id] = Object.fromEntries(
        [...result.found].flatMap(([name, option]) => (option ? [[name, option.fieldId]] : [])),
      );
  }
  return { issues, references };
}
