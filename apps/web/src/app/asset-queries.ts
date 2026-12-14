import { workspaceKey, type WorkspaceTarget } from './workspace-scope.ts';

export const assetLibraryKey = (userId: string | null, target?: WorkspaceTarget) =>
  ['asset-library', userId, ...workspaceKey(target)] as const;

export const assetKey = (userId: string | null, assetId: string | null, target?: WorkspaceTarget) =>
  ['asset', userId, assetId, ...workspaceKey(target)] as const;
